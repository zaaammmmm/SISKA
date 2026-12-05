import type { Metadata } from "next";
import { ForgotPage } from "@/components/auth-pages";

export const metadata: Metadata = { title: "Lupa Password" };

export default function Page() { return <ForgotPage />; }
