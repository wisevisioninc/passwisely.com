import { useEffect, useState } from "react";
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

type LoadState =
  | { revision: number; results: PassExamResult[] }
  | { revision: number; error: true };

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
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<LoadState>();
  const current = state?.revision === revision ? state : undefined;
  const loading = active && (accountLoading || Boolean(accountId && !current));

  useEffect(() => {
    if (!active || !accountId) return;
    const controller = new AbortController();
    const { signal } = controller;

    void (async () => {
      try {
        const response = await fetch("/api/desktop/passexam", {
          credentials: "same-origin",
          cache: "no-store",
          signal,
        });
        if (signal.aborted) return;
        if (response.status === 401) {
          onUnauthorized();
          return;
        }
        if (!response.ok) throw new Error("PassExam results unavailable");
        const payload = await response.json() as { results?: unknown } | null;
        if (!Array.isArray(payload?.results) || payload.results.length > 30 ||
          !payload.results.every(isResult)) throw new Error("Invalid PassExam response");
        if (!signal.aborted) setState({ revision, results: payload.results });
      } catch {
        if (!signal.aborted) setState({ revision, error: true });
      }
    })();

    return () => controller.abort();
  }, [accountId, active, onUnauthorized, revision]);

  const reload = () => setRevision(value => value + 1);
  const date = new Intl.DateTimeFormat(zh ? "zh-CN" : "en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  });
  const results = accountId && current && "results" in current ? current.results : undefined;
  const failed = active && !loading && !results;
  return <section className="pd-card pd-passexam" id="passexam" aria-labelledby="pd-passexam-title">
    <div className="pd-card-heading">
      <div>
        <h2 id="pd-passexam-title">{zh ? "PassExam 题目与答案" : "PassExam questions and answers"}</h2>
        <p>{zh ? "在 PassExam 桌面端用同一账户登录，完成采集后可在这里复习。" : "Sign in to the PassExam desktop app with this account. Completed results appear here for review."}{" "}
          <a href="#billing">{zh ? "查看积分套餐" : "View credit plans"}</a>
        </p>
      </div>
      {active
        ? <button className="pd-button pd-button-outline" type="button" onClick={accountId ? reload : onRetryAccount} disabled={loading}>
          {failed ? zh ? "重试" : "Retry" : zh ? "刷新结果" : "Refresh results"}
        </button>
        : <a className="pd-button pd-button-outline" href="#passexam" onClick={onOpen}>
          {zh ? "查看结果" : "View results"}
        </a>}
    </div>
    <div aria-busy={loading}>
      {loading && <p className="pd-passexam-status" role="status">{zh ? "正在读取练习结果…" : "Loading practice results…"}</p>}
      {failed && <p className="pd-passexam-status pd-inline-error" role="alert">{zh ? "暂时无法读取练习结果，请重试。" : "Your practice results could not be loaded. Please retry."}</p>}
      {results && (results.length === 0
        ? <div className="pd-empty">
          <h3>{zh ? "暂无练习结果" : "No practice results yet"}</h3>
          <p>{zh ? "在 PassExam 中开始一次授权采集，完成后刷新此处。" : "Start an authorized capture session in PassExam, then refresh this list."}</p>
        </div>
        : <div className="pd-passexam-list">
          {results.map((result, index) => <details key={result.id} open={index === 0}>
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
