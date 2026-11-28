import { getApiUserId } from "@/lib/auth";
import { PassExamError, processPassExamScreenshot } from "@/lib/passexam";
import { passExamStore } from "@/lib/passexam-store";
import { getSiteProduct } from "@/lib/site-product";
import { POST as postChat } from "../../ai/chat/completions/route";

function json(payload: unknown, status = 200): Response {
  return Response.json(payload, { status, headers: { "cache-control": "no-store", vary: "Authorization, Cookie" } });
}

export async function GET(request: Request): Promise<Response> {
  try {
    if (getSiteProduct() !== "passexam") return json({ error: "Not found." }, 404);
    const userId = await getApiUserId(request);
    if (!userId) return json({ error: "Authentication required." }, 401);
    return json({ results: await passExamStore.listResults(userId) });
  } catch {
    return json({ error: "PassExam results are temporarily unavailable." }, 503);
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    if (getSiteProduct() !== "passexam") return json({ error: "Not found." }, 404);
    const userId = await getApiUserId(request);
    if (!userId) return json({ error: "Authentication required." }, 401);
    return json(await processPassExamScreenshot(request, userId, passExamStore, postChat));
  } catch (error) {
    if (error instanceof PassExamError) return json({ error: error.message }, error.status);
    return json({ error: "PassExam processing is temporarily unavailable." }, 503);
  }
}
