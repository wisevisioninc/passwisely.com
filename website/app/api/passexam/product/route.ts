import { getSiteProduct } from "@/lib/site-product";

const headers = { "cache-control": "no-store" };

export function GET(): Response {
  if (getSiteProduct() !== "passexam") {
    return Response.json({ error: "Not found." }, { status: 404, headers });
  }
  return Response.json({ product: "passexam" }, { headers });
}
