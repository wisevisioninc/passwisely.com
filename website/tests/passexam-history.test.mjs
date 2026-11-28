import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createProductionTsLoader } from "../../desktop-api/tests/helpers/production-typescript.mjs";

const endpoint = "https://passexam.test/api/account/passexam";
const route = fileURLToPath(new URL("../app/api/account/passexam/route.ts", import.meta.url));
const desktopRoute = fileURLToPath(new URL("../app/api/desktop/passexam/route.ts", import.meta.url));
const productRoute = fileURLToPath(new URL("../app/api/passexam/product/route.ts", import.meta.url));
const createdAt = "2026-11-28T08:47:12.123456+00:00";
const rows = Array.from({ length: 31 }, (_, index) => ({
  id: `00000000-0000-4000-8000-${String(100 - index).padStart(12, "0")}`,
  questionMarkdown: `Question ${index + 1}`,
  answerMarkdown: `Answer ${index + 1}`,
  createdAt,
}));

function request(query = "", signedIn = true) {
  return new Request(endpoint + query, { headers: signedIn ? { cookie: "session=fixture-alice" } : {} });
}

function setup(list) {
  const calls = [];
  const { GET } = createProductionTsLoader({ mocks: {
    "@/lib/site-product": { getSiteProduct: () => "passexam" },
    "@/lib/auth": {
      getApiUserId: async (incoming) => incoming.headers.get("cookie") === "session=fixture-alice" ? "alice" : null,
    },
    "@/lib/passexam-store": {
      passExamStore: {
        async listResultsPage(userId, before) {
          calls.push({ userId, before });
          return list(userId, before);
        },
      },
    },
  } })(route);
  return { GET, calls };
}

function encode(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

test("PassExam history pages round-trip the last visible row and its timestamp precision", async () => {
  const { GET, calls } = setup((_user, before) => before ? rows.slice(30) : rows);
  const first = await GET(request("?userId=bob"));
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("cache-control"), "no-store, private");
  assert.match(first.headers.get("vary"), /Cookie/);
  const { results, nextCursor } = await first.json();
  assert.deepEqual(results, rows.slice(0, 30));
  assert.match(nextCursor, /^[A-Za-z0-9_-]+$/);

  const second = await GET(request(`?cursor=${nextCursor}&userId=bob`));
  assert.equal(second.status, 200);
  assert.deepEqual(await second.json(), { results: rows.slice(30), nextCursor: null });
  assert.deepEqual(calls, [
    { userId: "alice", before: undefined },
    { userId: "alice", before: { createdAt, id: rows[29].id } },
  ]);
});

test("PassExam history rejects missing sessions and invalid cursors before touching storage", async () => {
  const { GET, calls } = setup(() => assert.fail("invalid requests must not access storage"));
  assert.equal((await GET(request("", false))).status, 401);
  const valid = encode([createdAt, rows[0].id]);
  for (const query of [
    "?cursor=",
    "?cursor=+",
    "?cursor=not-base64-json",
    "?cursor=" + "A".repeat(129),
    `?cursor=${valid}&cursor=${valid}`,
    `?cursor=${encode([createdAt])}`,
    `?cursor=${encode([createdAt, "other-account"])}`,
    `?cursor=${encode(["2026-02-30T08:47:12Z", rows[0].id])}`,
    `?cursor=${encode(["0000-01-01T08:47:12Z", rows[0].id])}`,
  ]) {
    const response = await GET(request(query));
    assert.equal(response.status, 400, query);
    assert.equal(response.headers.get("cache-control"), "no-store, private");
  }
  assert.deepEqual(calls, []);
});

test("PassExam history distinguishes an end of history from storage failure", async () => {
  const empty = setup(() => []);
  assert.deepEqual(await (await empty.GET(request())).json(), { results: [], nextCursor: null });
  const unavailable = setup(() => { throw new Error("Private database diagnostic."); });
  const response = await unavailable.GET(request());
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "PassExam history is temporarily unavailable." });
});

test("PassWisely rejects PassExam reads and uploads before account or storage access", async () => {
  const load = createProductionTsLoader({ mocks: {
    "@/lib/site-product": { getSiteProduct: () => "passwisely" },
    "@/lib/auth": { getApiUserId: () => assert.fail("PassWisely should not authenticate PassExam requests") },
    "@/lib/passexam": {},
    "@/lib/passexam-store": {},
    "../../ai/chat/completions/route": {},
  } });
  assert.equal((await load(route).GET(request())).status, 404);
  const desktop = load(desktopRoute);
  assert.equal((await desktop.GET(request())).status, 404);
  assert.equal((await desktop.POST(new Request(endpoint, { method: "POST" }))).status, 404);
  assert.equal(load(productRoute).GET().status, 404);
});

test("only a PassExam deployment advertises its product to unsigned-in applications", async () => {
  const load = createProductionTsLoader({ mocks: {
    "@/lib/site-product": { getSiteProduct: () => "passexam" },
  } });
  const response = load(productRoute).GET();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { product: "passexam" });
});
