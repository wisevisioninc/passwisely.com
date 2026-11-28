import { getPublicSiteBaseUrl } from "./public-site";
import { readProductSetting } from "./site-product";
import { adminRpc } from "./supabase";

export type PassExamSessionKind = "web" | "desktop";
type TokenKind = PassExamSessionKind | "reset";
type AttemptFailure = "duplicate" | "email_not_found" | "invalid_password" | "rate_limited";
type DatabaseAttempt = { status: "ok"; userId: string } | { status: AttemptFailure };

const encoder = new TextEncoder();
export const PASS_EXAM_SESSION_SECONDS = 60 * 60 * 24 * 30;

async function sha256(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function newPassExamToken(kind: TokenKind): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const random = btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  return `pe_${kind}_${random}`;
}

function isPassExamToken(token: string, kind: TokenKind): boolean {
  const prefix = `pe_${kind}_`;
  return token.startsWith(prefix) && /^[A-Za-z0-9_-]{43}$/.test(token.slice(prefix.length));
}

// Configure a single header that is set by the trusted ingress and cannot be
// supplied verbatim by callers. Account-level limits always apply.
async function clientKey(request: Request): Promise<string | null> {
  const header = readProductSetting("AUTH_CLIENT_IP_HEADER")?.trim();
  if (!header) return null;
  const ip = request.headers.get(header)?.trim();
  return ip && /^[a-f0-9.:]{3,45}$/i.test(ip) ? sha256(ip.toLowerCase()) : null;
}

export async function startPassExamSession(input: {
  email: string;
  password: string;
  kind: PassExamSessionKind;
  locale?: "zh" | "en";
  request: Request;
}): Promise<(Extract<DatabaseAttempt, { status: "ok" }> & { token: string }) | { status: AttemptFailure }> {
  const { email, password, kind, locale, request } = input;
  const token = newPassExamToken(kind);
  const [passwordHash, tokenHash, key] = await Promise.all([sha256(password), sha256(token), clientKey(request)]);
  const attempt = await adminRpc<DatabaseAttempt>(locale ? "auth_register" : "auth_login", {
    p_email: email,
    p_password_sha256: passwordHash,
    p_token_hash: tokenHash,
    p_kind: kind,
    p_client_key: key,
    ...(locale ? { p_locale: locale } : {}),
  });
  return attempt.status === "ok" ? { ...attempt, token } : attempt;
}

export async function getPassExamSession(token: string, kind: PassExamSessionKind): Promise<string | null> {
  if (!isPassExamToken(token, kind)) return null;
  return adminRpc<string | null>("auth_get_session", { p_token_hash: await sha256(token), p_kind: kind });
}

export async function revokePassExamSession(token: string, kind: PassExamSessionKind): Promise<void> {
  if (isPassExamToken(token, kind)) {
    await adminRpc("auth_revoke_session", { p_token_hash: await sha256(token), p_kind: kind });
  }
}

export async function changePassExamPassword(
  userId: string,
  currentPassword: string,
  newPassword: string,
): Promise<"ok" | "invalid_password" | "rate_limited"> {
  const [currentHash, newHash] = await Promise.all([sha256(currentPassword), sha256(newPassword)]);
  return adminRpc("auth_change_password", {
    p_user_id: userId,
    p_current_password_sha256: currentHash,
    p_new_password_sha256: newHash,
  });
}

export async function requestPassExamPasswordReset(email: string, request: Request): Promise<void> {
  const apiKey = readProductSetting("RESEND_API_KEY")?.trim();
  const from = readProductSetting("PASSWORD_RESET_FROM")?.trim();
  if (!apiKey || !from) throw new Error("PassExam password recovery email is not configured.");
  const link = new URL(`${getPublicSiteBaseUrl()}/?reset=password`);
  const token = newPassExamToken("reset");
  link.hash = new URLSearchParams({ access_token: token, type: "recovery" }).toString();
  const [tokenHash, key] = await Promise.all([sha256(token), clientKey(request)]);
  const shouldSend = await adminRpc<boolean>("auth_begin_reset", {
    p_email: email,
    p_token_hash: tokenHash,
    p_client_key: key,
  });
  if (!shouldSend) return;

  // Return the same public response for known and unknown addresses even if the
  // email provider is temporarily unavailable. Never log the link or recipient.
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
        "idempotency-key": `passexam-reset-${tokenHash}`,
      },
      body: JSON.stringify({
        from,
        to: [email],
        subject: "重置 PassExam 密码 / Reset your PassExam password",
        text: `请在 30 分钟内打开链接重置 PassExam 密码。如非本人操作，请忽略此邮件。\n\n${link.href}\n\nThis PassExam password reset link expires in 30 minutes. If you did not request it, ignore this message.`,
      }),
    });
    if (!response.ok) throw new Error("PassExam reset email could not be sent.");
  } catch {
    console.warn("PassExam reset email could not be sent.");
  }
}

export async function completePassExamPasswordReset(token: string, password: string): Promise<boolean> {
  if (!isPassExamToken(token, "reset")) return false;
  const [tokenHash, passwordHash] = await Promise.all([sha256(token), sha256(password)]);
  return adminRpc("auth_complete_reset", { p_token_hash: tokenHash, p_new_password_sha256: passwordHash });
}
