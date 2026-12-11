import { env } from "cloudflare:workers";
import { getCurrentUser } from "./auth";
import { downloadArtifact } from "./downloads";
import { signInstallerUrl } from "./oss-release-signing.mjs";

export async function installerDownload(platform: string, method: "GET" | "HEAD"): Promise<Response> {
  const artifact = downloadArtifact(platform);
  const headers = new Headers({ "cache-control": "private, no-store", "referrer-policy": "no-referrer" });
  if (!artifact) return new Response(null, { status: 404, headers });
  if (!await getCurrentUser()) {
    headers.set("location", "/?download=1");
    return new Response(null, { status: 303, headers });
  }
  try {
    if (!artifact.available) throw new Error("Installer is unavailable.");
    const credentials = env as Record<string, string | undefined>;
    headers.set("location", await signInstallerUrl(artifact.url, method, credentials));
  } catch {
    headers.set("retry-after", "300");
    return new Response(method === "GET" ? "下载安装包暂时不可用，请稍后重试。 The installer is temporarily unavailable." : null, { status: 503, headers });
  }
  headers.set("x-content-type-options", "nosniff");
  headers.set("x-passwisely-release-version", artifact.version);
  if (artifact.sha256) headers.set("x-passwisely-artifact-sha256", artifact.sha256);
  return new Response(null, { status: 307, headers });
}
