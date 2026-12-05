import type { Metadata } from "next";
import { Suspense } from "react";
import { LiveAdminChatPage } from "@/components/live-pages";

export const metadata: Metadata = { title: "Chat Pengguna" };

export default function Page() {
  return (
    <Suspense fallback={<p className="help">Memuat percakapan…</p>}>
      <LiveAdminChatPage />
    </Suspense>
  );
}
