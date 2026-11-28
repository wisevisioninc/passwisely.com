import { useEffect, useRef, useState } from "react";
import type { PassExamResult } from "@/lib/passexam-store";

interface Props {
  locale: "zh" | "en";
  basePath?: string;
  accountId?: string;
  active: boolean;
  accountLoading: boolean;
  onOpen: () => void;
  onRetryAccount: () => void;
  onUnauthorized: () => void;
}

const REFRESH_INTERVAL_MS = 30_000;
const PAGE_SIZE = 30;

interface ResultsPage {
  results: PassExamResult[];
  nextCursor: string | null;
}

interface ResultsHistory extends ResultsPage {
  coveredCount: number;
}

interface LoadState {
  history?: ResultsHistory;
  firstOpenId?: string;
  refreshError?: boolean;
  earlierError?: boolean;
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

function mergeHistory(previous: ResultsHistory | undefined, page: ResultsPage, earlier: boolean): ResultsHistory {
  const known = previous?.results ?? [];
  const covered = known.slice(0, previous?.coveredCount ?? 0);
  const results: PassExamResult[] = [];
  const seen = new Set<string>();

  function append(rows: PassExamResult[]) {
    for (const row of rows) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      results.push(row);
    }
  }

  let nextCursor = page.nextCursor;
  if (earlier) append(covered);
  append(page.results);
  if (!earlier && previous && nextCursor !== null && covered.some(row => seen.has(row.id))) {
    append(covered);
    nextCursor = previous.nextCursor;
  }
  // Keep previously shown rows after a gap. The cursor still points to the
  // boundary of the verified contiguous history, so earlier reads fill the gap.
  const coveredCount = results.length;
  if (nextCursor !== null) append(known);
  return { results, nextCursor, coveredCount };
}

export function PassExamResults({
  locale, basePath = "", accountId, active, accountLoading, onOpen, onRetryAccount, onUnauthorized,
}: Props) {
  const zh = locale === "zh";
  const [state, setState] = useState<LoadState>({});
  const [pendingRead, setPendingRead] = useState<"latest" | "earlier" | null>(null);
  const read = useRef<((cursor?: string) => void) | null>(null);
  const history = accountId ? state.history : undefined;
  const results = history?.results;
  const nextCursor = history?.nextCursor;
  const loading = active && !results && (accountLoading || Boolean(accountId && (pendingRead || !state.refreshError)));
  const failed = active && !loading && !pendingRead && (!accountId || state.refreshError);

  useEffect(() => {
    if (!active || !accountId || accountLoading) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastRequest: AbortController | undefined;
    let pending = false;
    let refreshDue = false;
    let stopped = false;
    let expired = false;

    const canRefresh = () => !stopped && !expired && document.visibilityState === "visible";
    function clearTimer() {
      clearTimeout(timer);
      timer = undefined;
    }
    function scheduleRefresh() {
      timer = setTimeout(() => {
        if (pending) refreshDue = true;
        else void load();
      }, REFRESH_INTERVAL_MS);
    }
    async function load(cursor?: string) {
      if (!canRefresh() || pending) return;
      const earlier = cursor !== undefined;
      if (!earlier) {
        clearTimer();
        refreshDue = false;
      }
      lastRequest = new AbortController();
      const { signal } = lastRequest;
      pending = true;
      setPendingRead(earlier ? "earlier" : "latest");
      try {
        const url = `${basePath}/api/account/passexam` + (earlier ? `?cursor=${encodeURIComponent(cursor)}` : "");
        const response = await fetch(url, {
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
        const payload = await response.json() as ResultsPage | null;
        if (!Array.isArray(payload?.results) || payload.results.length > PAGE_SIZE ||
          !payload.results.every(isResult) || (payload.nextCursor !== null &&
            (typeof payload.nextCursor !== "string" || !payload.nextCursor || !payload.results.length || payload.nextCursor === cursor))) {
          throw new Error("Invalid PassExam response");
        }
        if (signal.aborted) return;
        setState(previous => {
          const updated = mergeHistory(previous.history, payload, earlier);
          return {
            history: updated,
            firstOpenId: previous.firstOpenId ?? updated.results[0]?.id,
            refreshError: earlier && previous.refreshError,
            earlierError: !earlier && updated.nextCursor === previous.history?.nextCursor && previous.earlierError,
          };
        });
      } catch {
        if (!signal.aborted) setState(previous => ({ ...previous, [earlier ? "earlierError" : "refreshError"]: true }));
      } finally {
        pending = false;
        if (!stopped) setPendingRead(null);
        if (canRefresh()) {
          // A quick return to the tab may precede completion of an aborted read.
          if (signal.aborted || refreshDue) void load();
          else if (!earlier) scheduleRefresh();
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

    read.current = cursor => void load(cursor);
    document.addEventListener("visibilitychange", onVisibilityChange);
    void load();
    return () => {
      stopped = true;
      read.current = null;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      clearTimer();
      lastRequest?.abort();
    };
  }, [accountId, accountLoading, active, basePath, onUnauthorized]);

  const date = new Intl.DateTimeFormat(zh ? "zh-CN" : "en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  });
  return <section className="pd-card pd-passexam" id="passexam" aria-labelledby="pd-passexam-title">
    <div className="pd-card-heading">
      <div>
        <h2 id="pd-passexam-title">{zh ? "PassExam 题目与答案" : "PassExam questions and answers"}</h2>
        <p>{zh ? "桌面端使用同一账号。此面板可见时每 30 秒刷新，可向下加载全部题目。" : "Use the same account on desktop. This panel refreshes every 30 seconds while visible. Load earlier questions to review your full history."}{" "}
          <a href="#billing">{zh ? "查看积分套餐" : "View credit plans"}</a>
        </p>
      </div>
      {active
        ? <button className="pd-button pd-button-outline" type="button" onClick={accountId ? () => read.current?.() : onRetryAccount} disabled={accountLoading || loading || Boolean(pendingRead)}>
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
      {active && results && results.length > 0 && <>
        {state.earlierError && <p className="pd-inline-error" role="alert">{zh ? "暂时无法加载更早的题目，请重试。" : "Could not load earlier questions. Please retry."}</p>}
        <div className="pd-pagination">
          <span role="status">{zh ? `已显示 ${results.length} 条题目` : `${results.length} questions shown`}</span>
          {nextCursor
            ? <button type="button" disabled={accountLoading || Boolean(pendingRead)} onClick={() => read.current?.(nextCursor)}>
              {pendingRead === "earlier"
                ? zh ? "正在加载…" : "Loading earlier questions…"
                : zh ? "查看更早题目" : "Load earlier questions"}
            </button>
            : <span>{zh ? "已显示全部题目" : "All questions are shown"}</span>}
        </div>
      </>}
    </div>
  </section>;
}
