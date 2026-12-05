import type { Metadata } from "next";
import { LiveUserDashboard } from "@/components/live-pages";

export const metadata: Metadata = { title: "Dashboard" };

export default function Page() { return <LiveUserDashboard />; }
