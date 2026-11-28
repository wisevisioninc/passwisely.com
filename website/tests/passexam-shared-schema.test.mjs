import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migrations = new URL("../supabase/migrations/", import.meta.url);
const isolatedMigration = new URL(
  "../supabase/passexam/0015_shared_project_tables.sql",
  import.meta.url,
);
const denied = { code: "42501" };

test("PassExam tables and payment, credit, and history functions operate alongside an existing PassWisely schema", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  `);
  for (const name of (await readdir(migrations)).filter(name => name.endsWith(".sql")).sort()) {
    const sql = await readFile(new URL(name, migrations), "utf8");
    await db.exec(sql.replace("create extension if not exists pgcrypto;", ""));
  }

  const wiseUser = randomUUID();
  const examUser = randomUUID();
  const wiseOrder = randomUUID();
  const examOrder = randomUUID();
  const email = "same@example.test";
  const orderNo = "PW_FIXTURE";
  const eventId = "alipay:fixture-event";
  const providerId = "fixture-transaction";
  const questionHash = "a".repeat(64);
  const imageHash = "b".repeat(64);
  const purchaseValues = `
    (id, user_id, pack_id, credits, amount_minor, provider, merchant_order_no,
      credit_policy, validity_days, entitlement_version)
    values ($1, $2, 'fixture-pack', 50, 1000, 'alipay', $3, 'expiring', 30, 2)
  `;
  await db.query("insert into auth.users values ($1, $2, '{}')", [wiseUser, email]);
  await db.query(`insert into public.purchases ${purchaseValues}`, [wiseOrder, wiseUser, orderNo]);
  await db.query(
    "select public.complete_purchase($1, $2, $3, 'alipay:TRADE_SUCCESS')",
    [wiseOrder, providerId, eventId],
  );
  await db.query(
    "insert into public.passexam_questions (user_id, question_hash, question_markdown, answer_markdown) values ($1, $2, 'Legacy question', 'Legacy answer')",
    [wiseUser, questionHash],
  );

  const oldData = async () => (await db.query(`
    select jsonb_build_object(
      'authUsers', (select jsonb_agg(u order by u.id) from auth.users u),
      'profiles', (select jsonb_agg(p order by p.id) from public.profiles p),
      'purchases', (select jsonb_agg(p order by p.id) from public.purchases p),
      'events', (select jsonb_agg(e order by e.id) from public.webhook_events e),
      'transactions', (select jsonb_agg(c order by c.id) from public.credit_transactions c),
      'grants', (select jsonb_agg(c order by c.id) from public.credit_grants c),
      'usage', (select jsonb_agg(u order by u.id) from public.usage_events u),
      'settings', (select jsonb_agg(s order by s.key) from public.admin_settings s),
      'legacyHistory', public.passexam_list_results_page($1)
    ) as snapshot`, [wiseUser])).rows[0].snapshot;
  const before = await oldData();

  await db.exec(await readFile(isolatedMigration, "utf8"));
  assert.deepEqual(await oldData(), before);

  const balance = async () => (await db.query(
    "select balance, permanent_balance, expiring_balance from public.passexam_get_credit_balance($1)",
    [examUser],
  )).rows[0];
  const completePayment = id => db.query(
    "select public.passexam_complete_purchase($1, $2, $3, 'alipay:TRADE_SUCCESS') as result",
    [id, providerId, eventId],
  );
  const history = id => db.query(
    "select public.passexam_account_list_results_page($1) as results",
    [id],
  );

  // Authentication provisions its own profile and starter ledger in 0016.
  await db.query("insert into public.passexam_profiles (id, email) values ($1, $2)", [examUser, email]);
  await db.query(`
    insert into public.passexam_credit_transactions (user_id, amount, balance_after, type, reference)
    values ($1::uuid, 20, 20, 'welcome', 'welcome:' || $1::uuid::text)
  `, [examUser]);
  await assert.rejects(
    db.query("insert into public.passexam_profiles (email) values ('SAME@example.test')"),
    { code: "23505" },
  );

  await t.test("only authorized server RPCs and narrowly scoped Data API writes are granted", async () => {
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`set role ${role}`);
      for (const table of [
        "profiles", "credit_transactions", "purchases", "webhook_events", "credit_grants",
        "credit_debit_allocations", "usage_events", "admin_settings", "account_questions", "account_image_cache",
      ]) {
        await assert.rejects(db.query(`select * from public.passexam_${table}`), denied);
      }
      await assert.rejects(history(examUser), denied);
      await assert.rejects(completePayment(examOrder), denied);
      await assert.rejects(balance(), denied);
      await assert.rejects(db.query("select nextval('public.passexam_credit_debit_allocations_id_seq')"), denied);
    }

    await db.exec("set role service_role");
    for (const table of ["webhook_events", "credit_grants", "credit_debit_allocations", "account_questions", "account_image_cache"]) {
      await assert.rejects(db.query(`select * from public.passexam_${table}`), denied);
    }
    await assert.rejects(db.query("select user_id from public.passexam_usage_events"), denied);
    await assert.rejects(db.query("update public.passexam_profiles set credits = 500"), denied);
    await assert.rejects(db.query("update public.passexam_purchases set status = 'completed'"), denied);

    await db.query(`
      insert into public.passexam_admin_settings (key, value) values ('registration_enabled', 'false')
      on conflict (key) do update set value = excluded.value
    `);
    assert.deepEqual((await db.query("select value from public.passexam_admin_settings where key = 'registration_enabled'")).rows, [
      { value: "false" },
    ]);
  });

  await t.test("payment and debit replays affect only the PassExam ledger", async () => {
    assert.deepEqual(await balance(), { balance: 20, permanent_balance: 20, expiring_balance: 0 });
    await assert.rejects(completePayment(wiseOrder), /purchase not found/);
    await assert.rejects(
      db.query(`insert into public.passexam_purchases ${purchaseValues}`, [examOrder, wiseUser, orderNo]),
      { code: "23503" },
    );
    await db.query(`insert into public.passexam_purchases ${purchaseValues}`, [examOrder, examUser, orderNo]);
    assert.deepEqual((await completePayment(examOrder)).rows, [{ result: "completed" }]);
    assert.deepEqual((await completePayment(examOrder)).rows, [{ result: "duplicate" }]);
    assert.deepEqual(await balance(), { balance: 70, permanent_balance: 20, expiring_balance: 50 });

    const debit = () => db.query(
      "select * from public.passexam_consume_credits($1, 5, 'ai_chat', 'fixture-debit')",
      [examUser],
    );
    assert.deepEqual((await debit()).rows, [{ success: true, balance: 65, duplicate: false }]);
    assert.deepEqual((await debit()).rows, [{ success: true, balance: 65, duplicate: true }]);

    await db.query(
      "select public.passexam_refund_credit_debit($1, 'fixture-debit', 2, 'ai_chat', 'fixture-refund')",
      [examUser],
    );
    assert.deepEqual(await balance(), { balance: 67, permanent_balance: 20, expiring_balance: 47 });
    const recordUsage = () => db.query(`
      insert into public.passexam_usage_events (user_id, action, reference, credits, prompt_tokens, completion_tokens)
      values ($1, 'ai_chat', 'fixture-debit', 5, 10, 3) on conflict (reference) do nothing
    `, [examUser]);
    assert.equal((await recordUsage()).affectedRows, 1);
    assert.equal((await recordUsage()).affectedRows, 0);

    const usage = await db.query(
      "select public.passexam_account_usage_statistics($1, 7, clock_timestamp()) as usage",
      [examUser],
    );
    assert.deepEqual(usage.rows[0].usage.summary, {
      recordedRequests: 1, promptTokens: 10, completionTokens: 3, totalTokens: 13,
      creditsDebited: 5, creditsRefunded: 2, netCreditsUsed: 3,
    });
  });

  await t.test("only PassExam profiles can own new screenshot results", async () => {
    assert.deepEqual((await history(wiseUser)).rows, [{ results: [] }]);
    const claim = id => db.query(
      "select public.passexam_account_claim_question($1, $2, 'Question') as claim",
      [id, questionHash],
    );
    await assert.rejects(claim(wiseUser), { code: "23503" });
    const [{ claim: owned }] = (await claim(examUser)).rows;
    assert.equal(owned.state, "claimed");
    await db.query(
      "select public.passexam_account_finish_question($1, $2, $3, 'Answer')",
      [examUser, owned.id, owned.claimToken],
    );
    await db.query(
      "select public.passexam_account_remember_image($1, $2, $3)",
      [examUser, imageHash, owned.id],
    );
    const [{ results: [result] }] = (await history(examUser)).rows;
    assert.equal(result.id, owned.id);
    assert.equal(result.answerMarkdown, "Answer");
    const cached = await db.query(
      "select public.passexam_account_lookup_image($1, $2) as cache",
      [examUser, imageHash],
    );
    assert.deepEqual(cached.rows, [{ cache: { result } }]);
  });

  await db.exec("reset role");
  assert.deepEqual(await oldData(), before);
});
