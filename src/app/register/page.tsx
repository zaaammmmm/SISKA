import type { Metadata } from "next";
import { RegisterPage } from "@/components/auth-pages";
import { resolveSsoRolloutFlags } from "@/server/sso/config";

export const metadata: Metadata = { title: "Daftar" };
export const dynamic = "force-dynamic";

export default function Page() {
  const rollout = resolveSsoRolloutFlags();
  return (
    <RegisterPage
      allowLocalReporterRegistration={rollout.allowLocalReporterRegistration}
    />
  );
}
