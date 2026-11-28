import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createProductionTsLoader } from "../../desktop-api/tests/helpers/production-typescript.mjs";

const source = (relative) => fileURLToPath(new URL(`../${relative}`, import.meta.url));
const wise = {
  SUPABASE_URL: "https://wise-db.test",
  SUPABASE_PUBLISHABLE_KEY: "fixture-wise-public",
  SUPABASE_SECRET_KEY: "fixture-wise-private",
  PUBLIC_SITE_URL: "https://wise.test",
  ALIPAY_APP_ID: "fixture-wise-merchant",
  ALIPAY_SELLER_ID: "fixture-wise-seller",
  ALIPAY_PRIVATE_KEY: "fixture-wise-merchant-key",
  ALIPAY_PUBLIC_KEY: "fixture-wise-verifying-key",
  ADMIN_SESSION_SECRET: "fixture-wise-admin",
  KIMI_API_KEY: "fixture-wise-model",
};
const exam = {
  SITE_PRODUCT: "passexam",
  PASSEXAM_SUPABASE_URL: wise.SUPABASE_URL,
  PASSEXAM_SUPABASE_PUBLISHABLE_KEY: "fixture-exam-public",
  PASSEXAM_SUPABASE_SECRET_KEY: "fixture-exam-private",
  PASSEXAM_PUBLIC_SITE_URL: "https://exam.test",
  PASSEXAM_ALIPAY_APP_ID: "fixture-exam-merchant",
  PASSEXAM_ALIPAY_SELLER_ID: "fixture-exam-seller",
  PASSEXAM_ALIPAY_PRIVATE_KEY: "fixture-exam-merchant-key",
  PASSEXAM_ALIPAY_PUBLIC_KEY: "fixture-exam-verifying-key",
  PASSEXAM_ADMIN_SESSION_SECRET: "fixture-exam-admin",
  PASSEXAM_KIMI_API_KEY: "fixture-exam-model",
};

function application(environment, mocks = {}) {
  return createProductionTsLoader({ mocks: {
    "cloudflare:workers": { env: environment },
    ...mocks,
  } });
}

test("deployment selects the product only from configuration, with neither fallback across products nor invalid mode", () => {
  const load = application({});
  const { getSiteProduct, readProductSetting } = load(source("lib/site-product.ts"));
  assert.equal(getSiteProduct(wise), "passwisely");
  assert.equal(getSiteProduct({ ...wise, ...exam }), "passexam");
  assert.equal(readProductSetting("SUPABASE_URL", { ...wise, ...exam }), exam.PASSEXAM_SUPABASE_URL);
  assert.equal(readProductSetting("SUPABASE_URL", { ...wise, SITE_PRODUCT: "passexam" }), undefined);
  assert.equal(readProductSetting("SUPABASE_URL", { ...exam, SITE_PRODUCT: "passwisely" }), undefined);
  assert.throws(() => getSiteProduct({ SITE_PRODUCT: "pasexam" }), /Invalid SITE_PRODUCT/);
});

test("database, origin and checkout use only their product configuration", () => {
  const modules = (environment) => {
    const load = application(environment);
    return {
      ...load(source("lib/supabase.ts")),
      ...load(source("lib/public-site.ts")),
      ...load(source("lib/payments/config.ts")),
    };
  };
  const wiseOwner = modules({ ...wise, ...exam, SITE_PRODUCT: "passwisely" });
  const examOwner = modules({ ...wise, ...exam });
  assert.deepEqual(wiseOwner.getSupabaseConfig(), {
    url: wise.SUPABASE_URL, publishableKey: wise.SUPABASE_PUBLISHABLE_KEY, secretKey: wise.SUPABASE_SECRET_KEY,
  });
  assert.deepEqual(examOwner.getSupabaseConfig(), {
    url: exam.PASSEXAM_SUPABASE_URL, publishableKey: exam.PASSEXAM_SUPABASE_PUBLISHABLE_KEY, secretKey: exam.PASSEXAM_SUPABASE_SECRET_KEY,
  });
  assert.equal(wiseOwner.getPublicSiteOrigin(), wise.PUBLIC_SITE_URL);
  assert.equal(examOwner.getPublicSiteOrigin(), exam.PASSEXAM_PUBLIC_SITE_URL);
  assert.equal(wiseOwner.getAlipayConfig().appId, wise.ALIPAY_APP_ID);
  assert.equal(examOwner.getAlipayConfig().appId, exam.PASSEXAM_ALIPAY_APP_ID);

  const missing = modules({ ...wise, SITE_PRODUCT: "passexam" });
  assert.throws(missing.getSupabaseConfig, /missing: SUPABASE_URL/);
  assert.throws(missing.getPublicSiteOrigin, /Invalid PUBLIC_SITE_URL/);
  assert.throws(missing.getAlipayConfig, /missing: ALIPAY_APP_ID/);
  const same = modules({ ...wise, ...exam, PASSEXAM_SUPABASE_URL: wise.SUPABASE_URL + "/", PASSEXAM_PUBLIC_SITE_URL: wise.PUBLIC_SITE_URL + "/" });
  assert.equal(same.getSupabaseConfig().url, wise.SUPABASE_URL);
  assert.throws(same.getPublicSiteOrigin, /independent PUBLIC_SITE_URL/);
  assert.throws(modules({ ...exam, PASSEXAM_PUBLIC_SITE_URL: "https://passwisely.cn" }).getPublicSiteOrigin, /requires the \/passexam path/);
});

test("PassExam accesses only its own tables and RPCs on a shared HTTPS project", async t => {
  const { signInWithPassword, getAuthUser, createConfirmedUser, adminRest, adminRpc, getProfile } =
    application({ ...wise, ...exam })(source("lib/supabase.ts"));
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(new URL(url).origin, exam.PASSEXAM_SUPABASE_URL);
    assert.equal(init.redirect, "manual");
    calls.push([new URL(url).pathname, init.headers.get("apikey")]);
    return Response.json([]);
  });
  await assert.rejects(signInWithPassword("same@example.test", "fixture-password"), /own account store/);
  await assert.rejects(getAuthUser("wise.user.jwt"), /own account store/);
  await assert.rejects(createConfirmedUser({ email: "same@example.test", password: "fixture-password", locale: "en" }), /own account store/);
  await assert.rejects(adminRest("%2e%2e/profiles"), /Unsupported PassExam database endpoint/);
  await assert.rejects(adminRest("download_events"), /Unsupported PassExam database endpoint/);
  await assert.rejects(adminRpc("admin_performance_statistics", {}), /Unsupported PassExam database endpoint/);
  await getProfile("exam-user");
  await adminRest("purchases?merchant_order_no=eq.PE123");
  await adminRpc("consume_credits", { p_cost: 1 });
  await adminRpc("auth_login", {});
  await adminRpc("passexam_list_results_page", { p_user_id: "exam-user" });
  assert.deepEqual(calls, [
    ["/rest/v1/passexam_profiles", exam.PASSEXAM_SUPABASE_SECRET_KEY],
    ["/rest/v1/passexam_purchases", exam.PASSEXAM_SUPABASE_SECRET_KEY],
    ["/rest/v1/rpc/passexam_consume_credits", exam.PASSEXAM_SUPABASE_SECRET_KEY],
    ["/rest/v1/rpc/passexam_auth_login", exam.PASSEXAM_SUPABASE_SECRET_KEY],
    ["/rest/v1/rpc/passexam_account_list_results_page", exam.PASSEXAM_SUPABASE_SECRET_KEY],
  ]);
});

test("PassExam rejects a Supabase redirect without forwarding project credentials", async t => {
  const { adminRest } = application(exam)(source("lib/supabase.ts"));
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push(new URL(url).origin);
    assert.equal(init.redirect, "manual");
    return new Response("<h1>Moved</h1>", { status: 307, headers: { location: "https://redirect.example.test" } });
  });
  await assert.rejects(adminRest("profiles"), { status: 307, message: "PassExam Supabase endpoint returned a redirect." });
  assert.deepEqual(calls, [exam.PASSEXAM_SUPABASE_URL]);
});

test("PassExam sends a current Supabase secret via apikey and requires no publishable key", async t => {
  const secret = "sb_secret_fixture_exam";
  const { adminRest } = application({
    ...exam, PASSEXAM_SUPABASE_PUBLISHABLE_KEY: undefined, PASSEXAM_SUPABASE_SECRET_KEY: secret,
  })(source("lib/supabase.ts"));
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, { headers }) => {
    calls.push([new URL(url).pathname, headers.get("apikey"), headers.get("authorization")]);
    return Response.json({});
  });

  await adminRest("profiles");
  assert.deepEqual(calls, [
    ["/rest/v1/passexam_profiles", secret, null],
  ]);
});

test("Supabase bearer headers remain compatible with PassExam legacy keys and PassWisely", async t => {
  const passExamLegacy = application({
    SITE_PRODUCT: "passexam",
    PASSEXAM_SUPABASE_URL: exam.PASSEXAM_SUPABASE_URL,
    PASSEXAM_SUPABASE_ANON_KEY: "exam.legacy.anon",
    PASSEXAM_SUPABASE_SERVICE_ROLE_KEY: "exam.legacy.service",
  })(source("lib/supabase.ts"));
  const passWisely = application({
    ...wise, SUPABASE_PUBLISHABLE_KEY: "sb_publishable_fixture_wise", SUPABASE_SECRET_KEY: "sb_secret_fixture_wise",
  })(source("lib/supabase.ts"));
  const calls = [];
  t.mock.method(globalThis, "fetch", async (_url, { headers }) => {
    calls.push([headers.get("apikey"), headers.get("authorization")]);
    return Response.json({});
  });

  await passExamLegacy.adminRest("profiles");
  await passWisely.signInWithPassword("same@example.test", "fixture-password");
  await passWisely.adminRest("profiles");
  assert.deepEqual(calls, [
    ["exam.legacy.service", "Bearer exam.legacy.service"],
    ["sb_publishable_fixture_wise", "Bearer sb_publishable_fixture_wise"],
    ["sb_secret_fixture_wise", "Bearer sb_secret_fixture_wise"],
  ]);
});

test("PassExam cookies cannot become PassWisely sessions or be cleared by PassWisely sign-out", async () => {
  const jar = new Map();
  const reads = [];
  const cookies = { set: (name, value, options) => jar.set(name, { value, options }), get: (name) => jar.get(name) };
  const mocks = {
    "next/headers": { cookies: async () => cookies },
    "@/lib/supabase": {
      async getAuthUser(token) { reads.push(token); return { id: token }; },
      async getProfile(id) { return { id, email: "same@example.test" }; },
      async signOut(token) { reads.push(`signed-out:${token}`); },
    },
    "./passexam-auth": {
      PASS_EXAM_SESSION_SECONDS: 30 * 24 * 60 * 60,
      async getPassExamSession(token, kind) {
        assert.equal(kind, "web");
        return token === "exam-session" ? "exam-user" : null;
      },
    },
  };
  const wiseAuth = application(wise, mocks)(source("lib/auth.ts"));
  const examAuth = application(exam, mocks)(source("lib/auth.ts"));
  const request = new Request("https://independent.test/api/account");
  await wiseAuth.createSession({ access_token: "wise-user", refresh_token: "wise-refresh", expires_in: 3600 });
  assert.equal(await examAuth.getApiUserId(request), null);
  assert.deepEqual(reads, []);
  await examAuth.createPassExamWebSession("exam-session");
  assert.equal(await examAuth.getApiUserId(request), "exam-user");
  assert.equal(await wiseAuth.getApiUserId(request), "wise-user");
  assert.equal(jar.get("pe_access").options.httpOnly, true);
  await wiseAuth.clearSession();
  assert.equal(jar.get("pw_access").value, "");
  assert.equal(jar.get("pe_access").value, "exam-session");
  assert.equal(await examAuth.getApiUserId(request), "exam-user");
});

test("PassExam model and admin configuration do not use PassWisely secrets", async () => {
  const modules = (environment) => {
    const dependencies = application(environment);
    const mocks = {
      "next/headers": {},
      "@/lib/admin-secrets": { decryptAdminSecret() { assert.fail("No model secret rows expected"); } },
      "@/lib/supabase": { adminRest: async () => [] },
      "@/lib/ai-catalog": dependencies(source("lib/ai-catalog.ts")),
      "@/lib/openai-gateway": dependencies(source("lib/openai-gateway.ts")),
    };
    const load = application(environment, mocks);
    return {
      admin: load(source("lib/admin-auth.ts")),
      ai: load(source("lib/ai-config.ts")),
    };
  };
  const examOwner = modules({ ...wise, ...exam });
  assert.equal(examOwner.admin.adminCredentials().secret, exam.PASSEXAM_ADMIN_SESSION_SECRET);
  assert.equal((await examOwner.ai.getDefaultAiConfig()).apiKey, exam.PASSEXAM_KIMI_API_KEY);
  const missing = modules({ ...wise, SITE_PRODUCT: "passexam" });
  assert.equal(missing.admin.adminCredentials().secret, "");
  assert.equal((await missing.ai.getDefaultAiConfig()).apiKey, "");
});

test("PassExam invalid credentials never query or migrate a PassWisely legacy account", async () => {
  let loginAttempts = 0;
  const { POST } = application(exam, {
    "@/lib/auth": {
      normalizeEmail: (email) => email,
      isValidEmail: () => true,
      validatePassword: () => null,
      jsonError: (error, status, code) => Response.json({ error, code }, { status }),
    },
    "@/lib/passexam-auth": {
      async startPassExamSession({ email }) {
        assert.equal(email, "same@example.test");
        loginAttempts++;
        return { status: "email_not_found" };
      },
    },
    "@/db": { getD1() { assert.fail("PassExam must not consult the PassWisely D1 binding"); } },
    "@/lib/supabase": {
      async signInWithPassword() { assert.fail("PassExam must not consult Supabase Auth"); },
      async findProfileByEmail() { assert.fail("PassExam must use its own login path"); },
    },
  })(source("app/api/auth/login/route.ts"));
  const response = await POST(new Request("https://exam.test/api/auth/login", {
    method: "POST", body: JSON.stringify({ email: "same@example.test", password: "wrong-password" }),
  }));
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, "email_not_found");
  assert.equal(loginAttempts, 1);
});
