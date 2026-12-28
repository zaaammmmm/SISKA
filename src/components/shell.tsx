"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { signOut } from "firebase/auth";
import {
  ArrowLeft, Bot, ChevronDown, ChevronRight, Copy, FilePlus2, Headset, LayoutGrid, LogOut, Menu, FileText,
  MessagesSquare, SlidersHorizontal, UserRound, X,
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

const InsideShellContext = createContext(false);

// Simpan indeks tab terakhir lintas navigasi agar indikator bottom-nav tetap bergeser halus antar halaman
const lastBottomNavIndex: Record<Role, number> = { user: 0, admin: 0 };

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
  const alreadyInsideShell = useContext(InsideShellContext);
  if (alreadyInsideShell) {
    return <>{children}</>;
  }
  return (
    <InsideShellContext.Provider value={true}>
      <AppShellInner role={role}>{children}</AppShellInner>
    </InsideShellContext.Provider>
  );
}

function AppShellInner({ role, children }: { role: Role; children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const [chatSheetOpen, setChatSheetOpen] = useState(false);
  const [sheetDragY, setSheetDragY] = useState(0);
  const [sheetDragging, setSheetDragging] = useState(false);
  const dragStartYRef = useRef<number | null>(null);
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

  useEffect(() => {
    setOpen(false);
    setChatSheetOpen(false);
    setSheetDragY(0);
    setSheetDragging(false);
    dragStartYRef.current = null;
  }, [pathname]);
  useEffect(() => {
    if (!chatSheetOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setChatSheetOpen(false);
    };
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    const prevBodyOverscroll = document.body.style.overscrollBehavior;
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";
    document.body.style.overscrollBehavior = "none";
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
      document.body.style.overscrollBehavior = prevBodyOverscroll;
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [chatSheetOpen]);

  const handleSheetDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!chatSheetOpen) return;
    dragStartYRef.current = e.clientY;
    setSheetDragging(true);
    setSheetDragY(0);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleSheetDragMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragStartYRef.current === null) return;
    const deltaY = Math.max(0, e.clientY - dragStartYRef.current);
    setSheetDragY(deltaY);
  };

  const handleSheetDragEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragStartYRef.current === null) return;
    const deltaY = Math.max(0, e.clientY - dragStartYRef.current);
    dragStartYRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setSheetDragging(false);
    setSheetDragY(0);
    if (deltaY >= 64) {
      setChatSheetOpen(false);
    }
  };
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

  const isUserChatActive =
    !admin &&
    (chatSheetOpen ||
      pathname === "/user/chat" ||
      pathname.startsWith("/user/chat/") ||
      pathname === "/user/ai" ||
      pathname.startsWith("/user/ai/"));

  const activeNavIndex = admin
    ? isActive({ href: "/admin/reports" })
      ? 1
      : isActive({ href: "/admin/chat" })
        ? 2
        : isActive({ href: "/admin/documents" })
          ? 3
          : isActive({ href: "/admin/audit" })
            ? 4
            : 0
    : isUserChatActive
      ? 3
      : isActive({ href: "/user/reports" })
        ? 1
        : isActive({ href: "/user/new-report" })
          ? 2
          : isActive({ href: "/user/profile" })
            ? 4
            : 0;

  const [indicatorIndex, setIndicatorIndex] = useState<number>(() => lastBottomNavIndex[role]);
  const [jellyPulse, setJellyPulse] = useState(0);

  useEffect(() => {
    const prev = lastBottomNavIndex[role];
    if (prev !== activeNavIndex) {
      let frame2 = 0;
      const frame1 = requestAnimationFrame(() => {
        frame2 = requestAnimationFrame(() => {
          setIndicatorIndex(activeNavIndex);
          setJellyPulse((n) => n + 1);
          lastBottomNavIndex[role] = activeNavIndex;
        });
      });
      return () => {
        cancelAnimationFrame(frame1);
        if (frame2) cancelAnimationFrame(frame2);
      };
    }
    setIndicatorIndex(activeNavIndex);
    lastBottomNavIndex[role] = activeNavIndex;
  }, [activeNavIndex, role]);

  const formatBadge = (count: number) => (count > 99 ? "99+" : String(count));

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
            <span className="mobile-brand"><Logo size={30} /></span>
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

      {/* Navigasi bawah khusus tampilan mobile (<= 960px); desktop tetap memakai sidebar */}
      <nav className="bottom-nav" aria-label="Navigasi utama mobile">
        <div className="bottom-nav-indicator-track" aria-hidden="true">
          <div
            className={`bottom-nav-indicator ${!admin && indicatorIndex === 2 ? "is-center-cta" : ""}`}
            style={{ "--active-idx": indicatorIndex } as React.CSSProperties}
          >
            <div key={jellyPulse} className={`bottom-nav-indicator-pill ${jellyPulse > 0 ? "is-jelly" : ""}`} />
          </div>
        </div>
        {admin ? (
          <>
            <Link href="/admin" className={`bottom-nav-item ${isActive({ href: "/admin", exact: true }) ? "active" : ""}`} aria-current={isActive({ href: "/admin", exact: true }) ? "page" : undefined}>
              <span className="bottom-nav-icon"><LayoutGrid aria-hidden /></span>
              <span className="bottom-nav-label">Beranda</span>
            </Link>
            <Link href="/admin/reports" className={`bottom-nav-item ${isActive({ href: "/admin/reports" }) ? "active" : ""}`} aria-current={isActive({ href: "/admin/reports" }) ? "page" : undefined}>
              <span className="bottom-nav-icon">
                <Copy aria-hidden />
                {unread.reports > 0 && <span className="bottom-nav-badge" aria-label={`${unread.reports} laporan belum dibaca`}>{formatBadge(unread.reports)}</span>}
              </span>
              <span className="bottom-nav-label">Laporan</span>
            </Link>
            <Link href="/admin/chat" className={`bottom-nav-item ${isActive({ href: "/admin/chat" }) ? "active" : ""}`} aria-current={isActive({ href: "/admin/chat" }) ? "page" : undefined}>
              <span className="bottom-nav-icon">
                <MessagesSquare aria-hidden />
                {unread.chats > 0 && <span className="bottom-nav-badge" aria-label={`${unread.chats} pesan belum dibaca`}>{formatBadge(unread.chats)}</span>}
              </span>
              <span className="bottom-nav-label">Chat</span>
            </Link>
            <Link href="/admin/documents" className={`bottom-nav-item ${isActive({ href: "/admin/documents" }) ? "active" : ""}`} aria-current={isActive({ href: "/admin/documents" }) ? "page" : undefined}>
              <span className="bottom-nav-icon"><SlidersHorizontal aria-hidden /></span>
              <span className="bottom-nav-label">Dokumen</span>
            </Link>
            <Link href="/admin/audit" className={`bottom-nav-item ${isActive({ href: "/admin/audit" }) ? "active" : ""}`} aria-current={isActive({ href: "/admin/audit" }) ? "page" : undefined}>
              <span className="bottom-nav-icon"><FileText aria-hidden /></span>
              <span className="bottom-nav-label">Audit</span>
            </Link>
          </>
        ) : (
          <>
            <Link href="/user" className={`bottom-nav-item ${activeNavIndex === 0 ? "active" : ""}`} aria-current={activeNavIndex === 0 ? "page" : undefined}>
              <span className="bottom-nav-icon"><LayoutGrid aria-hidden /></span>
              <span className="bottom-nav-label">Beranda</span>
            </Link>
            <Link href="/user/reports" className={`bottom-nav-item ${activeNavIndex === 1 ? "active" : ""}`} aria-current={activeNavIndex === 1 ? "page" : undefined}>
              <span className="bottom-nav-icon">
                <Copy aria-hidden />
                {unread.reports > 0 && <span className="bottom-nav-badge" aria-label={`${unread.reports} laporan dengan pembaruan belum dibaca`}>{formatBadge(unread.reports)}</span>}
              </span>
              <span className="bottom-nav-label">Riwayat</span>
            </Link>
            <Link href="/user/new-report" className={`bottom-nav-item bottom-nav-cta ${activeNavIndex === 2 ? "active" : ""}`} aria-current={activeNavIndex === 2 ? "page" : undefined}>
              <span className="bottom-nav-icon"><FilePlus2 aria-hidden /></span>
              <span className="bottom-nav-label">Lapor</span>
            </Link>
            <button
              type="button"
              className={`bottom-nav-item ${activeNavIndex === 3 ? "active" : ""}`}
              onClick={() => setChatSheetOpen((prev) => !prev)}
              aria-label="Mulai chat dengan Admin atau SISKA AI"
              aria-expanded={chatSheetOpen}
              aria-controls="mobile-chat-sheet"
            >
              <span className="bottom-nav-icon">
                <MessagesSquare aria-hidden />
                {unread.chats > 0 && <span className="bottom-nav-badge" aria-label={`${unread.chats} pesan belum dibaca`}>{formatBadge(unread.chats)}</span>}
              </span>
              <span className="bottom-nav-label">Chat</span>
            </button>
            <Link href="/user/profile" className={`bottom-nav-item ${activeNavIndex === 4 ? "active" : ""}`} aria-current={activeNavIndex === 4 ? "page" : undefined}>
              <span className="bottom-nav-icon"><UserRound aria-hidden /></span>
              <span className="bottom-nav-label">Profil</span>
            </Link>
          </>
        )}
      </nav>

      {!admin && (
        <>
          <div
            className={`chat-sheet-backdrop ${chatSheetOpen ? "open" : ""}`}
            onClick={() => setChatSheetOpen(false)}
            aria-hidden="true"
          />
          <div
            id="mobile-chat-sheet"
            className={`chat-sheet ${chatSheetOpen ? "open" : ""} ${sheetDragging ? "is-dragging" : ""}`}
            style={sheetDragging && sheetDragY > 0 ? { transform: `translateY(${sheetDragY}px)` } : undefined}
            role="dialog"
            aria-modal={chatSheetOpen}
            aria-hidden={!chatSheetOpen}
            aria-labelledby="mobile-chat-sheet-title"
          >
            <div
              className="chat-sheet-drag-zone"
              onPointerDown={handleSheetDragStart}
              onPointerMove={handleSheetDragMove}
              onPointerUp={handleSheetDragEnd}
              onPointerCancel={handleSheetDragEnd}
              aria-hidden="true"
            >
              <div className="chat-sheet-handle" />
            </div>
            <div className="chat-sheet-head">
              <div>
                <h2 id="mobile-chat-sheet-title">Mulai Chat</h2>
                <p>Pilih saluran yang sesuai kebutuhanmu.</p>
              </div>
              <button
                type="button"
                className="chat-sheet-close"
                tabIndex={chatSheetOpen ? undefined : -1}
                onClick={() => setChatSheetOpen(false)}
                aria-label="Tutup pilihan chat"
              >
                <X size={18} aria-hidden />
              </button>
            </div>
            <div className="chat-sheet-options">
              <Link
                href="/user/chat"
                className={`chat-sheet-option ${isActive({ href: "/user/chat" }) ? "active" : ""}`}
                tabIndex={chatSheetOpen ? undefined : -1}
                onClick={() => setChatSheetOpen(false)}
              >
                <span className="chat-sheet-option-icon"><Headset aria-hidden /></span>
                <span className="chat-sheet-option-copy">
                  <strong>
                    Chat dengan Admin
                    {unread.chats > 0 && <span className="chat-sheet-unread">{formatBadge(unread.chats)}</span>}
                  </strong>
                  <small>Berbicara langsung dengan petugas secara rahasia.</small>
                </span>
                <ChevronRight size={18} className="chat-sheet-chevron" aria-hidden />
              </Link>
              <Link
                href="/user/ai"
                className={`chat-sheet-option ${isActive({ href: "/user/ai" }) ? "active" : ""}`}
                tabIndex={chatSheetOpen ? undefined : -1}
                onClick={() => setChatSheetOpen(false)}
              >
                <span className="chat-sheet-option-icon"><Bot aria-hidden /></span>
                <span className="chat-sheet-option-copy">
                  <strong>Tanya SISKA AI</strong>
                  <small>Informasi awal berbasis pedoman resmi. Bukan pengganti pendamping profesional.</small>
                </span>
                <ChevronRight size={18} className="chat-sheet-chevron" aria-hidden />
              </Link>
            </div>
          </div>
        </>
      )}
    </div>
    </>
  );
}
