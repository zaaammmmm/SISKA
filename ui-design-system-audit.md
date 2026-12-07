# Audit Sistem Desain UI & Panduan Standar (UI Style Guide) — My-SUKA

> [!NOTE]
> Dokumen ini merupakan hasil audit menyeluruh (*read-only*) terhadap seluruh arsitektur UI, *design tokens*, layout, dan komponen pada repositori **My-SUKA** (`mysuka-portal`). Tidak ada file repositori yang diubah, ditambah, atau dihapus selama proses audit ini.

---

## 1. Tech Stack & Arsitektur Styling

### 1.1 Stack Utama Frontend

| Kategori | Teknologi / Paket | Versi (`package.json`) | Peran & Catatan Implementasi |
| :--- | :--- | :--- | :--- |
| **Framework** | Next.js (App Router) | `15.5.29` | Route groups `(public)`, `(auth)`, `(portal)` |
| **UI Library** | React / React DOM | `^19.0.0` | Server Components default; Client Components hanya untuk interaktivitas |
| **Bahasa** | TypeScript | `^5.0.0` | Strict typing (`tsc --noEmit`) |
| **Styling Engine** | Tailwind CSS + `@tailwindcss/postcss` | `^4.3.5` | Tailwind **v4** CSS-first (`@import "tailwindcss";` + `@theme inline`), **tanpa** `tailwind.config.*` |
| **Design Token Pipeline** | Custom Node.js Builder | `v2.0.0` | `design-system/tokens.json` -> `design-system/build.mjs` -> `tokens.css`, `tokens.ts`, `tokens.dart`, & `public/assets/design/v1/tokens.css` |
| **Icon Library** | `lucide-react` | `^1.84.0` | Ikon UI standar (`strokeWidth` 1.75–2.5) + SVG kustom di `src/assets/svg/` untuk logo layanan & sosial media |
| **Toast / Notification** | `sileo` | `^0.1.6` | Dibungkus di `src/components/ui/Toaster.tsx` (posisi `top-center`, tema gelap `#14261B`) |
| **Font Loading** | `next/font/local` + `@fontsource-variable/plus-jakarta-sans` | `^5.3.0` | Variable font lokal `src/assets/fonts/PlusJakartaSans-latin.woff2` (bobot `200 800`, `display: "swap"`) |
| **Animasi** | CSS `@keyframes` & Tailwind transitions | Native CSS | Tidak menggunakan Framer Motion/GSAP; animasi hero 12 detik & orb ambient di `src/styles/globals.css` |
| **Micro-app Shell** | Custom Web Component (`<superapp-navbar>`) | ESBuild (`^0.25.0`) | `navbar/superapp-navbar.ts` (Shadow DOM terisolasi untuk micro-apps eksternal) |

### 1.2 Arsitektur Alur Token & CSS

```mermaid
flowchart LR
    A["design-system/tokens.json (Single Source of Truth v2.0.0)"] --> B["design-system/build.mjs (Validasi 24 pasang kontras WCAG)"]
    B --> C["design-system/dist/tokens.css (--ms-* + legacy aliases)"]
    B --> D["design-system/dist/tokens.ts"]
    B --> E["design-system/dist/tokens.dart (Flutter ThemeData)"]
    B --> F["public/assets/design/v1/tokens.css"]
    C --> G["src/styles/globals.css (@theme inline -> Tailwind v4 utilities)"]
```

- **File Konfigurasi Utama:**
  - [package.json](file:///d:/Semester%207/Capstone/My-SUKA/package.json) — dependensi dan skrip `npm run assets` / `npm run assets:check`.
  - [postcss.config.mjs](file:///d:/Semester%207/Capstone/My-SUKA/postcss.config.mjs) — hanya memuat `@tailwindcss/postcss`.
  - [tokens.json](file:///d:/Semester%207/Capstone/My-SUKA/design-system/tokens.json) — sumber tunggal semua token visual (`v2.0.0`).
  - [tokens.css](file:///d:/Semester%207/Capstone/My-SUKA/design-system/dist/tokens.css) — output variabel `:root` (`--ms-*`) serta alias legacy v1 (`--green`, `--ss-*`).
  - [globals.css](file:///d:/Semester%207/Capstone/My-SUKA/src/styles/globals.css) — mapping `@theme inline` ke utilitas Tailwind v4, reset `@layer base`, `:focus-visible`, `@keyframes` hero, media query `prefers-reduced-motion`, dan override Sileo toast.
  - [layout.tsx](file:///d:/Semester%207/Capstone/My-SUKA/src/app/layout.tsx) — injeksi font `Plus Jakarta Sans` (`--font-jakarta`), skip-link aksesibilitas (`#konten`), dan `<Toaster />`.

---

## 2. Design Tokens (Fondasi Visual)

### 2.1 Palet Warna Resmi (`design-system/tokens.json` v2.0.0)

> [!IMPORTANT]
> **Dukungan Dark Mode:** Mode gelap **sengaja belum didukung** (`color-scheme: light;` pada `:root`, tercatat di [CHANGELOG.md](file:///d:/Semester%207/Capstone/My-SUKA/design-system/CHANGELOG.md#L15)). Pengecualian hanya ada pada `<superapp-navbar>` yang mendukung atribut `theme="dark"` (default, latar `#0F4A2C`) dan `theme="light"` (latar `#FFFFFF`).

#### A. Warna Brand & Aksen

| Token JSON | CSS Variable (`:root`) | Utilitas Tailwind v4 (`@theme inline`) | Nilai HEX | Penggunaan & Aturan Kontras |
| :--- | :--- | :--- | :--- | :--- |
| `color.primary` | `--ms-color-primary` | `bg-brand-primary`, `text-brand-primary` | `#155E38` | Warna utama UIN SUKA (tombol, heading section, tautan, ikon aktif). Kontras >= 4.5:1 di `surface` & `primarySoft`. |
| `color.primaryDark` | `--ms-color-primary-dark` | `bg-brand-primary-dark`, `text-brand-primary-dark` | `#0F4A2C` | Hover tombol primary, latar hero/footer/navbar gelap, judul kartu layanan. |
| `color.primarySoft` | `--ms-color-primary-soft` | `bg-brand-primary-soft`, `border-brand-primary-soft` | `#E4F1E8` | Latar pill aktif nav, badge sukses/directory, border lembut input login, teks sekunder di latar gelap. |
| `color.secondary` | `--ms-color-secondary` | `bg-brand-secondary` | `#C59B27` | Emas identitas UIN SUKA. **Hanya dekorasi & global `:focus-visible`** (kontras di putih hanya `2.60:1`, dilarang untuk teks). |
| `color.secondaryTextOnLight` | `--ms-color-secondary-text-on-light` | `text-brand-secondary-light` | `#7A5A00` | Teks/ikon emas di atas latar terang (`surface`/`background`, kontras `6.38:1`). |
| `color.secondaryTextOnDark` | `--ms-color-secondary-text-on-dark` | `text-brand-secondary-dark` | `#EBCB6B` | Teks aksen emas di atas latar hijau gelap (`primary`/`primaryDark`). |

#### B. Warna Permukaan, Latar, & Teks

| Token JSON | CSS Variable (`:root`) | Utilitas Tailwind v4 | Nilai HEX | Penggunaan |
| :--- | :--- | :--- | :--- | :--- |
| `color.background` | `--ms-color-background` | `bg-page`, `text-page` | `#F8FAFC` | Latar halaman utama (`body`, `<main>`), input search pill, teks terang di hero/footer. |
| `color.surface` | `--ms-color-surface` | `bg-surface`, `text-surface` | `#FFFFFF` | Latar kartu, navbar terang, input login, modal, dropdown. |
| `color.text` | `--ms-color-text` | `text-ink` | `#14261B` | Teks utama (heading, isi utama, label form), juga warna fill latar Sileo Toast. |
| `color.textMuted` | `--ms-color-text-muted` | `text-ink-muted` | `#44574B` | Teks sekunder, deskripsi kartu, metadata tanggal/lokasi, placeholder. |
| `color.textOnPrimary` | `--ms-color-text-on-primary` | `text-on-primary` | `#FFFFFF` | Teks di atas tombol/latar `brand-primary` atau `brand-primary-dark`. |
| `color.textOnPrimaryMuted` | `--ms-color-text-on-primary-muted` | `text-on-primary-muted` | `#DCEBE2` | Teks sekunder di atas latar hijau gelap & deskripsi Sileo Toast. |

#### C. Warna Border & Focus

| Token JSON | CSS Variable (`:root`) | Utilitas Tailwind v4 | Nilai HEX | Penggunaan |
| :--- | :--- | :--- | :--- | :--- |
| `color.border` | `--ms-color-border` | `border-border` | `#DCE7E0` | Garis pemisah standar (header, kartu info, divider, modal). |
| `color.borderStrong` | `--ms-color-border-strong` | `border-border-strong` | `#C3D5C9` | Border dekoratif lebih tegas, dot indikator carousel non-aktif. |
| `color.borderControl` | `--ms-color-border-control` | `border-border-control` | `#769080` | Batas kontrol input aksesibel (kontras >= 3:1 terhadap `surface`). |
| `color.focus` | `--ms-color-focus` | `ring-focus`, `outline-focus` | `#1C5DA8` | Ring fokus interaktif di atas latar terang (`ring-2 ring-focus`). |
| `color.focusOnDark` | `--ms-color-focus-on-dark` | `outline-focus-dark` | `#FFFFFF` | Ring fokus di atas latar hijau gelap (karena biru fokus hanya `1.18:1` di hijau). |

#### D. Warna Status (Semantik)

| Token JSON | CSS Variable (`:root`) | Utilitas Tailwind v4 | Nilai HEX | Penggunaan |
| :--- | :--- | :--- | :--- | :--- |
| `color.statusNew` | `--ms-color-status-new` | *(belum di-map di `@theme inline`)* | `#5E6E63` | Status laporan **"Baru"** (`LaporanCard`, `LaporanDetail`). |
| `color.info` | `--ms-color-info` | `text-info`, `bg-info` | `#1C5DA8` | Status laporan **"Diproses"**, informasi netral. |
| `color.success` | `--ms-color-success` | `text-success`, `bg-success` | `#1B7A43` | Status laporan **"Selesai"**, kategori "Barang Hilang" di dashboard. |
| `color.warning` | `--ms-color-warning` | `text-warning`, `bg-warning` | `#A8540A` | Teks peringatan (alert login, timer CAPTCHA <= 30s, badge directory fallback). |
| `color.warningSoft` | `--ms-color-warning-soft` | `bg-warning-soft` | `#FBF0E4` | Latar alert peringatan, latar ikon `DashboardInfoGrid`, hover tombol Logout. |
| `color.warningBorder` | `--ms-color-warning-border` | `border-warning-border` | `#ECD3B6` | Border alert peringatan (`LoginCard`). |
| `color.danger` | `--ms-color-danger` | `text-danger`, `border-danger`, `bg-danger` | `#B3261E` | Error validasi form, alert server error (`bg-danger/5 border-danger/25`), tombol Logout. |

#### E. Warna Gradien & Nilai Hardcoded di Komponen (Hasil Audit Kode)

Selain token utama di `tokens.json`, beberapa komponen menggunakan warna/gradien spesifik hasil ekspor Figma:
- **Hijau Gradien Brand (`#1D7849`):** Digunakan pada teks logo `MySuka` (`DashboardNavbar`, `LoginPage`), judul `LoginCard` (`linear-gradient(121.27deg, #1d7849 34.6%, var(--ms-color-primary-dark) 64.22%)`), tombol submit login (`linear-gradient(180deg, #1d7849 22.4%, var(--ms-color-primary-dark) 269.27%)`), dan `LoginShowcasePanel` (`linear-gradient(160.93deg, #1d7849 7%, var(--ms-color-primary-dark) 94.08%)`).
- **Gradien Hero & Banner:** `linear-gradient(145.43deg, var(--ms-color-primary-dark) 6.46%, var(--ms-color-primary) 50.4%, var(--ms-color-primary-dark) 93.51%)` (`HeroSection`, `DashboardWelcome`, `LaporanFilterBar`).
- **Gradien Footer:** `linear-gradient(111.26deg, var(--ms-color-primary-dark) 21.72%, #1a6d42 47.04%, var(--ms-color-primary-dark) 107.58%)` (`SiteFooter`).
- **Gradien Kartu Showcase Aktif:** Latar `#104E2E` + overlay `linear-gradient(150.86deg, var(--ms-color-primary-dark) 20.43%, #197041 119.77%)` (`ShowcaseCard`).
- **Gradien Teks Highlight "Satu Ruang":** `linear-gradient(87.6deg, var(--ms-color-primary) 84.41%, #37cc80 113.65%)` (`ServicesSection`).
- **Ambient Glow Orbs:** Kuning `rgba(255, 223, 152, 0.15)` s/d `0.20` (`blur-[64px]` / `blur-[24px]`); Hijau `rgba(143, 214, 166, 0.2)`, `rgba(135, 198, 149, 0.2)`, `rgba(177, 242, 190, 0.15)`.
- **Permukaan Khusus:** Kotak gambar CAPTCHA `#FBF9FA`; ikon sosial media footer `#F2F3FF` dengan border `rgba(191, 201, 191, 0.3)`; tint siluet gedung login `#0B3520` (`mix-blend-color`).

#### F. Alias Kompatibilitas v1 (Legacy)
`tokens.css` tetap menyediakan alias `--green`, `--green-dark`, `--green-tint`, `--gold`, `--bg`, `--surface`, `--ink`, `--ink-2`, `--st-*`, `--line`, `--r-*`, `--font`, dan prefix `--ss-*` untuk layanan lama (SISKA). **Pengembangan baru wajib memakai `--ms-*` atau kelas Tailwind `@theme inline`.**

---

### 2.2 Tipografi

- **Font Family:** `"Plus Jakarta Sans", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif` (dimuat via `next/font/local` dari `PlusJakartaSans-latin.woff2` dengan variabel `--font-jakarta`).
- **Bobot Tersedia (`font.weights`):** `400` (Regular), `500` (Medium), `600` (Semibold), `700` (Bold), `800` (Extrabold).
- **Dasar `body` (`globals.css`):** `font-size: 16px; line-height: 1.55; color: var(--ms-color-text);`.

#### Skala Token Tipografi (`tokens.json`) & Pemakaian Aktual

| Level / Token | CSS Variable | Ukuran Token | Pemakaian Aktual di Komponen | Bobot & Line-Height Umum |
| :--- | :--- | :--- | :--- | :--- |
| **Hero Display (`h1`)** | `--ms-text-hero` | `clamp(2.25rem, 1.5rem + 2.8vw, 3.25rem)` *(36px–52px)* | `HeroSection`: `26px` -> `clamp(1.875rem, 1.25rem+2.3vw, 2.875rem)` (`46px`); `DashboardWelcome` & `LaporanFilterBar`: `28px`/`30px` -> `38px` (`sm`) -> `46px` (`lg`) | `700` (Bold), `leading-[1.15]`–`1.18` |
| **Page Title (`h1`)** | `--ms-text-title` | `clamp(1.75rem, 1.4rem + 1vw, 2rem)` *(28px–32px)* | `LayananPage`, `TentangPage`, `NotFound` (`--ms-text-title`); `LaporanDetail`: `24px` -> `28px` -> `32px`; `LoginCard`: `28px` | `700`–`800`, `tracking-[-0.5px]` s/d `[-0.8px]` |
| **Section Heading (`h2`)** | — | — | `SectionHeading` (center): `26px` -> `32px` (`sm`); `Dashboard` section: `24px` -> `30px` (`sm`); `SectionHeading` (left): `clamp(22px, 2.4vw, 28px)` | `700`–`800`, `leading-tight` / `1.25` |
| **Card Title (`h3`)** | `--ms-text-card-title` | `1.25rem` *(20px)* | `LaporanCard`: `18px` -> `20px`; `ServiceCard`: `18px`; `ShowcaseCard`: `15px` -> `17px`; `DashboardReportsSection`: `16px`; `WidgetSummaryGrid` / `DashboardInfoGrid`: `14px` | `700` (Bold), `leading-snug` / `leading-6` |
| **Lead / Subtitle** | `--ms-text-lead` | `1rem` *(16px)* | Subjudul halaman, deskripsi `ServiceCard` (`15px`–`16px`), `HeroSection` (`15px`–`16px`), `DashboardWelcome` (`14px` -> `16px` -> `20px`) | `400` (Regular), `leading-[1.45]`–`1.65` |
| **Body / Deskripsi** | `--ms-text-body` | `0.875rem` *(14px)* | Teks isi form, `LoginCard` subtitle, deskripsi laporan (`13px`–`15px`), label input (`14px` Semibold) | `400` / `600`, `leading-5` (`20px`) s/d `24.38px` |
| **Button** | `--ms-text-button` | `0.875rem` *(14px)* | Tombol utama (`13px`–`14px`), tautan aksi (`14px`–`16px`) | `600`–`700` |
| **Caption / Meta / Badge** | `--ms-text-caption` | `0.75rem` *(12px)* | Metadata tanggal/lokasi (`11px`–`12px`), badge status (`11px`, `tracking-[0.55px]`), eyebrow uppercase (`10px`–`11px`, `tracking-[0.06em]`–`[0.12em]`), copyright (`11px`) | `400`–`800`, angka memakai `tabular-nums` |

---

### 2.3 Spacing, Border Radius, Elevation, Motion, & Z-Index

#### A. Skala Spacing (`--ms-space-*`)
Basis kelipatan 4px/8px:
- `space-1`: `4px` | `space-2`: `8px` | `space-3`: `12px` | `space-4`: `16px` | `space-5`: `24px` | `space-6`: `32px` | `space-7`: `48px` | `space-8`: `64px` | `space-9`: `96px`.
- **Pola Padding Standar Aktual:**
  - Container horizontal: `clamp(20px, 4vw, 48px)` (via `PageContainer`).
  - Jarak antar-section portal: `mt-[clamp(48px,6vw,72px)]` (atau `mt-13 sm:mt-[clamp(40px,5vw,56px)]`).
  - Padding halaman publik: `py-[clamp(56px,7vw,88px)]`.
  - Padding bawah halaman portal (`dashboard`, `laporan`): `pb-[84px]`.
  - Padding kartu standar: `p-4` (`16px`) hingga `p-6` (`24px`), kartu hero/banner `px-5 py-7` (mobile) -> `px-[50px] py-[52px]` (desktop).

#### B. Border Radius (`--ms-radius-*`)
- `radius-sm` (`6px`): Ikon kotak `ServiceCard`, tombol kecil/logo badge, pagination (`4px` pada tombol angka), checkbox (`4px`).
- `radius-md` (`10px`): Tombol standar (`SiteHeader`), kartu utama (`ServiceCard`, `DashboardReportsSection`), input login (`8px`), kartu laporan (`8px`), dropdown item (`9px`–`10px`).
- `radius-lg` (`16px`): Banner hero (`DashboardWelcome`, `LaporanFilterBar`), panel showcase login, floating filter bar, modal (`rounded-2xl` / `16px`), panel `IdentityProviderPanel` (`18px`), menu `<superapp-navbar>` (`16px`).
- `radius-pill` (`999px` / `rounded-full`): Search bar, tombol submit login, `HeroLoginButton`, pill filter kategori, badge status (`12px`–`999px`), avatar profil, tombol panah carousel.

#### C. Elevation & Shadow (`--ms-elevation-*`)
- `shadow-elevation-1`: `0 1px 2px rgba(20, 38, 27, 0.08)` — kontrol ringan, tombol panah carousel.
- `shadow-elevation-2`: `0 4px 12px rgba(20, 38, 27, 0.10)` — hover kartu (`ServiceCard`, `LaporanCard`), skip link.
- `shadow-elevation-3`: `0 12px 32px rgba(20, 38, 27, 0.14)` — dropdown profil (`DashboardNavbar`), modal (`SessionIdleMonitor`).
- **Bayangan Tambahan yang Sering Dipakai di Komponen:**
  - Kartu idle: `shadow-[0_4px_5px_rgba(0,0,0,0.1)]` (`ServiceCard`, `LaporanFilterBar`) atau `shadow-[0_4px_10px_rgba(0,0,0,0.1)]` (`LaporanCard`, `DashboardReportsSection`).
  - Input & kontrol form: `shadow-[0_1px_2px_rgba(0,0,0,0.05)]`.
  - Navbar dashboard: `shadow-[0_2px_4px_rgba(0,0,0,0.08)]`.
  - Tombol CTA utama Login: `shadow-[0_8px_10px_rgba(0,0,0,0.2)]`.
  - Sileo Toast SVG: `filter: drop-shadow(0 8px 24px rgba(20, 38, 27, 0.18))`.

#### D. Motion & Z-Index
- **Durasi & Easing (`tokens.json`):** `fast: 120ms`, `base: 200ms`, `slow: 320ms`, `easing: cubic-bezier(0.2, 0, 0, 1)`. (Transisi carousel `ShowcaseCard` memakai `400ms ease-in-out`; hover gambar memakai `300ms`).
- **Reduced Motion:** Secara global di `tokens.css` & `globals.css`, `@media (prefers-reduced-motion: reduce)` menonaktifkan durasi animasi/transisi (`0ms` / `0.01ms`) dan `scroll-behavior: auto`.
- **Hierarki Z-Index:**
  - `base`: `0`
  - `SiteFooter`: `z-10`
  - `SiteHeader`: `z-20`
  - `sticky` (token): `30` | `DashboardNavbar`: `z-50`
  - `overlay` (token): `100` (Skip Link & `SessionIdleMonitor` modal)
  - Sileo Toast Viewport: `z-index: 110` (di atas navbar sticky & overlay)
  - `<superapp-navbar>` (Web Component micro-app): `z-index: 9999`

---

## 3. Pola Layout & Navigasi (App Shell)

Repositori membagi pengalaman pengguna menjadi **3 Route Groups** dengan shell yang berbeda (tanpa sidebar; navigasi sepenuhnya menggunakan **top navigation bar**):

| Route Group | Rute | Header / Navbar | Footer | Struktur `<main>` |
| :--- | :--- | :--- | :--- | :--- |
| **`(public)`** | `/` (Landing) | *Tidak ada header* (langsung `HeroSection` full-bleed) | `SiteFooter` (via `(public)/layout.tsx`) | `bg-page overflow-x-clip`: `HeroSection` -> `ServicesSection` -> `ConnectedPreviewSection` |
| **`(public)`** | `/layanan`, `/tentang`, `not-found` | `SiteHeader` (border-b, `min-h-[66px]` -> `md:min-h-[76px]`, logo + 3 tautan + tombol "Masuk") | `SiteFooter` | `py-[clamp(56px,7vw,88px)]` + `PageContainer` (`narrow` 720px untuk `not-found`, `max-w-[72ch]` untuk `/tentang`) |
| **`(auth)`** | `/login` | *Tanpa header standar*; split-screen 2 kolom (`lg:grid-cols-[minmax(0,1fr)_minmax(0,47%)]`) | Copyright mini di kolom kiri | Kolom kiri: Logo + `LoginCard` (max `420px`) + Copyright. Kolom kanan (`hidden lg:block`): `LoginShowcasePanel` |
| **`(portal)`** | `/dashboard`, `/laporan`, `/laporan/[id]` | `DashboardNavbar` (sticky `top-0 z-50`, `min-h-[68px] sm:min-h-[84px] lg:min-h-[106px]`, logo + dropdown profil `<details>`) | `SiteFooter` | `min-h-[calc(100svh-106px)] bg-page pb-[84px]` + `PageContainer` |

### Aturan Container, Grid, & Breakpoints
- **Container Utama (`PageContainer.tsx`):**
  - Default: `mx-auto w-[min(100%-2*clamp(20px,4vw,48px),1200px)]` (Token `layout.containerMax` tercatat `1160px`, `SiteFooter` memakai `max-w-[1150px]`, `ConnectedPreviewSection` `max-w-[1060px]`).
  - Narrow: `w-[min(100%-2*clamp(20px,4vw,48px),720px)]`.
- **Breakpoints (Standar Tailwind CSS v4):**
  - Mobile default: `< 640px` (`sm`: `640px`, `md`: `768px` — selaras dengan `--ms-mobile-breakpoint: 768px`, `lg`: `1024px`).
- **Pola Grid Responsif:**
  - **Layanan Dashboard (`DashboardServiceExplorer`):** Mobile `grid-cols-3 justify-items-center` (ikon 75x75 ringkas) -> `sm:grid-cols-2` (kartu lengkap) -> `lg:grid-cols-3` (gap `25px` x `32px`).
  - **Kartu Laporan / Info / Widget:** `grid-cols-1` -> `md:grid-cols-2` (atau `sm:grid-cols-2`) -> `lg:grid-cols-3` (`gap-6` / `gap-[18px]`).
  - **Detail Laporan (`LaporanDetail`):** 12-kolom (`grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8`, split 6/6 foto vs detail).
  - **Footer (`SiteFooter`):** `grid-cols-1 sm:grid-cols-2 lg:grid-cols-[285px_246px_310px] lg:justify-between`.
- **Breadcrumb & Navigasi Kembali (`LaporanExplorer`, `LaporanDetail`):**
  - Baris atas dengan `border-b border-border/70 pb-3.5` (atau `border-brand-primary-soft pb-2.5`).
  - Kiri (`hidden sm:flex`): `<ol>` breadcrumb dengan pemisah `<ChevronRight className="size-3.5" />`, item aktif `font-semibold text-ink` (`aria-current="page"`).
  - Kanan: Tautan `<ArrowLeft /> Kembali ke Beranda` / `Kembali ke Laporan Kampus`.
- **Micro-app Navbar (`<superapp-navbar>`):**
  - Fixed `height: 64px` (desktop) / `56px` (mobile `< 768px`), `z-index: 9999`, min tap target `44px`, memiliki app switcher grid 3x3 (6 layanan: SISKA, CampusFix, SukaKetemu, TERAS-SC, Box Archive, PaaS) + tombol kembali ke My-SUKA / Logout lokal.

---

## 4. Anatomi & Variasi Komponen UI

### 4.1 Button & Action Links

| Varian | Contoh Lokasi | Kelas / Gaya Kunci | State Hover / Focus / Disabled |
| :--- | :--- | :--- | :--- |
| **Primary Solid** | `SiteHeader`, `NotFound`, `SessionIdleMonitor` | `min-h-[42px] rounded-md` (atau `rounded-xl`) `bg-brand-primary px-[18px] text-[13px]`/`text-sm font-bold text-on-primary` | Hover: `hover:bg-brand-primary-dark` / `hover:brightness-105`. Focus: `ring-2 ring-focus`. Disabled: `disabled:opacity-70`. |
| **Primary Gradient Pill (Hero/Auth CTA)** | `LoginCard` ("Masuk") | `min-h-[48px] w-full rounded-full bg-[linear-gradient(180deg,#1d7849_22.4%,var(--ms-color-primary-dark)_269.27%)] px-6 py-3.5 text-sm font-semibold text-on-primary shadow-[0_8px_10px_rgba(0,0,0,0.2)]` | Hover: `hover:-translate-y-0.5 hover:brightness-105`. Disabled: `disabled:cursor-wait disabled:opacity-70`. |
| **Surface Elevated Pill (On Dark)** | `HeroLoginButton` | `h-10 w-[237px] rounded-pill bg-surface text-ink-muted font-semibold drop-shadow-[0_8px_5px_rgba(0,0,0,0.25)]` | Hover: `hover:-translate-y-0.5`. Focus: `outline-3 outline-focus-dark outline-offset-4`. |
| **Secondary / Outline Pill** | Reset filter (`DashboardServiceExplorer`, `LaporanExplorer`), Kategori pill non-aktif | `rounded-full border border-border bg-page px-4 py-1.5 text-xs font-semibold text-brand-primary` | Hover: `hover:bg-brand-primary-soft`. |
| **Filter Pill Active** | `LaporanExplorer` | `rounded-full bg-brand-primary-dark px-3 sm:px-4 py-1.5 text-[11px] sm:text-[12px] font-semibold text-surface` | `aria-pressed={active}`. |
| **Danger Outline / Ghost** | `SessionIdleMonitor` ("Logout Sekarang"), `DashboardNavbar` ("Logout") | `min-h-[40px]`–`[42px] text-danger font-semibold`/`font-bold` (outline `border-border bg-surface` atau ghost `bg-transparent`) | Hover: `hover:bg-warning-soft`. |
| **Icon Square Button** | `CaptchaField` (Audio & Refresh) | `h-[64px] w-12 rounded-[8px] border border-brand-primary-soft bg-surface text-ink shadow-[0_1px_2px_rgba(0,0,0,0.05)]` | Hover: `hover:border-brand-primary hover:text-brand-primary`. Disabled: `disabled:cursor-not-allowed disabled:opacity-50`. |
| **Ghost Link Action** | `DashboardReportsSection` ("Lihat Semua") | `inline-flex items-center gap-1.5 rounded-[8px] px-3 py-2 text-[14px] font-semibold text-brand-primary-dark` | Hover: `hover:bg-brand-primary-soft/60`. |

### 4.2 Form & Input

- **Text Input Standar (`LoginField.tsx`):**
  - **Label:** `text-sm font-semibold leading-5 text-ink`, jarak `gap-1` (`4px`) ke input.
  - **Wrapper Input:** `flex items-center gap-2 rounded-[8px] border bg-surface px-4 py-3 shadow-[0_1px_2px_rgba(0,0,0,0.05)]`.
  - **Border & Focus:** Normal `border-brand-primary-soft focus-within:border-brand-primary focus-within:ring-2 focus-within:ring-focus/30`; Error `border-danger focus-within:border-danger`.
  - **Teks Input:** `text-base md:text-sm text-ink` (mencegah auto-zoom iOS di mobile). Ikon leading (`size-4 text-brand-primary-dark`) & tombol trailing opsional (toggle password `Eye`/`EyeOff`).
  - **Pesan Error:** `<p role="alert" className="text-xs font-medium text-danger">` terhubung via `aria-describedby` & `aria-invalid`.
- **Search Input Pill:**
  - *Dashboard Hero (`DashboardWelcome`):* `h-[52px] sm:h-[64px] rounded-full bg-surface sm:bg-page px-5 sm:px-[31px]`, fokus `focus-within:ring-2 focus-within:ring-focus`. Di mobile mengambang menumpuk tepi bawah hero (`-mb-[54px]`).
  - *Filter Bar (`LaporanFilterBar`):* `h-[44px] rounded-full border border-brand-primary-soft bg-page pl-10 pr-4 text-[15px]`, ikon `<Search />` absolut di kiri.
- **Select / Dropdown (`LaporanFilterBar.tsx`):**
  - Native `<select>` dengan `appearance-none bg-transparent rounded-full h-[40px] text-[12px] sm:text-[14px] font-semibold text-ink`, dihiasi ikon kiri (`Filter` / `ArrowUpDown`) dan `<ChevronDown />` absolut di kanan, dipisahkan garis vertikal `lg:border-l lg:border-border`.
- **Custom Checkbox (`LoginCard.tsx`):**
  - `<input type="checkbox" className="peer sr-only" />` + kotak `size-5 rounded-[4px] border border-brand-primary-soft bg-surface`, saat checked: `peer-checked:border-brand-primary peer-checked:bg-brand-primary` dengan ikon `<Check className="size-3.5 text-on-primary" />`.
- **CAPTCHA Field (`CaptchaField.tsx`):**
  - Baris header: Label + countdown timer (`text-xs italic`, berubah ke `text-warning` saat `<= 30s` dan `text-danger` saat kedaluwarsa).
  - Baris visual: Kotak gambar `h-[64px] rounded-[8px] border-brand-primary-soft bg-[#fbf9fa]` + 2 tombol ikon `48x64px` (Audio & Refresh) + `LoginField` numerik (`tracking-[0.15em]` saat terisi).

### 4.3 Card (Variasi Kartu)

1. **`ServiceCard` (Dashboard & `/layanan`):**
   - *Mobile (`< sm`):* Kotak ikon `75x75px` (`rounded-[6px] border-[1.5px] border-brand-primary bg-surface`, `active:scale-95`) + label nama `11px` di bawahnya.
   - *Tablet/Desktop (`>= sm`):* Kartu `rounded-[10px] bg-surface min-h-[226px] pt-[54px] pb-[26px] px-6 shadow-[0_4px_5px_rgba(0,0,0,0.1)]` dengan **kotak ikon mengambang** (`75x75px`, `top-0 left-[31px]`), judul `18px bold text-brand-primary-dark`, deskripsi `15px–16px text-ink-muted`, divider `h-px bg-ink-muted/25`, dan footer CTA `Buka [Layanan]` + `ChevronRight`/`Loader2`. Hover: `-translate-y-0.5 shadow-elevation-2`.
2. **`ShowcaseCard` (Carousel 3D Landing Page):**
   - Dimensi `212x290px` (mobile) / `240x329px` (desktop), `rounded-[11px] md:rounded-[12px]`.
   - *Aktif (Tengah):* Latar hijau gelap `#104e2e` + gradien + tekstur batik + 2 orb kuning, teks putih/soft.
   - *Non-aktif (Samping):* Latar `bg-surface`, diskalakan bertingkat (`0.805` -> `0.705` -> `0.46`).
3. **`LaporanCard` & Kartu Laporan Dashboard:**
   - Media atas: Foto `h-[190px]` (dashboard) / `h-[208px]` (halaman laporan) dengan `group-hover:scale-[1.03]`.
   - Badge status overlay (di `LaporanCard`): `absolute top-4 left-3 rounded-[12px] bg-page/95 px-3 py-1`.
   - Konten: Kategori dot + teks, judul `line-clamp-1`, deskripsi `line-clamp-2`, footer metadata (`MapPin` + `Calendar`).
4. **Info / Widget / Panel Cards (`DashboardInfoGrid`, `WidgetSummaryGrid`, `IdentityProviderPanel`):**
   - Permukaan datar dengan border tegas: `rounded-[14px]`–`[18px] border border-border bg-surface p-[21px]`–`p-7` (tanpa drop-shadow berat).

### 4.4 Table / Data Grid & Structured Key-Value
- **Tidak ada komponen `<table>` atau Data Grid konvensional** di repositori saat ini.
- Data terstruktur dirender menggunakan:
  - **Definition List Grid (`<dl>`):** `IdentityProviderPanel` memakai `grid-cols-1 sm:grid-cols-2 lg:grid-cols-3` dengan label `dt` (`11px semibold uppercase tracking-[0.06em] text-ink-muted`) dan nilai `dd` (`14px semibold text-ink`), dipisahkan `border-t border-border`.
  - **Card Grid + Pagination:** `LaporanExplorer` menampilkan 6 item per halaman dengan kontrol pagination (`Sebelumnya`, tombol angka `size-8 rounded-[4px]`, `Berikutnya`).

### 4.5 Modal / Dialog & Dropdown Menu
- **Alert Dialog (`SessionIdleMonitor.tsx`):**
  - Backdrop: `fixed inset-0 z-[100] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]`.
  - Box: `role="alertdialog" aria-modal="true" w-full max-w-md rounded-2xl border border-border bg-surface p-6 shadow-elevation-3`.
  - Footer tombol rata kanan (`justify-end gap-3`): sekunder/danger di kiri, aksi utama (`bg-brand-primary`) di kanan.
- **Profile Dropdown (`DashboardNavbar.tsx`):**
  - Menggunakan elemen native `<details>` / `<summary>` (tanpa JS state), panel `absolute top-[calc(100%+10px)] right-0 w-[min(260px,calc(100vw-32px))] rounded-[14px] border border-border bg-surface p-2 shadow-elevation-3`.

### 4.6 Badge / Tag / Status Indicator
- **Status Dot Pill (`LaporanCard`, `LaporanDetail`):**
  - `inline-flex items-center gap-1 rounded-[12px] bg-page/95` (atau `bg-surface/95 border border-page backdrop-blur-md`) `px-3 py-1 text-[11px] font-bold tracking-[0.55px]`.
  - Pemetaan warna (`src/constants/laporan.ts`):
    - `Baru`: dot & teks `#5E6E63` (`statusNew`)
    - `Diproses`: dot & teks `#1C5DA8` (`info`)
    - `Selesai`: dot & teks `#1B7A43` (`success`)
- **Solid Category Pill (`LaporanDetail`):** `rounded-[12px] px-3 py-1 text-[11px] font-semibold text-surface` (`bg-brand-primary` untuk Barang Hilang, `bg-brand-primary-dark` untuk Kerusakan Fasilitas).
- **Soft Status Pill (`IdentityProviderPanel`, `WidgetSummaryGrid`):** `rounded-pill px-3 py-1.5 text-[11px] font-bold` (`bg-brand-primary-soft text-brand-primary` atau `bg-warning-soft text-warning`).
- **Glass Brand Badge (`HeroBrandBadge`, `MockupBrandBadge`):** Logo lingkaran `30px` menumpuk pill kanan `h-[32px] rounded-r-full backdrop-blur-[10px]`.

### 4.7 Toast & Inline Alert
- **Global Toast (`Toaster.tsx` via `sileo`):**
  - Posisi `top-center`, `offset={{ top: 12 }}`, `z-index: 110`, dapat ditutup dengan tombol `Escape`.
  - Gaya: `fill: "#14261B"` (hijau sangat gelap `ink`), `roundness: 14`, judul `!normal-case !font-semibold`, deskripsi `!text-on-primary-muted`.
  - Tone didukung: `"info"` (`sileo.info`) dan `"danger"` (`sileo.error`), durasi default `5000ms`.
- **Inline Alert (`LoginCard.tsx`):**
  - *Warning Alert:* `role="alert" rounded-md border border-warning-border bg-warning-soft px-3.5 py-3 text-[13px] text-warning`.
  - *Error Alert:* `role="alert" aria-live="polite" rounded-md border border-danger/25 bg-danger/5 px-3.5 py-3 text-xs leading-relaxed text-danger`.

---

## 5. Catatan Temuan Audit & Inkonsistensi Minor

Beberapa detail kecil di kode saat ini yang penting diketahui agar tidak menjadi jebakan saat pengembangan baru:
1. **Token `statusNew` belum di-map di `@theme inline`:** Di `src/components/features/auth/LoginField.tsx` baris 47 terdapat kelas `placeholder:text-status-new`, namun `--color-status-new` belum didefinisikan di `@theme inline` pada `src/styles/globals.css` (hanya ada `--ms-color-status-new` di `tokens.css`). Gunakan `text-[var(--ms-color-status-new)]` atau `text-ink-muted` kecuali token di-map terlebih dahulu.
2. **Hardcoded HEX di beberapa komponen:** Beberapa komponen (`STATUS_STYLE` di `laporan.ts`, `DashboardReportsSection`, `LoginCard`, `SiteFooter`) masih memakai HEX langsung seperti `#1b7a43`, `#1c5da8`, `#5e6e63`, `#1d7849`. Untuk warna yang sudah punya token (`success`, `info`, `primary`), selalu prioritaskan utilitas token (`text-success`, `text-info`, `bg-brand-primary`).
3. **Radius yang bervariasi antar generasi komponen:** Kartu menggunakan kombinasi `rounded-[8px]`, `rounded-[10px]`, `rounded-[14px]`, `rounded-[15px]`, dan `rounded-[16px]`. Untuk pengembangan baru, patuhi 4 skala token resmi (`rounded-sm` 6px, `rounded-md` 10px, `rounded-lg` 16px, `rounded-pill` 999px).
4. **Komponen belum terpakai di halaman aktif:** `DashboardInfoGrid`, `IdentityProviderPanel`, `WidgetSummaryGrid`, `ShowcaseControls`, `MySukaLogo`, dan `ServiceIcon` tersedia di `src/components/` dengan pola desain yang sudah selaras dengan sistem token v2.

---

## 6. Aturan Konsistensi (Panduan Mutlak Pengembangan Fitur Baru)

Saat membangun halaman atau komponen baru di **My-SUKA**, ikuti aturan berikut tanpa kecuali:

1. **Single Source of Truth Token:**
   - Gunakan utilitas Tailwind v4 dari `@theme inline` (`bg-brand-primary`, `bg-page`, `bg-surface`, `text-ink`, `text-ink-muted`, `border-border`, `shadow-elevation-2`, dll.) atau variabel CSS `--ms-*`.
   - **Dilarang** mengedit `design-system/dist/*` secara manual. Jika menambah token baru, edit `design-system/tokens.json` lalu jalankan `npm run assets` (otomatis mengecek 24 pasangan kontras WCAG).
   - **Dilarang** memakai alias legacy (`--green`, `--ss-*`) pada kode baru.
2. **Aturan Warna & Kontras (WCAG 2.1 AA):**
   - **Light-mode only:** Latar halaman selalu `bg-page` (`#F8FAFC`), permukaan kartu/panel selalu `bg-surface` (`#FFFFFF`).
   - **Emas `#C59B27` (`brand-secondary`) hanya untuk dekorasi/focus global**, jangan pernah dipakai untuk teks. Gunakan `text-brand-secondary-light` (`#7A5A00`) di latar terang dan `text-brand-secondary-dark` (`#EBCB6B`) di latar hijau gelap.
   - **Focus ring:** Gunakan `focus-visible:ring-2 focus-visible:ring-focus` (`#1C5DA8`) di latar terang, dan `focus-visible:outline-focus-dark` (`#FFFFFF`) di latar hijau gelap.
   - **Teks gradien:** Wajib menyertakan `forced-colors:bg-none forced-colors:text-[CanvasText]`.
3. **Layout & Struktur Halaman:**
   - Halaman terautentikasi (`(portal)`) wajib menggunakan `DashboardNavbar` + `<main id="konten" className="min-h-[calc(100svh-106px)] bg-page pb-[84px]">` + `PageContainer` + `SiteFooter`.
   - Halaman sub-rute di portal wajib menyertakan baris **Breadcrumb + tautan Kembali** di atas konten utama (mengikuti pola `LaporanExplorer` / `LaporanDetail`).
   - Elemen interaktif wajib memenuhi target sentuh minimal **`44px`** (`min-h-[42px]`–`[44px]`, sesuai `--ms-min-tap-target: 44px`).
4. **Tipografi & Bahasa:**
   - Font tunggal: `Plus Jakarta Sans` (otomatis terpasang di `body`).
   - Gunakan `tabular-nums` untuk semua angka dinamis (timer, nomor halaman, NIM/NIP, indeks kartu, counter).
   - Gunakan Bahasa Indonesia yang formal, ramah, dan ringkas untuk seluruh copy UI, label aksesibilitas (`aria-label`), dan pesan validasi.
5. **Komponen, Ikon, & Aksesibilitas:**
   - Gunakan ikon dari `lucide-react` (`strokeWidth={1.8}`–`2`, `aria-hidden="true"` pada ikon dekoratif).
   - Gunakan `showToast()` dari `src/components/ui/Toaster.tsx` untuk notifikasi transien; gunakan inline alert (`role="alert"`) untuk kesalahan form/validasi.
   - Hormati `prefers-reduced-motion` (`motion-reduce:animate-none` / `motion-reduce:transition-none`) pada setiap animasi kustom.
