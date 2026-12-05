import type { Metadata } from "next";
import { LiveProfilePage } from "@/components/live-pages";

export const metadata: Metadata = { title: "Profil dan Pengaturan" };

export default function Page() { return <LiveProfilePage />; }
