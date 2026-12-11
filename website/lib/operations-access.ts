import type { AccountUser } from "./auth";
import { getSiteProduct } from "./site-product";
import { adminRest } from "./supabase";

const operationsAdminKey = "passwisely.ops.admin_user_id";

export async function canViewOperations(user: AccountUser | null): Promise<boolean> {
  if (!user?.id || getSiteProduct() !== "passwisely") return false;

  // Bind the grant to the authenticated account ID. Self-service registration
  // accepts an email address, so an address alone cannot identify an operator.
  const rows = await adminRest<{ value: string }[]>(
    `admin_settings?select=value&key=eq.${operationsAdminKey}&limit=1`,
  ).catch(() => []);
  return Array.isArray(rows) && rows[0]?.value === user.id;
}
