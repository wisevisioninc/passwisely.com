import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createProductionTsLoader } from "../../desktop-api/tests/helpers/production-typescript.mjs";

const servicePath = fileURLToPath(new URL("../lib/passexam.ts", import.meta.url));
const routePath = fileURLToPath(new URL("../app/api/desktop/passexam/route.ts", import.meta.url));
const authPath = fileURLToPath(new URL("../lib/auth.ts", import.meta.url));
const endpoint = "https://passexam.test/api/desktop/passexam";
const screenshot = (number) => Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, number);
const question = "## 原题\n\n请计算  2 + 2。\n\n- 保留两位小数。";
const answerMarkdown = "**4.00**\n\n2 + 2 等于 4。";
const passExamProduct = { getSiteProduct: () => "passexam" };

function request(body, { user = "one", mime = "image/png", signal } = {}) {
  const headers = {};
  if (user) headers.authorization = `Bearer ${user}`;
  if (body) {
    headers["content-type"] = mime;
    headers["x-wise-provider-key"] = "client-supplied-key";
  }
  return new Request(endpoint, {
    method: body ? "POST" : "GET", headers, body, duplex: "half", signal,
  });
}

function modelReply(content, finishReason = "stop") {
  return Response.json({ choices: [{ finish_reason: finishReason, message: { content } }] });
}

function setup(model, { saveImage = true } = {}) {
  const questions = new Map();
  const images = new Map();
  const releases = [];
  const calls = [];
  const passExamStore = {
    async lookupImage(userId, imageHash) {
      const key = `${userId}:${imageHash}`;
      if (!images.has(key)) return null;
      return { result: questions.get(images.get(key))?.result ?? null };
    },
    async claimQuestion(userId, hash, questionMarkdown) {
      assert.match(hash, /^[a-f0-9]{64}$/);
      const id = `${userId}:${hash}`;
      const row = questions.get(id);
      if (row?.result) return { state: "ready", result: row.result };
      if (row) return { state: "busy" };
      const claimToken = randomUUID();
      questions.set(id, { userId, questionMarkdown, claimToken });
      return { state: "claimed", id, claimToken };
    },
    async finishQuestion(userId, id, token, answer) {
      const row = questions.get(id);
      assert.equal(row.userId, userId);
      assert.equal(row.claimToken, token);
      row.result = {
        id, questionMarkdown: row.questionMarkdown, answerMarkdown: answer,
        createdAt: "2026-11-28T00:00:00.000Z",
      };
      return row.result;
    },
    async releaseQuestion(userId, id, token) {
      const row = questions.get(id);
      assert.equal(row.userId, userId);
      assert.equal(row.claimToken, token);
      releases.push(token);
      questions.delete(id);
    },
    async rememberImage(userId, imageHash, id) {
      if (!saveImage) throw new Error("image cache is unavailable");
      assert.match(imageHash, /^[a-f0-9]{64}$/);
      images.set(`${userId}:${imageHash}`, id);
    },
    async listResults(userId) {
      return [...questions.values()].filter(row => row.userId === userId && row.result).map(row => row.result);
    },
  };
  const service = createProductionTsLoader()(servicePath);
  const route = createProductionTsLoader({ mocks: {
    "@/lib/auth": { getApiUserId: async (stream) => stream.headers.get("authorization")?.slice(7) || null },
    "@/lib/site-product": passExamProduct,
    "@/lib/passexam": service,
    "@/lib/passexam-store": { passExamStore },
    "../../ai/chat/completions/route": { POST: async outer => {
      const body = await outer.json();
      const stage = body.response_format ? "ocr" : "answer";
      assert.equal(new URL(outer.url).pathname, "/api/ai/chat/completions");
      assert.equal(outer.headers.has("x-wise-provider-key"), false);
      assert.match(outer.headers.get("authorization"), /^Bearer (one|two)$/);
      assert.match(outer.headers.get("x-wise-request-id"), new RegExp(`^passexam_${stage}_[a-f0-9-]{36}$`));
      assert.equal(body.stream, false);
      assert.equal(body.messages[0].role, "system");
      calls.push(stage);
      return model(stage, body.messages[1].content, outer.signal);
    } },
  } })(routePath);
  return { ...route, calls, releases };
}

test("stores original Markdown and avoids a second answer for the same picture or normalized question", async () => {
  let extractions = 0;
  const { POST, GET, calls } = setup((stage, content) => {
    if (stage === "ocr") {
      assert.equal(content[1].type, "image_url");
      assert.equal(content[1].image_url.detail, "high");
      const text = extractions++ === 0 ? question : "原题 请计算 2 + 2。\n* 保留两位小数。";
      return modelReply(JSON.stringify({ questionMarkdown: text }));
    }
    assert.equal(content, question);
    return modelReply(answerMarkdown);
  });

  const first = await POST(request(screenshot(1)));
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("cache-control"), "no-store");
  const original = await first.json();
  assert.equal(original.duplicate, false);
  assert.equal(original.result.questionMarkdown, question);
  assert.equal(original.result.answerMarkdown, answerMarkdown);
  for (const bytes of [screenshot(1), screenshot(2)]) {
    const response = await POST(request(bytes));
    assert.deepEqual(await response.json(), { result: original.result, duplicate: true });
  }
  assert.deepEqual(calls, ["ocr", "answer", "ocr"]);
  assert.deepEqual(await (await GET(request())).json(), { results: [original.result] });
  assert.deepEqual(await (await GET(request(undefined, { user: "two" }))).json(), { results: [] });
});

test("distinguishes fenced code indentation and scopes duplicate detection by account", async () => {
  const snippets = [
    "What is printed?\n```python\nif False:\n  print(1)\nprint(2)\n```",
    "What is printed?\n```python\nif False:\n  print(1)\n  print(2)\n```",
  ];
  let extractions = 0;
  const { POST, calls } = setup((stage) => stage === "ocr"
    ? modelReply(JSON.stringify({ questionMarkdown: snippets[extractions++ % 2] }))
    : modelReply(answerMarkdown));
  for (const [number, user] of [[1, "one"], [2, "one"], [1, "two"]]) {
    const response = await POST(request(screenshot(number), { user }));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).duplicate, false);
  }
  assert.deepEqual(calls, ["ocr", "answer", "ocr", "answer", "ocr", "answer"]);
});

test("concurrent submissions for the same question share one answer claim", { timeout: 2000 }, async () => {
  const started = Promise.withResolvers();
  const completed = Promise.withResolvers();
  const { POST, calls } = setup((stage) => {
    if (stage === "ocr") return modelReply(JSON.stringify({ questionMarkdown: question }));
    started.resolve();
    return completed.promise;
  });
  const first = POST(request(screenshot(1)));
  await started.promise;
  const concurrent = await POST(request(screenshot(2)));
  assert.equal(concurrent.status, 409);
  completed.resolve(modelReply(answerMarkdown));
  assert.equal((await first).status, 200);
  const retried = await POST(request(screenshot(2)));
  assert.equal((await retried.json()).duplicate, true);
  assert.deepEqual(calls, ["ocr", "answer", "ocr", "ocr"]);
});

test("caches only valid no-question output and rejects incomplete model results", async () => {
  let extractions = 0;
  const { POST, calls } = setup(() => [
    modelReply('{"questionMarkdown":null}', "length"),
    modelReply('```json\n{"questionMarkdown":null}\n```'),
  ][extractions++]);
  assert.equal((await POST(request(screenshot(1)))).status, 502);
  assert.deepEqual(await (await POST(request(screenshot(1)))).json(), { result: null, duplicate: false });
  assert.deepEqual(await (await POST(request(screenshot(1)))).json(), { result: null, duplicate: true });
  assert.deepEqual(calls, ["ocr", "ocr"]);
});

test("releases a failed answer and returns the saved result even if image caching fails", async () => {
  let answers = 0;
  const { POST, calls, releases } = setup((stage) => {
    if (stage === "ocr") return modelReply(JSON.stringify({ questionMarkdown: question }));
    return answers++ ? modelReply(answerMarkdown) : Response.json({}, { status: 402 });
  }, { saveImage: false });
  assert.equal((await POST(request(screenshot(1)))).status, 402);
  assert.equal(releases.length, 1);
  const success = await POST(request(screenshot(1)));
  assert.equal(success.status, 200);
  assert.equal((await success.json()).duplicate, false);
  const repeated = await POST(request(screenshot(1)));
  assert.equal(repeated.status, 200);
  assert.equal((await repeated.json()).duplicate, true);
  assert.deepEqual(calls, ["ocr", "answer", "ocr", "answer", "ocr"]);
});

test("uses request cancellation for the model call and releases the answer claim on abort", async () => {
  const controller = new AbortController();
  const { POST, GET, calls, releases } = setup((stage, _content, signal) => {
    if (stage === "ocr") return modelReply(JSON.stringify({ questionMarkdown: question }));
    assert.equal(signal.aborted, false);
    controller.abort();
    assert.equal(signal.aborted, true);
    return modelReply(answerMarkdown);
  });
  const submitted = await POST(request(screenshot(1), { signal: controller.signal }));
  assert.equal(submitted.status, 503);
  assert.deepEqual(await (await GET(request())).json(), { results: [] });
  assert.deepEqual(calls, ["ocr", "answer"]);
  assert.equal(releases.length, 1);
});

test("requires authentication and bounds raw bodies without relying on Content-Length", async () => {
  const { POST, GET, calls } = setup(() => assert.fail("invalid requests must not call the model"));
  assert.equal((await POST(request(screenshot(1), { user: null }))).status, 401);
  assert.equal((await GET(request(undefined, { user: null }))).status, 401);
  assert.equal((await POST(request(screenshot(1), { mime: "image/gif" }))).status, 415);
  assert.equal((await POST(request(screenshot(1), { mime: "image/jpeg" }))).status, 400);

  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) {
      const chunk = new Uint8Array(4 * 1024 * 1024);
      controller.enqueue(chunk);
      controller.enqueue(chunk);
    },
    cancel() { cancelled = true; },
  });
  const response = await POST(request(stream));
  assert.equal(response.status, 413);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(cancelled, true);
  assert.deepEqual(calls, []);
});

test("the PassExam history route uses the same account for web cookies and desktop sessions", async () => {
  const cookieJar = new Map();
  const desktopSessions = new Map();
  const users = new Map([["alice-access", "alice"], ["bob-access", "bob"]]);
  const auth = createProductionTsLoader({ mocks: {
    "cloudflare:workers": { env: { SITE_PRODUCT: "passexam" } },
    "next/headers": { cookies: async () => ({
      get: name => cookieJar.has(name) ? { value: cookieJar.get(name) } : undefined,
      set: (name, value) => cookieJar.set(name, value),
    }) },
    "@/lib/supabase": {
      async getAuthUser(token) {
        const id = users.get(token);
        if (!id) throw new Error("Invalid fixture session.");
        return { id };
      },
      async getProfile(id) {
        return { id, email: `${id}@example.invalid`, locale: "zh", credits: 20 };
      },
      async adminRest(resource, options) {
        if (resource === "desktop_sessions" && options?.method === "POST") {
          const row = JSON.parse(options.body);
          desktopSessions.set(row.token_hash, row.user_id);
          return;
        }
        assert.equal(resource.split("?")[0], "desktop_sessions");
        const tokenHash = new URLSearchParams(resource.split("?")[1]).get("token_hash")?.slice(3);
        return desktopSessions.has(tokenHash) ? [{ user_id: desktopSessions.get(tokenHash) }] : [];
      },
      async refreshSession() { throw new Error("No fixture refresh session."); },
    },
  } })(authPath);
  const aliceResult = { id: "alice-question", questionMarkdown: question, answerMarkdown, createdAt: "2026-11-28T00:00:00Z" };
  const { GET } = createProductionTsLoader({ mocks: {
    "@/lib/auth": auth,
    "@/lib/site-product": passExamProduct,
    "@/lib/passexam": createProductionTsLoader()(servicePath),
    "@/lib/passexam-store": { passExamStore: { listResults: async userId => userId === "alice" ? [aliceResult] : [] } },
    "../../ai/chat/completions/route": { POST: () => assert.fail("reading history must not call a model") },
  } })(routePath);
  const webRequest = () => new Request(`${endpoint}?userId=alice`);

  assert.equal((await GET(webRequest())).status, 401);
  await auth.createSession({ access_token: "alice-access", refresh_token: "alice-refresh", expires_in: 3600 });
  const web = await GET(webRequest());
  assert.equal(web.headers.get("cache-control"), "no-store");
  assert.deepEqual(await web.json(), { results: [aliceResult] });

  const desktopToken = await auth.createApiSession("alice");
  assert.deepEqual(await (await GET(request(undefined, { user: desktopToken }))).json(), { results: [aliceResult] });

  await auth.createSession({ access_token: "bob-access", refresh_token: "bob-refresh", expires_in: 3600 });
  assert.deepEqual(await (await GET(webRequest())).json(), { results: [] });
});
