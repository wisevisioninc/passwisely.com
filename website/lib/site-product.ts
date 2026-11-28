import { env } from "cloudflare:workers";

export type SiteProduct = "passwisely" | "passexam";
export type SiteEnvironment = Record<string, string | undefined>;

const runtimeEnvironment = () => env as unknown as SiteEnvironment;

export function getSiteProduct(environment: SiteEnvironment = runtimeEnvironment()): SiteProduct {
  const product = environment.SITE_PRODUCT;
  if (product === undefined || product === "passwisely") return "passwisely";
  if (product === "passexam") return product;
  throw new Error("Invalid SITE_PRODUCT configuration.");
}

export function readProductSetting(
  name: string,
  environment: SiteEnvironment = runtimeEnvironment(),
): string | undefined {
  const key = getSiteProduct(environment) === "passexam" ? `PASSEXAM_${name}` : name;
  return environment[key];
}

export function getSiteProductName(): "PassWisely" | "PassExam" {
  return getSiteProduct() === "passexam" ? "PassExam" : "PassWisely";
}

export function requireIndependentOrigin(
  name: "SUPABASE_URL" | "PUBLIC_SITE_URL",
  origin: string,
  environment: SiteEnvironment = runtimeEnvironment(),
): void {
  if (getSiteProduct(environment) !== "passexam") return;
  const wiseSetting = environment[name]?.trim();
  if (!wiseSetting) return;
  let wiseOrigin: string;
  try { wiseOrigin = new URL(wiseSetting).origin; }
  catch { return; }
  if (origin === wiseOrigin) throw new Error(`PassExam requires an independent ${name}.`);
}
