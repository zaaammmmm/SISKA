import type { Metadata } from "next";
import { AboutPage } from "@/components/public-pages";
import { resolveSsoRolloutFlags } from "@/server/sso/config";

export const metadata: Metadata = { title: "Tentang" };

export default function Page() {
  const { allowLocalReporterRegistration } = resolveSsoRolloutFlags();
  return <AboutPage allowRegistration={allowLocalReporterRegistration} />;
}
