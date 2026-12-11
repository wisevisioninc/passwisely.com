import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createProductionTsLoader } from "../../desktop-api/tests/helpers/production-typescript.mjs";

const source = name => fileURLToPath(new URL(`../lib/${name}.ts`, import.meta.url));
const supabase = createProductionTsLoader({ mocks: {
  "cloudflare:workers": { env: {
    SUPABASE_URL: "https://operations-db.test",
    SUPABASE_PUBLISHABLE_KEY: "fixture-publishable-key",
    SUPABASE_SERVICE_ROLE_KEY: "fixture-service-key",
  } },
} })(source("supabase"));
const { getOperationsData, parseOperationsReport, OPERATIONS_REPORT_KEY_PREFIX } = createProductionTsLoader({
  mocks: { "@/lib/supabase": supabase },
})(source("operations-data"));

function reportFixture() {
  return {
    date: "2026-12-10",
    asOf: null,
    metrics: { totalUsers: 4, newUsersToday: 0, newUsersYesterday: null, payingUsers: 1, payingUsers30d: 1,
      amounts: [{ currency: "CNY", amountMinor: 123, orders: 1 }], downloads7d: 18 },
    registrations: [{ date: "2026-12-10", newUsers: 0 }],
    audience: [{ title: "Audience", text: "Plain text", unpublished: "private detail" }],
    headhunter: { status: "Open", text: "Notes", stages: [{ label: "Trial", value: null }] },
    activities: [{ time: null, title: "Open", description: "Test details", status: "Upcoming" }],
    competitors: [{ name: "Peer", status: "Checked", date: null, description: "Test details", url: "https://peer.test/edit" }],
    analysis: [{ topic: "Test topic", observation: "Observed", action: "Repeat" }],
    sources: [{ label: "Peer", url: "https://peer.test/edit" }],
    notes: ["Test note"],
    unexpected: "private report metadata",
  };
}

test("report snapshots expose only known fields and safe links", () => {
  const report = reportFixture();
  const safe = parseOperationsReport(report);
  assert.equal(safe.asOf, null);
  assert.equal(safe.metrics.amounts[0].currency, "CNY");
  assert.equal(safe.unexpected, undefined);
  assert.equal(safe.audience[0].unpublished, undefined);
  assert.equal(parseOperationsReport({ ...report, date: "2026-11-31" }), null);
  assert.equal(parseOperationsReport({ ...report, sources: [{ label: "unsafe", url: "javascript:alert(1)" }] }), null);
});

test("operations use exact Beijing date boundaries, paginate payments, and expose partial availability", async t => {
  const asOf = "2026-12-10T16:30:00.000Z";
  const todayStart = "2026-12-10T16:00:00.000Z";
  const yesterdayStart = "2026-12-09T16:00:00.000Z";
  const weekStart = "2026-12-04T16:00:00.000Z";
  const monthStart = "2026-11-11T16:00:00.000Z";
  t.mock.timers.enable({ apis: ["Date"], now: new Date(asOf) });

  const paymentCursors = [];
  const downloadBounds = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const { pathname, searchParams: filters } = new URL(url);
    assert.equal(init.headers.get("apikey"), "fixture-service-key");
    if (pathname.endsWith("/admin_settings")) {
      assert.equal(filters.get("key"), `like.${OPERATIONS_REPORT_KEY_PREFIX}*`);
      assert.equal(filters.get("limit"), "31");
      assert.equal(filters.get("order"), "key.desc");
      return Response.json([
        { key: `${OPERATIONS_REPORT_KEY_PREFIX}2026-12-11`, value: JSON.stringify(reportFixture()) },
        { key: `${OPERATIONS_REPORT_KEY_PREFIX}2026-12-10`, value: JSON.stringify(reportFixture()) },
      ]);
    }
    if (pathname.endsWith("/purchases")) {
      assert.equal(filters.get("completed_at"), `lte.${asOf}`);
      assert.equal(filters.get("status"), "eq.completed");
      const cursor = filters.get("id");
      paymentCursors.push(cursor);
      if (cursor === null) return Response.json([
        { id: "1", user_id: "a", currency: "CNY", amount_minor: 100, completed_at: monthStart },
      ]);
      if (cursor === "gt.1") return Response.json([
        { id: "2", user_id: "a", currency: "cny", amount_minor: 50, completed_at: todayStart },
        { id: "3", user_id: "b", currency: "USD", amount_minor: 20, completed_at: "2026-11-11T15:59:59.999Z" },
      ]);
      return Response.json([]);
    }

    assert.equal(init.method, "HEAD");
    assert.equal(init.headers.get("prefer"), "count=exact");
    assert.equal(filters.get("select"), "id");
    assert.equal(filters.get("limit"), "1");
    const dates = filters.getAll("created_at");
    if (pathname.endsWith("/download_events")) downloadBounds.push(dates);
    if (pathname.endsWith("/usage_events")) {
      assert.deepEqual(dates, [`lte.${asOf}`, `gte.${monthStart}`]);
      assert.equal(filters.get("action"), "eq.ai_chat");
      return new Response(null, { status: 503 });
    }
    const amount = dates.includes(`gte.${todayStart}`) ? 1 : dates.includes(`gte.${yesterdayStart}`) ? 2 : 4;
    return new Response(null, { headers: { "content-range": `0-0/${amount}` } });
  });

  const { live, reports } = await getOperationsData();
  assert.deepEqual(live.registrations.map(day => day.date), ["2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"]);
  assert.deepEqual(live.metrics, { totalUsers: 4, newUsersToday: 1, newUsersYesterday: 2, payingUsers: 2,
    payingUsers30d: 1, amounts: [{ currency: "CNY", amountMinor: 150, orders: 2 }, { currency: "USD", amountMinor: 20, orders: 1 }], downloads7d: 12 });
  assert.equal(downloadBounds.filter(dates => dates.includes(`gte.${weekStart}`)).length, 3);
  assert.deepEqual(paymentCursors, [null, "gt.1", "gt.3"]);
  assert.match(live.audience.find(item => item.title === "产品使用").text, /AI 对话 暂无数据/);
  assert.deepEqual(reports.map(report => report.date), ["2026-12-10"]);
});

test("service outages do not appear as zero activity and do not hide available reports", async t => {
  t.mock.method(globalThis, "fetch", async url => {
    if (new URL(url).pathname.endsWith("/admin_settings")) return Response.json([
      { key: `${OPERATIONS_REPORT_KEY_PREFIX}2026-12-10`, value: JSON.stringify(reportFixture()) },
    ]);
    return new Response(null, { status: 503 });
  });
  const { live, reports } = await getOperationsData();
  assert.equal(live, null);
  assert.equal(reports.length, 1);
});
