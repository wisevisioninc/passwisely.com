import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

test("screenshot solve extracts only the programming problem in one model call", async () => {
  const processing = await read("../../electron/ProcessingHelper.ts");

  assert.match(processing, /solveScreenshotProblemHelper/);
  assert.match(processing, /Extract ONLY the programming problem itself/);
  assert.match(processing, /Exclude browser menus, tabs, URLs/);
  assert.match(processing, /parsed.problem_statement/);
  assert.doesNotMatch(processing, /extractScreenshotProblemHelper|Retrying problem recognition/);
  assert.match(processing, /reportsNoProblem/);
  assert.match(processing, /If no programming problem is visible/);
  assert.doesNotMatch(processing, /Extract all text from the image\(s\)/);
});

test("initial processing events are owned by the stable parent view", async () => {
  const [parent, solutions] = await Promise.all([
    read("../../src/_pages/SubscribedApp.tsx"),
    read("../../src/_pages/Solutions.tsx"),
  ]);

  assert.match(parent, /onSolutionStart/);
  assert.match(parent, /onProblemExtracted/);
  assert.match(parent, /onSolutionSuccess/);
  assert.match(parent, /onSolutionError/);
  assert.match(parent, /AI 服务未在规定时间内完成/);
  assert.match(parent, /role="alert"/);
  assert.doesNotMatch(solutions, /onSolutionSuccess/);
  assert.doesNotMatch(solutions, /data\.code\.replace/);
});

test("screenshot preparation encodes only the resized image and fails the whole batch on missing input", async () => {
  const { createProductionTsLoader } = await import("./helpers/production-typescript.mjs");
  const { fileURLToPath } = await import("node:url");
  const calls = [];
  const image = {
    isEmpty: () => false, getSize: () => ({ width: 3840, height: 2160 }),
    toJPEG() { throw new Error("unexpected full-resolution encode"); },
    resize(size) {
      calls.push(size);
      return { toJPEG(quality) { calls.push(quality); return Buffer.from("jpeg"); } };
    },
  };
  const load = createProductionTsLoader({ env: {}, console: { warn() {} }, mocks: {
    electron: { nativeImage: { createFromPath: name => name === "missing" ? { isEmpty: () => true } : image } },
    dotenv: { config() {} },
  } });
  const { ProcessingHelper } = load(fileURLToPath(new URL("../../electron/ProcessingHelper.ts", import.meta.url)));
  const helper = new ProcessingHelper({ getScreenshotHelper: () => ({}) });
  const signal = new AbortController().signal;
  assert.deepEqual(helper.prepareScreenshots(["valid"], signal), [{ data: "anBlZw==", mimeType: "image/jpeg" }]);
  assert.deepEqual(calls, [{ width: 1920, height: 1080, quality: "best" }, 86]);
  assert.throws(() => helper.prepareScreenshots(["valid", "missing"], signal), /第 2 张截图/);
  assert.throws(() => helper.prepareScreenshots(["valid"], AbortSignal.abort()), { name: "AbortError" });
});
