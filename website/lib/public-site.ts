import { PASSEXAM_BASE_PATH } from "../../shared/passexam-paths";
import { getSiteProduct, readProductSetting, requireIndependentOrigin, type SiteEnvironment } from "./site-product";

const DEFAULT_PUBLIC_SITE_ORIGIN = "https://passwisely.cn";

/** Server-owned public base URL for links that leave this application.
 * Request URLs/forwarding headers are neither canonical nor trusted: the local
 * Wrangler listener receives HTTP even when Nginx terminates public HTTPS.
 */
export function getPublicSiteBaseUrl(environment?: SiteEnvironment): string {
  const product = getSiteProduct(environment);
  const configured: unknown = readProductSetting("PUBLIC_SITE_URL", environment);
  if (configured === undefined && product === "passwisely") return DEFAULT_PUBLIC_SITE_ORIGIN;
  if (typeof configured !== "string") throw new Error("Invalid PUBLIC_SITE_URL configuration.");
  const value = configured.trim();
  // Check the actual syntax before URL parsing can normalize path traversal,
  // backslashes, empty query/fragment markers or embedded control characters.
  const input = /^[a-z][a-z0-9+.-]*:\/\/[^/?#\\@\s]+(\/[^?#\\\s]*)?$/i.exec(value);
  if (!input) {
    throw new Error("Invalid PUBLIC_SITE_URL configuration.");
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Invalid PUBLIC_SITE_URL configuration.");
  }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password ||
      url.search || url.hash) {
    throw new Error("Invalid PUBLIC_SITE_URL configuration.");
  }
  const configuredPath = input[1] || "/";
  if (product === "passexam" &&
      (configuredPath === PASSEXAM_BASE_PATH || configuredPath === `${PASSEXAM_BASE_PATH}/`)) {
    return `${url.origin}${PASSEXAM_BASE_PATH}`;
  }
  if (configuredPath !== "/") throw new Error("Invalid PUBLIC_SITE_URL configuration.");
  if (product === "passexam" && /^(?:www\.)?passwisely\.(?:cn|com)\.?$/i.test(url.hostname)) {
    throw new Error("PassExam on a PassWisely domain requires the /passexam path.");
  }
  requireIndependentOrigin("PUBLIC_SITE_URL", url.origin, environment);
  return url.origin;
}

export function getPublicSiteOrigin(): string {
  return new URL(getPublicSiteBaseUrl()).origin;
}
