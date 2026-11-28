import { useEffect, useRef, useState } from "react";
import type { PassExamResult } from "@/lib/passexam-store";

interface Props {
  locale: "zh" | "en";
  accountId?: string;
  active: boolean;
  accountLoading: boolean;
  onOpen: () => void;
  onRetryAccount: () => void;
  onUnauthorized: () => void;
}

const REFRESH_INTERVAL_MS = 30_000;

interface LoadState {
  results?: PassExamResult[];
  firstOpenId?: string;
  error?: boolean;
}

function isResult(value: unknown): value is PassExamResult {
  if (value === null || typeof value !== "object") return false;
  const item = value as Partial<PassExamResult>;
  return typeof item.id === "string" && typeof item.questionMarkdown === "string" &&
    typeof item.answerMarkdown === "string" && typeof item.createdAt === "string" &&
    Number.isFinite(Date.parse(item.createdAt));
}

function questionTitle(markdown: string, fallback: string): string {
  return markdown.split("\n").map(line => line.trim()).find(line => line && !line.startsWith("```"))
    ?.replace(/^#{1,6}\s+/, "").trim().slice(0, 160) || fallback;
}

export function PassExamResults({
  locale, accountId, active, accountLoading, onOpen, onRetryAccount, onUnauthorized,
}: Props) {
  const zh = locale === "zh";
  const [state, setState] = useState<LoadState>({});
  const [refreshing, setRefreshing] = useState(false);
  const refresh = useRef<(() => void) | null>(null);
  const results = accountId ? state.results : undefined;
  const loading = active && !results && (accountLoading || Boolean(accountId && (refreshing || !state.error)));
  const failed = active && !loading && !refreshing && (!accountId || state.error);

  useEffect(() => {
    if (!active || !accountId || accountLoading) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastRequest: AbortController | undefined;
    let pending = false;
    let stopped = false;
    let expired = false;

    const canRefresh = () => !stopped && !expired && document.visibilityState === "visible";
    function clearTimer() {
      clearTimeout(timer);
      timer = undefined;
    }
    async function load() {
      if (!canRefresh() || pending) return;
      clearTimer();
      lastRequest = new AbortController();
      const { signal } = lastRequest;
      pending = true;
      setRefreshing(true);
      try {
        const response = await fetch("/api/desktop/passexam", {
          credentials: "same-origin",
          cache: "no-store",
          signal,
        });
        if (signal.aborted) return;
        if (response.status === 401) {
          expired = true;
          setState({});
          onUnauthorized();
          return;
        }
        if (!response.ok) throw new Error("PassExam results unavailable");
        const payload = await response.json() as { results?: unknown } | null;
        if (!Array.isArray(payload?.results) || payload.results.length > 30 ||
          !payload.results.every(isResult)) throw new Error("Invalid PassExam response");
        if (signal.aborted) return;
        const nextResults = payload.results;
        setState(previous => ({
          results: nextResults,
          firstOpenId: previous.firstOpenId ?? nextResults[0]?.id,
        }));
      } catch {
        if (!signal.aborted) setState(previous => ({ ...previous, error: true }));
      } finally {
        pending = false;
        if (!stopped) setRefreshing(false);
        if (canRefresh()) {
          // A quick return to the tab may precede completion of an aborted read.
          if (signal.aborted) void load();
          else timer = setTimeout(() => void load(), REFRESH_INTERVAL_MS);
        }
      }
    }
    function onVisibilityChange() {
      if (canRefresh()) {
        void load();
      } else {
        clearTimer();
        lastRequest?.abort();
      }
    }

    refresh.current = () => void load();
    document.addEventListener("visibilitychange", onVisibilityChange);
    void load();
    return () => {
      stopped = true;
      refresh.current = null;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      clearTimer();
      lastRequest?.abort();
    };
  }, [accountId, accountLoading, active, onUnauthorized]);

  const date = new Intl.DateTimeFormat(zh ? "zh-CN" : "en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  });
  return <section className="pd-card pd-passexam" id="passexam" aria-labelledby="pd-passexam-title">
    <div className="pd-card-heading">
      <div>
        <h2 id="pd-passexam-title">{zh ? "PassExam 题目与答案" : "PassExam questions and answers"}</h2>
        <p>{zh ? "桌面端使用同一账号。此面板可见时每 30 秒刷新，显示最近 30 条结果。" : "Use the same account on desktop. This panel refreshes every 30 seconds while visible and shows your latest 30 results."}{" "}
          <a href="#billing">{zh ? "查看积分套餐" : "View credit plans"}</a>
        </p>
      </div>
      {active
        ? <button className="pd-button pd-button-outline" type="button" onClick={accountId ? () => refresh.current?.() : onRetryAccount} disabled={accountLoading || loading || refreshing}>
          {failed ? zh ? "重试" : "Retry" : zh ? "刷新结果" : "Refresh results"}
        </button>
        : <a className="pd-button pd-button-outline" href="#passexam" onClick={onOpen}>
          {zh ? "查看结果" : "View results"}
        </a>}
    </div>
    <div aria-busy={loading}>
      {loading && <p className="pd-passexam-status" role="status">{zh ? "正在读取练习结果…" : "Loading practice results…"}</p>}
      {failed && <p className="pd-passexam-status pd-inline-error" role="alert">
        {results
          ? zh ? "暂时无法刷新。以下是上次获取的结果。" : "Could not refresh. The last results are still shown."
          : zh ? "暂时无法读取练习结果，请重试。" : "Your practice results could not be loaded. Please retry."}
      </p>}
      {results && (results.length === 0
        ? <div className="pd-empty">
          <h3>{zh ? "暂无练习结果" : "No practice results yet"}</h3>
          <p>{zh ? "在 PassExam 中开始一次授权采集。处理完成的题目会显示在这里。" : "Start an authorized capture session in PassExam. Completed questions will appear here."}</p>
        </div>
        : <div className="pd-passexam-list">
          {results.map(result => <details key={result.id} open={result.id === state.firstOpenId}>
            <summary>
              <span>{questionTitle(result.questionMarkdown, zh ? "练习题" : "Practice question")}</span>
              <time dateTime={result.createdAt}>{date.format(new Date(result.createdAt))} UTC</time>
            </summary>
            <div className="pd-passexam-result">
              <div>
                <h3>{zh ? "题目" : "Question"}</h3>
                <pre>{result.questionMarkdown}</pre>
              </div>
              <div>
                <h3>{zh ? "参考答案" : "Suggested answer"}</h3>
                <pre>{result.answerMarkdown}</pre>
              </div>
            </div>
          </details>)}
        </div>)}
    </div>
  </section>;
}
