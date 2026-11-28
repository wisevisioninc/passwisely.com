import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createProductionTsLoader } from "../../desktop-api/tests/helpers/production-typescript.mjs";

const file = relative => fileURLToPath(new URL(`../${relative}`, import.meta.url));
const digest = text => createHash("sha256").update(text).digest("hex");
const examOrigin = "https://passwisely.com";
const examBase = `${examOrigin}/passexam`;
const projectOrigin = "https://supabase.example.test";
const summary = "member@example.test";

async function loadDatabase(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
  `);
  const migrations = file("supabase/migrations/");
  for (const name of (await readdir(migrations)).filter(name => name.endsWith(".sql")).sort()) {
    const sql = await readFile(`${migrations}${name}`, "utf8");
    await db.exec(sql.replace("create extension if not exists pgcrypto;", ""));
  }
  await db.exec(await readFile(file("supabase/passexam/0015_shared_project_tables.sql"), "utf8"));
  const auth = await readFile(file("supabase/passexam/0016_independent_account_auth.sql"), "utf8");
  // PGlite does not bundle pgcrypto. Substitute only the KDF primitive; the
  // transaction, privilege and rate-limit SQL all run as shipped.
  assert.match(auth, /%1\$I\.crypt\(p_password_sha256, coalesce\(p_hash, %1\$I\.gen_salt\('bf', 12\)\)\)/);
  await db.exec(auth.replace(/do \$migration\$[\s\S]*?\$migration\$;/, () => `
    create function public.passexam_auth_bcrypt(p_password_sha256 text, p_hash text default null)
    returns text language sql volatile set search_path = '' as $$
      with salt(value) as (select coalesce(split_part(p_hash, ':', 1), gen_random_uuid()::text))
      select value || ':' || encode(sha256(convert_to(value || p_password_sha256, 'utf8')), 'hex') from salt
    $$;
  `));
  return db;
}

function application(db, t) {
  const environment = {
    SITE_PRODUCT: "passexam",
    PASSEXAM_PUBLIC_SITE_URL: examBase,
    PASSEXAM_SUPABASE_URL: projectOrigin,
    PASSEXAM_SUPABASE_SECRET_KEY: "sb_secret_fixture",
    PASSEXAM_RESEND_API_KEY: "fixture-mail-key",
    PASSEXAM_PASSWORD_RESET_FROM: "PassExam <password@example.test>",
    PASSEXAM_AUTH_CLIENT_IP_HEADER: "x-proxy-client-ip",
  };
  const jar = new Map();
  const mail = [];
  const databaseRequests = [];
  const commonMocks = { "cloudflare:workers": { env: environment } };
  const load = createProductionTsLoader({ mocks: commonMocks });
  const supabase = load(file("lib/supabase.ts"));
  const exam = load(file("lib/passexam-auth.ts"));
  const mocks = {
    ...commonMocks,
    "./passexam-auth": exam,
    "@/lib/passexam-auth": exam,
    "@/lib/site-product": load(file("lib/site-product.ts")),
    "@/lib/supabase": supabase,
    "@/lib/public-site": load(file("lib/public-site.ts")),
    "@/lib/admin-data": { getAdminSettings: async () => ({}) },
    "@/db": { getD1: () => assert.fail("PassExam must not query legacy accounts") },
    "next/headers": { cookies: async () => ({
      get: name => jar.get(name),
      set: (name, value, options) => jar.set(name, { value, options }),
    }) },
  };
  const auth = createProductionTsLoader({ mocks })(file("lib/auth.ts"));
  const routes = createProductionTsLoader({ mocks: { ...mocks, "@/lib/auth": auth } });

  t.mock.method(globalThis, "fetch", async (target, options) => {
    const url = new URL(target);
    if (url.origin === "https://api.resend.com") {
      assert.equal(url.pathname, "/emails");
      assert.equal(options.redirect, "manual");
      assert.equal(options.headers.authorization, "Bearer fixture-mail-key");
      mail.push(JSON.parse(options.body));
      return Response.json({ id: "mail-id" });
    }
    assert.equal(url.origin, projectOrigin);
    assert.equal(options.headers.get("apikey"), "sb_secret_fixture");
    const body = options.body ? JSON.parse(options.body) : null;
    databaseRequests.push({ pathname: url.pathname, body });
    if (url.pathname === "/rest/v1/passexam_profiles") {
      const id = url.searchParams.get("id").slice(3);
      return Response.json((await db.query("select id, email, locale, created_at, updated_at from public.passexam_profiles where id = $1", [id])).rows);
    }
    assert.match(url.pathname, /^\/rest\/v1\/rpc\/passexam_(auth_[a-z_]+|get_credit_balance)$/);
    const name = url.pathname.split("/").at(-1);
    const args = Object.entries(body);
    for (const [key] of args) assert.match(key, /^p_[a-z0-9_]+$/);
    const placeholders = args.map(([key], index) => `${key} => $${index + 1}`).join(", ");
    const values = args.map(([, value]) => value);
    if (name === "passexam_get_credit_balance") {
      return Response.json((await db.query(`select * from public.${name}(${placeholders})`, values)).rows);
    }
    const [{ result }] = (await db.query(`select public.${name}(${placeholders}) as result`, values)).rows;
    return Response.json(result);
  });

  const request = (path, token) => new Request(`${examBase}${path}`, token ? {
    headers: { authorization: `Bearer ${token}` },
  } : undefined);
  const post = (name, body, token) => routes(file(`app/api/auth/${name}/route.ts`)).POST(new Request(`${examBase}/api/auth/${name}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      "x-proxy-client-ip": "203.0.113.4",
      "x-forwarded-host": "attacker.example.test",
    },
  }));
  return { auth, post, request, jar, mail, databaseRequests };
}

test("PassExam and PassWisely keep separate credentials, sessions, and welcome ledger rows for the same email", async (t) => {
  const db = await loadDatabase(t);
  const wiseId = randomUUID();
  await db.query("insert into auth.users (id, email) values ($1, $2)", [wiseId, summary]);
  const app = application(db, t);
  const examPassword = "exam-practice-23";
  const wisePassword = "wisely-fixture-24";
  const created = await app.post("register", { email: summary.toUpperCase(), password: examPassword, locale: "en" });
  assert.equal(created.status, 200);
  const { user } = await created.json();
  assert.notEqual(user.id, wiseId);
  assert.equal(user.email, summary);
  assert.equal(user.credits, 20);
  assert.equal(user.locale, "en");
  assert.equal((await app.post("register", { email: summary, password: "other-test-23" })).status, 409);

  const web = app.jar.get("pe_access");
  assert.match(web.value, /^pe_web_[A-Za-z0-9_-]{43}$/);
  assert.equal(web.options.httpOnly, true);
  assert.equal(web.options.secure, true);
  assert.equal(web.options.path, "/passexam");
  assert.equal(app.jar.has("pw_access"), false);
  assert.equal(await app.auth.getApiUserId(app.request("/api/account")), user.id);
  assert.equal(await app.auth.getApiUserId(app.request("/api/account", web.value)), null);
  assert.equal(await app.auth.getApiUserId(app.request("/api/account", "valid.wisely.jwt")), null);

  const failed = await app.post("login", { email: summary, password: wisePassword, client: "desktop" });
  assert.equal(failed.status, 401);
  assert.equal((await failed.json()).code, "invalid_password");
  const desktop = await app.post("login", { email: summary, password: examPassword, client: "desktop" });
  const { token } = await desktop.json();
  assert.match(token, /^pe_desktop_[A-Za-z0-9_-]{43}$/);
  assert.equal(await app.auth.getApiUserId(app.request("/api/account", token)), user.id);
  await app.post("logout", {}, token);
  assert.equal(await app.auth.getApiUserId(app.request("/api/account", token)), null);
  assert.equal(await app.auth.getApiUserId(app.request("/api/account")), user.id);

  assert.deepEqual((await db.query("select id, email from auth.users")).rows, [{ id: wiseId, email: summary }]);
  assert.deepEqual((await db.query("select user_id, amount, type from public.credit_transactions")).rows, [{ user_id: wiseId, amount: 20, type: "welcome" }]);
  assert.deepEqual((await db.query("select user_id, amount, type from public.passexam_credit_transactions")).rows, [{ user_id: user.id, amount: 20, type: "welcome" }]);
  assert.deepEqual((await db.query("select token_hash from public.passexam_auth_sessions")).rows, [{ token_hash: digest(web.value) }]);
  assert.equal(app.databaseRequests[0].body.p_password_sha256, digest(examPassword));
  assert.equal(app.databaseRequests[0].body.p_client_key, digest("203.0.113.4"));
  assert.ok(!JSON.stringify(app.databaseRequests).includes(examPassword));
});

test("PassExam recovery links are product-scoped, one-use, time-limited, and revoke other sessions", async (t) => {
  const db = await loadDatabase(t);
  const app = application(db, t);
  const password = "exam-initial-94";
  const nextPassword = "exam-reset-95";
  const web = await app.post("register", { email: summary, password });
  assert.equal(web.status, 200);
  const { token } = await (await app.post("login", { email: summary, password, client: "desktop" })).json();
  assert.equal((await app.post("reset-password", { password: nextPassword }, "passwisely.session.jwt")).status, 401);
  assert.equal((await app.post("reset-password", { password: nextPassword }, token)).status, 401);
  const unknown = await app.post("forgot-password", { email: "unknown@example.test" });
  assert.deepEqual(await unknown.json(), { success: true });
  assert.equal(app.mail.length, 0);
  const recovery = await app.post("forgot-password", { email: summary });
  assert.deepEqual(await recovery.json(), { success: true });
  assert.equal(app.mail.length, 1);
  assert.deepEqual(app.mail[0].to, [summary]);
  const link = new URL(app.mail[0].text.split("\n").find(line => line.startsWith("https://")));
  assert.equal(link.origin, examOrigin);
  assert.equal(link.pathname, "/passexam/");
  assert.equal(link.searchParams.get("reset"), "password");
  const reset = new URLSearchParams(link.hash.slice(1)).get("access_token");
  assert.match(reset, /^pe_reset_[A-Za-z0-9_-]{43}$/);
  assert.equal(await app.auth.getApiUserId(app.request("/api/account", reset)), null);
  assert.equal((await app.post("reset-password", { password: nextPassword }, reset)).status, 200);
  assert.equal((await app.post("reset-password", { password: password }, reset)).status, 401);
  assert.equal(await app.auth.getApiUserId(app.request("/api/account", token)), null);
  assert.equal(await app.auth.getApiUserId(app.request("/api/account")), null);
  assert.equal((await app.post("login", { email: summary, password })).status, 401);
  assert.equal((await app.post("login", { email: summary, password: nextPassword })).status, 200);

  await app.post("forgot-password", { email: summary });
  const expiredLink = new URL(app.mail.at(-1).text.split("\n").find(line => line.startsWith("https://")));
  const expired = new URLSearchParams(expiredLink.hash.slice(1)).get("access_token");
  await db.exec("update public.passexam_password_resets set expires_at = now() - interval '1 second'");
  assert.equal((await app.post("reset-password", { password }, expired)).status, 401);
});

test("PassExam auth attempts use a persisted cap and credential storage is closed to direct API roles", async (t) => {
  const db = await loadDatabase(t);
  const app = application(db, t);
  const password = "exam-correct-96";
  assert.equal((await app.post("register", { email: summary, password })).status, 200);
  for (let attempt = 0; attempt < 10; attempt++) {
    assert.equal((await app.post("login", { email: summary, password: `bad-attempt-${attempt}` })).status, 401);
  }
  const blocked = await app.post("login", { email: summary, password });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get("retry-after"), "900");
  await db.exec("update public.passexam_auth_attempts set expires_at = now() - interval '1 second' where scope = 'login'");
  assert.equal((await app.post("login", { email: summary, password })).status, 200);
  assert.equal((await app.post("change-password", { currentPassword: "wrong-now-01", newPassword: "exam-changed-97" })).status, 400);
  assert.equal((await app.post("change-password", { currentPassword: password, newPassword: "exam-changed-97" })).status, 200);
  assert.equal(await app.auth.getApiUserId(app.request("/api/account")), null);
  assert.equal((await app.post("login", { email: summary, password })).status, 401);
  assert.equal((await app.post("login", { email: summary, password: "exam-changed-97" })).status, 200);

  for (const role of ["anon", "authenticated", "service_role"]) {
    await db.exec(`set role ${role}`);
    await assert.rejects(db.query("select password_hash from public.passexam_credentials"), { code: "42501" });
    if (role !== "service_role") {
      await assert.rejects(db.query("select public.passexam_auth_get_session($1, 'web')", [digest(app.jar.get("pe_access").value)]), { code: "42501" });
    }
    await db.exec("reset role");
  }
});
