import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createProductionTsLoader } from "./helpers/production-typescript.mjs";

const load = createProductionTsLoader({ env: {}, mocks: {
  "react-syntax-highlighter/dist/esm/styles/prism": { dracula: {} },
} });
const { normalizeSolutionPayload, partialSolution, salvageSolution } =
  load(fileURLToPath(new URL("../../electron/solutionStream.ts", import.meta.url)));
const { default: SolutionPanel } =
  load(fileURLToPath(new URL("../../src/components/Solutions/SolutionPanel.tsx", import.meta.url)));
const panel = data => renderToStaticMarkup(React.createElement(SolutionPanel, { data, language: "python" }));
const answer = {
  code: "return n + 1", time_complexity: "O(1)", space_complexity: "O(1)",
  thoughts: ["Increment the input."], alternatives: [],
};

test("normalization rejects empty or cut-off code, including wrapped placeholders", () => {
  for (const value of [null, undefined, "{}", [], {}]) assert.equal(normalizeSolutionPayload(value), null);
  for (const code of [null, [], "  ", "TODO", "```py\n   \n```", "```python\nreturn n", "~~~~\nreturn n\n~~~"]) {
    assert.equal(normalizeSolutionPayload({ ...answer, code }), null);
    assert.equal(salvageSolution(JSON.stringify({ code })), null);
  }
  for (const code of ["```python\nreturn n + 1\n```", "~~~\r\nreturn n + 1\r\n~~~~"]) {
    assert.deepEqual(normalizeSolutionPayload({ ...answer, code }), answer);
  }
});

test("missing or invalid sections keep the code with a visible incomplete status", () => {
  for (const missing of [
    { time_complexity: " " }, { space_complexity: "未提供" }, { thoughts: [""] },
    { thoughts: "wrong type" }, { thoughts: ["valid", null] },
    { alternatives: undefined }, { alternatives: [false] },
  ]) {
    const result = normalizeSolutionPayload({ ...answer, ...missing });
    assert.equal(result.code, answer.code);
    assert.match(result.notice, /没有返回完整说明/);
    const html = panel(result);
    assert.match(html, /已保留代码 · 解答未完成/);
    assert.ok(html.includes(result.notice));
    assert.doesNotMatch(html, /解答已完成/);
  }
  assert.match(normalizeSolutionPayload({ code: answer.code }, "en-US").notice, /Code retained/);
  assert.equal(normalizeSolutionPayload({ code: answer.code }).time_complexity, "");
});

test("only complete solutions show completion, including a valid empty alternatives list", () => {
  assert.deepEqual(normalizeSolutionPayload(answer), answer);
  assert.match(panel(normalizeSolutionPayload(answer)), /解答已完成/);
  for (const patch of [{ code: " " }, { isStreaming: true }, { error: "Cancelled" }, { notice: "Interrupted" }]) {
    assert.doesNotMatch(panel({ ...answer, ...patch }), /解答已完成/);
  }
});

test("a bad field type or truncated duplicate never becomes a completed code preview", () => {
  const malformed = '{"code":["x"],"thoughts":"a string","alternatives":"a string"}';
  assert.deepEqual(partialSolution(malformed), {});
  assert.equal(salvageSolution(malformed), null);
  assert.equal(salvageSolution('{"code":"old","code":"new'), null);
  assert.equal(salvageSolution('{"code":"print("hello")"'), null);
  assert.equal(salvageSolution('{"code":"print(" hello")"'), null);
});

const { ProcessingHelper } = createProductionTsLoader({ env: {}, mocks: {
  electron: { app: { getAppPath: () => fileURLToPath(new URL("../../", import.meta.url)), getVersion: () => "fixture" } },
  dotenv: { config() {} },
} })(fileURLToPath(new URL("../../electron/ProcessingHelper.ts", import.meta.url)));
const images = [{ data: "aW1hZ2U=", mimeType: "image/jpeg" }];

async function solve(content, finish = "stop", debug = false) {
  const progress = [];
  const helper = new ProcessingHelper({
    getScreenshotHelper: () => ({}),
    getWiseAccessToken: () => "fixture",
    getMainWindow: () => ({
      isDestroyed: () => false,
      webContents: {
        executeJavaScript: async () => "python",
        send(event, value) { if (event === "solution-progress") progress.push(value.data); },
      },
    }),
  });
  let calls = 0;
  helper.openaiClient = { chat: { completions: { create() { calls++; throw new Error("Unexpected retry"); } } } };
  helper.wiseGrpcClient = {
    async streamChat(_body, _options, update) {
      calls++;
      update(content, "fixture");
      if (finish === "disconnect") throw new Error("Connection dropped");
      return { choices: [{ finish_reason: finish, message: { content } }] };
    },
  };
  const signal = new AbortController().signal;
  const result = debug
    ? await helper.processExtraScreenshotsHelper("Increment n", images, "python", "", signal)
    : await helper.solveScreenshotProblemHelper(images, "", signal);
  assert.equal(calls, 1);
  return { result, progress };
}

test("screenshot and debug keep closed fields after a disconnect, token cutoff or malformed stop", async () => {
  const cut = '{"code":"return n + 1","time_complexity":"O(1)","space_complexity":"O(';
  for (const debug of [false, true]) {
    for (const finish of ["disconnect", "length", "stop"]) {
      const { result, progress } = await solve(cut, finish, debug);
      assert.equal(progress.at(-1).space_complexity, "O(");
      assert.equal(result.data.code, answer.code);
      assert.equal(result.data.time_complexity, answer.time_complexity);
      assert.equal(result.data.space_complexity, "");
      assert.ok(result.data.notice);
      const html = panel(result.data);
      assert.ok(html.includes(result.data.notice));
      assert.doesNotMatch(html, /解答已完成/);
    }
  }
});

test("a missing screenshot summary retains the answer, but blank or unfinished code never succeeds", async () => {
  const { result } = await solve(JSON.stringify(answer));
  assert.equal(result.data.code, answer.code);
  assert.match(result.data.notice, /题面摘要/);
  assert.doesNotMatch(panel(result.data), /解答已完成/);
  for (const raw of ["", "null", '{"code":"return n', '{"code":" ","problem_statement":"Increment n"}']) {
    const { result } = await solve(raw);
    assert.equal(result.success, false);
    assert.equal(result.data, undefined);
    assert.ok(result.error);
  }
  const complete = await solve(JSON.stringify({ ...answer, problem_statement: "Increment n." }));
  assert.equal(complete.result.data.notice, undefined);
  assert.match(panel(complete.result.data), /解答已完成/);
});
