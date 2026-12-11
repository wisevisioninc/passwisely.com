"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import type {
  OperationsAmount,
  OperationsData,
  OperationsMetrics,
  OperationsReport,
  OperationsTotals,
} from "@/lib/operations-types";
import "./operations.css";

type Locale = "zh" | "en";
type Snapshot = OperationsMetrics | OperationsReport;
type LoadState =
  | { status: "loading" | "unavailable" | "denied" }
  | { status: "ready"; data: OperationsData };

const LIVE = "live";
const BEIJING = "Asia/Shanghai";

const COPY = {
  zh: {
    heading: "运营日报",
    select: "选择日报",
    live: "实时概览",
    snapshot: "日报快照",
    cutoff: "北京时间",
    reportDate: "日报日期",
    refresh: "刷新运营数据",
    retry: "重试",
    loading: "正在读取运营数据…",
    unavailable: "暂时无法读取运营数据。",
    denied: "当前会话没有运营查看权限。",
    noLive: "实时指标暂未取得，以下显示最近一期日报快照。",
    noMetrics: "实时指标暂未取得。",
    noReport: "暂无运营日报存档。",
    users: "累计注册用户",
    registrations: "今日新增",
    yesterday: "昨日新增",
    paying: "累计付费用户",
    paying30d: "近 30 日付费",
    revenue: "累计实付",
    orders: "笔完成订单",
    noOrders: "暂无已完成订单",
    downloads: "近 7 日官网下载事件",
    registrationTrend: "最近 7 日新增注册",
    platformDownloads: "各平台下载事件",
    platform: "平台",
    today: "今日",
    week: "近 7 日",
    total: "累计",
    audience: "客户人群与使用",
    headhunter: "猎头合作",
    activities: "运营进展",
    competitors: "竞品动态",
    analysis: "竞品分析",
    actions: "下一步",
    sources: "来源与统计口径",
    noRecords: "暂无可核验记录。",
    missing: "暂无数据",
    macArm: "Apple 芯片 Mac",
    macIntel: "Intel Mac",
  },
  en: {
    heading: "Operations report",
    select: "Choose a report",
    live: "Live overview",
    snapshot: "Report snapshot",
    cutoff: "Beijing time",
    reportDate: "Report date",
    refresh: "Refresh operations data",
    retry: "Try again",
    loading: "Loading operations data…",
    unavailable: "Operations data is temporarily unavailable.",
    denied: "This session does not have permission to view operations.",
    noLive: "Live metrics are unavailable. Showing the latest saved report.",
    noMetrics: "Live metrics are unavailable.",
    noReport: "No operations reports have been archived yet.",
    users: "Registered users",
    registrations: "New users today",
    yesterday: "New users yesterday",
    paying: "All-time paying users",
    paying30d: "Paying users in 30 days",
    revenue: "Total paid revenue",
    orders: "completed orders",
    noOrders: "No completed orders",
    downloads: "Website download events in 7 days",
    registrationTrend: "New registrations in 7 days",
    platformDownloads: "Download events by platform",
    platform: "Platform",
    today: "Today",
    week: "Last 7 days",
    total: "All time",
    audience: "Audience and usage",
    headhunter: "Recruiter partnerships",
    activities: "Operations activity",
    competitors: "Competitor updates",
    analysis: "Competitor analysis",
    actions: "Next step",
    sources: "Sources and definitions",
    noRecords: "No verified records yet.",
    missing: "Unavailable",
    macArm: "Mac with Apple silicon",
    macIntel: "Intel Mac",
  },
} as const;
type Copy = typeof COPY[Locale];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isSnapshot(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && (value.asOf === null ||
    typeof value.asOf === "string" && Number.isFinite(Date.parse(value.asOf))) &&
    isRecord(value.metrics) && Array.isArray(value.registrations) && Array.isArray(value.audience);
}

// The server validates report contents. Check the response shape before rendering
// so an error page or an unexpected endpoint version reaches the retry state.
function isOperationsData(value: unknown): value is OperationsData {
  if (!isRecord(value) || !Array.isArray(value.reports)) return false;
  const { live, reports } = value;
  if (live !== null && (!isSnapshot(live) || live.asOf === null ||
    (live.downloads !== null && !Array.isArray(live.downloads)))) {
    return false;
  }
  return reports.every(report => isSnapshot(report) && typeof report.date === "string" &&
    isRecord(report.headhunter) && Array.isArray(report.headhunter.stages) &&
    Array.isArray(report.activities) && Array.isArray(report.competitors) &&
    Array.isArray(report.analysis) && Array.isArray(report.sources) && Array.isArray(report.notes));
}

function checkedHref(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password) return url.href;
  } catch {
    // A source label remains readable when its URL is malformed.
  }
}

function SourceLink({ href, children }: { href: string; children: ReactNode }) {
  const safeHref = checkedHref(href);
  return safeHref
    ? <a href={safeHref} target="_blank" rel="noopener noreferrer">{children}</a>
    : <span>{children}</span>;
}

function ReportSection({ title, children }: { title: string; children: ReactNode }) {
  const titleId = useId();
  return <section className="operations-card" aria-labelledby={titleId}>
    <h3 id={titleId}>{title}</h3>
    {children}
  </section>;
}

function money(amount: OperationsAmount, locale: string) {
  try {
    const formatter = new Intl.NumberFormat(locale, { style: "currency", currency: amount.currency });
    const precision = formatter.resolvedOptions().maximumFractionDigits ?? 2;
    return formatter.format(amount.amountMinor / 10 ** precision);
  } catch {
    return String(amount.amountMinor) + " " + amount.currency;
  }
}

type FormatCount = (value: number | null | undefined) => string;

function Metrics({ metrics, copy, formatCount, locale }: {
  metrics: OperationsTotals;
  copy: Copy;
  formatCount: FormatCount;
  locale: string;
}) {
  const cards = [
    { label: copy.users, value: metrics.totalUsers },
    { label: copy.registrations, value: metrics.newUsersToday, secondary: [copy.yesterday, metrics.newUsersYesterday] as const },
    { label: copy.paying, value: metrics.payingUsers, secondary: [copy.paying30d, metrics.payingUsers30d] as const },
    { label: copy.downloads, value: metrics.downloads7d },
  ];
  return <dl className="operations-metrics">
    {cards.map(card => <div className="operations-card" key={card.label}>
      <dt>{card.label}</dt>
      <dd>{formatCount(card.value)}</dd>
      {card.secondary && <dd className="operations-detail">{card.secondary[0]} · {formatCount(card.secondary[1])}</dd>}
    </div>)}
    <div className="operations-card operations-revenue">
      <dt>{copy.revenue}</dt>
      {metrics.amounts === null
        ? <dd>{copy.missing}</dd>
        : metrics.amounts.length
          ? metrics.amounts.map(amount => <dd key={amount.currency}>
            {money(amount, locale)}
            <small>{formatCount(amount.orders)} {copy.orders}</small>
          </dd>)
          : <dd className="operations-detail">{copy.noOrders}</dd>}
    </div>
  </dl>;
}

function Registrations({ snapshot, copy, formatCount }: {
  snapshot: Snapshot;
  copy: Copy;
  formatCount: FormatCount;
}) {
  const days = [...snapshot.registrations].sort((a, b) => a.date.localeCompare(b.date)).slice(-7);
  const max = Math.max(1, ...days.map(day => day.newUsers ?? 0));

  return <ReportSection title={copy.registrationTrend}>
    {days.length > 0 && days.some(day => day.newUsers !== null)
      ? <ol className="operations-chart">
        {days.map(day => <li key={day.date}>
          <strong>{formatCount(day.newUsers)}</strong>
          <div className="operations-track" aria-hidden="true">
            {day.newUsers !== null && <span style={{ height: Math.max(3, day.newUsers / max * 100) + "%" }} />}
          </div>
          <time dateTime={day.date}>{day.date.slice(5).replace("-", "/")}</time>
        </li>)}
      </ol>
      : <p className="operations-muted">{copy.noRecords}</p>}
  </ReportSection>;
}

function Downloads({ downloads, copy, formatCount }: {
  downloads: OperationsMetrics["downloads"];
  copy: Copy;
  formatCount: FormatCount;
}) {
  const platforms: Record<string, string> = {
    "windows-x64": "Windows x64",
    "mac-arm64": copy.macArm,
    "mac-x64": copy.macIntel,
  };
  return <ReportSection title={copy.platformDownloads}>
    {downloads?.length ? <div className="operations-table-scroll">
      <table className="operations-table">
        <caption className="operations-sr-only">{copy.platformDownloads}</caption>
        <thead><tr><th scope="col">{copy.platform}</th><th scope="col">{copy.today}</th>
          <th scope="col">{copy.week}</th><th scope="col">{copy.total}</th></tr></thead>
        <tbody>{downloads.map(row => <tr key={row.label}>
          <th scope="row">{platforms[row.label] ?? row.label}</th>
          <td>{formatCount(row.today)}</td><td>{formatCount(row.sevenDays)}</td><td>{formatCount(row.total)}</td>
        </tr>)}</tbody>
      </table>
    </div> : <p className="operations-muted">{downloads === null ? copy.missing : copy.noRecords}</p>}
  </ReportSection>;
}

function Audience({ rows, copy }: { rows: Snapshot["audience"]; copy: Copy }) {
  return <ReportSection title={copy.audience}>
    {rows.length ? <dl className="operations-entries">
      {rows.map(({ title, text }, index) => <div key={title + index}><dt>{title}</dt><dd>{text}</dd></div>)}
    </dl> : <p className="operations-muted">{copy.noRecords}</p>}
  </ReportSection>;
}

function ReportDetails({ report, copy, formatCount }: {
  report: OperationsReport;
  copy: Copy;
  formatCount: FormatCount;
}) {
  return <>
    <p className="operations-report-date">{copy.reportDate} · <time dateTime={report.date}>{report.date}</time></p>
    <ReportSection title={copy.activities}>
      {report.activities.length ? <ul className="operations-entries">
        {report.activities.map((activity, index) => <li key={activity.title + index}>
          <div className="operations-entry-heading">
            <h4>{activity.title}</h4>
            {activity.time && <time>{activity.time}</time>}
            {activity.status && <span>{activity.status}</span>}
          </div>
          <p>{activity.description}</p>
        </li>)}
      </ul> : <p className="operations-muted">{copy.noRecords}</p>}
    </ReportSection>
    <ReportSection title={copy.headhunter}>
      <p><strong>{report.headhunter.status}</strong></p>
      <p className="operations-muted">{report.headhunter.text}</p>
      {report.headhunter.stages.length > 0 && <dl className="operations-stages">
        {report.headhunter.stages.map(stage => <div key={stage.label}>
          <dt>{stage.label}</dt><dd>{formatCount(stage.value)}</dd>
        </div>)}
      </dl>}
    </ReportSection>
    <ReportSection title={copy.competitors}>
      {report.competitors.length ? <ul className="operations-entries">
        {report.competitors.map((competitor, index) => <li key={competitor.name + index}>
          <div className="operations-entry-heading">
            <h4><SourceLink href={competitor.url}>{competitor.name}</SourceLink></h4>
            {competitor.date && <time dateTime={competitor.date}>{competitor.date}</time>}
            {competitor.status && <span>{competitor.status}</span>}
          </div>
          <p>{competitor.description}</p>
        </li>)}
      </ul> : <p className="operations-muted">{copy.noRecords}</p>}
    </ReportSection>
    <ReportSection title={copy.analysis}>
      {report.analysis.length ? <ul className="operations-entries">
        {report.analysis.map((item, index) => <li key={item.topic + index}>
          <h4>{item.topic}</h4>
          <p>{item.observation}</p>
          {item.action && <p><strong>{copy.actions} · </strong>{item.action}</p>}
        </li>)}
      </ul> : <p className="operations-muted">{copy.noRecords}</p>}
    </ReportSection>
    <ReportSection title={copy.sources}>
      {report.sources.length > 0 && <ul className="operations-sources">
        {report.sources.map((source, index) =>
          <li key={source.label + index}><SourceLink href={source.url}>{source.label}</SourceLink></li>)}
      </ul>}
      {report.notes.length > 0 && <ul className="operations-notes">
        {report.notes.map((note, index) => <li key={index}>{note}</li>)}
      </ul>}
      {!report.sources.length && !report.notes.length && <p className="operations-muted">{copy.noRecords}</p>}
    </ReportSection>
  </>;
}

export function OperationsPanel({ locale = "zh", basePath = "", showHeading = true }: {
  locale?: Locale;
  basePath?: string;
  showHeading?: boolean;
}) {
  const headingId = useId();
  const copy = COPY[locale];
  const localeName = locale === "zh" ? "zh-CN" : "en-US";
  const number = new Intl.NumberFormat(localeName);
  const dateTime = new Intl.DateTimeFormat(localeName, {
    timeZone: BEIJING, dateStyle: "medium", timeStyle: "short", hour12: false,
  });
  const formatCount: FormatCount = value =>
    typeof value === "number" && Number.isFinite(value) ? number.format(value) : copy.missing;

  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [selection, setSelection] = useState(LIVE);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(basePath + "/api/admin/operations", {
          cache: "no-store", credentials: "same-origin", signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (response.status === 401 || response.status === 403) {
          setState({ status: "denied" });
          return;
        }
        if (!response.ok) throw new Error("Operations data request failed");
        const value: unknown = await response.json();
        if (controller.signal.aborted) return;
        if (!isOperationsData(value)) throw new Error("Invalid operations data");
        setState({ status: "ready", data: value });
      } catch {
        if (!controller.signal.aborted) setState({ status: "unavailable" });
      }
    })();
    return () => controller.abort();
  }, [basePath, revision]);

  function refresh() {
    setState({ status: "loading" });
    setRevision(current => current + 1);
  }

  const reports = state.status === "ready"
    ? [...state.data.reports].sort((a, b) => b.date.localeCompare(a.date))
    : [];
  const selected = reports.find(report => report.date === selection);
  const report = selected ?? reports[0];
  const live = state.status === "ready" && !selected ? state.data.live : null;
  const snapshot = live ?? report;

  return <section className="operations-panel" aria-labelledby={showHeading ? headingId : undefined}
    aria-label={showHeading ? undefined : copy.heading} aria-busy={state.status === "loading"}>
    <header className="operations-header">
      {showHeading && <h1 id={headingId}>{copy.heading}</h1>}
      <div className="operations-controls">
        {reports.length > 0 && <label>
          <span>{copy.select}</span>
          <select value={selected?.date ?? LIVE} onChange={event => setSelection(event.target.value)}>
            <option value={LIVE}>{copy.live}</option>
            {reports.map(item => <option value={item.date} key={item.date}>{item.date}</option>)}
          </select>
        </label>}
        <button type="button" onClick={refresh} disabled={state.status === "loading"}>
          {state.status === "unavailable" || state.status === "denied" ? copy.retry : copy.refresh}
        </button>
      </div>
    </header>

    {state.status === "loading" && <p className="operations-message" role="status">{copy.loading}</p>}
    {state.status === "unavailable" && <p className="operations-message" role="alert">{copy.unavailable}</p>}
    {state.status === "denied" && <p className="operations-message" role="alert">{copy.denied}</p>}
    {state.status === "ready" && <>
      {!live && !selected && <p className="operations-message" role="status">{report ? copy.noLive : copy.noMetrics}</p>}
      {snapshot && <>
        <div className="operations-snapshot">
          <strong>{live ? copy.live : copy.snapshot}</strong>
          {snapshot.asOf
            ? <time dateTime={snapshot.asOf}>{dateTime.format(new Date(snapshot.asOf))} · {copy.cutoff}</time>
            : <span className="operations-muted">{copy.cutoff} · {copy.missing}</span>}
        </div>
        <Metrics metrics={snapshot.metrics} copy={copy} locale={localeName} formatCount={formatCount} />
        <div className="operations-charts">
          <Registrations snapshot={snapshot} copy={copy} formatCount={formatCount} />
          {live && <Downloads downloads={live.downloads} copy={copy} formatCount={formatCount} />}
        </div>
        <Audience rows={snapshot.audience} copy={copy} />
      </>}
      {report ? <ReportDetails report={report} copy={copy} formatCount={formatCount} />
        : <p className="operations-message">{copy.noReport}</p>}
    </>}
  </section>;
}
