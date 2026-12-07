"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { signOut } from "firebase/auth";
import {
  ArrowLeft, Bot, ChevronDown, Copy, FilePlus2, Headset, LayoutGrid, LogOut, Menu, FileText,
  MessagesSquare, SlidersHorizontal,
} from "lucide-react";
import { AliasOnboardingModal, AliasStatusNotice } from "@/components/alias-onboarding";
import { IdleWarningBanner } from "@/components/idle-warning-banner";
import { Logo } from "@/components/logo";
// import { MysukaNavbar } from "@/components/mysuka-navbar";
import { NotificationCenter } from "@/components/notification-center";
import { logoutLocalSession } from "@/lib/api-client";
import { auth } from "@/lib/firebase";
import { clearPrivateSsoClientStorage } from "@/lib/sso-storage-cleanup";
import { clearClientSessionState, useCurrentUser } from "@/lib/use-current-user";
import { useUnreadSummary } from "@/lib/use-unread-summary";

type Role = "user" | "admin";

const NAV = {
  user: [
    { href: "/user", label: "Dashboard", icon: LayoutGrid, exact: true },
    { href: "/user/new-report", label: "Buat laporan", icon: FilePlus2 },
    { href: "/user/reports", label: "Riwayat laporan", icon: Copy },
    { href: "/user/chat", label: "Chat dengan Admin", icon: Headset },
    { href: "/user/ai", label: "SISKA AI", icon: Bot },
    { href: "/user/profile", label: "Profil dan pengaturan", icon: SlidersHorizontal },
  ],
  admin: [
    { href: "/admin", label: "Dashboard", icon: LayoutGrid, exact: true },
    { href: "/admin/reports", label: "Kelola laporan", icon: Copy },
    { href: "/admin/chat", label: "Chat pengguna", icon: MessagesSquare },
    { href: "/admin/documents", label: "Dokumen SISKA AI", icon: SlidersHorizontal },
    { href: "/admin/audit", label: "Log audit", icon: FileText },
  ],
};

export function AppShell({ role, children }: { role: Role; children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const [superappNavReady, setSuperappNavReady] = useState(false);
  const [savedAliasNotice, setSavedAliasNotice] = useState<string | null>(null);
  // Badge sidebar memakai sumber yang sama dengan lonceng: laporan unik + pengguna unik.
  const unread = useUnreadSummary();
  const menuRef = useRef<HTMLDivElement>(null);
  const admin = role === "admin";
  const me = useCurrentUser(admin ? "Petugas" : "Pengguna");
  const displayName = me.chatAlias?.trim() || me.name;
  const displayInitial = admin && !me.live ? "PA" : (displayName.charAt(0).toUpperCase() || me.initial);
  const isMysukaSession = me.authSource === "mysuka";
  const isLocalSession = !me.loading && me.authSource === "local";
  const localRoleLabel = me.role === "admin" ? "Petugas" : me.role === "reporter" ? "Pelapor" : admin ? "Petugas" : "Pelapor";

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    const close = (e: MouseEvent) => menuRef.current && !menuRef.current.contains(e.target as Node) && setMenu(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  async function logout() {
    // Hanya untuk sesi lokal: lepas listener Firestore, cabut sesi server lokal, bersihkan AI chat, lalu signOut Firebase.
    window.dispatchEvent(new Event("siska:before-logout"));
    try {
      await logoutLocalSession().catch(() => undefined);
      clearPrivateSsoClientStorage(me.uid ?? auth?.currentUser?.uid ?? null);
      if (auth) await signOut(auth);
    } finally {
      clearClientSessionState();
      router.replace("/login");
    }
  }

  const isActive = (n: { href: string; exact?: boolean }) =>
    n.exact
      ? pathname === n.href || pathname === "/dashboard"
      : pathname === n.href || pathname.startsWith(n.href + "/");

  return (
    <>
      {/* <MysukaNavbar
        enabled={isMysukaSession}
        portalDashboardUrl={me.portalDashboardUrl}
        userName={displayName}
        userRole={localRoleLabel}
        theme="dark"
        onReadyChange={setSuperappNavReady}
      /> */}
      <div className="shell" data-superapp-nav={superappNavReady ? "true" : undefined}>
        <div className={`overlay ${open ? "open" : ""}`} onClick={() => setOpen(false)} />
      <aside className={`sidebar ${open ? "open" : ""}`} aria-label="Navigasi utama">
        <div className="sidebar-logo"><Logo size={40} /></div>
        <nav className="nav">
          {NAV[role].map((n) => (
            <Link key={n.href} href={n.href} className={isActive(n) ? "active" : ""} aria-current={isActive(n) ? "page" : undefined}>
              <n.icon aria-hidden /> <span>{n.label}</span>
              {(() => {
                const count = n.href.endsWith("/chat") ? unread.chats : n.href.endsWith("/reports") ? unread.reports : 0;
                if (count <= 0) return null;
                const label = n.href.endsWith("/chat") ? `${count} pengguna dengan pesan belum dibaca` : `${count} laporan dengan pembaruan belum dibaca`;
                return <span className="nav-unread-badge" aria-label={label}>{count > 99 ? "99+" : count}</span>;
              })()}
            </Link>
          ))}
        </nav>
        <div className="side-foot">
          {isMysukaSession ? (
            <a className="side-logout" href={me.portalDashboardUrl}>
              <ArrowLeft aria-hidden /> Kembali ke My-SUKA
            </a>
          ) : isLocalSession ? (
            <button className="side-logout" onClick={() => void logout()}><LogOut aria-hidden /> Keluar dari akun</button>
          ) : (
            <span className="side-logout" aria-live="polite" style={{ opacity: 0.65, cursor: "default" }}>
              Memuat sesi…
            </span>
          )}
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div className="crumb">
            <button className="menu-btn" onClick={() => setOpen(true)} aria-label="Buka menu" aria-expanded={open}><Menu aria-hidden /></button>
            <span>{admin ? "Ruang petugas" : "Ruang pengguna"}</span>
          </div>
          <div className="topbar-right">
            <NotificationCenter role={admin ? "admin" : "user"} />
            <span className="topbar-sep" />
            <div className="user-menu" ref={menuRef}>
              <button className="user-btn" onClick={() => setMenu((m) => !m)} aria-haspopup="menu" aria-expanded={menu}>
                {me.photoUrl ? (
                  <img src={me.photoUrl} alt={displayName} className="avatar avatar-img" />
                ) : (
                  <span className="avatar">{displayInitial}</span>
                )}
                <span>{displayName}</span>
                <ChevronDown size={16} aria-hidden />
              </button>
              {menu && (
                <div className="menu" role="menu">
                  <div className="user-meta">
                    <strong>{displayName}</strong>
                    <small>{localRoleLabel}{me.nimNip ? ` · ${me.nimNip}` : ""}</small>
                  </div>
                  {isMysukaSession ? (
                    <a role="menuitem" href={me.portalDashboardUrl}><ArrowLeft aria-hidden /> Kembali ke My-SUKA</a>
                  ) : isLocalSession ? (
                    <button role="menuitem" onClick={() => void logout()}><LogOut aria-hidden /> Keluar dari akun</button>
                  ) : (
                    <span role="menuitem" aria-disabled="true" style={{ opacity: 0.65, cursor: "default" }}>
                      Memuat sesi…
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        </header>
        <main id="isi" className="content">
          <IdleWarningBanner user={me} />
          {!admin && (
            <AliasStatusNotice
              user={me}
              savedAlias={savedAliasNotice}
              onDismissSaved={() => setSavedAliasNotice(null)}
            />
          )}
          {children}
          {!admin && (
            <AliasOnboardingModal
              user={me}
              onAliasSaved={(alias) => setSavedAliasNotice(alias)}
            />
          )}
        </main>
      </div>
    </div>
    </>
  );
}
