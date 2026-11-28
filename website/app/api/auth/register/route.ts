import {
  createApiSession,
  createSession,
  finishPassExamSignIn,
  jsonError,
  normalizeEmail,
  passExamRateLimited,
  validateCredentials,
} from "@/lib/auth";
import {
  createConfirmedUser,
  getProfile,
  signInWithPassword,
  SupabaseRequestError,
} from "@/lib/supabase";
import { getAdminSettings } from "@/lib/admin-data";
import { startPassExamSession } from "@/lib/passexam-auth";
import { getSiteProduct } from "@/lib/site-product";

export async function POST(request: Request) {
  const settings: Record<string, string> = await getAdminSettings().catch(() => ({}));
  if (settings.registration_enabled === "false") {
    return jsonError("Registration is temporarily closed.", 403, "registration_closed");
  }
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const email = normalizeEmail(body.email);
  const password = typeof body.password === "string" ? body.password : "";
  const validationError = validateCredentials(email, password);
  if (validationError) return jsonError(validationError, 400);

  const locale = body.locale === "en" ? "en" : "zh";
  try {
    if (getSiteProduct() === "passexam") {
      const kind = body.client === "desktop" ? "desktop" : "web";
      const attempt = await startPassExamSession({ email, password, kind, locale, request });
      if (attempt.status === "ok") return await finishPassExamSignIn(attempt.userId, attempt.token, kind);
      if (attempt.status === "rate_limited") return passExamRateLimited();
      if (attempt.status === "duplicate") return jsonError("An account with this email already exists.", 409);
      return jsonError("Could not create the account. Please try again.", 500);
    }
    const authUser = await createConfirmedUser({ email, password, locale });
    const session = await signInWithPassword(email, password);
    const profile = await getProfile(authUser.id);
    if (!profile) throw new Error("Account profile was not created.");
    const user = {
      id: profile.id,
      email: profile.email,
      locale: profile.locale,
      credits: profile.credits,
      creditBalance: profile.creditBalance,
    };
    if (body.client === "desktop") {
      const token = await createApiSession(profile.id);
      return Response.json({ user, token });
    }
    await createSession(session);
    return Response.json({ user });
  } catch (error) {
    if (
      error instanceof SupabaseRequestError &&
      (error.status === 409 ||
        error.status === 422 ||
        /already|registered|exists/i.test(error.message))
    ) {
      return jsonError("An account with this email already exists.", 409);
    }
    return jsonError("Could not create the account. Please try again.", 500);
  }
}
