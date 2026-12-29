import type { Metadata } from "next";
import { EducationDetailPage } from "@/components/public-pages";
import { resolveSsoRolloutFlags } from "@/server/sso/config";

const LESSON_TITLES: Record<string, string> = {
  "1": "Fisik",
  "2": "Verbal",
  "3": "Digital",
  "4": "Nonverbal",
  "5": "Pemaksaan dan Relasi Kuasa",
};

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const topic = LESSON_TITLES[id];
  return { title: topic ? `Edukasi: ${topic}` : "Detail Edukasi" };
}

export function generateStaticParams() {
  return Object.keys(LESSON_TITLES).map((id) => ({ id }));
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { allowLocalReporterRegistration } = resolveSsoRolloutFlags();
  return <EducationDetailPage id={id} allowRegistration={allowLocalReporterRegistration} />;
}
