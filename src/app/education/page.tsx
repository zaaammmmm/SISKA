import type { Metadata } from "next";
import { PublicEducationPage } from "@/components/public-pages";
import { resolveSsoRolloutFlags } from "@/server/sso/config";

export const metadata: Metadata = { title: "Edukasi" };

export default function Page() {
  const { allowLocalReporterRegistration } = resolveSsoRolloutFlags();
  return <PublicEducationPage allowRegistration={allowLocalReporterRegistration} />;
}
