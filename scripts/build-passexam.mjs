import { execFileSync } from "node:child_process";
import { copyFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("..", import.meta.url));
const source = path.join(root, "electron", "passexam");
const appDir = path.join(root, "dist-electron", "passexam");
const { values: options } = parseArgs({ options: {
  stage: { type: "boolean" },
  platform: { type: "string" },
  arch: { type: "string" },
  target: { type: "string" },
} });
const stageOnly = options.stage ?? false;
const platform = options.platform ?? (process.platform === "win32" ? "win" : "mac");
const arch = options.arch ?? (platform === "win" ? "x64" : process.arch);
const defaultTarget = platform === "mac" ? "dmg" : "nsis";
const target = options.target ?? defaultTarget;
const configuredApiBase = process.env.PASSEXAM_API_URL;

if (platform !== "mac" && platform !== "win") {
  throw new Error("Pass --platform mac or --platform win.");
}
if (target !== defaultTarget && !(platform === "mac" && target === "zip")) {
  throw new Error("Choose dmg or zip for macOS, or nsis for Windows.");
}
if (!stageOnly && (arch !== "x64" && (platform !== "mac" || arch !== "arm64"))) {
  throw new Error("Choose x64 or arm64 for macOS, or x64 for Windows.");
}
if (!stageOnly && platform === "mac" && process.platform !== "darwin") {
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
  const { Arch, build, Platform } = require("electron-builder");
  const mac = platform === "mac";
  await build({
    projectDir: appDir,
    config: {
      appId: "com.passexam.desktop",
      productName: "PassExam",
      directories: { output: path.join(root, "release", "passexam") },
      electronVersion: require("electron/package.json").version,
      ...(process.env.PASSEXAM_ELECTRON_DIST ? { electronDist: process.env.PASSEXAM_ELECTRON_DIST } : {}),
      npmRebuild: false,
      ...(mac ? {
        afterPack: ({ appOutDir }) => {
          const bundle = path.join(appOutDir, "PassExam.app");
          execFileSync("/usr/bin/codesign", ["--force", "--deep", "--sign", "-", bundle]);
          execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle]);
        },
        mac: {
          artifactName: "${productName}-${version}-${arch}-mac.${ext}",
          category: "public.app-category.education",
          identity: null,
          notarize: false,
          extendInfo: {
            NSScreenCaptureUsageDescription: "PassExam captures the display you select during a practice session.",
          },
        },
        dmg: { writeUpdateInfo: false },
      } : {
        win: {
          artifactName: "${productName}-${version}-${arch}-win.${ext}",
          signAndEditExecutable: false,
        },
        nsis: {
          oneClick: false,
          perMachine: false,
          allowToChangeInstallationDirectory: true,
        },
      }),
    },
    targets: mac ? Platform.MAC.createTarget([target], Arch[arch]) : Platform.WINDOWS.createTarget([target], Arch.x64),
    publish: "never",
  });
}
