import { Buffer } from "node:buffer";
import { getApiUserId } from "@/lib/auth";
import { passExamStore } from "@/lib/passexam-store";
import { getSiteProduct } from "@/lib/site-product";

const PAGE_SIZE = 30;
const headers = { "cache-control": "no-store, private", vary: "Cookie, Authorization" };
const timestamp = /^(?!0000)\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-](?:0\d|1[0-5]):[0-5]\d)$/;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function parseCursor(value: string): { createdAt: string; id: string } | null {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) return null;
  try {
    const parts: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (!Array.isArray(parts) || parts.length !== 2) return null;
    const [createdAt, id] = parts;
    if (typeof createdAt !== "string" || !timestamp.test(createdAt) ||
        !Number.isFinite(Date.parse(createdAt)) || typeof id !== "string" || !uuid.test(id)) return null;
    const date = createdAt.slice(0, 10);
    if (new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) return null;
    // Pass the original timestamp to Postgres to retain sub-millisecond ordering.
    return { createdAt, id };
  } catch {
    return null;
  }
}

export async function GET(request: Request): Promise<Response> {
  try {
    if (getSiteProduct() !== "passexam") return Response.json({ error: "Not found." }, { status: 404, headers });
    const userId = await getApiUserId(request);
    if (!userId) return Response.json({ error: "Authentication required." }, { status: 401, headers });

    const cursors = new URL(request.url).searchParams.getAll("cursor");
    const before = cursors.length === 1 ? parseCursor(cursors[0]) : undefined;
    if (cursors.length && !before) {
      return Response.json({ error: "Invalid PassExam cursor." }, { status: 400, headers });
    }

    const rows = await passExamStore.listResultsPage(userId, before ?? undefined);
    const results = rows.slice(0, PAGE_SIZE);
    const last = results.at(-1);
    const nextCursor = rows.length > PAGE_SIZE && last
      ? Buffer.from(JSON.stringify([last.createdAt, last.id])).toString("base64url")
      : null;
    return Response.json({ results, nextCursor }, { headers });
  } catch {
    return Response.json({ error: "PassExam history is temporarily unavailable." }, { status: 503, headers });
  }
}
