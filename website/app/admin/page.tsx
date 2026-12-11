import type { Metadata } from "next";
import { getSiteProduct } from "@/lib/site-product";
import AdminDashboard from "./AdminDashboard";

export const metadata: Metadata = { title: "管理后台", robots: { index: false, follow: false } };

export default function AdminPage() {
  return <AdminDashboard showOperations={getSiteProduct() === "passwisely"} />;
}
