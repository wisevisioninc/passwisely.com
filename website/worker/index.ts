/** Cloudflare Worker entry point for the vinext-starter template. */
import { handleImageOptimization, DEFAULT_DEVICE_SIZES, DEFAULT_IMAGE_SIZES } from "vinext/server/image-optimization";
import handler from "vinext/server/app-router-entry";
import { stabilizeRequestBody } from "./request-body";
import { getSiteProduct, type SiteEnvironment, type SiteProduct } from "../lib/site-product";
import { getPublicSiteBaseUrl } from "../lib/public-site";

interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  IMAGES: {
    input(stream: ReadableStream): {
      transform(options: Record<string, unknown>): {
        output(options: { format: string; quality: number }): Promise<{ response(): Response }>;
      };
    };
  };
  SUPABASE_URL?: string;
  SUPABASE_SECRET_KEY?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

const passExamRoutes = new Set([
  "/",
  "/dashboard",
  "/api/account",
  "/api/account/passexam",
  "/api/account/usage",
  "/api/ai/chat/completions",
  "/api/auth/change-password",
  "/api/auth/forgot-password",
  "/api/auth/login",
  "/api/auth/logout",
  "/api/auth/register",
  "/api/auth/reset-password",
  "/api/checkout",
  "/api/credits/consume",
  "/api/desktop/passexam",
  "/api/passexam/product",
  "/api/payments/alipay/notify",
  "/api/payments/wechat/notify",
]);

function isPassExamRoute(pathname: string): boolean {
  if (pathname.includes("%")) return false;
  const path = pathname.replace(/\/+$/, "") || "/";
  return passExamRoutes.has(path) ||
    /^\/api\/payments\/status\/[a-zA-Z0-9_-]+$/.test(path) ||
    pathname.startsWith("/assets/") || pathname.startsWith("/_next/");
}

// Image security config. SVG sources with .svg extension auto-skip the
// optimization endpoint on the client side (served directly, no proxy).
// To route SVGs through the optimizer (with security headers), set
// dangerouslyAllowSVG: true in next.config.js and uncomment below:
// const imageConfig: ImageConfig = { dangerouslyAllowSVG: true };

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    let product: SiteProduct;
    try { product = getSiteProduct(env as unknown as SiteEnvironment); }
    catch {
      return Response.json({ error: "Invalid site configuration." }, { status: 503, headers: { "cache-control": "no-store" } });
    }
    if (product === "passexam") {
      let basePath: string;
      try { basePath = new URL(getPublicSiteBaseUrl(env as unknown as SiteEnvironment)).pathname.replace(/\/$/, ""); }
      catch {
        return Response.json({ error: "Invalid site configuration." }, { status: 503, headers: { "cache-control": "no-store" } });
      }
      const pathname = url.pathname;
      const relative = !basePath ? pathname : pathname === basePath ? "/" :
        pathname.startsWith(`${basePath}/`) ? pathname.slice(basePath.length) : "";
      if (!relative || !isPassExamRoute(relative)) {
        return Response.json({ error: "Not found." }, { status: 404, headers: { "cache-control": "no-store" } });
      }
      if (basePath && (relative.startsWith("/assets/") || relative.startsWith("/_next/static/")) &&
          (request.method === "GET" || request.method === "HEAD")) {
        // The Vinext build emits asset URLs with basePath, but the asset
        // binding stores them relative to the client build directory.
        url.pathname = relative;
        return env.ASSETS.fetch(new Request(url, { method: request.method, headers: request.headers }));
      }
    }
    const startedAt = Date.now();
    const stable = await stabilizeRequestBody(request);
    if (!stable.ok) {
      const response = Response.json({
        error: stable.code === "REQUEST_BODY_TOO_LARGE" ? "Request body is too large." : "Invalid request body.",
        code: stable.code,
      }, { status: stable.status, headers: { "cache-control": "no-store" } });
      if (product === "passwisely") recordRequest(url.pathname, response.status, Date.now() - startedAt, env, ctx);
      return response;
    }

    if (url.pathname === "/_vinext/image") {
      const allowedWidths = [...DEFAULT_DEVICE_SIZES, ...DEFAULT_IMAGE_SIZES];
      return handleImageOptimization(stable.request, {
        fetchAsset: (path) => env.ASSETS.fetch(new Request(new URL(path, request.url))),
        transformImage: async (body, { width, format, quality }) => {
          const result = await env.IMAGES.input(body).transform(width > 0 ? { width } : {}).output({ format, quality });
          return result.response();
        },
      }, allowedWidths);
    }

    const response = await handler.fetch(stable.request, env, ctx);
    if (product === "passwisely") recordRequest(url.pathname, response.status, Date.now() - startedAt, env, ctx);
    return response;
  },
};

interface PendingMetric {
  bucket: string;
  route: string;
  requests: number;
  errors: number;
  durationMsTotal: number;
  maxDurationMs: number;
}

const pendingMetrics = new Map<string, PendingMetric>();
let lastFlushAt = 0;
let flushPromise: Promise<void> | null = null;

function routeGroup(pathname: string): string {
  if (pathname === "/") return "page:home";
  if (pathname.startsWith("/admin")) return "page:admin";
  const api = pathname.match(/^\/api\/([^/]+)(?:\/([^/]+))?/);
  if (api) return `api:${api[1]}${api[2] ? `/${api[2]}` : ""}`.slice(0, 80);
  return "page:other";
}

function recordRequest(
  pathname: string,
  status: number,
  durationMs: number,
  env: Env,
  ctx: ExecutionContext,
) {
  const bucket = new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString();
  const route = routeGroup(pathname);
  const key = `${bucket}:${route}`;
  const metric = pendingMetrics.get(key) || {
    bucket,
    route,
    requests: 0,
    errors: 0,
    durationMsTotal: 0,
    maxDurationMs: 0,
  };
  metric.requests += 1;
  metric.errors += status >= 500 ? 1 : 0;
  metric.durationMsTotal += Math.max(0, durationMs);
  metric.maxDurationMs = Math.max(metric.maxDurationMs, durationMs);
  pendingMetrics.set(key, metric);

  if (Date.now() - lastFlushAt >= 10_000 && !flushPromise) {
    lastFlushAt = Date.now();
    flushPromise = flushMetrics(env).finally(() => { flushPromise = null; });
    ctx.waitUntil(flushPromise);
  }
}

async function flushMetrics(env: Env) {
  const url = env.SUPABASE_URL?.trim().replace(/\/+$/, "");
  const key = env.SUPABASE_SECRET_KEY?.trim() || env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key || pendingMetrics.size === 0) return;
  const rows = [...pendingMetrics.values()];
  pendingMetrics.clear();
  try {
    const response = await fetch(`${url}/rest/v1/rpc/record_service_metrics`, {
      method: "POST",
      headers: {
        apikey: key,
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ p_rows: rows }),
    });
    if (!response.ok) throw new Error(`metrics flush failed: ${response.status}`);
  } catch {
    for (const row of rows) {
      const existing = pendingMetrics.get(`${row.bucket}:${row.route}`);
      if (!existing) pendingMetrics.set(`${row.bucket}:${row.route}`, row);
      else {
        existing.requests += row.requests;
        existing.errors += row.errors;
        existing.durationMsTotal += row.durationMsTotal;
        existing.maxDurationMs = Math.max(existing.maxDurationMs, row.maxDurationMs);
      }
    }
  }
}

export default worker;
