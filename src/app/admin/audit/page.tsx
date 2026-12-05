import type { Metadata } from "next";
import { LiveAdminAuditPage } from "@/components/live-pages";

export const metadata: Metadata = { title: "Log Audit" };

export default function AdminAuditPage() {
  return <LiveAdminAuditPage />;
}
