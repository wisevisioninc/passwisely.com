import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import ts from "typescript";
const source = await readFile(new URL("../lib/model-fetch.ts", import.meta.url), "utf8");
const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { fetchModelProvider } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`);

test("Qwen uses loopback connection-aware transport, with one total budget", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => { calls.push({ url, init }); return new Response('{}'); });
  await fetchModelProvider("qwen", "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions", { method: "POST", headers: { authorization: "Bearer fixture" }, body: '{}' }, 120_000);
  assert.equal(calls[0].url, "http://127.0.0.1:3013/internal/qwen/chat/completions");
  assert.equal(calls[0].init.headers.get("x-qwen-total-timeout-ms"), "90000");
  assert.equal(calls[0].init.headers.get("authorization"), "Bearer fixture");
  assert.equal(calls.length, 1);
});

test("no website retry restarts the total budget; cancellation is retained", async t => {
  let attempts = 0;
  const abort = new AbortController(); abort.abort();
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    attempts++;
    assert.equal(init.signal.aborted, true);
    throw new Error("cancelled");
  });
  assert.equal(await fetchModelProvider("qwen", "unused", { signal: abort.signal }, 90_000), null);
  assert.equal(attempts, 1);
});

test("OpenAI/WisePA and Kimi keep their existing destinations and budget", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => { calls.push({ url, init }); return new Response('{}'); });
  for (const provider of ["openai", "kimi"]) await fetchModelProvider(provider, `https://${provider}.example/v1`, {}, 120_000);
  assert.deepEqual(calls.map(c => c.url), ["https://openai.example/v1", "https://kimi.example/v1"]);
  assert.ok(calls.every(c => !c.init.headers.has("x-qwen-total-timeout-ms")));
});

test("Kimi on the Moonshot origin uses the pooled loopback transport", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => { calls.push({ url, init }); return new Response('{}'); });
  await fetchModelProvider("kimi", "https://api.moonshot.cn/v1/chat/completions", { method: "POST", headers: { authorization: "Bearer fixture" }, body: '{}' }, 90_000);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://127.0.0.1:3013/internal/kimi/chat/completions");
  assert.equal(calls[0].init.headers.get("x-wise-total-timeout-ms"), "90000");
  assert.equal(calls[0].init.headers.get("authorization"), "Bearer fixture");
});

test("PassExam sends Kimi requests directly without using the PassWisely relay or following redirects", async t => {
  const origin = "https://api.moonshot.cn/v1/chat/completions";
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push([url, init.redirect, init.headers.get("x-wise-total-timeout-ms")]);
    return new Response(null, { status: 307, headers: { location: "https://redirect.example.invalid" } });
  });
  const response = await fetchModelProvider("kimi", origin, {}, 90_000, "passexam");
  assert.equal(response.status, 307);
  assert.deepEqual(calls, [[origin, "manual", null]]);
});

test("Kimi falls back to the direct origin only when the loopback process is unreachable", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, body: init.body, budget: init.headers.get("x-wise-total-timeout-ms") });
    if (calls.length === 1) throw new TypeError("fetch failed");
    return new Response('{"ok":true}');
  });
  const response = await fetchModelProvider("kimi", "https://api.moonshot.cn/v1/chat/completions", { method: "POST", headers: { authorization: "Bearer fixture" }, body: '{"model":"kimi-k3.1-pro"}' }, 90_000);
  assert.equal(await response.text(), '{"ok":true}');
  assert.deepEqual(calls.map(c => c.url), ["http://127.0.0.1:3013/internal/kimi/chat/completions", "https://api.moonshot.cn/v1/chat/completions"]);
  assert.equal(calls[1].body, '{"model":"kimi-k3.1-pro"}');
  assert.equal(calls[1].budget, null);
});

test("a cancelled Kimi request is not retried on the direct origin", async t => {
  let attempts = 0;
  const abort = new AbortController(); abort.abort();
  t.mock.method(globalThis, "fetch", async () => { attempts++; throw new Error("cancelled"); });
  assert.equal(await fetchModelProvider("kimi", "https://api.moonshot.cn/v1/chat/completions", { signal: abort.signal }, 90_000), null);
  assert.equal(attempts, 1);
});

test("only a missing local Kimi handler falls back after a 404, preserving the request deadline", async t => {
  const origin = "https://api.moonshot.cn/v1/chat/completions";
  const calls = [];
  let body = '{"error":"Not found"}';
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, signal: init.signal });
    if (url === origin) return new Response("ok");
    return new Response(body, { status: 404, headers: { "content-type": "application/json" } });
  });
  const result = await fetchModelProvider("kimi", origin, { method: "POST", body: "{}" }, 90_000);
  assert.equal(await result.text(), "ok");
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, origin);
  assert.equal(calls[0].signal, calls[1].signal);
  body = '{"error":{"message":"Model not found"}}';
  const upstream = await fetchModelProvider("kimi", origin, {}, 90_000);
  assert.equal(upstream.status, 404);
  assert.equal(await upstream.text(), body);
  assert.equal(calls.length, 3);
});
