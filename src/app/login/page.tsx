import type { Metadata } from "next";
import { Suspense } from "react";
import { LoginPage } from "@/components/auth-pages";
import { resolveSsoRolloutFlags } from "@/server/sso/config";

export const metadata: Metadata = { title: "Masuk" };
export const dynamic = "force-dynamic";

export default function Page() {
  const rollout = resolveSsoRolloutFlags();
  return (
    <Suspense fallback={null}>
      <LoginPage
        allowLocalReporterRegistration={rollout.allowLocalReporterRegistration}
        allowLocalReporterLogin={rollout.allowLocalReporterLogin}
      />
    </Suspense>
  );
}
