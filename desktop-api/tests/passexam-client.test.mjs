import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createProductionTsLoader } from "./helpers/production-typescript.mjs";

const source = name => fileURLToPath(new URL(`../../electron/${name}`, import.meta.url));
const load = createProductionTsLoader({ env: {} });
const { PassExamCaptureSession } = load(source("passexam/captureSession.ts"));
const image = { bytes: Buffer.from("local screenshot fixture"), mediaType: "image/png" };
const settle = () => new Promise(resolve => setImmediate(resolve));

function captureFixture({ capture, upload } = {}) {
  const captures = [], uploads = [], statuses = [];
  const timers = new Map();
  let now = 0, nextTimer = 0;
  const session = new PassExamCaptureSession({
    capture: async (displayId, signal) => {
      captures.push({ displayId, signal });
      return capture ? capture(displayId, signal) : image;
    },
    upload: async (nextImage, signal) => {
      uploads.push({ image: nextImage, signal });
      await upload?.(nextImage, signal);
    },
    onStatus: status => statuses.push(status),
    now: () => now,
    schedule(callback, delay) {
      const id = ++nextTimer;
      timers.set(id, { callback, at: now + delay });
      return id;
    },
    cancel: id => timers.delete(id),
  });
  async function advance(ms) {
    now += ms;
    for (const [id, timer] of timers) {
      if (timer.at <= now) {
        timers.delete(id);
        timer.callback();
      }
    }
    await settle();
  }
  return { session, captures, uploads, statuses, advance };
}

test("PassExam does not capture until started and enforces one minute across restarts", async () => {
  const f = captureFixture();
  await f.advance(60_000);
  assert.equal(f.captures.length, 0);
  assert.equal(f.session.start(17), true);
  assert.equal(f.session.start(23), false);
  await settle();
  f.session.stop();
  assert.equal(f.session.start(29), true);
  await f.advance(59_999);
  assert.deepEqual(f.captures.map(capture => capture.displayId), [17]);
  await f.advance(1);
  assert.deepEqual(f.captures.map(capture => capture.displayId), [17, 29]);
  assert.equal(f.uploads.length, 2);
  f.session.stop();
  await f.advance(60_000);
  assert.equal(f.captures.length, 2);
});

test("stopping PassExam while an image is being captured prevents it from being uploaded", async () => {
  let finishCapture;
  const f = captureFixture({ capture: () => new Promise(resolve => { finishCapture = resolve; }) });
  f.session.start(17);
  f.session.stop("屏幕已锁定，已停止");
  assert.equal(f.captures[0].signal.aborted, true);
  assert.equal(f.session.start(29), false);
  finishCapture(image);
  await settle();
  assert.equal(f.uploads.length, 0);
  assert.equal(f.statuses.at(-1), "屏幕已锁定，已停止");
  await f.advance(120_000);
  assert.equal(f.captures.length, 1);
});

test("PassExam waits for an upload in flight and aborts it on stop", async () => {
  let finishUpload;
  const f = captureFixture({ upload: () => new Promise(resolve => { finishUpload = resolve; }) });
  f.session.start(17);
  await settle();
  await f.advance(120_000);
  assert.equal(f.captures.length, 1);
  assert.equal(f.uploads.length, 1);
  f.session.stop();
  assert.equal(f.uploads[0].signal.aborted, true);
  finishUpload();
  await settle();
  await f.advance(60_000);
  assert.equal(f.captures.length, 1);
});

test("PassExam uploads raw image data with account authorization and skips a pending response", async t => {
  const fixture = createProductionTsLoader({
    env: {},
    mocks: {
      electron: { app: { getPath: () => "/fixture-only" }, safeStorage: { isEncryptionAvailable: () => false } },
      "node:fs": { readFileSync: () => '{"plainToken":"fixture-session"}' },
    },
  });
  const { AccountService } = fixture(source("account.ts"));
  const account = new AccountService();
  const signal = new AbortController().signal;
  const result = { id: "question-1", questionMarkdown: "1. Line one\n   Line two", answerMarkdown: "Line three", createdAt: "2024-01-01T00:00:00.000Z" };
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push({ url, init });
    if (init.method === "POST") return Response.json({ code: "PENDING" }, { status: 409 });
    return Response.json({ results: [result] });
  });
  await account.uploadPassExamScreenshot(image, signal);
  assert.deepEqual(await account.getPassExamResults(signal), [result]);
  assert.equal(requests.length, 2);
  for (const { url, init } of requests) {
    assert.equal(url, "https://passwisely.cn/api/desktop/passexam");
    assert.equal(init.redirect, "error");
    assert.equal(init.headers.get("authorization"), "Bearer fixture-session");
  }
  assert.equal(requests[0].init.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(requests[0].init.body), image.bytes);
});

test("production tray requires explicit consent to upload and a lock during consent prevents capture", {
  skip: !["darwin", "win32"].includes(process.platform),
}, async t => {
  const app = Object.assign(new EventEmitter(), {
    setName() {}, setPath() {}, quit() {}, getPath: () => "/fixture-only", requestSingleInstanceLock: () => true,
    whenReady: async () => {},
  });
  const powerMonitor = Object.assign(new EventEmitter(), { getSystemIdleState: () => "active" });
  const display = { id: 11, label: "练习显示器", size: { width: 1920, height: 1080 }, scaleFactor: 1 };
  const screen = Object.assign(new EventEmitter(), { getAllDisplays: () => [display] });
  const prompts = [], captures = [], statuses = [], uploads = [];
  let trayMenu;
  class Tray extends EventEmitter {
    isDestroyed() { return false; }
    setImage() {}
    setTitle() {}
    setToolTip(message) { statuses.push(message); }
    setContextMenu(menu) { trayMenu = menu; }
  }
  const fixture = createProductionTsLoader({
    env: {},
    mocks: {
      electron: {
        app, Tray, powerMonitor, screen,
        BrowserWindow: class { constructor() { assert.fail("Window opened before user selected it."); } },
        ipcMain: { handle() {} },
        Menu: { buildFromTemplate: items => items }, nativeImage: { createFromBitmap() {} },
        systemPreferences: { getMediaAccessStatus: () => "granted" },
        dialog: { showMessageBox: options => new Promise(resolve => prompts.push({ options, resolve })), showErrorBox: assert.fail },
        desktopCapturer: { async getSources(options) {
          captures.push(options);
          return [{ display_id: "11", thumbnail: { isEmpty: () => false, toPNG: () => image.bytes } }];
        } },
        safeStorage: { isEncryptionAvailable: () => false },
      },
      "node:fs": { mkdirSync() {}, readFileSync: () => '{"plainToken":"fixture-session"}' },
    },
  });
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    uploads.push(init);
    return Response.json({ result: null, duplicate: false });
  });
  fixture(source("passexam/main.ts"));
  await settle();
  t.after(() => app.emit("before-quit"));
  assert.equal(captures.length, 0);
  const start = () => trayMenu.find(entry => entry.label === "开始采集").submenu[0].click();
  start();
  assert.match(prompts[0].options.detail, /https:\/\/passwisely\.cn\/api.*大模型/);
  powerMonitor.emit("lock-screen");
  prompts[0].resolve({ response: 1 });
  await settle();
  assert.equal(captures.length, 0);
  powerMonitor.emit("unlock-screen");
  start();
  prompts[1].resolve({ response: 0 });
  await settle();
  assert.equal(captures.length, 0);
  start();
  prompts[2].resolve({ response: 1 });
  await settle();
  assert.equal(captures.length, 1);
  assert.equal(uploads.length, 1);
  assert.match(statuses.at(-1), /采集中/);
  screen.emit("display-removed", {}, display);
  assert.match(statuses.at(-1), /显示器已断开，已停止/);
});
