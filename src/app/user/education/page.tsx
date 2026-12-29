import type { Metadata } from "next";
import Link from "next/link";
import { Info } from "lucide-react";
import { EDUCATION_LESSONS } from "@/components/public-pages";

export const metadata: Metadata = { title: "Materi Edukasi" };

export default function UserEducationPage() {
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Materi edukasi</h1>
          <p>Pahami bentuk kekerasan seksual, batas pribadi, persetujuan, dan pilihan dukungan.</p>
        </div>
        <Link href="/user" className="btn btn-outline">Kembali ke dashboard</Link>
      </div>
      <div className="topic-list">
        {EDUCATION_LESSONS.map((lesson) => (
          <Link className="topic" href={`/user/education/${lesson.id}`} key={lesson.id}>
            <h2>{lesson.title}</h2>
            <p>{lesson.short}</p>
            <span className="go">Baca materi</span>
          </Link>
        ))}
      </div>
      <div className="note" role="note" style={{ marginTop: 32 }}>
        <Info aria-hidden />
        <div>
          <b>Kamu tidak harus memahami semuanya sendirian.</b>
          Jika membutuhkan dukungan, kamu dapat berbicara langsung dengan petugas melalui{" "}
          <Link href="/user/chat" className="link-teal">Chat dengan Admin</Link> atau tanya panduan awal ke{" "}
          <Link href="/user/ai" className="link-teal">SISKA AI</Link>.
        </div>
      </div>
    </>
  );
}
