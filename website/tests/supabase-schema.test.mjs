import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migrationUrl = new URL(
  "../supabase/migrations/0001_accounts_credits_payments.sql",
  import.meta.url,
);

test("Supabase schema protects account and credit data", async () => {
  const sql = await readFile(migrationUrl, "utf8");
  for (const table of [
    "profiles",
    "desktop_sessions",
    "credit_transactions",
    "purchases",
    "webhook_events",
  ]) {
    assert.match(sql, new RegExp(`alter table public\\.${table} enable row level security`));
  }
  assert.match(sql, /create or replace function public\.consume_credits/);
  assert.match(sql, /for update/);
  assert.match(sql, /p_reference/);
  assert.match(sql, /revoke execute on function public\.consume_credits/);
  assert.match(sql, /grant execute on function public\.consume_credits[\s\S]*to service_role/);
});

test("Supabase schema makes payment crediting idempotent", async () => {
  const sql = await readFile(migrationUrl, "utf8");
  assert.match(sql, /create or replace function public\.complete_purchase/);
  assert.match(sql, /webhook_events/);
  assert.match(sql, /return 'duplicate'/);
  assert.match(sql, /'purchase:' \|\| purchase_row\.id::text/);
});

test("resume agent history is private and versioned", async () => {
  const sql = await readFile(
    new URL("../supabase/migrations/0003_resume_agents.sql", import.meta.url),
    "utf8",
  );
  assert.match(sql, /create table if not exists public\.resume_documents/);
  assert.match(sql, /create table if not exists public\.resume_agent_runs/);
  assert.match(sql, /unique \(user_id, agent, version\)/);
  assert.match(sql, /resume_documents enable row level security/);
  assert.match(sql, /resume_agent_runs enable row level security/);
  assert.match(sql, /revoke all on public\.resume_agent_runs/);
});

test("fresh PassExam projects support account, payment and usage operations with explicit service-role grants", async (t) => {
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

  const migrations = new URL("../supabase/migrations/", import.meta.url);
  for (const filename of (await readdir(migrations)).filter(name => name.endsWith(".sql")).sort()) {
    const sql = await readFile(new URL(filename, migrations), "utf8");
    // PGlite lacks the extension. PostgreSQL's native gen_random_uuid is available.
    await db.exec(sql.replace("create extension if not exists pgcrypto;", ""));
  }

  const denied = { code: "42501" };
  await db.exec("set role service_role");
  await assert.rejects(db.query("select email from public.profiles"), denied);
  await db.exec("reset role");
  await db.exec(await readFile(new URL(
    "../supabase/passexam/0014_service_role_data_api_grants.sql", import.meta.url,
  ), "utf8"));

  const owner = randomUUID();
  const purchase = randomUUID();
  await db.query("insert into auth.users values ($1, 'owner@example.test', '{\"locale\":\"en\"}')", [owner]);
  await db.exec("set role service_role");
  assert.deepEqual((await db.query("select email, locale from public.profiles where id = $1", [owner])).rows, [
    { email: "owner@example.test", locale: "en" },
  ]);
  assert.deepEqual((await db.query("select balance from public.get_credit_balance($1)", [owner])).rows, [{ balance: 20 }]);
  assert.deepEqual((await db.query("select amount, type from public.credit_transactions where user_id = $1", [owner])).rows, [
    { amount: 20, type: "welcome" },
  ]);
  assert.deepEqual((await db.query("select value from public.admin_settings where key = 'registration_enabled'")).rows, [{ value: "true" }]);

  await db.query("insert into public.desktop_sessions (token_hash, user_id, expires_at) values ('fixture-session', $1, now() + interval '1 hour')", [owner]);
  assert.deepEqual((await db.query("select user_id from public.desktop_sessions where token_hash = 'fixture-session' and expires_at > now()")).rows, [{ user_id: owner }]);
  await db.query(`insert into public.purchases
    (id, user_id, pack_id, credits, amount_minor, provider, merchant_order_no, credit_policy, validity_days, entitlement_version)
    values ($1, $2, 'fixture-pack', 50, 1000, 'alipay', 'fixture-order', 'expiring', 30, 2)`, [purchase, owner]);
  await db.query("select public.complete_purchase($1, 'fixture-provider-id', 'fixture-payment-event', 'alipay')", [purchase]);
  assert.deepEqual((await db.query("select status from public.purchases where id = $1", [purchase])).rows, [{ status: "completed" }]);
  assert.deepEqual((await db.query("select balance from public.get_credit_balance($1)", [owner])).rows, [{ balance: 70 }]);
  await assert.rejects(db.query("update public.purchases set status = 'pending' where id = $1", [purchase]), denied);

  const recordUsage = () => db.query(`insert into public.usage_events (user_id, action, reference)
    values ($1, 'chat', 'fixture-usage') on conflict (reference) do nothing`, [owner]);
  assert.equal((await recordUsage()).affectedRows, 1);
  assert.equal((await recordUsage()).affectedRows, 0);
  await assert.rejects(db.query("select user_id from public.usage_events"), denied);

  const history = () => db.query("select public.passexam_list_results_page($1) as results", [owner]);
  assert.deepEqual((await history()).rows, [{ results: [] }]);
  for (const table of ["passexam_questions", "passexam_image_cache"]) {
    await assert.rejects(db.query(`select * from public.${table}`), denied);
  }

  for (const role of ["anon", "authenticated"]) {
    await db.exec(`set role ${role}`);
    for (const table of ["profiles", "desktop_sessions", "purchases", "credit_transactions", "admin_settings", "usage_events"]) {
      await assert.rejects(db.query(`select * from public.${table}`), denied);
    }
    await assert.rejects(history(), denied);
  }
});
