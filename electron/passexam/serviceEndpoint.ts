import { readFileSync } from "node:fs";
import path from "node:path";
import { PASSEXAM_BASE_PATH } from "../../shared/passexam-paths";

const PASS_EXAM_SHARED_API_BASE = `https://passwisely.com${PASSEXAM_BASE_PATH}/api`;
const PASS_WISELY_HOST = /^(?:(?:www|api|admin)\.)?passwisely\.(?:com|cn)\.?$/;

export function validatePassExamApiBase(value: unknown, allowLoopbackHttp = false): string {
  const input = typeof value === "string" ? value.trim() : "";
  if (!/^https?:\/\/[^/?#\\\s]+(?:\/[^?#\\\s]*)?$/i.test(input)) {
    throw new Error("Configure PASSEXAM_API_URL with the PassExam HTTPS API base, including /api.");
  }
  const endpoint = new URL(input);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname);
  endpoint.pathname = endpoint.pathname.replace(/\/+$/, "");
  if (endpoint.username || endpoint.password || !endpoint.pathname.endsWith("/api") ||
      (endpoint.protocol !== "https:" && !(allowLoopbackHttp && endpoint.protocol === "http:" && loopback))) {
    throw new Error("PassExam requires an HTTPS API base ending in /api.");
  }
  if (PASS_WISELY_HOST.test(endpoint.hostname) && endpoint.href !== PASS_EXAM_SHARED_API_BASE) {
    throw new Error(`PassExam requires ${PASS_EXAM_SHARED_API_BASE} when sharing the PassWisely website.`);
  }
  return endpoint.href;
}

export function getPassExamApiBase(packaged: boolean): string {
  const override = packaged ? undefined : process.env.PASSEXAM_API_URL;
  if (override !== undefined) return validatePassExamApiBase(override, true);
  const filename = path.join(__dirname, "service-config.json");
  let config: { apiBase?: unknown };
  try {
    config = JSON.parse(readFileSync(filename, "utf8"));
  } catch {
    throw new Error("PassExam service configuration is missing or invalid.");
  }
  return validatePassExamApiBase(config?.apiBase, !packaged);
}
