import type { Metadata } from "next";
import { ServicesPage } from "@/components/public-pages";
import { resolveSsoRolloutFlags } from "@/server/sso/config";

export const metadata: Metadata = { title: "Layanan" };
export const dynamic = "force-dynamic";

export default function Page() {
  const { allowLocalReporterRegistration } = resolveSsoRolloutFlags();
  return <ServicesPage allowRegistration={allowLocalReporterRegistration} />;
}
