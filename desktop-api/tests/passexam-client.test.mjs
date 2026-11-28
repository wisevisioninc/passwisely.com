import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createProductionTsLoader } from "./helpers/production-typescript.mjs";

const source = name => fileURLToPath(new URL(`../../electron/${name}`, import.meta.url));
const load = createProductionTsLoader({ env: {} });
const { PassExamCaptureSession } = load(source("passexam/captureSession.ts"));
const image = { bytes: Buffer.from("local screenshot fixture"), mediaType: "image/png" };
const settle = () => new Promise(resolve => setImmediate(resolve));
const examApi = "https://exam.example.invalid/api";
const wiseApi = "https://wise.example.invalid/api";
const sharedExamApi = "https://passwisely.com/passexam/api";
const isIdentityCheck = url => url === `${examApi}/passexam/product`;
const encryptedSession = token => JSON.stringify({ encryptedToken: Buffer.from(`encrypted:${token}`).toString("base64") });
const passExamStorage = api => `/fixture-only/account-passexam-${createHash("sha256").update(api).digest("hex")}.json`;
const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: input => Buffer.from(`encrypted:${input}`),
  decryptString: input => input.toString().replace(/^encrypted:/, ""),
};

test("PassExam accepts only an explicit API base and packaged configuration ignores development overrides", () => {
  const fixture = createProductionTsLoader({
    env: { PASSWISELY_API_URL: wiseApi, PASSEXAM_API_URL: "http://127.0.0.1:4389/api/" },
    mocks: { "node:fs": { readFileSync: () => JSON.stringify({ apiBase: examApi }) } },
  });
  const { getPassExamApiBase, validatePassExamApiBase } = fixture(source("passexam/serviceEndpoint.ts"));
  assert.equal(getPassExamApiBase(true), examApi);
  assert.equal(getPassExamApiBase(false), "http://127.0.0.1:4389/api");
  assert.equal(validatePassExamApiBase("HTTPS://EXAM.EXAMPLE.INVALID:443/api/"), examApi);
  assert.equal(validatePassExamApiBase("HTTPS://PASSWISELY.COM:443/passexam/api/"), sharedExamApi);
  assert.equal(validatePassExamApiBase("https://passexam.passwisely.com/api"), "https://passexam.passwisely.com/api");
  for (const value of ["", "http://127.0.0.1/api", "http://exam.example.invalid/api", "https://example.invalid",
    "https://name:password@example.invalid/api", "https://exam.example.invalid/api?", "https://exam.example.invalid/api#",
    "https://passwisely.com/api", "https://passwisely.com/passexam/../api", "https://passwisely.com:444/passexam/api",
    "https://passwisely.com./api", "https://www.passwisely.com/api", "https://passwisely.cn/api", "https://api.passwisely.com/api"]) {
    assert.throws(() => validatePassExamApiBase(value), /PassExam|PASSEXAM/);
  }
  const onlyWise = createProductionTsLoader({
    env: { PASSWISELY_API_URL: wiseApi },
    mocks: { "node:fs": { readFileSync: () => { throw new Error("missing"); } } },
  })(source("passexam/serviceEndpoint.ts"));
  assert.throws(() => onlyWise.getPassExamApiBase(false), /PassExam/);
});

test("PassExam's packaged shared-site endpoint keeps desktop calls and account links under /passexam", async t => {
  const sessionFile = passExamStorage(sharedExamApi);
  let stored = "{}";
  const fixture = createProductionTsLoader({
    env: { PASSWISELY_API_URL: wiseApi, PASSEXAM_API_URL: examApi },
    mocks: {
      electron: { app: { getPath: () => "/fixture-only" }, safeStorage },
      "node:fs": {
        readFileSync(file) {
          if (file.endsWith("/service-config.json")) return JSON.stringify({ apiBase: sharedExamApi });
          assert.equal(file, sessionFile);
          return stored;
        },
        mkdirSync() {},
        chmodSync() {},
        writeFileSync(file, data) { assert.equal(file, sessionFile); stored = data; },
      },
    },
  });
  const { getPassExamApiBase } = fixture(source("passexam/serviceEndpoint.ts"));
  const { AccountService } = fixture(source("account.ts"));
  const user = { id: "exam-user", email: "practice@example.invalid", locale: "en", credits: 20 };
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    const authorization = new Headers(init.headers).get("authorization");
    calls.push([url, init.method || "GET", authorization]);
    if (url === `${sharedExamApi}/passexam/product`) return Response.json({ product: "passexam" });
    if (url === `${sharedExamApi}/auth/login`) return Response.json({ user, token: "exam-session" });
    if (url === `${sharedExamApi}/desktop/passexam`) return Response.json({ results: [] });
    assert.fail(`Unexpected desktop request ${url}`);
  });
  const account = new AccountService(undefined, getPassExamApiBase(true));
  assert.equal(account.getAccountUrl(), "https://passwisely.com/passexam/dashboard");
  assert.deepEqual(await account.login(user.email, "fixture1234"), { success: true, user });
  const signal = new AbortController().signal;
  assert.deepEqual(await account.getPassExamResults(signal), []);
  assert.equal(await account.uploadPassExamScreenshot(image, signal), "accepted");
  const productCheck = [`${sharedExamApi}/passexam/product`, "GET", null];
  assert.deepEqual(calls, [
    productCheck, [`${sharedExamApi}/auth/login`, "POST", null],
    productCheck, [`${sharedExamApi}/desktop/passexam`, "GET", "Bearer exam-session"],
    productCheck, [`${sharedExamApi}/desktop/passexam`, "POST", "Bearer exam-session"],
  ]);
});

test("PassExam reads only endpoint-bound encrypted sessions and rejects a mismatched server", async t => {
  const secondApi = "https://second.example.invalid/training/api";
  const files = {
    [passExamStorage(examApi)]: encryptedSession("exam-session"),
    [passExamStorage(secondApi)]: '{"plainToken":"unsafe-session"}',
    "/fixture-only/account.json": encryptedSession("wise-session"),
  };
  const reads = [];
  const fixture = createProductionTsLoader({
    env: { PASSWISELY_API_URL: wiseApi },
    mocks: {
      electron: { app: { getPath: () => "/fixture-only" }, safeStorage },
      "node:fs": { readFileSync(file) { reads.push(file); return files[file] ?? "{}"; } },
    },
  });
  const { AccountService } = fixture(source("account.ts"));
  const exam = new AccountService(undefined, examApi);
  const other = new AccountService(undefined, secondApi);
  assert.equal(exam.getToken(), "exam-session");
  assert.equal(other.getToken(), "");
  assert.deepEqual(reads, [passExamStorage(examApi), passExamStorage(secondApi)]);
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push({ url, init });
    return Response.json({ product: "passwisely" });
  });
  const signIn = await exam.login("practice@example.invalid", "fixture1234");
  assert.equal(signIn.success, false);
  assert.equal(signIn.errorCode, "passexam_wrong_service");
  await assert.rejects(exam.getPassExamResults(new AbortController().signal), /PassExam/);
  await assert.rejects(exam.uploadPassExamScreenshot(image, new AbortController().signal), /PassExam/);
  assert.equal(requests.length, 3);
  for (const { url, init } of requests) {
    assert.equal(url, `${examApi}/passexam/product`);
    assert.equal(init.body, undefined);
    assert.equal(new Headers(init.headers).has("authorization"), false);
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
  }
});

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
      return upload ? upload(nextImage, signal) : "accepted";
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

test("PassExam resumes at the next regular capture after a temporary upload failure", async () => {
  const outcomes = ["retry-next-capture", "accepted"];
  const f = captureFixture({ upload: async () => outcomes.shift() });
  f.session.start(17);
  await settle();
  assert.equal(f.session.displayId, 17);
  assert.match(f.statuses.at(-1), /下次采集继续/);
  await f.advance(59_999);
  assert.equal(f.uploads.length, 1);
  await f.advance(1);
  assert.equal(f.captures.length, 2);
  assert.equal(f.uploads.length, 2);
  assert.equal(f.statuses.at(-1), "采集中");
  f.session.stop();
});

test("PassExam stops a run when a terminal upload cannot proceed", async () => {
  const f = captureFixture({ upload: async () => { throw new Error("No credits"); } });
  f.session.start(17);
  await settle();
  assert.equal(f.session.displayId, undefined);
  assert.match(f.statuses.at(-1), /上传失败，已停止/);
  await f.advance(120_000);
  assert.equal(f.uploads.length, 1);
});

test("PassExam uploads raw image data with account authorization and skips a pending response", async t => {
  const fixture = createProductionTsLoader({
    env: {},
    mocks: {
      electron: { app: { getPath: () => "/fixture-only" }, safeStorage },
      "node:fs": { readFileSync: () => encryptedSession("fixture-session") },
    },
  });
  const { AccountService } = fixture(source("account.ts"));
  const account = new AccountService(undefined, examApi);
  const signal = new AbortController().signal;
  const result = { id: "question-1", questionMarkdown: "1. Line one\n   Line two", answerMarkdown: "Line three", createdAt: "2024-01-01T00:00:00.000Z" };
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (isIdentityCheck(url)) return Response.json({ product: "passexam" });
    requests.push({ url, init });
    if (init.method === "POST") return Response.json({ code: "PENDING" }, { status: 409 });
    return Response.json({ results: [result] });
  });
  assert.equal(await account.uploadPassExamScreenshot(image, signal), "accepted");
  assert.deepEqual(await account.getPassExamResults(signal), [result]);
  assert.equal(requests.length, 2);
  for (const { url, init } of requests) {
    assert.equal(url, `${examApi}/desktop/passexam`);
    assert.equal(init.redirect, "error");
    assert.equal(init.headers.get("authorization"), "Bearer fixture-session");
  }
  assert.equal(requests[0].init.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(requests[0].init.body), image.bytes);
});

test("PassExam classifies only transient upload failures as retryable", async t => {
  const fixture = createProductionTsLoader({
    env: {},
    mocks: {
      electron: { app: { getPath: () => "/fixture-only" }, safeStorage },
      "node:fs": { readFileSync: () => encryptedSession("fixture-session") },
    },
  });
  const { AccountService } = fixture(source("account.ts"));
  const account = new AccountService(undefined, examApi);
  const controller = new AbortController();
  const responses = [
    () => Response.json({}, { status: 503 }),
    () => Response.json({}, { status: 429 }),
    () => { throw new TypeError("Network unavailable"); },
    () => { throw new DOMException("Request timed out", "TimeoutError"); },
    () => Response.json({ error: "No credits" }, { status: 402 }),
    () => { controller.abort(); throw new TypeError("Aborted"); },
  ];
  t.mock.method(globalThis, "fetch", async url => isIdentityCheck(url) ? Response.json({ product: "passexam" }) : responses.shift()());
  for (let attempt = 0; attempt < 4; attempt++) {
    assert.equal(await account.uploadPassExamScreenshot(image, controller.signal), "retry-next-capture");
  }
  await assert.rejects(account.uploadPassExamScreenshot(image, controller.signal), /No credits/);
  await assert.rejects(account.uploadPassExamScreenshot(image, controller.signal), { name: "AbortError" });
});

function trayFixture(t, { signedIn = false, fetch } = {}) {
  const app = Object.assign(new EventEmitter(), {
    setName() {}, setPath() {}, quit() {}, getPath: () => "/fixture-only", requestSingleInstanceLock: () => true,
    whenReady: async () => {},
  });
  const powerMonitor = Object.assign(new EventEmitter(), { getSystemIdleState: () => "active" });
  const display = { id: 11, label: "练习显示器", size: { width: 1920, height: 1080 }, scaleFactor: 1 };
  const screen = Object.assign(new EventEmitter(), { getAllDisplays: () => [display], getPrimaryDisplay: () => display });
  const prompts = [], captures = [], statuses = [], requests = [], panels = [], handlers = new Map();
  let savedAccount = signedIn ? encryptedSession("fixture-session") : "{}";
  let trayMenu;
  class Tray extends EventEmitter {
    isDestroyed() { return false; }
    setImage() {}
    setTitle() {}
    setToolTip(message) { statuses.push(message); }
    setContextMenu(menu) { trayMenu = menu; }
    popUpContextMenu() {}
  }
  class BrowserWindow extends EventEmitter {
    messages = [];
    webContents = Object.assign(new EventEmitter(), {
      mainFrame: {},
      setWindowOpenHandler() {},
      send: (...args) => this.messages.push(args),
    });
    shown = false;
    closed = false;

    constructor(options) {
      super();
      this.options = options;
      panels.push(this);
    }
    async loadFile(file) {
      this.file = file;
      this.emit("ready-to-show");
    }
    show() { this.shown = true; }
    hide() { this.shown = false; }
    focus() {}
    close() { this.closed = true; this.shown = false; this.emit("closed"); }
    isDestroyed() { return this.closed; }
  }
  const fixture = createProductionTsLoader({
    env: { PASSEXAM_API_URL: examApi, PASSWISELY_API_URL: wiseApi },
    mocks: {
      electron: {
        app, BrowserWindow, Tray, powerMonitor, screen,
        ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
        Menu: { buildFromTemplate: items => items }, nativeImage: { createFromBitmap() {} },
        systemPreferences: { getMediaAccessStatus: () => "granted" },
        dialog: { showMessageBox: options => new Promise(resolve => prompts.push({ options, resolve })), showErrorBox: assert.fail },
        desktopCapturer: { async getSources(options) {
          captures.push(options);
          return [{ display_id: "11", thumbnail: { isEmpty: () => false, toPNG: () => image.bytes } }];
        } },
        safeStorage,
      },
      "node:fs": {
        mkdirSync() {},
        readFileSync(file) { assert.equal(file, passExamStorage(examApi)); return savedAccount; },
        writeFileSync(file, data) { assert.equal(file, passExamStorage(examApi)); savedAccount = data; },
        chmodSync() {},
        unlinkSync() { savedAccount = "{}"; },
      },
    },
  });
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (isIdentityCheck(url)) return Response.json({ product: "passexam" });
    requests.push({ url, init });
    return fetch ? fetch(url, init) : Response.json({ result: null, duplicate: false });
  });
  fixture(source("passexam/main.ts"));
  t.after(() => app.emit("before-quit"));
  return {
    app, screen, display, powerMonitor, prompts, captures, statuses, requests, panels,
    entry: label => trayMenu.find(item => item.label === label),
    get savedAccount() { return JSON.parse(savedAccount); },
    async invoke(panel, name, ...args) {
      return handlers.get(`passexam:${name}`)({
        sender: panel.webContents,
        senderFrame: panel.webContents.mainFrame,
      }, ...args);
    },
  };
}

test("a saved account automatically captures the primary display and manual restart retains consent guards", {
  skip: !["darwin", "win32"].includes(process.platform),
}, async t => {
  const f = trayFixture(t, { signedIn: true });
  await settle();
  assert.equal(f.panels.length, 0);
  assert.equal(f.captures.length, 1);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].url, `${examApi}/desktop/passexam`);
  assert.equal(f.entry("结束本次采集").enabled, true);
  f.entry("结束本次采集").click();
  assert.equal(f.entry("开始采集").enabled, true);

  const start = () => f.entry("开始采集").submenu[0].click();
  start();
  assert.match(f.prompts[0].options.detail, /https:\/\/exam\.example\.invalid\/api.*大模型/);
  f.powerMonitor.emit("lock-screen");
  f.prompts[0].resolve({ response: 1 });
  await settle();
  assert.equal(f.captures.length, 1);
  f.powerMonitor.emit("unlock-screen");
  start();
  f.prompts[1].resolve({ response: 0 });
  await settle();
  assert.equal(f.captures.length, 1);
  start();
  assert.equal(f.entry("结束本次采集").enabled, true);
  f.entry("结束本次采集").click();
  f.prompts[2].resolve({ response: 1 });
  await settle();
  assert.equal(f.captures.length, 1);
  assert.match(f.statuses.at(-1), /本次采集已结束/);
  assert.equal(f.entry("结束本次采集").enabled, false);
  start();
  f.prompts[3].resolve({ response: 1 });
  await settle();
  // Restarting inside the one-minute window schedules rather than duplicates a capture.
  assert.equal(f.captures.length, 1);
  assert.equal(f.requests.length, 1);
  assert.match(f.statuses.at(-1), /采集中/);
  assert.equal(f.entry("结束本次采集").enabled, true);
  f.screen.emit("display-removed", {}, f.display);
  assert.match(f.statuses.at(-1), /显示器已断开，已停止/);
  assert.equal(f.entry("结束本次采集").enabled, false);
});

for (const mode of ["login", "register"]) test(`PassExam ${mode} hides the panel and starts primary-display capture`, {
  skip: !["darwin", "win32"].includes(process.platform),
}, async t => {
  const accountEmail = "practice@example.invalid";
  const f = trayFixture(t, { fetch: async () => Response.json({ token: "fixture-session", user: { email: accountEmail } }) });
  await settle();
  assert.equal(f.panels.length, 1);
  const [panel] = f.panels;
  assert.match(panel.file, /passexam\/window\.html$/);
  assert.equal(panel.shown, true);
  assert.equal(panel.options.title, "PassExam");
  assert.deepEqual(panel.options.webPreferences, {
    preload: panel.options.webPreferences.preload, sandbox: true, contextIsolation: true, nodeIntegration: false,
  });
  assert.equal(f.entry("开始采集").enabled, false);
  assert.equal(await f.invoke(panel, "is-signed-in"), false);

  const password = "fixture1234";
  assert.deepEqual(await f.invoke(panel, "authenticate", mode, accountEmail, password), { success: true });
  await settle();
  assert.equal(panel.closed, false);
  assert.equal(panel.shown, false);
  assert.equal(f.requests.length, 2);
  assert.equal(f.requests[0].url, `${examApi}/auth/${mode}`);
  assert.equal(f.requests[0].init.redirect, "error");
  assert.deepEqual(JSON.parse(f.requests[0].init.body), {
    email: accountEmail, password, locale: mode === "register" ? "zh" : "en", client: "desktop",
  });
  assert.equal(f.requests[1].url, `${examApi}/desktop/passexam`);
  assert.equal(f.requests[1].init.method, "POST");
  assert.deepEqual(Buffer.from(f.requests[1].init.body), image.bytes);
  assert.equal(typeof f.savedAccount.encryptedToken, "string");
  assert.equal(f.savedAccount.plainToken, undefined);
  assert.match(f.statuses.at(-1), /采集中/);
  assert.equal(f.entry("开始采集").enabled, false);
  assert.equal(f.entry("结束本次采集").enabled, true);
  assert.equal(f.captures.length, 1);
  assert.equal(f.prompts.length, 0);
  f.entry("查看结果…").click();
  assert.equal(f.panels.length, 1);
  assert.equal(panel.shown, true);
  assert.equal(panel.closed, false);
  assert.deepEqual(panel.messages.at(-1), ["passexam:show-results"]);
});

test("PassExam login rejects passwords outside 8–32 characters before any network request", {
  skip: !["darwin", "win32"].includes(process.platform),
}, async t => {
  const f = trayFixture(t);
  await settle();
  const [panel] = f.panels;
  for (const password of ["a".repeat(7), "a".repeat(33)]) {
    assert.deepEqual(
      await f.invoke(panel, "authenticate", "login", "practice@example.invalid", password),
      { success: false, message: "登录密码须为 8 至 32 个字符。" },
    );
  }
  assert.equal(f.requests.length, 0);
  assert.equal(f.captures.length, 0);
});

test("PassExam registration enforces 8–32 characters with a letter and number before any network request", {
  skip: !["darwin", "win32"].includes(process.platform),
}, async t => {
  const f = trayFixture(t);
  await settle();
  const [panel] = f.panels;
  for (const password of ["a1".concat("x".repeat(5)), "a1".concat("x".repeat(31)), "abcdefgh", "12345678"]) {
    assert.deepEqual(
      await f.invoke(panel, "authenticate", "register", "practice@example.invalid", password),
      { success: false, message: "注册密码须为 8 至 32 个字符，且包含字母和数字。" },
    );
  }
  assert.equal(f.requests.length, 0);
  assert.equal(f.captures.length, 0);
});

test("closing the registration panel aborts the request and prevents a late token from enabling capture", {
  skip: !["darwin", "win32"].includes(process.platform),
}, async t => {
  let finishRegistration;
  const f = trayFixture(t, { fetch: () => new Promise(resolve => { finishRegistration = resolve; }) });
  await settle();
  f.panels[0].close();
  f.app.emit("second-instance");
  assert.equal(f.panels.length, 2);
  const newPanel = f.panels[1];
  const pending = f.invoke(newPanel, "authenticate", "register", "practice@example.invalid", "fixture1234");
  await settle();
  newPanel.close();
  assert.equal(f.requests[0].init.signal.aborted, true);
  finishRegistration(Response.json({ token: "fixture-session", user: { email: "practice@example.invalid" } }));
  assert.equal((await pending).success, false);
  assert.deepEqual(f.savedAccount, {});
  assert.equal(f.entry("开始采集").enabled, false);
  assert.equal(f.captures.length, 0);
});
