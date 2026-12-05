import type { Metadata } from "next";
import { Suspense } from "react";
import { LiveUserChatPage } from "@/components/live-pages";

export const metadata: Metadata = { title: "Chat dengan Admin" };

export default function Page() {
  return (
    <Suspense fallback={<p className="help">Memuat percakapan…</p>}>
      <LiveUserChatPage />
    </Suspense>
  );
}
