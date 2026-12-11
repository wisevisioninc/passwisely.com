const bucket = "passwisely-releases-prod";
const region = "cn-beijing";
const algorithm = "OSS4-HMAC-SHA256";
const encoder = new TextEncoder();
export const OSS_RELEASE_ORIGIN = `https://${bucket}.oss-${region}.aliyuncs.com`;

/** @param {ArrayBuffer} bytes */
function hex(bytes) {
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

/** @param {BufferSource} key @param {string} message */
async function hmac(key, message) {
  const signer = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", signer, encoder.encode(message));
}

/** @param {string} url @param {"GET" | "HEAD"} method
 * @param {{ ALIYUN_ACCESS_KEY_ID?: string, ALIYUN_ACCESS_KEY_SECRET?: string }} env
 */
export async function signInstallerUrl(url, method, env, now = new Date()) {
  const target = new URL(url);
  const id = env.ALIYUN_ACCESS_KEY_ID?.trim();
  const secret = env.ALIYUN_ACCESS_KEY_SECRET?.trim();
  if (!id || !secret || !["GET", "HEAD"].includes(method) || target.origin !== OSS_RELEASE_ORIGIN ||
      target.username || target.password || target.search || target.hash ||
      !/^\/releases\/v\d+\.\d+\.\d+\/(?:r\d+\/)?PassWisely-(?:macOS-(?:arm64|x64)\.dmg|Windows-x64\.exe)$/.test(target.pathname)) {
    throw new Error("Installer signing is unavailable.");
  }
  const timestamp = now.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const date = timestamp.slice(0, 8);
  const scope = `${date}/${region}/oss/aliyun_v4_request`;
  const query = [
    "x-oss-additional-headers=host",
    `x-oss-credential=${encodeURIComponent(`${id}/${scope}`)}`,
    `x-oss-date=${timestamp}`,
    "x-oss-expires=900",
    `x-oss-signature-version=${algorithm}`,
  ].join("&");
  const canonical = `${method}\n/${bucket}${target.pathname}\n${query}\nhost:${target.host}\n\nhost\nUNSIGNED-PAYLOAD`;
  const digest = hex(await crypto.subtle.digest("SHA-256", encoder.encode(canonical)));
  const dateKey = await hmac(encoder.encode(`aliyun_v4${secret}`), date);
  const regionKey = await hmac(dateKey, region);
  const serviceKey = await hmac(regionKey, "oss");
  const signingKey = await hmac(serviceKey, "aliyun_v4_request");
  const signature = hex(await hmac(signingKey, `${algorithm}\n${timestamp}\n${scope}\n${digest}`));
  return `${target.href}?${query}&x-oss-signature=${signature}`;
}
