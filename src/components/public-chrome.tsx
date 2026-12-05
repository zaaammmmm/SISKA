import Link from "next/link";
import { Menu } from "lucide-react";
import { Logo } from "@/components/logo";

export type PublicNavKey = "home" | "layanan" | "education" | "about";

const NAV: { key: PublicNavKey; href: string; label: string }[] = [
  { key: "home", href: "/", label: "Beranda" },
  { key: "layanan", href: "/layanan", label: "Layanan" },
  { key: "education", href: "/education", label: "Edukasi" },
  { key: "about", href: "/about", label: "Tentang" },
];

export function PublicHeader({
  active,
  allowRegistration,
}: {
  active?: PublicNavKey;
  allowRegistration?: boolean;
}) {
  const showRegistration = allowRegistration ?? false;

  return (
    <header className="pub-header">
      <div className="pub-header-in">
        <Logo size={40} />
        <nav className="pub-nav" aria-label="Menu utama">
          {NAV.map((n) => (
            <Link key={n.key} href={n.href} aria-current={active === n.key ? "page" : undefined}>
              {n.label}
            </Link>
          ))}
        </nav>
        <div className="pub-cta">
          {showRegistration && (
            <Link href="/register" className="login">Daftar</Link>
          )}
          <Link
            href="/login"
            className="btn btn-primary btn-sm"
            style={{ backgroundColor: "#007371", borderColor: "#007371" }}
          >
            Masuk
          </Link>
          <details className="pub-menu">
            <summary aria-label="Buka menu"><Menu aria-hidden /><span>Menu</span></summary>
            <div className="pub-menu-panel">
              {NAV.map((n) => (
                <Link key={n.key} href={n.href} aria-current={active === n.key ? "page" : undefined}>{n.label}</Link>
              ))}
              <hr />
              <Link href="/login">Masuk</Link>
              {showRegistration && <Link href="/register">Daftar</Link>}
            </div>
          </details>
        </div>
      </div>
    </header>
  );
}

export function PublicFooter() {
  return (
    <footer className="pub-footer">
      <div className="pub-wrap pub-footer-in">
        <div>
          <Logo size={36} tone="white" />
          <small>SISKA bukan layanan darurat. Jika kamu dalam bahaya sekarang, hubungi layanan darurat setempat.</small>
        </div>
        <div>
          <h4>Kontak dan bantuan</h4>
          <p>Setelah masuk, kamu bisa mengirim pesan ke petugas lewat Chat dengan Admin. Kontak resmi akan ditambahkan oleh institusi.</p>
        </div>
        <nav aria-label="Tautan footer">
          <Link href="/layanan">Layanan</Link>
          <Link href="/education">Edukasi</Link>
          <Link href="/about">Tentang SISKA</Link>
          <Link href="/register/terms">Syarat dan ketentuan</Link>
        </nav>
      </div>
    </footer>
  );
}
