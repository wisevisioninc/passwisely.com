import { clearSession } from "@/lib/auth";

export async function POST(request: Request) {
  await clearSession(request);
  return Response.json({ success: true });
}
