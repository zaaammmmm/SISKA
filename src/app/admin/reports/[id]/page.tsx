import type { Metadata } from "next";
import { LiveAdminReportDetail } from "@/components/live-pages";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  return { title: `Detail Laporan ${id}` };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <LiveAdminReportDetail id={id} />; }
