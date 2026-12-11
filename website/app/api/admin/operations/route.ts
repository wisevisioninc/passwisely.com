import { isAdminAuthenticated } from "@/lib/admin-auth";
import { getCurrentUser } from "@/lib/auth";
import { canViewOperations } from "@/lib/operations-access";
import { getOperationsData } from "@/lib/operations-data";
import { getSiteProduct } from "@/lib/site-product";

const headers = { "cache-control": "private, no-store", vary: "Cookie" };

export async function GET(): Promise<Response> {
  if (getSiteProduct() !== "passwisely") {
    return Response.json({ error: "Not found." }, { status: 404, headers });
  }
  if (!(await isAdminAuthenticated())) {
    const user = await getCurrentUser();
    if (!user) return Response.json({ error: "Authentication required." }, { status: 401, headers });
    if (!(await canViewOperations(user))) {
      return Response.json({ error: "Operations access required." }, { status: 403, headers });
    }
  }
  try {
    return Response.json(await getOperationsData(), { headers });
  } catch {
    return Response.json({ error: "Operations data is temporarily unavailable." }, { status: 503, headers });
  }
}
