import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createProductionTsLoader } from "../../desktop-api/tests/helpers/production-typescript.mjs";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

test("password recovery avoids account enumeration and uses Supabase recovery", async () => {
  const [route, supabase] = await Promise.all([
    read("../app/api/auth/forgot-password/route.ts"),
    read("../lib/supabase.ts"),
  ]);
  assert.match(route, /return Response\.json\(\{ success: true \}\)/);
  assert.match(route, /requestPasswordReset/);
  assert.match(supabase, /\/auth\/v1\/recover\?redirect_to=/);
});

test("password changes require current credentials and validate the replacement", async () => {
  const route = await read("../app/api/auth/change-password/route.ts");
  assert.match(route, /signInWithPassword\(user\.email, currentPassword\)/);
  assert.match(route, /validatePassword\(newPassword\)/);
  assert.match(route, /updateAuthUserPassword\(user\.id, newPassword\)/);
});

test("website and desktop expose forgot and change password controls", async () => {
  const [site, desktopAuth, preload] = await Promise.all([
    read("../app/PassWiselySite.tsx"),
    read("../../src/_pages/AuthPage.tsx"),
    read("../../electron/preload.ts"),
  ]);
  assert.match(site, /forgotPassword/);
  assert.match(site, /changePassword/);
  assert.match(desktopAuth, /accountForgotPassword/);
  assert.match(preload, /accountChangePassword/);
});

test("desktop login uses the app icon, precise errors, and a quit control", async () => {
  const [
    site,
    preload,
    handlers,
    login,
    toolbar,
    loginLogo,
    toolbarLogo,
    packagedAppIcon,
  ] = await Promise.all([
    read("../../src/_pages/AuthPage.tsx"),
    read("../../electron/preload.ts"),
    read("../../electron/ipcHandlers.ts"),
    read("../app/api/auth/login/route.ts"),
    read("../../src/components/Queue/QueueCommands.tsx"),
    readFile(new URL("../../public/logo512.png", import.meta.url)),
    readFile(new URL("../../public/logo192.png", import.meta.url)),
    readFile(
      new URL("../../assets/icons/png/icon-512x512.png", import.meta.url),
    ),
  ]);
  assert.match(site, /src="\.\/logo512\.png"/);
  assert.match(toolbar, /src="\.\/logo192\.png"/);
  assert.doesNotMatch(toolbar, /src="\/logo192\.png"/);
  assert.doesNotMatch(site, />\s*P\s*</);
  assert.match(site, /账号邮箱不存在/);
  assert.match(site, /密码不正确/);
  assert.match(site, /window\.electronAPI\.quitApp/);
  assert.match(preload, /ipcRenderer\.invoke\("quit-app"\)/);
  assert.match(handlers, /ipcMain\.handle\("quit-app"/);
  assert.match(login, /"email_not_found"/);
  assert.match(login, /"invalid_password"/);
  // Missing-token semantics are exercised by the production AccountService in
  // desktop-api/tests/authentication-lifecycle.test.mjs (missing-token lifecycle case).
  assert.deepEqual(loginLogo, packagedAppIcon);
  assert.deepEqual(
    toolbarLogo,
    await readFile(
      new URL("../../assets/icons/png/icon-192x192.png", import.meta.url),
    ),
  );
});


test("shared registration and new-password policy enforces 8–32 characters with letters and numbers", () => {
  const { validatePassword } = createProductionTsLoader({
    env: {},
    mocks: {
      "cloudflare:workers": { env: {} },
      "next/headers": { cookies: async () => { throw new Error("No cookie access expected"); } },
      "@/lib/supabase": {},
    },
  })(new URL("../lib/auth.ts", import.meta.url).pathname);
  for (const password of ["a1".concat("x".repeat(6)), "a1".concat("x".repeat(30))]) {
    assert.equal(validatePassword(password), null);
  }
  for (const password of ["a1".concat("x".repeat(5)), "a1".concat("x".repeat(31)), "abcdefgh", "12345678"]) {
    assert.equal(
      validatePassword(password),
      "Password must be 8–32 characters and include a letter and a number.",
    );
  }
});
