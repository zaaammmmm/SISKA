import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, ArrowRight, Info } from "lucide-react";
import { EDUCATION_LESSONS } from "@/components/public-pages";

export function generateStaticParams() {
  return EDUCATION_LESSONS.map((lesson) => ({ id: lesson.id }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const lesson = EDUCATION_LESSONS.find((item) => item.id === id);
  return { title: lesson ? `Edukasi: ${lesson.title}` : "Materi Edukasi" };
}

export default async function UserEducationDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const lesson = EDUCATION_LESSONS.find((item) => item.id === id);

  if (!lesson) {
    return (
      <>
        <div className="page-head">
          <div>
            <h1>Materi tidak ditemukan</h1>
            <p>Topik edukasi yang kamu cari tidak tersedia.</p>
          </div>
          <Link href="/user/education" className="btn btn-primary">Kembali ke materi edukasi</Link>
        </div>
      </>
    );
  }

  const prev = Number(id) === 1 ? EDUCATION_LESSONS.length : Number(id) - 1;
  const next = Number(id) === EDUCATION_LESSONS.length ? 1 : Number(id) + 1;

  return (
    <>
      <div className="page-head">
        <div>
          <Link href="/user/education" className="back"><ArrowLeft size={16} aria-hidden /> Semua materi</Link>
          <h1 style={{ marginTop: 8 }}>{lesson.title}</h1>
          <p>{lesson.subtitle}</p>
        </div>
        <Link href="/user/chat" className="btn btn-outline">Chat dengan admin</Link>
      </div>
      <div className="article-layout">
        <article className="article">
          <section>
            <h2>Pengertian</h2>
            <p>{lesson.intro}</p>
          </section>
          <section>
            <h2>Bentuk yang perlu dikenali</h2>
            <p>Contoh berikut membantu mengenali perilaku yang dapat melanggar batas. Situasi setiap orang berbeda.</p>
            <ul>{lesson.examples.map((item) => <li key={item}>{item}</li>)}</ul>
          </section>
          <section>
            <h2>Kemungkinan dampak</h2>
            <p>{lesson.impact}</p>
          </section>
          <section className="callout">
            <h2>Pilihan langkah yang aman</h2>
            <p>{lesson.action}</p>
          </section>
          <div className="note note-warn" role="note" style={{ marginTop: 32 }}>
            <Info aria-hidden />
            <div>Materi ini bukan penilaian hukum, diagnosis, atau pengganti layanan profesional. Jika berada dalam bahaya langsung, cari tempat aman dan hubungi layanan darurat setempat.</div>
          </div>
          <nav className="article-nav" aria-label="Materi lain">
            <Link href={`/user/education/${prev}`} className="btn btn-outline"><ArrowLeft aria-hidden /> Materi sebelumnya</Link>
            <Link href={`/user/education/${next}`} className="btn btn-primary">Materi berikutnya <ArrowRight aria-hidden /></Link>
          </nav>
        </article>
        <aside className="article-aside" aria-label="Daftar materi">
          <h2>Semua materi</h2>
          {EDUCATION_LESSONS.map((item) => (
            <Link key={item.id} href={`/user/education/${item.id}`} aria-current={item.id === id ? "page" : undefined}>
              {item.title}
            </Link>
          ))}
        </aside>
      </div>
    </>
  );
}
