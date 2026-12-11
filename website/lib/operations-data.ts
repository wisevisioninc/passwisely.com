import type {
  OperationsAmount,
  OperationsAudience,
  OperationsData,
  OperationsDownload,
  OperationsMetrics,
  OperationsReport,
  OperationsTotals,
} from "@/lib/operations-types";
import { adminRest, adminRestCount } from "@/lib/supabase";

export const OPERATIONS_REPORT_KEY_PREFIX = "passwisely.ops.report.";
const REPORT_LIMIT = 31;
const QUERY_TIMEOUT_MS = 15_000;
const PAYMENT_PAGE_SIZE = 500;
const DOWNLOAD_PLATFORMS = ["windows-x64", "mac-arm64", "mac-x64"] as const;
const DOWNLOAD_LABELS: Record<typeof DOWNLOAD_PLATFORMS[number], string> = {
  "windows-x64": "Windows x64",
  "mac-arm64": "Apple 芯片 Mac",
  "mac-x64": "Intel Mac",
};
const shanghaiDate = new Intl.DateTimeFormat("en", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const formatCount = new Intl.NumberFormat("zh-CN");

function invalid(): never {
  throw new Error("Invalid operations report data.");
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  if (typeof value !== "string") return invalid();
  return value;
}

function textFields<Key extends string>(value: unknown, keys: readonly Key[]): Record<Key, string> {
  const row = object(value);
  return Object.fromEntries(keys.map(key => [key, text(row[key])])) as Record<Key, string>;
}

function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return invalid();
  return value;
}

function optional<T>(value: unknown, parse: (input: unknown) => T): T | null {
  return value === null ? null : parse(value);
}

function array<T>(value: unknown, parse: (input: unknown) => T): T[] {
  if (!Array.isArray(value)) return invalid();
  return value.map(parse);
}

function reportDate(value: unknown): string {
  const date = text(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return invalid();
  const normalized = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(normalized.getTime()) || normalized.toISOString().slice(0, 10) !== date) return invalid();
  return date;
}

function reportTimestamp(value: unknown): string {
  const stamp = text(value);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(stamp) ||
      !Number.isFinite(Date.parse(stamp))) return invalid();
  reportDate(stamp.slice(0, 10));
  return stamp;
}

function url(value: unknown): string {
  const parsed = new URL(text(value));
  if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || parsed.username || parsed.password) return invalid();
  return parsed.href;
}

function currencyCode(value: unknown): string {
  const currency = text(value).trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) return invalid();
  return currency;
}

function reportTotals(value: unknown): OperationsTotals {
  const row = object(value);
  return {
    totalUsers: optional(row.totalUsers, count),
    newUsersToday: optional(row.newUsersToday, count),
    newUsersYesterday: optional(row.newUsersYesterday, count),
    payingUsers: optional(row.payingUsers, count),
    payingUsers30d: optional(row.payingUsers30d, count),
    amounts: optional(row.amounts, values => array(values, value => {
      const amount = object(value);
      return { currency: currencyCode(amount.currency), amountMinor: count(amount.amountMinor), orders: count(amount.orders) };
    })),
    downloads7d: optional(row.downloads7d, count),
  };
}

export function parseOperationsReport(value: unknown): OperationsReport | null {
  try {
    const row = object(value);
    const headhunter = object(row.headhunter);
    return {
      date: reportDate(row.date),
      asOf: optional(row.asOf, reportTimestamp),
      metrics: reportTotals(row.metrics),
      registrations: array(row.registrations, value => {
        const day = object(value);
        return { date: reportDate(day.date), newUsers: optional(day.newUsers, count) };
      }),
      audience: array(row.audience, value => textFields(value, ["title", "text"])),
      headhunter: {
        ...textFields(headhunter, ["status", "text"]),
        stages: array(headhunter.stages, value => {
          const stage = object(value);
          return { label: text(stage.label), value: optional(stage.value, count) };
        }),
      },
      activities: array(row.activities, value => {
        const item = object(value);
        return { ...textFields(item, ["title", "description", "status"]), time: optional(item.time, text) };
      }),
      competitors: array(row.competitors, value => {
        const item = object(value);
        return { ...textFields(item, ["name", "status", "description"]), date: optional(item.date, reportDate), url: url(item.url) };
      }),
      analysis: array(row.analysis, value => textFields(value, ["topic", "observation", "action"])),
      sources: array(row.sources, value => {
        const source = object(value);
        return { label: text(source.label), url: url(source.url) };
      }),
      notes: array(row.notes, text),
    };
  } catch {
    return null;
  }
}

function shanghaiMidnight(value: Date): Date {
  const { year, month, day } = Object.fromEntries(shanghaiDate.formatToParts(value).map(part => [part.type, part.value]));
  return new Date(`${year}-${month}-${day}T00:00:00+08:00`);
}

function shiftDays(value: Date, days: number): Date {
  const shifted = new Date(value);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted;
}

function shanghaiDateKey(value: Date): string {
  return new Date(value.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function eventFilters(asOf: string, start?: Date, end?: Date): URLSearchParams {
  const query = new URLSearchParams({ created_at: end ? `lt.${end.toISOString()}` : `lte.${asOf}` });
  if (start) query.append("created_at", `gte.${start.toISOString()}`);
  return query;
}

async function available<T>(request: Promise<T>): Promise<T | null> {
  return request.catch(() => null);
}

async function getDownloads(asOf: string, today: Date, signal: AbortSignal): Promise<OperationsDownload[]> {
  const weekStart = shiftDays(today, -6);
  function downloadCount(platform: string, start?: Date) {
    const query = eventFilters(asOf, start);
    query.set("platform", `eq.${platform}`);
    return adminRestCount("download_events", query, signal);
  }
  return Promise.all(DOWNLOAD_PLATFORMS.map(async label => {
    const [total, todayCount, sevenDays] = await Promise.all([
      downloadCount(label), downloadCount(label, today), downloadCount(label, weekStart),
    ]);
    return { label, total, today: todayCount, sevenDays };
  }));
}

interface CompletedPurchase {
  id: string;
  user_id: string;
  currency: string;
  amount_minor: number;
  completed_at: string;
}

async function getPayments(asOf: string, start: Date, signal: AbortSignal) {
  const buyers = new Set<string>();
  const recentBuyers = new Set<string>();
  const amounts = new Map<string, OperationsAmount>();
  const query = new URLSearchParams({
    select: "id,user_id,currency,amount_minor,completed_at",
    status: "eq.completed",
    amount_minor: "gt.0",
    completed_at: `lte.${asOf}`,
    order: "id.asc",
    limit: String(PAYMENT_PAGE_SIZE),
  });
  while (true) {
    const rows = await adminRest<CompletedPurchase[]>(`purchases?${query}`, { method: "GET", signal });
    if (!Array.isArray(rows)) throw new Error("Completed purchases are unavailable.");
    const last = rows.at(-1);
    if (!last) break;
    if (!last.id || query.get("id") === `gt.${last.id}`) throw new Error("Completed purchase pagination did not advance.");
    for (const row of rows) {
      const currency = currencyCode(row.currency);
      const completed = Date.parse(row.completed_at);
      if (!row.user_id || !Number.isFinite(completed)) throw new Error("Invalid completed purchase.");
      const amount = amounts.get(currency) ?? { currency, amountMinor: 0, orders: 0 };
      amount.amountMinor = count(amount.amountMinor + count(row.amount_minor));
      amount.orders += 1;
      amounts.set(currency, amount);
      buyers.add(row.user_id);
      if (completed >= start.getTime()) recentBuyers.add(row.user_id);
    }
    query.set("id", `gt.${last.id}`);
  }
  return { payingUsers: buyers.size, payingUsers30d: recentBuyers.size,
    amounts: [...amounts.values()].sort((left, right) => left.currency.localeCompare(right.currency)) };
}

function liveAudience(
  zh: number | null,
  en: number | null,
  aiChats: number | null,
  resumeRuns: number | null,
  downloads: OperationsDownload[] | null,
): OperationsAudience[] {
  const render = (value: number | null) => value === null ? "暂无数据" : formatCount.format(value);
  return [
    { title: "账号界面语言", text: `中文 ${render(zh)}，英文 ${render(en)}。界面语言包含默认设置。` },
    { title: "产品使用", text: `按北京时间近 30 日记录的 AI 对话 ${render(aiChats)}，简历任务 ${render(resumeRuns)}。` },
    { title: "下载平台", text: downloads ? `北京时间近 7 日下载跳转事件。${downloads.map(item => `${DOWNLOAD_LABELS[item.label as typeof DOWNLOAD_PLATFORMS[number]]} ${render(item.sevenDays)} 次`).join("，")}。` : "暂无可核验的下载数据。" },
  ];
}

async function getLiveMetrics(asOf: string, signal: AbortSignal): Promise<OperationsMetrics | null> {
  const today = shanghaiMidnight(new Date(asOf));
  const monthStart = shiftDays(today, -29);
  const profileLocale = (language: "zh" | "en") => {
    const query = eventFilters(asOf);
    query.set("locale", `eq.${language}`);
    return available(adminRestCount("profiles", query, signal));
  };
  const registrations = Promise.all(Array.from({ length: 7 }, async (_, index) => {
    const start = shiftDays(today, index - 6);
    const end = index === 6 ? undefined : shiftDays(start, 1);
    return {
      date: shanghaiDateKey(start),
      newUsers: await available(adminRestCount("profiles", eventFilters(asOf, start, end), signal)),
    };
  }));
  const chatQuery = eventFilters(asOf, monthStart);
  chatQuery.set("action", "eq.ai_chat");
  const [totalUsers, daily, payments, downloads, zh, en, aiChats, resumeRuns] = await Promise.all([
    available(adminRestCount("profiles", eventFilters(asOf), signal)),
    registrations,
    available(getPayments(asOf, monthStart, signal)),
    available(getDownloads(asOf, today, signal)),
    profileLocale("zh"),
    profileLocale("en"),
    available(adminRestCount("usage_events", chatQuery, signal)),
    available(adminRestCount("resume_agent_runs", eventFilters(asOf, monthStart), signal)),
  ]);
  if ([totalUsers, payments, downloads, zh, en, aiChats, resumeRuns].every(value => value === null) &&
      daily.every(day => day.newUsers === null)) return null;

  return {
    asOf,
    metrics: {
      totalUsers,
      newUsersToday: daily.at(-1)?.newUsers ?? null,
      newUsersYesterday: daily.at(-2)?.newUsers ?? null,
      payingUsers: payments?.payingUsers ?? null,
      payingUsers30d: payments?.payingUsers30d ?? null,
      amounts: payments?.amounts ?? null,
      downloads7d: downloads?.reduce((sum, item) => sum + item.sevenDays, 0) ?? null,
    },
    registrations: daily,
    downloads,
    audience: liveAudience(zh, en, aiChats, resumeRuns, downloads),
  };
}

async function getReports(signal: AbortSignal): Promise<OperationsReport[]> {
  const query = new URLSearchParams({
    select: "key,value",
    key: `like.${OPERATIONS_REPORT_KEY_PREFIX}*`,
    order: "key.desc",
    limit: String(REPORT_LIMIT),
  });
  const rows = await adminRest<{ key: string; value: string }[]>(`admin_settings?${query}`, { method: "GET", signal });
  if (!Array.isArray(rows)) throw new Error("Operations reports are unavailable.");
  return rows.flatMap(row => {
    try {
      const report = parseOperationsReport(JSON.parse(row.value));
      return report && row.key === `${OPERATIONS_REPORT_KEY_PREFIX}${report.date}` ? [report] : [];
    } catch {
      return [];
    }
  });
}

export async function getOperationsData(): Promise<OperationsData> {
  const asOf = new Date().toISOString();
  const signal = AbortSignal.timeout(QUERY_TIMEOUT_MS);
  const [live, reports] = await Promise.all([getLiveMetrics(asOf, signal), available(getReports(signal))]);
  return { live, reports: reports ?? [] };
}
