import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createProductionTsLoader } from "../../desktop-api/tests/helpers/production-typescript.mjs";

const routePath = fileURLToPath(new URL("../app/api/admin/operations/route.ts", import.meta.url));
const accessPath = fileURLToPath(new URL("../lib/operations-access.ts", import.meta.url));
const owner = { id: "owner-profile", email: "owner@example.test" };
const other = { id: "other-profile", email: "owner@example.test" };

function loadRoute({ user = null, legacyAdmin = false, product = "passwisely", roleId = owner.id } = {}) {
  let reads = 0;
  const access = createProductionTsLoader({ mocks: {
    "./supabase": { adminRest: async (query) => {
      assert.match(query, /key=eq\.passwisely\.ops\.admin_user_id/);
      return roleId ? [{ value: roleId }] : [];
    } },
    "cloudflare:workers": { env: { SITE_PRODUCT: product } },
  } })(accessPath);
  const route = createProductionTsLoader({ mocks: {
    "@/lib/admin-auth": { isAdminAuthenticated: async () => legacyAdmin },
    "@/lib/auth": { getCurrentUser: async () => user },
    "@/lib/operations-access": access,
    "@/lib/operations-data": { getOperationsData: async () => {
      reads += 1;
      return { live: null, reports: [] };
    } },
    "@/lib/site-product": { getSiteProduct: () => product },
  } })(routePath);
  return { get: route.GET, reads: () => reads };
}

test("operations data is never read for anonymous, ordinary or PassExam sessions", async () => {
  for (const [scenario, code] of [
    [{}, 401],
    [{ user: other }, 403],
    [{ user: owner, roleId: "" }, 403],
    [{ product: "passexam", user: owner, legacyAdmin: true }, 404],
  ]) {
    const route = loadRoute(scenario);
    const response = await route.get();
    assert.equal(response.status, code);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.deepEqual(Object.keys(await response.json()), ["error"]);
    assert.equal(route.reads(), 0);
  }
});

test("the account ID grant and the existing admin session can read private operations data", async () => {
  for (const scenario of [{ user: owner }, { legacyAdmin: true }]) {
    const route = loadRoute(scenario);
    const response = await route.get();
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.deepEqual(await response.json(), { live: null, reports: [] });
    assert.equal(route.reads(), 1);
  }
});
