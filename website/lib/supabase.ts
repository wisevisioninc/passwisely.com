import type { CreditBalanceDetails } from "../../shared/billing";
import { getSiteProduct, readProductSetting } from "./site-product";

export interface SupabaseAuthUser {
  id: string;
  email?: string;
  user_metadata?: Record<string, unknown>;
}

export interface SupabaseSession {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  expires_at?: number;
  token_type: string;
  user: SupabaseAuthUser;
}

export interface ProfileRow {
  id: string;
  email: string;
  locale: "zh" | "en";
  credits: number;
  creditBalance: CreditBalanceDetails;
  created_at: string;
  updated_at: string;
}

export class SupabaseRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

function required(name: string): string {
  const value = readProductSetting(name)?.trim();
  if (!value) throw new Error(`Supabase configuration is missing: ${name}`);
  return value;
}

export function getSupabaseConfig() {
  let url = required("SUPABASE_URL").replace(/\/+$/, "");
  const isPassExam = getSiteProduct() === "passexam";
  if (isPassExam) {
    if (!/^https:\/\/[^/\s@?#\\]+$/i.test(url)) {
      throw new Error("Invalid PassExam Supabase URL.");
    }
    url = new URL(url).origin;
  }
  return {
    url,
    publishableKey:
      readProductSetting("SUPABASE_PUBLISHABLE_KEY")?.trim() ||
      (isPassExam ? readProductSetting("SUPABASE_ANON_KEY")?.trim() || "" : required("SUPABASE_ANON_KEY")),
    secretKey:
      readProductSetting("SUPABASE_SECRET_KEY")?.trim() ||
      required("SUPABASE_SERVICE_ROLE_KEY"),
  };
}

function messageFromPayload(payload: unknown, fallback: string): string {
  if (!payload || typeof payload !== "object") return fallback;
  const data = payload as Record<string, unknown>;
  for (const key of ["msg", "message", "error_description", "error", "hint"]) {
    if (typeof data[key] === "string" && data[key]) return data[key];
  }
  return fallback;
}

async function request<T>(
  path: string,
  init: RequestInit,
  options: { accessToken?: string; admin?: boolean; onHeaders?: (headers: Headers) => void } = {},
): Promise<T> {
  const isPassExam = getSiteProduct() === "passexam";
  if (isPassExam && (!options.admin || !path.startsWith("/rest/v1/"))) {
    throw new Error("PassExam uses its own account store.");
  }
  const config = getSupabaseConfig();
  const apiKey = options.admin ? config.secretKey : config.publishableKey;
  const headers = new Headers(init.headers);
  headers.set("apikey", apiKey);
  if (options.accessToken) {
    headers.set("authorization", `Bearer ${options.accessToken}`);
  } else if (isPassExam && /^sb_(?:publishable|secret)_/.test(apiKey)) {
    headers.delete("authorization");
  } else {
    headers.set("authorization", `Bearer ${apiKey}`);
  }
  headers.set("accept", "application/json");
  if (init.body) headers.set("content-type", "application/json");

  const response = await fetch(`${config.url}${path}`, {
    ...init,
    headers,
    ...(isPassExam ? { redirect: "manual" as const } : {}),
  });
  // Workerd does not implement redirect: "error". Manual mode keeps the
  // project key on the configured origin and lets us reject upstream redirects.
  if (isPassExam && response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => undefined);
    throw new SupabaseRequestError("PassExam Supabase endpoint returned a redirect.", response.status);
  }
  const text = await response.text();
  const payload = text ? (JSON.parse(text) as unknown) : null;
  if (!response.ok) {
    throw new SupabaseRequestError(
      messageFromPayload(payload, `Supabase request failed (${response.status}).`),
      response.status,
      payload,
    );
  }
  options.onHeaders?.(response.headers);
  return payload as T;
}

export function signInWithPassword(
  email: string,
  password: string,
): Promise<SupabaseSession> {
  return request<SupabaseSession>(
    "/auth/v1/token?grant_type=password",
    { method: "POST", body: JSON.stringify({ email, password }) },
  );
}

export function refreshSession(refreshToken: string): Promise<SupabaseSession> {
  return request<SupabaseSession>(
    "/auth/v1/token?grant_type=refresh_token",
    { method: "POST", body: JSON.stringify({ refresh_token: refreshToken }) },
  );
}

export function requestPasswordReset(
  email: string,
  redirectTo: string,
): Promise<unknown> {
  return request(
    `/auth/v1/recover?redirect_to=${encodeURIComponent(redirectTo)}`,
    { method: "POST", body: JSON.stringify({ email }) },
  );
}

export async function createConfirmedUser(input: {
  email: string;
  password: string;
  locale: "zh" | "en";
}): Promise<SupabaseAuthUser> {
  const response = await request<{ user?: SupabaseAuthUser } | SupabaseAuthUser>(
    "/auth/v1/admin/users",
    {
      method: "POST",
      body: JSON.stringify({
        email: input.email,
        password: input.password,
        email_confirm: true,
        user_metadata: { locale: input.locale },
      }),
    },
    { admin: true },
  );
  if ("user" in response && !("id" in response)) {
    if (response.user) return response.user;
    throw new SupabaseRequestError("Supabase did not return the created user.", 502);
  }
  return response as SupabaseAuthUser;
}

export async function findAuthUserByEmail(
  email: string,
): Promise<SupabaseAuthUser | null> {
  const response = await request<{ users: SupabaseAuthUser[] }>(
    `/auth/v1/admin/users?page=1&per_page=100`,
    { method: "GET" },
    { admin: true },
  );
  return (
    response.users.find(
      (user) => (user.email || "").toLowerCase() === email.toLowerCase(),
    ) || null
  );
}

export function updateAuthUserPassword(
  userId: string,
  password: string,
): Promise<SupabaseAuthUser> {
  return request<SupabaseAuthUser>(
    `/auth/v1/admin/users/${encodeURIComponent(userId)}`,
    { method: "PUT", body: JSON.stringify({ password, email_confirm: true }) },
    { admin: true },
  );
}

export function getAuthUser(accessToken: string): Promise<SupabaseAuthUser> {
  return request<SupabaseAuthUser>(
    "/auth/v1/user",
    { method: "GET" },
    { accessToken },
  );
}

export function signOut(accessToken: string): Promise<unknown> {
  return request(
    "/auth/v1/logout",
    { method: "POST" },
    { accessToken },
  );
}

type StoredProfileRow = Omit<ProfileRow, "credits" | "creditBalance">;

// Expiration, ordering and available totals belong to the database ledger.
// Never fall back to profiles.credits: it contains permanent credits only.
export async function getCreditBalance(userId: string): Promise<CreditBalanceDetails | null> {
  const rows = await adminRpc<Array<{
    balance: number; permanent_balance: number; expiring_balance: number;
    next_expiry: string | null;
  }>>("get_credit_balance", { p_user_id: userId });
  if (!Array.isArray(rows) || rows.length > 1) throw new Error("Invalid credit balance response.");
  if (!rows.length) return null;
  const row = rows[0];
  if (!row || ![row.balance, row.permanent_balance, row.expiring_balance].every(
    value => Number.isSafeInteger(value) && value >= 0,
  ) || row.balance !== row.permanent_balance + row.expiring_balance ||
    !(row.next_expiry === null || (typeof row.next_expiry === "string" && Number.isFinite(Date.parse(row.next_expiry))))) {
    throw new Error("Invalid credit balance response.");
  }
  return { balance: row.balance, permanentBalance: row.permanent_balance,
    expiringBalance: row.expiring_balance, nextExpiry: row.next_expiry };
}

async function withCreditBalance(row: StoredProfileRow | undefined): Promise<ProfileRow | null> {
  if (!row) return null;
  const creditBalance = await getCreditBalance(row.id);
  if (!creditBalance) throw new Error("Account credit balance is unavailable.");
  return { ...row, credits: creditBalance.balance, creditBalance };
}

export async function getProfile(userId: string): Promise<ProfileRow | null> {
  const rows = await adminRest<StoredProfileRow[]>(
    `profiles?id=eq.${encodeURIComponent(userId)}&select=id,email,locale,created_at,updated_at&limit=1`,
  );
  return withCreditBalance(rows[0]);
}

export async function findProfileByEmail(email: string): Promise<ProfileRow | null> {
  const rows = await adminRest<StoredProfileRow[]>(
    `profiles?email=eq.${encodeURIComponent(email)}&select=id,email,locale,created_at,updated_at&limit=1`,
  );
  return withCreditBalance(rows[0]);
}

export async function upsertProfile(input: {
  id: string;
  email: string;
  locale: "zh" | "en";
  credits: number;
}): Promise<void> {
  await adminRest(
    "profiles?on_conflict=id",
    {
      method: "POST",
      headers: { prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({
        ...input,
        updated_at: new Date().toISOString(),
      }),
    },
  );
}

const passExamTables = new Set([
  "admin_settings", "credit_transactions", "profiles", "purchases", "usage_events",
]);

const passExamRpcs = new Set([
  "account_usage_statistics", "complete_purchase", "consume_credits", "get_credit_balance",
  "auth_register", "auth_login", "auth_get_session", "auth_revoke_session",
  "auth_change_password", "auth_begin_reset", "auth_complete_reset",
]);

const passExamHistoryRpcs = new Set([
  "passexam_lookup_image", "passexam_claim_question", "passexam_finish_question",
  "passexam_release_question", "passexam_remember_image", "passexam_list_results",
  "passexam_list_results_page",
]);

function getPassExamRestPath(path: string): string {
  const queryStart = path.indexOf("?");
  const endpoint = queryStart === -1 ? path : path.slice(0, queryStart);
  const query = queryStart === -1 ? "" : path.slice(queryStart);
  if (passExamTables.has(endpoint)) return `passexam_${endpoint}${query}`;
  if (endpoint.startsWith("rpc/")) {
    const rpc = endpoint.slice("rpc/".length);
    if (passExamRpcs.has(rpc)) return `rpc/passexam_${rpc}${query}`;
    if (passExamHistoryRpcs.has(rpc)) return `rpc/passexam_account_${rpc.slice("passexam_".length)}${query}`;
  }
  throw new Error("Unsupported PassExam database endpoint.");
}

export async function adminRest<T>(
  path: string,
  init: RequestInit = { method: "GET" },
): Promise<T> {
  if (getSiteProduct() === "passexam") path = getPassExamRestPath(path);
  return request<T>(`/rest/v1/${path}`, init, { admin: true });
}

export async function adminRestCount(
  table: "profiles" | "download_events" | "usage_events" | "resume_agent_runs",
  filters: URLSearchParams,
  signal?: AbortSignal,
): Promise<number> {
  const query = new URLSearchParams(filters);
  query.set("select", "id");
  query.set("limit", "1");
  const path = `${table}?${query}`;
  let count: number | undefined;
  await request(`/rest/v1/${getSiteProduct() === "passexam" ? getPassExamRestPath(path) : path}`, {
    method: "HEAD",
    headers: { prefer: "count=exact" },
    signal,
  }, {
    admin: true,
    onHeaders(headers) {
      const match = /\/(\d+)$/.exec(headers.get("content-range") ?? "");
      if (match) count = Number(match[1]);
    },
  });
  if (count === undefined || !Number.isSafeInteger(count)) {
    throw new Error("Exact Supabase count is unavailable.");
  }
  return count;
}

export function adminRpc<T>(
  functionName: string,
  body: Record<string, unknown>,
): Promise<T> {
  return adminRest<T>(`rpc/${functionName}`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}
