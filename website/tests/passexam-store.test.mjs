import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const hash = (character) => character.repeat(64);

test("PassExam migration scopes deduplication, retries and history to an account", async (t) => {
  const db = new PGlite();
  const owner = randomUUID();
  const other = randomUUID();
  const sql = (query, params = []) => db.query(query, params);
  const rpc = async (name, ...params) => {
    const placeholders = params.map((_, index) => "$" + (index + 1)).join(", ");
    const result = await sql(`select public.passexam_${name}(${placeholders}) as value`, params);
    return result.rows[0].value;
  };
  const claim = (account, question = hash("a"), markdown = "# 题目\n\n- 条件\n- 选项") =>
    rpc("claim_question", account, question, markdown);
  const finish = (account, lease, markdown = "**答案**") =>
    rpc("finish_question", account, lease.id, lease.claimToken, markdown);
  const cache = (account, image, result) => rpc("remember_image", account, image, result);
  const lookup = (account, image) => rpc("lookup_image", account, image);

  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create table auth.users (id uuid primary key);
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
    `);
    await sql("insert into auth.users (id) values ($1), ($2)", [owner, other]);
    await db.exec(await readFile(new URL("../supabase/migrations/0012_passexam.sql", import.meta.url), "utf8"));

    await t.test("only the service role can use the owner-scoped RPCs; direct table reads stay private", async () => {
      await db.exec("set role authenticated");
      await assert.rejects(rpc("list_results", owner), /permission denied/);
      await assert.rejects(sql("select * from public.passexam_questions"), /permission denied/);
      await assert.rejects(sql("select * from public.passexam_image_cache"), /permission denied/);
      await db.exec("set role service_role");
      assert.deepEqual(await rpc("list_results", owner), []);
      await assert.rejects(sql("select * from public.passexam_questions"), /permission denied/);
      await db.exec("reset role");
    });

    await t.test("same normalized question gets one lease and returns the original formatted result", async () => {
      const [first, second] = await Promise.all([claim(owner), claim(owner)]);
      assert.equal(first.state, "claimed");
      assert.deepEqual(second, { state: "busy" });
      assert.equal(await finish(other, first), null);
      assert.deepEqual(await rpc("list_results", owner), []);
      const result = await finish(owner, first);
      assert.equal(result.id, first.id);
      assert.equal(result.questionMarkdown, "# 题目\n\n- 条件\n- 选项");
      assert.equal(result.answerMarkdown, "**答案**");
      assert.ok(!Number.isNaN(Date.parse(result.createdAt)));
      assert.deepEqual(await claim(owner, hash("a"), "题目 条件 选项"), { state: "ready", result });
      await rpc("release_question", owner, first.id, first.claimToken);
      assert.deepEqual(await rpc("list_results", owner), [result]);
      assert.equal((await claim(other)).state, "claimed");
      assert.deepEqual(await rpc("list_results", other), []);
    });

    await t.test("expired leases can be replaced and completed only by the new holder", async () => {
      const first = await claim(owner, hash("b"));
      await sql("update public.passexam_questions set lease_expires_at = now() - interval '1 second' where user_id = $1 and id = $2", [owner, first.id]);
      const second = await claim(owner, hash("b"));
      assert.equal(second.state, "claimed");
      assert.equal(second.id, first.id);
      assert.notEqual(second.claimToken, first.claimToken);
      assert.equal(await finish(owner, first), null);
      await rpc("release_question", owner, first.id, first.claimToken);
      assert.equal((await finish(owner, second)).id, second.id);
    });

    await t.test("answer failures can release the lease for the next capture", async () => {
      const first = await claim(owner, hash("c"));
      await rpc("release_question", other, first.id, first.claimToken);
      assert.deepEqual(await claim(owner, hash("c")), { state: "busy" });
      await rpc("release_question", owner, first.id, first.claimToken);
      const second = await claim(owner, hash("c"));
      assert.equal(second.state, "claimed");
      assert.notEqual(second.id, first.id);
    });

    await t.test("exact images cache both outcomes, respect expiry, and cannot reference another user's result", async () => {
      const [result] = await rpc("list_results", owner);
      const image = hash("d");
      assert.equal(await lookup(owner, image), null);
      await cache(owner, image, null);
      assert.deepEqual(await lookup(owner, image), { result: null });
      assert.equal(await lookup(other, image), null);
      await assert.rejects(cache(other, image, result.id), /result is unavailable/);
      await cache(owner, image, result.id);
      assert.deepEqual(await lookup(owner, image), { result });
      await cache(owner, image, null);
      assert.deepEqual(await lookup(owner, image), { result });
      await sql("update public.passexam_image_cache set expires_at = now() - interval '1 second' where user_id = $1", [owner]);
      assert.equal(await lookup(owner, image), null);
      await cache(owner, image, null);
      assert.deepEqual(await lookup(owner, image), { result: null });
    });

    await t.test("the history upgrade preserves existing questions and pages past 300 by timestamp and id", async () => {
      await sql(`insert into public.passexam_questions (user_id, question_hash, question_markdown, answer_markdown, created_at)
        select $1, lpad(to_hex(g), 64, '0'), 'Q', 'A',
          (now() - interval '1 day') + (g / 150) * interval '1 microsecond'
        from generate_series(1, 301) g`, [owner]);
      await sql(`insert into public.passexam_questions (user_id, question_hash, question_markdown, answer_markdown)
        values ($1, $2, 'Other account question', 'Other account answer')`, [other, hash("e")]);
      const orderedIds = async () => {
        const { rows } = await sql(`select id from public.passexam_questions
          where user_id = $1 and answer_markdown is not null order by created_at desc, id desc`, [owner]);
        return rows.map(row => row.id);
      };
      const before = await orderedIds();
      await db.exec(await readFile(new URL("../supabase/migrations/0013_passexam_history.sql", import.meta.url), "utf8"));
      const completed = await finish(owner, await claim(owner, hash("e")));
      const expected = [completed.id, ...before];
      assert.deepEqual(await orderedIds(), expected);
      assert.ok(expected.length > 300);

      for (const role of ["anon", "authenticated"]) {
        await db.exec("set role " + role);
        await assert.rejects(rpc("list_results_page", owner), /permission denied/);
      }
      await db.exec("set role service_role");
      assert.equal((await rpc("list_results", owner)).length, 30);
      await assert.rejects(rpc("list_results_page", owner, completed.createdAt), /Both PassExam history cursor values are required/);
      await assert.rejects(rpc("list_results_page", owner, null, completed.id), /Both PassExam history cursor values are required/);

      const actual = [];
      let cursor = [];
      while (actual.length < expected.length) {
        const page = await rpc("list_results_page", owner, ...cursor);
        assert.equal(page.length, Math.min(31, expected.length - actual.length));
        const visible = page.slice(0, 30);
        actual.push(...visible.map(result => result.id));
        const last = visible.at(-1);
        cursor = [last.createdAt, last.id];
      }
      assert.deepEqual(actual, expected);
      assert.deepEqual(await rpc("list_results_page", owner, ...cursor), []);
      const otherResults = await rpc("list_results_page", other);
      assert.equal(otherResults.length, 1);
      assert.equal(otherResults[0].questionMarkdown, "Other account question");
      await db.exec("reset role");
    });

    await t.test("retention continues to bound recent image hashes", async () => {
      await sql(`insert into public.passexam_image_cache (user_id, image_hash, cached_at, expires_at)
        select $1, lpad(to_hex(g), 64, '0'), now() - interval '1 day', now() + interval '1 day'
        from generate_series(1, 1001) g`, [owner]);
      await cache(owner, hash("f"), null);
      const images = await sql("select count(*)::int as size from public.passexam_image_cache where user_id = $1", [owner]);
      assert.equal(images.rows[0].size, 1000);
      assert.deepEqual(await lookup(owner, hash("f")), { result: null });
    });
  } finally {
    await db.close();
  }
});
