import { execFileSync } from "node:child_process";
import { copyFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("..", import.meta.url));
const source = path.join(root, "electron", "passexam");
const appDir = path.join(root, "dist-electron", "passexam");
const stageOnly = process.argv[2] === "--stage";
const configuredApiBase = process.env.PASSEXAM_API_URL;

if (!stageOnly && process.platform !== "darwin") {
  throw new Error("Build the PassExam macOS app on a Mac.");
}
if (!stageOnly && !configuredApiBase?.trim()) {
  throw new Error("Set PASSEXAM_API_URL to the PassExam HTTPS API base before packaging.");
}

rmSync(appDir, { recursive: true, force: true });
execFileSync(process.execPath, [
  require.resolve("typescript/bin/tsc"),
  "--project", path.join(source, "tsconfig.json"),
], { cwd: root, stdio: "inherit" });

for (const file of ["window.html", "window.js", "window.css"]) {
  copyFileSync(path.join(source, file), path.join(appDir, "electron", "passexam", file));
}
if (configuredApiBase !== undefined) {
  const compiled = path.join(appDir, "electron", "passexam");
  const { validatePassExamApiBase } = require(path.join(compiled, "serviceEndpoint.js"));
  const apiBase = validatePassExamApiBase(configuredApiBase, stageOnly);
  writeFileSync(path.join(compiled, "service-config.json"), JSON.stringify({ apiBase }) + "\n");
}

writeFileSync(path.join(appDir, "package.json"), JSON.stringify({
  name: "passexam",
  productName: "PassExam",
  version: "0.3.0",
  description: "PassExam practice question capture and review",
  author: "PassExam",
  main: "electron/passexam/main.js",
  private: true,
}, null, 2) + "\n");

if (!stageOnly) {
  const { build, Platform } = require("electron-builder");
  await build({
    projectDir: appDir,
    config: {
      appId: "com.passexam.desktop",
      productName: "PassExam",
      directories: { output: path.join(root, "release", "passexam") },
      electronVersion: require("electron/package.json").version,
      ...(process.env.PASSEXAM_ELECTRON_DIST ? { electronDist: process.env.PASSEXAM_ELECTRON_DIST } : {}),
      npmRebuild: false,
      afterPack: ({ appOutDir }) => {
        const bundle = path.join(appOutDir, "PassExam.app");
        execFileSync("/usr/bin/codesign", ["--force", "--deep", "--sign", "-", bundle]);
        execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle]);
      },
      mac: {
        category: "public.app-category.education",
        identity: null,
        notarize: false,
        extendInfo: {
          NSScreenCaptureUsageDescription: "PassExam captures the display you select during a practice session.",
        },
      },
    },
    targets: Platform.MAC.createTarget(["zip"]),
    publish: "never",
  });
}
