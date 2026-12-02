import { EducationDetailPage } from "@/components/public-pages";
import { resolveSsoRolloutFlags } from "@/server/sso/config";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { allowLocalReporterRegistration } = resolveSsoRolloutFlags();
  return <EducationDetailPage id={id} allowRegistration={allowLocalReporterRegistration} />;
}
