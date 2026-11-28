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
  PASSEXAM_SUPABASE_URL: "https://exam-db.test",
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
  assert.throws(same.getSupabaseConfig, /independent SUPABASE_URL/);
  assert.throws(same.getPublicSiteOrigin, /independent PUBLIC_SITE_URL/);
  assert.throws(modules({ ...exam, PASSEXAM_PUBLIC_SITE_URL: "https://passwisely.cn" }).getPublicSiteOrigin, /own public origin/);
});

test("PassExam Supabase traffic goes only to its configured HTTPS project with no redirects", async t => {
  const { signInWithPassword, adminRpc } = application({ ...wise, ...exam })(source("lib/supabase.ts"));
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(new URL(url).origin, exam.PASSEXAM_SUPABASE_URL);
    assert.equal(init.redirect, "error");
    calls.push([new URL(url).pathname, init.headers.get("apikey")]);
    return Response.json({});
  });
  await signInWithPassword("same@example.test", "fixture-password");
  await adminRpc("consume_credits", { p_cost: 1 });
  assert.deepEqual(calls, [
    ["/auth/v1/token", exam.PASSEXAM_SUPABASE_PUBLISHABLE_KEY],
    ["/rest/v1/rpc/consume_credits", exam.PASSEXAM_SUPABASE_SECRET_KEY],
  ]);
});

test("PassExam sends current Supabase keys via apikey and reserves bearer for the user session", async t => {
  const publishable = "sb_publishable_fixture_exam";
  const secret = "sb_secret_fixture_exam";
  const { signInWithPassword, getAuthUser, adminRest } = application({
    ...exam, PASSEXAM_SUPABASE_PUBLISHABLE_KEY: publishable, PASSEXAM_SUPABASE_SECRET_KEY: secret,
  })(source("lib/supabase.ts"));
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, { headers }) => {
    calls.push([new URL(url).pathname, headers.get("apikey"), headers.get("authorization")]);
    return Response.json({});
  });

  await signInWithPassword("same@example.test", "fixture-password");
  await getAuthUser("exam.user.jwt");
  await adminRest("profiles");
  assert.deepEqual(calls, [
    ["/auth/v1/token", publishable, null],
    ["/auth/v1/user", publishable, "Bearer exam.user.jwt"],
    ["/rest/v1/profiles", secret, null],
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

  await passExamLegacy.signInWithPassword("same@example.test", "fixture-password");
  await passExamLegacy.adminRest("profiles");
  await passWisely.signInWithPassword("same@example.test", "fixture-password");
  await passWisely.adminRest("profiles");
  assert.deepEqual(calls, [
    ["exam.legacy.anon", "Bearer exam.legacy.anon"],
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
  };
  const wiseAuth = application(wise, mocks)(source("lib/auth.ts"));
  const examAuth = application(exam, mocks)(source("lib/auth.ts"));
  const request = new Request("https://independent.test/api/account");
  await wiseAuth.createSession({ access_token: "wise-user", refresh_token: "wise-refresh", expires_in: 3600 });
  assert.equal(await examAuth.getApiUserId(request), null);
  assert.deepEqual(reads, []);
  await examAuth.createSession({ access_token: "exam-user", refresh_token: "exam-refresh", expires_in: 3600 });
  assert.equal(await examAuth.getApiUserId(request), "exam-user");
  assert.equal(await wiseAuth.getApiUserId(request), "wise-user");
  assert.equal(jar.get("pe_access").options.httpOnly, true);
  await wiseAuth.clearSession();
  assert.equal(jar.get("pw_access").value, "");
  assert.equal(jar.get("pe_access").value, "exam-user");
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
  let profileLookups = 0;
  const { POST } = application(exam, {
    "@/lib/auth": { normalizeEmail: (email) => email, jsonError: (error, status, code) => Response.json({ error, code }, { status }) },
    "@/db": { getD1() { assert.fail("PassExam must not consult the PassWisely D1 binding"); } },
    "@/lib/supabase": {
      async signInWithPassword() { throw new Error("Invalid credentials"); },
      async findProfileByEmail(email) { assert.equal(email, "same@example.test"); profileLookups++; return null; },
    },
  })(source("app/api/auth/login/route.ts"));
  const response = await POST(new Request("https://exam.test/api/auth/login", {
    method: "POST", body: JSON.stringify({ email: "same@example.test", password: "wrong-password" }),
  }));
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, "email_not_found");
  assert.equal(profileLookups, 1);
});
