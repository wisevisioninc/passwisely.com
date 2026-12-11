import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Component } from "react";
import { lazyComponents } from "./helpers/lazy-components.mjs";
import { createProductionTsLoader } from "../../desktop-api/tests/helpers/production-typescript.mjs";

const website = new URL("../", import.meta.url);
const downloadManifest = JSON.parse(readFileSync(new URL("lib/download-artifacts.json", website), "utf8"));
const noop = () => {};
const cleanups = new WeakMap();
const user = (id = "account-a", credits = 220) => ({ id, email: `${id}@example.invalid`, locale: "en", credits,
  creditBalance: { balance: credits, permanentBalance: 20, expiringBalance: credits - 20, nextExpiry: credits > 20 ? "2026-11-19T09:00:00Z" : null } });
const zero = { recordedRequests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, creditsDebited: 0, creditsRefunded: 0, netCreditsUsed: 0 };
function report(days = 30, account = user(), totals = zero) {
  const end = new Date("2026-10-21T13:00:00Z");
  const start = Date.UTC(2026, 9, 21) - (days - 1) * 86400000;
  const daily = Array.from({ length: days }, (_, i) => ({ ...zero, ...(i === days - 1 ? totals : {}), date: new Date(start + i * 86400000).toISOString().slice(0, 10) }));
  return { user: account, period: { days, timeZone: "UTC", from: new Date(start).toISOString(), to: end.toISOString() }, summary: totals, daily,
    recent: { items: [], nextCursor: null }, coverage: { requests: "recorded_events", tokens: "reported_only", credits: "ledger", audioMinutes: false } };
}
const passExamPage = (results, nextCursor = null) => Response.json({ results, nextCursor });
function walk(tree, predicate, found = []) {
  if (Array.isArray(tree)) { for (const item of tree) walk(item, predicate, found); return found; }
  if (!tree || typeof tree !== "object") return found;
  if (predicate(tree)) found.push(tree);
  walk(tree.props?.children, predicate, found); return found;
}
function text(tree) {
  if (Array.isArray(tree)) return tree.map(text).join(" ");
  return tree && typeof tree === "object" ? text(tree.props?.children) : tree == null || typeof tree === "boolean" ? "" : String(tree);
}
const element = (tree, name) => { const value = walk(tree, e => e.type?.name === name)[0]; assert.ok(value, `Missing ${name}`); return value; };
const button = (tree, label) => { const value = walk(tree, e => e.type === "button" && text(e).trim() === label)[0]; assert.ok(value, `Missing button ${label}`); return value; };
const tab = (tree, id) => { const value = walk(tree, e => e.props?.role === "tab" && e.props.id === `pd-tab-${id}`)[0]; assert.ok(value, `Missing tab ${id}`); return value; };
const visiblePanel = tree => {
  const panels = walk(tree, e => e.props?.role === "tabpanel" && !e.props.hidden);
  assert.equal(panels.length, 1, "only the selected PassExam panel is visible");
  return panels[0];
};
const passExamDownloadPaths = ["mac-arm64", "mac-x64", "windows-x64"].map(platform => `/passexam/download/${platform}`);
function passExamDownloadLinks(tree) {
  const downloads = element(tree, "PassExamDownloads");
  return walk(downloads.type(downloads.props), e => e.type === "a").map(e => e.props.href);
}
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const settle = async () => { await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve)); };

// Browser and hooks are the seams. The real page, parent auth/navigation,
// Dashboard controller, catalog and download normalizer execute from source.
// Separate hook frames preserve component state and effect/abort ownership.
function application(t, siteProps = {}, artifactManifest = downloadManifest) {
  const frames = new Map(); let frame; const effects = [];
  const slot = () => { const index = frame.index++; return [frame, index]; };
  const same = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
  const views = lazyComponents();
  const hooks = {
    lazy: views.lazy, Component,
    useState(initial) { const [owner, index] = slot(); if (!(index in owner.slots)) owner.slots[index] = typeof initial === "function" ? initial() : initial;
      return [owner.slots[index], value => { owner.slots[index] = typeof value === "function" ? value(owner.slots[index]) : value; }]; },
    useRef(initial) { const [owner, index] = slot(); return owner.slots[index] ||= { current: initial }; },
    useMemo(callback, deps) { const [owner, index] = slot(); const previous = owner.slots[index]; if (!previous || !same(previous.deps, deps)) owner.slots[index] = { deps, value: callback() }; return owner.slots[index].value; },
    useCallback(callback, deps) { return hooks.useMemo(() => callback, deps); },
    useEffect(callback, deps) { const [owner, index] = slot(); const previous = owner.slots[index]; if (!previous || !same(previous.deps, deps)) effects.push(() => { previous?.cleanup?.(); owner.slots[index] = { deps, cleanup: callback() }; }); },
    useId() { return hooks.useRef(`fixture-${frames.size}-${frame.index}`).current; },
  };
  const load = createProductionTsLoader({ mocks: {
    react: hooks,
    "./download-artifacts.json": artifactManifest,
    "@/lib/site-product": { getSiteProduct: () => siteProps.product ?? "passwisely" },
  } });
  const { PassWiselySite } = load(fileURLToPath(new URL("app/PassWiselySite.tsx", website)));
  const { Dashboard } = load(fileURLToPath(new URL("app/dashboard/Dashboard.tsx", website)));
  const { PassExamResults } = load(fileURLToPath(new URL("app/dashboard/PassExamResults.tsx", website)));
  const { OperationsPanel } = load(fileURLToPath(new URL("app/admin/OperationsPanel.tsx", website)));
  let passExamFrame;
  function render(Component, props, key) {
    frame = frames.get(key) || { index: 0, slots: [] }; frame.index = 0; frames.set(key, frame);
    try { return Component(props); } finally { frame = undefined; }
  }
  const app = {
    ready: () => views.ready(),
    artifacts: load(fileURLToPath(new URL("lib/downloads.ts", website))).DOWNLOAD_ARTIFACTS,
    render() { const root = views.unwrap(render(PassWiselySite, siteProps, "site")); const dashboard = walk(root, e => e.type === Dashboard)[0]; return dashboard ? [root, render(Dashboard, dashboard.props, "dashboard")] : root; },
    dashboard(props) { return render(Dashboard, props, "standalone-dashboard"); },
    operations(tree) {
      const panel = walk(tree, item => item.type === OperationsPanel)[0];
      assert.ok(panel, "Missing operations panel");
      return render(OperationsPanel, panel.props, "operations");
    },
    passExam(tree) {
      const result = walk(tree, e => e.type === PassExamResults)[0];
      assert.ok(result, "Missing PassExam results section");
      const current = `passexam-${result.key}`;
      if (passExamFrame && passExamFrame !== current) {
        for (const slot of frames.get(passExamFrame).slots) slot?.cleanup?.();
        frames.delete(passExamFrame);
      }
      passExamFrame = current;
      return render(PassExamResults, result.props, current);
    },
    page() { return load(fileURLToPath(new URL("app/dashboard/page.tsx", website))); },
    flushEffects() { const batch = effects.splice(0); for (const effect of batch) effect(); },
    cleanup() { for (const owner of frames.values()) for (const effect of owner.slots) effect?.cleanup?.(); },
  };
  cleanups.get(t).push(app.cleanup); return app;
}
function browser(t, { search = "", hash = "", pathname = "/" } = {}) {
  const listeners = new Map(), assigned = [], replaced = [], focused = [];
  const visibilityListeners = new Set();
  const originals = []; cleanups.set(t, []);
  const values = {
    window: { location: { search, hash, pathname, assign: value => assigned.push(value), replace: value => replaced.push(value), reload: noop }, scrollTo: noop,
      history: { replaceState: noop, pushState(_state, _title, value) { values.window.location.hash = value; } }, addEventListener(name, callback) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(callback); },
      removeEventListener(name, callback) { listeners.get(name)?.delete(callback); }, setInterval: () => 1, clearInterval: noop },
    document: { documentElement: {}, querySelector: () => null, getElementById: id => ({ focus: () => focused.push(id) }), body: { style: {} }, activeElement: null,
      visibilityState: "visible",
      addEventListener(name, callback) { if (name === "visibilitychange") visibilityListeners.add(callback); },
      removeEventListener(name, callback) { if (name === "visibilitychange") visibilityListeners.delete(callback); } },
    navigator: { language: "en" }, localStorage: { getItem: () => "en", setItem: noop },
    FormData: class { constructor(form) { this.fields = form.fields; } get(name) { return this.fields[name] ?? null; } },
  };
  for (const [key, value] of Object.entries(values)) { const previous = Object.getOwnPropertyDescriptor(globalThis, key); Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    originals.push([key, previous]); }
  t.after(() => { for (const cleanup of cleanups.get(t)) cleanup(); for (const [key, previous] of originals) { if (previous) Object.defineProperty(globalThis, key, previous); else delete globalThis[key]; } });
  return {
    assigned, replaced, focused,
    dispatch(name) { for (const callback of [...(listeners.get(name) || [])]) callback(); },
    visibility(state) {
      values.document.visibilityState = state;
      for (const callback of [...visibilityListeners]) callback();
    },
  };
}
const submit = async tree => { const form = walk(tree, e => e.type === "form")[0]; assert.ok(form); await form.props.onSubmit({ preventDefault: noop, currentTarget: { fields: { email: "account-a@example.invalid", password: "fixture-password-123" } } }); };
async function mounted(app) { await app.ready(); app.render(); app.flushEffects(); await settle(); const tree = app.render(); app.flushEffects(); return tree; }

for (const mode of ["login", "register"]) test(`website ${mode} authenticates using cookies then navigates to Dashboard`, async t => {
  const b = browser(t, mode === "login" ? { search: "?login=1" } : {}), calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => { calls.push([url, init]); return url === "/api/account" ? Response.json({}, { status: 401 }) : Response.json({ user: user() }); });
  const app = application(t); let tree = await mounted(app);
  if (mode === "register") { element(tree, "LandingPage").props.onRegisterTrial(); tree = app.render(); }
  assert.equal(walk(tree, e => e.props?.role === "dialog")[0].props["aria-label"], mode === "login" ? "Sign in to PassWisely" : "Create your account");
  await submit(tree); await settle(); tree = app.render();
  const request = calls.find(([url]) => url === `/api/auth/${mode}`); assert.ok(request);
  assert.equal(request[1].method, "POST"); assert.equal(request[1].credentials, "include");
  assert.deepEqual(JSON.parse(request[1].body), { email: "account-a@example.invalid", password: "fixture-password-123", locale: "en" });
  assert.deepEqual(b.assigned, ["/dashboard"]); assert.deepEqual(b.replaced, []);
  assert.equal(walk(tree, e => e.props?.role === "dialog").length, 0);
  assert.ok(!calls.some(([url]) => url === "/api/account/usage" || url === "/api/checkout"));
});

test("download gate opens registration and returns to Dashboard downloads after login", async t => {
  const b = browser(t, { search: "?download=1" });
  t.mock.method(globalThis, "fetch", async url => url === "/api/account" ? Response.json({}, { status: 401 }) : Response.json({ user: user() }));
  const app = application(t);
  const tree = await mounted(app);
  assert.match(text(tree), /Sign in to download the installer/);
  assert.equal(walk(tree, e => e.props?.role === "dialog")[0].props["aria-label"], "Create your account");
  walk(tree, e => e.type === "button" && /Already registered/.test(text(e)))[0].props.onClick();
  await submit(app.render());
  assert.deepEqual(b.assigned, ["/dashboard#downloads"]);
});

test("failed sign-in stays on the form and the next successful submission can navigate", async t => {
  const b = browser(t, { search: "?login=1" }); let denied = true;
  t.mock.method(globalThis, "fetch", async url => url === "/api/account" ? Response.json({}, { status: 401 }) : denied ? Response.json({ error: "Password is incorrect." }, { status: 401 }) : Response.json({ user: user() }));
  const app = application(t); let tree = await mounted(app); await submit(tree); tree = app.render();
  assert.match(text(tree), /Password is incorrect/); assert.deepEqual(b.assigned, []); assert.equal(walk(tree, e => e.type === "form").length, 1);
  assert.equal(button(tree, "Sign in").props.disabled, false);
  denied = false; await submit(tree); assert.deepEqual(b.assigned, ["/dashboard"]);
});

test("signed-in homepage account and trial actions both navigate without a checkout", async t => {
  const b = browser(t), calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => { calls.push([url, init]); return Response.json({ user: user(), transactions: [] }); });
  const app = application(t), tree = await mounted(app), landing = element(tree, "LandingPage");
  assert.equal(landing.props.accountLabel, "220 · Dashboard"); landing.props.onAccount(); landing.props.onRegisterTrial();
  assert.deepEqual(b.assigned, ["/dashboard", "/dashboard"]); assert.equal(calls.length, 1); assert.equal(calls[0][0], "/api/account");
});

for (const mode of ["login", "register"]) test(`PassExam brands ${mode} and sends it to the prefixed API`, async t => {
  const b = browser(t, { pathname: "/passexam" }), calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push([url, init]);
    return url === "/passexam/api/account" ? Response.json({}, { status: 401 }) : Response.json({ user: user() });
  });
  const app = application(t, { product: "passexam", basePath: "/passexam" });
  let tree = await mounted(app);
  const landing = element(tree, "PassExamLanding");
  assert.ok(landing);
  assert.equal(walk(tree, node => node.type?.name === "LandingPage").length, 0);
  const landingMarkup = landing.type(landing.props);
  assert.match(text(landingMarkup), /Review every practice question/);
  assert.deepEqual(passExamDownloadLinks(landingMarkup), passExamDownloadPaths);
  landing.props[mode === "login" ? "onAccount" : "onRegister"]();
  tree = app.render();
  const dialog = walk(tree, node => node.props?.role === "dialog")[0];
  assert.equal(dialog.props["aria-label"], mode === "login" ? "Sign in to PassExam" : "Create a PassExam account");
  await submit(tree);
  assert.deepEqual(b.assigned, ["/passexam/dashboard"]);
  assert.deepEqual(calls.map(([url]) => url), ["/passexam/api/account", `/passexam/api/auth/${mode}`]);
  assert.equal(calls[1][1].credentials, "include");
});

test("PassWisely and PassExam render only their product's dashboard features", async t => {
  browser(t, { pathname: "/dashboard", hash: "#passexam" });
  const reads = [];
  t.mock.method(globalThis, "fetch", async url => {
    reads.push(url);
    return Response.json(report());
  });
  let app = application(t, { initialDashboard: true });
  let tree = await mounted(app);
  assert.equal(app.page().default().props.product, "passwisely");
  assert.equal(walk(tree, node => node.type?.name === "PassExamResults").length, 0);
  assert.equal(walk(tree, node => node.props?.href === "#passexam").length, 0);
  assert.equal(walk(tree, node => node.props?.role === "tablist").length, 0);
  assert.ok(walk(tree, node => node.props?.href?.startsWith("/api/track-download/")).length > 0);
  assert.deepEqual(reads, ["/api/account/usage?days=30"]);

  app = application(t, { initialDashboard: true, product: "passexam", basePath: "/passexam" });
  tree = await mounted(app);
  assert.equal(app.page().default().props.product, "passexam");
  assert.ok(element(visiblePanel(tree), "PassExamResults"));
  assert.equal(visiblePanel(tree).props.id, tab(tree, "passexam").props["aria-controls"]);
  assert.equal(visiblePanel(tree).props["aria-labelledby"], tab(tree, "passexam").props.id);
  assert.equal(walk(tree, node => node.props?.href?.startsWith("/api/track-download/") || node.props?.src === "/passwisely-logo.png").length, 0);
  tab(tree, "downloads").props.onClick();
  assert.deepEqual(passExamDownloadLinks(visiblePanel(app.render())), passExamDownloadPaths);
});

test("PassExam tabs show separate content and support keyboard navigation and URL history", async t => {
  const b = browser(t, { pathname: "/passexam/dashboard" });
  t.mock.method(globalThis, "fetch", async () => Response.json(report()));
  const app = application(t, { initialDashboard: true, product: "passexam", basePath: "/passexam" });
  let tree = await mounted(app);
  assert.match(text(visiblePanel(tree)), /Available credits/);
  assert.doesNotMatch(text(visiblePanel(tree)), /Usage history|Buy credits/);

  let handled = false;
  tab(tree, "dashboard-overview").props.onKeyDown({ key: "ArrowDown", preventDefault: () => { handled = true; } });
  assert.equal(handled, true);
  assert.equal(window.location.hash, "#passexam");
  tree = app.render();
  assert.equal(b.focused.at(-1), "pd-tab-passexam");
  assert.equal(tab(tree, "passexam").props["aria-selected"], true);
  assert.equal(tab(tree, "passexam").props.tabIndex, 0);
  assert.equal(tab(tree, "dashboard-overview").props.tabIndex, -1);
  assert.equal(visiblePanel(tree).props.id, "pd-panel-passexam");
  assert.match(text(app.passExam(tree)), /PassExam questions and answers/);

  tab(tree, "usage").props.onClick();
  tree = app.render();
  assert.match(text(visiblePanel(tree)), /Usage history/);
  assert.doesNotMatch(text(visiblePanel(tree)), /Buy credits|Available credits/);
  assert.equal(app.passExam(tree), null);

  tab(tree, "billing").props.onClick();
  assert.match(text(visiblePanel(app.render())), /Buy credits/);
  window.location.hash = "#passexam";
  b.dispatch("popstate");
  assert.equal(visiblePanel(app.render()).props.id, "pd-panel-passexam");
});

test("Dashboard page is a public noindex shell; it fetches one combined authenticated API", async t => {
  browser(t, { pathname: "/dashboard" }); const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => { calls.push([url, init]); return Response.json(report()); });
  const app = application(t, { initialDashboard: true }), page = app.page();
  assert.deepEqual(page.metadata.robots, { index: false, follow: false }); assert.equal(page.default().props.initialDashboard, true); assert.equal(calls.length, 0);
  let tree = await mounted(app); assert.equal(calls.length, 1); assert.equal(calls[0][0], "/api/account/usage?days=30");
  assert.equal(calls[0][1].cache, "no-store"); assert.equal(calls[0][1].credentials, "same-origin"); assert.ok(calls[0][1].signal instanceof AbortSignal);
  assert.match(text(tree), /account-a@example.invalid/); assert.match(text(tree), /No AI requests recorded in this period/);
  const boundary = element(tree, "DeferredViewBoundary");
  assert.equal(boundary.props.kind, "dashboard"); assert.equal(boundary.props.locale, "en");
  assert.equal(walk(boundary, e => e.type?.name === "Dashboard").length, 1);
  const callbacks = element(tree, "Dashboard").props; tree = app.render(); app.flushEffects(); await settle();
  assert.equal(element(tree, "Dashboard").props.onUser, callbacks.onUser); assert.equal(element(tree, "Dashboard").props.onUnauthorized, callbacks.onUnauthorized); assert.equal(calls.length, 1);
});

for (const [product, canViewOperations] of [["passwisely", false], ["passexam", true]]) {
  test(`${product} Dashboard blocks the operations link and deep link without a PassWisely grant`, async t => {
    browser(t, { pathname: "/dashboard", hash: "#operations" });
    const calls = [];
    t.mock.method(globalThis, "fetch", async url => {
      calls.push(url);
      return Response.json({ ...report(), canViewOperations });
    });
    const app = application(t, { initialDashboard: true, product });
    await mounted(app);
    const tree = app.render();
    assert.equal(walk(tree, node => node.props?.href === "#operations" || node.type?.name === "OperationsPanel").length, 0);
    assert.deepEqual(calls, ["/api/account/usage?days=30"]);
  });
}

test("Authorized Dashboard opens operations on selection and can retry and switch report dates", async t => {
  const b = browser(t, { pathname: "/dashboard" });
  const asOf = "2026-11-20T12:00:00Z";
  const metrics = { totalUsers: 4, newUsersToday: 1, newUsersYesterday: 2,
    payingUsers: 1, payingUsers30d: 1, amounts: [], downloads7d: 12 };
  const lastReport = { date: "2026-11-19", asOf: null, metrics: { ...metrics, totalUsers: 3 },
    registrations: [], audience: [], headhunter: { status: "", text: "", stages: [] },
    activities: [], competitors: [], analysis: [], sources: [], notes: [] };
  let operationsRequests = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.startsWith("/api/account/usage")) return Response.json({ ...report(), canViewOperations: true });
    assert.equal(url, "/api/admin/operations");
    assert.equal(init.cache, "no-store");
    assert.equal(init.credentials, "same-origin");
    assert.ok(init.signal instanceof AbortSignal);
    return ++operationsRequests === 1
      ? Response.json({ live: [], reports: [] })
      : Response.json({ live: { asOf, metrics, registrations: [], downloads: [], audience: [] }, reports: [lastReport] });
  });
  const app = application(t, { initialDashboard: true });
  const tree = await mounted(app);
  assert.equal(walk(tree, node => node.props?.href === "#operations").length, 1);
  assert.equal(walk(tree, node => node.type?.name === "OperationsPanel").length, 0);
  assert.equal(operationsRequests, 0);

  window.location.hash = "#operations";
  b.dispatch("hashchange");
  const selected = app.render();
  assert.equal(walk(selected, node => node.props?.href === "#operations")[0].props["aria-current"], "location");
  app.operations(selected);
  app.flushEffects();
  await settle();
  const failed = app.operations(app.render());
  assert.match(text(failed), /Operations data is temporarily unavailable/);
  button(failed, "Try again").props.onClick();
  app.operations(app.render());
  app.flushEffects();
  await settle();

  let panel = app.operations(app.render());
  assert.equal(element(panel, "Metrics").props.metrics.totalUsers, 4);
  assert.equal(element(panel, "ReportDetails").props.report.date, lastReport.date);
  assert.equal(walk(panel, node => node.type === "time" && node.props.dateTime === asOf).length, 1);
  walk(panel, node => node.type === "select")[0].props.onChange({ target: { value: lastReport.date } });
  panel = app.operations(app.render());
  assert.equal(element(panel, "Metrics").props.metrics.totalUsers, 3);
  assert.match(text(panel), /Beijing time.*Unavailable/);
  assert.equal(walk(panel, node => node.type?.name === "Downloads").length, 0);
  assert.equal(operationsRequests, 2);
});

test("PassExam result tab reads same-account results only after Dashboard authentication, then clears on sign-out", async t => {
  const b = browser(t, { hash: "#passexam", pathname: "/passexam/dashboard" });
  const authentication = deferred();
  const capture = deferred();
  const result = { id: "question-a", createdAt: "2026-11-28T11:00:00Z",
    questionMarkdown: "# Variables\n    x = 1\n<script>example</script>", answerMarkdown: "The value is **1**." };
  let resultSignal;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.startsWith("/passexam/api/account/usage")) return authentication.promise;
    if (url === "/passexam/api/auth/logout") return Response.json({ success: true });
    assert.equal(url, "/passexam/api/account/passexam");
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.cache, "no-store");
    resultSignal = init.signal;
    return capture.promise;
  });
  const app = application(t, { initialDashboard: true, product: "passexam", basePath: "/passexam" });
  await app.ready();
  let tree = app.render();
  assert.equal(visiblePanel(tree).props.id, "pd-panel-dashboard-overview");
  assert.equal(app.passExam(tree), null);
  app.flushEffects();
  await settle();
  assert.match(text(app.passExam(app.render())), /Loading practice results/);
  app.flushEffects();
  assert.equal(resultSignal, undefined);

  authentication.resolve(Response.json(report()));
  await settle();
  tree = app.render();
  assert.equal(tab(tree, "passexam").props["aria-selected"], true);
  app.passExam(tree); app.flushEffects();
  assert.ok(resultSignal && !resultSignal.aborted);
  capture.resolve(passExamPage([result]));
  await settle();
  let section = app.passExam(app.render());
  const blocks = walk(section, item => item.type === "pre").map(item => item.props.children);
  assert.deepEqual(blocks, [result.questionMarkdown, result.answerMarkdown]);
  assert.equal(walk(section, item => item.type === "script" || item.props?.dangerouslySetInnerHTML).length, 0);

  button(app.render(), "Sign out").props.onClick();
  section = app.passExam(app.render());
  assert.ok(resultSignal.aborted);
  assert.doesNotMatch(text(section), /Variables/);
  await settle();
  assert.deepEqual(b.replaced, ["/passexam"]);
});

test("PassExam refresh distinguishes a temporary error from an empty account", async t => {
  browser(t, { pathname: "/dashboard" });
  let reads = 0;
  t.mock.method(globalThis, "fetch", async url => {
    if (url.startsWith("/api/account/usage")) return Response.json(report());
    assert.equal(url, "/api/account/passexam");
    return ++reads === 1 ? Response.json({}, { status: 503 }) : passExamPage([]);
  });
  const app = application(t, { initialDashboard: true, product: "passexam" });
  let tree = await mounted(app);
  app.passExam(tree);
  app.flushEffects();
  assert.equal(reads, 0);
  const nav = tab(tree, "passexam");
  assert.match(text(nav), /Questions & answers/);
  nav.props.onClick();
  app.passExam(app.render()); app.flushEffects();
  await settle();
  let section = app.passExam(app.render());
  assert.match(text(section), /practice results could not be loaded/);
  button(section, "Retry").props.onClick();
  app.passExam(app.render()); app.flushEffects();
  await settle();
  section = app.passExam(app.render());
  assert.match(text(section), /No practice results yet/);
  assert.doesNotMatch(text(section), /could not be loaded/);
  assert.equal(reads, 2);
});

test("PassExam keeps results open, refreshes every 30 seconds, and pauses outside the active tab or panel", async t => {
  const b = browser(t, { pathname: "/dashboard", hash: "#passexam" });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = { id: "first", createdAt: "2026-11-28T11:00:00Z",
    questionMarkdown: "Earlier practice question", answerMarkdown: "Earlier reference answer" };
  const newest = { id: "newest", createdAt: "2026-11-28T11:01:00Z",
    questionMarkdown: "New practice question", answerMarkdown: "New reference answer" };
  const interrupted = deferred();
  const signals = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.startsWith("/api/account/usage")) return Response.json(report());
    assert.equal(url, "/api/account/passexam");
    signals.push(init.signal);
    switch (signals.length) {
      case 1: return passExamPage([first]);
      case 2: return interrupted.promise;
      case 4: return Response.json({}, { status: 503 });
      default: return passExamPage([newest, first]);
    }
  });
  const app = application(t, { initialDashboard: true, product: "passexam" });
  let tree = await mounted(app);
  const section = () => app.passExam(app.render());
  const choose = id => {
    tab(tree, id).props.onClick();
    section();
    app.flushEffects();
  };
  app.passExam(tree); app.flushEffects();
  await settle();
  assert.match(text(section()), /refreshes every 30 seconds.*full history/);
  assert.match(text(section()), /Earlier reference answer/);
  t.mock.timers.tick(29_999);
  assert.equal(signals.length, 1);
  t.mock.timers.tick(1);
  assert.equal(signals.length, 2);
  const refresh = button(section(), "Refresh results");
  assert.equal(refresh.props.disabled, true);
  refresh.props.onClick();
  t.mock.timers.tick(60_000);
  assert.equal(signals.length, 2);
  assert.match(text(section()), /Earlier reference answer/);

  b.visibility("hidden");
  assert.equal(signals[1].aborted, true);
  t.mock.timers.tick(60_000);
  assert.equal(signals.length, 2);
  b.visibility("visible");
  assert.equal(signals.length, 2);
  interrupted.resolve(passExamPage([]));
  await settle();
  assert.equal(signals.length, 3);
  assert.match(text(section()), /New reference answer/);
  const details = walk(section(), item => item.type === "details").map(item => [item.key, item.props.open]);
  assert.deepEqual(details, [["newest", false], ["first", true]]);

  t.mock.timers.tick(30_000);
  await settle();
  assert.equal(signals.length, 4);
  assert.match(text(section()), /Could not refresh. The last results are still shown/);
  assert.match(text(section()), /New reference answer/);

  tree = app.render();
  choose("billing");
  t.mock.timers.tick(90_000);
  assert.equal(signals.length, 4);
  choose("passexam");
  await settle();
  assert.equal(signals.length, 5);
  assert.doesNotMatch(text(section()), /Could not refresh/);
  window.location.hash = "";
  b.dispatch("hashchange");
  section(); app.flushEffects();
  t.mock.timers.tick(90_000);
  assert.equal(signals.length, 5);
  choose("passexam");
  await settle();
  assert.equal(signals.length, 6);
  app.cleanup();
  t.mock.timers.tick(90_000);
  assert.equal(signals.length, 6);
});

test("PassExam keeps older pages during polling and fills a gap after a burst of new questions", async t => {
  browser(t, { pathname: "/dashboard", hash: "#passexam" });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const earlierRead = deferred();
  const calls = [];
  let latestReads = 0;
  const questions = (first, last) => Array.from({ length: first - last + 1 }, (_, index) => {
    const number = first - index;
    return { id: `question-${number}`, createdAt: new Date(Date.UTC(2026, 10, 28, 11, number)).toISOString(),
      questionMarkdown: `Practice question ${number}`, answerMarkdown: `Reference answer ${number}` };
  });
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.startsWith("/api/account/usage")) return Response.json(report());
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.cache, "no-store");
    calls.push(url);
    if (url === "/api/account/passexam") {
      switch (++latestReads) {
        case 1: return passExamPage(questions(60, 31), "before-31");
        case 2: return passExamPage(questions(61, 32), "before-32");
        default: return passExamPage(questions(100, 71), "cursor/71+");
      }
    }
    switch (url) {
      case "/api/account/passexam?cursor=before-31": return earlierRead.promise;
      case "/api/account/passexam?cursor=cursor%2F71%2B": return passExamPage(questions(70, 41), "before-41");
      case "/api/account/passexam?cursor=before-41": return passExamPage(questions(40, 11), "before-11");
      case "/api/account/passexam?cursor=before-11": return passExamPage(questions(10, 1));
      default: assert.fail(`Unexpected PassExam request ${url}`);
    }
  });
  const app = application(t, { initialDashboard: true, product: "passexam" });
  app.passExam(await mounted(app)); app.flushEffects();
  await settle();
  const section = () => app.passExam(app.render());
  const rendered = () => walk(section(), item => item.type === "details").map(item => item.key);
  const loadEarlier = () => button(section(), "Load earlier questions").props.onClick();
  assert.deepEqual(rendered(), questions(60, 31).map(item => item.id));
  loadEarlier();
  t.mock.timers.tick(30_000);
  assert.equal(calls.length, 2, "latest poll waits for pending older read");
  earlierRead.resolve(passExamPage(questions(30, 1)));
  await settle();
  assert.equal(calls.length, 3);
  assert.deepEqual(rendered(), questions(61, 1).map(item => item.id));
  assert.match(text(section()), /All questions are shown/);
  assert.equal(walk(section(), item => item.type === "details" && item.props.open)[0].key, "question-60");

  t.mock.timers.tick(30_000);
  await settle();
  assert.deepEqual(rendered(), [...questions(100, 71), ...questions(61, 1)].map(item => item.id));
  loadEarlier();
  await settle();
  assert.deepEqual(rendered(), questions(100, 1).map(item => item.id));
  loadEarlier();
  await settle();
  loadEarlier();
  await settle();
  assert.deepEqual(rendered(), questions(100, 1).map(item => item.id));
  assert.equal(walk(section(), item => item.type === "button" && text(item).trim() === "Load earlier questions").length, 0);
  assert.match(text(section()), /All questions are shown/);
});

test("PassExam clears results and cancels polling when the account session expires", async t => {
  const b = browser(t, { pathname: "/dashboard", hash: "#passexam" });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let reads = 0;
  t.mock.method(globalThis, "fetch", async url => {
    if (url.startsWith("/api/account/usage")) return Response.json(report());
    assert.equal(url, "/api/account/passexam");
    if (++reads > 1) return Response.json({}, { status: 401 });
    return passExamPage([{ id: "private", createdAt: "2026-11-28T11:00:00Z",
      questionMarkdown: "Private practice question", answerMarkdown: "Private answer" }]);
  });
  const app = application(t, { initialDashboard: true, product: "passexam" });
  const tree = await mounted(app);
  app.passExam(tree); app.flushEffects();
  await settle();
  assert.match(text(app.passExam(app.render())), /Private practice question/);
  t.mock.timers.tick(30_000);
  await settle();
  assert.deepEqual(b.replaced, ["/?login=1"]);
  assert.doesNotMatch(text(app.passExam(app.render())), /Private practice question/);
  t.mock.timers.tick(90_000);
  assert.equal(reads, 2);
});

for (const status of [401, 503]) test(`Dashboard ${status} distinguishes an expired session from unknown usage`, async t => {
  const b = browser(t, { pathname: "/dashboard" }), calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => { calls.push([url, init]); return Response.json({ error: "Unavailable" }, { status }); });
  const app = application(t, { initialDashboard: true }), tree = await mounted(app);
  assert.equal(calls.length, 1); assert.deepEqual(b.replaced, status === 401 ? ["/?login=1"] : []); assert.deepEqual(b.assigned, []);
  if (status === 503) { assert.match(text(tree), /Your usage could not be loaded/); assert.match(text(tree), /not zeroed by this error/); }
  assert.equal(walk(tree, e => e.props?.className === "pd-metric").length, 0);
});

for (const result of ["return", "success"]) test(`payment=${result} returns to Dashboard without treating the URL as proof of payment`, async t => {
  const b = browser(t, { search: `?payment=${result}` }); t.mock.method(globalThis, "fetch", async () => Response.json({}, { status: 401 }));
  const app = application(t); const tree = await mounted(app);
  assert.deepEqual(b.replaced, ["/dashboard?payment=return"]); assert.doesNotMatch(text(tree), /Payment received|支付成功/);
});

test("password recovery takes precedence over Dashboard/payment navigation", async t => {
  const b = browser(t, { search: "?payment=success&login=1", hash: "#access_token=fixture-recovery-token&type=recovery" });
  t.mock.method(globalThis, "fetch", async () => Response.json({ user: user(), transactions: [] }));
  const app = application(t), tree = await mounted(app);
  assert.equal(walk(tree, e => e.props?.role === "dialog")[0].props["aria-label"], "Choose a new password");
  assert.deepEqual(b.assigned, []); assert.deepEqual(b.replaced, []);
});

test("range changes abort and ignore late data and late unauthorized responses", async t => {
  const b = browser(t, { pathname: "/dashboard" }); const initial = deferred(), calls = [];
  t.mock.method(globalThis, "fetch", (url, init) => { calls.push([url, init]); return url.endsWith("days=30") ? initial.promise : Promise.resolve(Response.json(report(7, user("new-window")))); });
  const app = application(t, { initialDashboard: true }); let tree = await mounted(app);
  button(tree, "7 days").props.onClick(); tree = app.render(); app.flushEffects(); await settle(); tree = app.render();
  assert.equal(calls.length, 2); assert.equal(calls[0][1].signal.aborted, true); assert.match(text(tree), /new-window@example.invalid/);
  initial.resolve(Response.json({}, { status: 401 })); await settle(); tree = app.render();
  assert.deepEqual(b.replaced, []); assert.match(text(tree), /new-window@example.invalid/);
  assert.equal(element(tree, "Dashboard").props.locale, "en");
});

test("failed Dashboard logout retains the signed-in state; retry exits and ignores late user callbacks", async t => {
  const b = browser(t, { pathname: "/dashboard" }); let fail = true;
  t.mock.method(globalThis, "fetch", async url => url === "/api/auth/logout" ? Response.json({}, { status: fail ? 503 : 200 }) : Response.json(report()));
  const app = application(t, { initialDashboard: true }); let tree = await mounted(app);
  button(tree, "Sign out").props.onClick(); await settle(); tree = app.render();
  // Failed logout now refreshes through the same usage owner. Complete that
  // effect before checking the recovered account; the original assertions stay.
  app.flushEffects(); await settle(); tree = app.render();
  assert.deepEqual(b.replaced, []); assert.match(text(tree), /Could not sign out/); assert.match(text(tree), /account-a@example.invalid/);
  assert.equal(button(tree, "Sign out").props.disabled, false);
  fail = false; button(tree, "Sign out").props.onClick(); await settle(); tree = app.render(); assert.deepEqual(b.replaced, ["/"]);
  const dashboard = element(tree, "Dashboard"); dashboard.props.onUser(user("late-user")); tree = app.render();
  element(tree, "Dashboard").props.onBuy("pro_monthly_v2"); tree = app.render();
  assert.equal(walk(tree, e => e.props?.role === "dialog")[0].props["aria-label"], "Create your account");
  assert.equal(walk(tree, e => e.props?.className === "modal payment-modal").length, 0);
});

test("Dashboard focus refresh uses its usage owner and updates an open account modal after expiry", async t => {
  const b = browser(t, { pathname: "/dashboard" }), calls = []; let account = user();
  t.mock.method(globalThis, "fetch", async (url, init) => { calls.push([url, init]); return Response.json(url === "/api/account" ? { user: account, transactions: [] } : report(30, account)); });
  const app = application(t, { initialDashboard: true }); let tree = await mounted(app);
  element(tree, "Dashboard").props.onAccount(); tree = app.render(); app.flushEffects(); await settle(); tree = app.render(); app.flushEffects(); await settle(); tree = app.render(); app.flushEffects();
  assert.match(text(tree), /Permanent credits :\s+20/); assert.match(text(tree), /Active monthly-pack credits :\s+200/); assert.match(text(tree), /Next pack expiry/);
  const accountCalls = calls.filter(([url]) => url === "/api/account").length; assert.equal(accountCalls, 1);
  account = user("account-a", 20); b.dispatch("focus"); app.render(); app.flushEffects(); await settle(); tree = app.render(); app.flushEffects();
  assert.match(text(tree), /Active monthly-pack credits :\s+0/); assert.doesNotMatch(text(tree), /Next pack expiry/);
  assert.equal(calls.filter(([url]) => url === "/api/account").length, accountCalls);
  assert.equal(calls.at(-1)[0], "/api/account/usage?days=30"); assert.ok(calls.every(([,init]) => init.cache === "no-store"));
});

for (const status of [200, 401]) test(`late focus refresh ${status} cannot restore a Dashboard session or redirect after logout`, async t => {
  const b = browser(t, { pathname: "/dashboard" }), focused = deferred(); let reads = 0;
  t.mock.method(globalThis, "fetch", async url => url === "/api/auth/logout" ? Response.json({ success: true }) : ++reads === 1 ? Response.json(report()) : focused.promise);
  const app = application(t, { initialDashboard: true }); let tree = await mounted(app);
  b.dispatch("focus"); tree = app.render(); app.flushEffects(); assert.equal(reads, 2);
  button(tree, "Sign out").props.onClick(); await settle(); tree = app.render(); app.flushEffects(); assert.deepEqual(b.replaced, ["/"]);
  focused.resolve(status === 200 ? Response.json(report(30, user("late-focus"))) : Response.json({}, { status: 401 })); await settle(); tree = app.render();
  assert.deepEqual(b.replaced, ["/"]);
  element(tree, "Dashboard").props.onBuy("pro_monthly_v2"); tree = app.render();
  assert.equal(walk(tree, e => e.props?.role === "dialog")[0].props["aria-label"], "Create your account");
});


for (const locale of ["zh", "en"]) test(`real ${locale} Dashboard offers all three manifest packages with exact versions and limitations`, t => {
  browser(t);
  const app = application(t);
  const tree = app.dashboard({ locale, onLocale: noop, onAccount: noop, onBuy: noop, onLogout: async () => {}, onUser: noop, onUnauthorized: noop });
  const cards = walk(tree, item => item.props?.className === "pd-download-card");
  assert.equal(cards.length, 3);
  for (const platform of ["mac-arm64", "mac-x64", "windows-x64"]) {
    const artifact = app.artifacts[platform];
    const card = cards.find(item => item.props["data-platform"] === platform);
    assert.ok(card);
    assert.ok(text(card).includes(`v ${artifact.version}`));
    const links = walk(card, item => item.type === "a");
    if (artifact.available) {
      assert.equal(links.length, 1);
      assert.equal(links[0].props.href, `/api/track-download/${platform}`);
      assert.match(links[0].props["aria-label"], platform === "mac-arm64" ? /macOS Apple silicon/ : platform === "mac-x64" ? /macOS Intel/ : /Windows x64/);
    } else assert.equal(links.length, 0);
    if (artifact.liveAudio === "not_included") assert.match(text(card), locale === "zh" ? /不含实时音频/ : /No live audio/);
    else assert.doesNotMatch(text(card), /不含实时音频|no live audio/i);
    if (artifact.legacy) assert.match(text(card), locale === "zh" ? /旧版/ : /Legacy/);
    else assert.doesNotMatch(text(card), /旧版|legacy/i);
    if (artifact.notice) assert.ok(text(card).includes(artifact.notice[locale]));
  }
});

for (const locale of ["zh", "en"]) test(`real ${locale} Dashboard Intel v2 stays current and pending packages have no links`, t => {
  browser(t);
  const v2 = { ...downloadManifest, artifacts: Object.fromEntries(Object.entries(downloadManifest.artifacts).map(([platform, artifact]) => [platform, {
    ...artifact, version: "2.0.0", legacy: false, sha256: "a".repeat(64), bytes: 1234,
    liveAudio: platform === "mac-x64" ? "not_included" : artifact.liveAudio,
    notice: platform === "mac-x64" ? { zh: "Intel v2 不含实时音频。", en: "Intel v2 has no live audio." } : artifact.notice,
  }])) };
  for (const pendingPlatform of [null, "mac-arm64", "mac-x64", "windows-x64"]) {
    const input = structuredClone(v2);
    if (pendingPlatform) { input.artifacts[pendingPlatform].sha256 = null; input.artifacts[pendingPlatform].bytes = null; }
    const tree = application(t, {}, input).dashboard({ locale, onLocale: noop, onAccount: noop, onBuy: noop, onLogout: async () => {}, onUser: noop, onUnauthorized: noop });
    const cards = walk(tree, item => item.props?.className === "pd-download-card");
    const intel = cards.find(item => item.props["data-platform"] === "mac-x64");
    assert.match(text(intel), /v 2\.0\.0/);
    assert.match(text(intel), locale === "zh" ? /不含实时音频/ : /No live audio/);
    assert.doesNotMatch(text(intel), /旧版|legacy/i);
    assert.ok(text(intel).includes(input.artifacts["mac-x64"].notice[locale]));
    for (const card of cards) {
      const platform = card.props["data-platform"];
      const links = walk(card, item => item.type === "a");
      if (platform === pendingPlatform) {
        assert.equal(links.length, 0);
        assert.match(text(card), locale === "zh" ? /安装包准备中，暂时无法下载/ : /Installer pending; not available yet/);
      } else assert.equal(links[0].props.href, `/api/track-download/${platform}`);
    }
  }
});
