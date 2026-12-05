import type { Metadata } from "next";
import { LiveAdminDashboard } from "@/components/live-pages";

export const metadata: Metadata = { title: "Dashboard Admin" };

export default function Page() { return <LiveAdminDashboard />; }
