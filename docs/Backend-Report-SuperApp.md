# Laporan Backend — Migrasi SISKA ke SuperApp My-SUKA (SSO v1.1.0)

| Atribut | Keterangan |
| --- | --- |
| **Kepada** | Project Manager |
| **Dari** | Backend Developer (SISKA) |
| **Tanggal** | 3 Desember 2026 |
| **Layanan** | `siska` (`basePath: /siska`, callback `https://mysuka.web.id/siska/sso-callback`, dashboard `/siska/dashboard`) |
| **Acuan** | `My-SUKA-SSO-Contract-v1.1.md` & `SISKA-My-SUKA-SSO-Integration.md` *(excluded via `.gitignore`)* |
| **Repository & HEAD** | `zaaammmmm/SISKA` @ `b1690c1` (`85 files, +12.979 / -375` pasca-`cfd6948`) |

---

## 1. Ringkasan

- **Implementasi sisi SISKA selesai di kode lokal:** Seluruh perubahan backend dan wiring integrasi SSO telah dikerjakan dalam 6 commit (`049c164`–`b1690c1`), tanpa menambah dependency npm baru, dan seluruh suite verifikasi lokal/emulator lulus.
- **Integrasi *live* dengan My-SUKA belum berjalan dan belum siap produksi:** Dokumentasi/URL resmi endpoint **validasi status sesi pusat** (`MYSUKA_SESSION_STATUS_URL`) dan **pelaporan aktivitas idle** (`MYSUKA_SESSION_ACTIVITY_URL`) dari tim My-SUKA belum diterima, client `siska` beserta `MYSUKA_CLIENT_SECRET` belum terdaftar di IdP nyata, `.env.local` belum memiliki variabel `MYSUKA_*`, dan verifikasi *source-to-contract* (Kontrak Lampiran B) belum dijalankan.
- **Batas pengujian saat ini:** Semua uji protokol SSO baru diverifikasi menggunakan Mock HTTP IdP lokal dan Firebase Emulator — belum terhadap server My-SUKA maupun browser nyata.
- **Sisa pekerjaan internal:** Masih ada item operasional yang belum dikerjakan di sisi SISKA, antara lain uji UI di browser nyata, `firebase deploy` untuk rules/indexes, TTL cleanup koleksi SSO, rate limiter terdistribusi (`SEC-F09`), serta pembaruan dokumen spesifikasi lama (`docs/01–17`).

---

## 2. Kondisi Awal Sebelum Migrasi SSO

Audit codebase pada baseline sebelum migrasi SSO (commit `cfd6948`) mencatat kondisi berikut:

- **Stack & data layer:** Next.js `15.5.29` (App Router), React `19`, TypeScript, backend data di Firebase (Auth, Firestore, Storage via `firebase-admin`), `ai-service` Node.js terpisah, dan enkripsi AES-256-GCM (`DATA_ENCRYPTION_KEY`) untuk laporan/pesan chat. Firestore dan Storage Rules menolak seluruh penulisan langsung dari Client SDK (*backend-mediated writes*).
- **Mekanisme autentikasi lama:** Seluruh REST API bergantung pada `Authorization: Bearer <Firebase ID Token>`; chat realtime memakai Firestore `onSnapshot`; badge notifikasi melakukan polling tiap 20 detik ke `/api/v1/notifications/unread-count`.
- **Role & jalur anonim:** `USER_ROLES` hanya berisi `reporter` dan `admin`. Fitur pelapor anonim belum ada di codebase.
- **Kesiapan `/siska` sebelumnya:** Konfigurasi awal `basePath: '/siska'` dan helper prefix sudah disiapkan sebelumnya pada commit `bd6aaee`, `97e1e87`, `8dd1c08`, dan `5e7f9c4` (`next.config.ts`, `src/lib/base-path.ts`, `api-client.ts`, `logo.tsx`, `quick-exit.tsx`).

---

## 3. Rincian yang Dikerjakan

### Konfigurasi, Skema Data, Rules, & Audit
- **Konfigurasi SSO & Env ([config.ts](../src/server/sso/config.ts), [.env.example](../.env.example), [.gitignore](../.gitignore)):** Guard server-only, validasi URL (wajib HTTPS di produksi; HTTP loopback hanya di non-prod), clamping interval, fail-fast bila `MYSUKA_CLIENT_SECRET` kosong, serta rollout flag `ALLOW_LOCAL_REPORTER_REGISTRATION` dan `ALLOW_LOCAL_REPORTER_LOGIN` (default runtime `false` di `production`, `true` di non-prod). Menyelaraskan `FIRESTORE_EMULATOR_HOST="127.0.0.1:8085"`, memasukkan kedua dokumen kontrak dan pola `*-debug.log*` ke `.gitignore`, serta melepaskan `firestore-debug.log` dari pelacakan Git.
- **Tipe, Rules, & Indexes ([domain.ts](../src/types/domain.ts), [firestore.ts](../src/lib/firebase/firestore.ts), [firestore.rules](../firestore.rules), [firestore.indexes.json](../firestore.indexes.json)):** Perluasan aditif `UserDocument` & `ReportDocument`, pendaftaran 5 koleksi server-only SSO dengan blokir penuh Client SDK (`allow read, write: if false`), pengecekan `isAccountActive()` (`status != 'disabled'`), 3 composite index baru, serta skenario `SSO-RULES-01` & `SSO-RULES-02` pada [firestore.rules.test.mjs](../src/tests/rules/firestore.rules.test.mjs).
- **Audit, Redaksi Log, & Rate Limit ([audit.service.ts](../src/server/services/audit.service.ts), [api-error.ts](../src/server/errors/api-error.ts), [limiter.ts](../src/server/rate-limit/limiter.ts)):** Penambahan 9 aksi audit SSO/lokal (tetap 6 field kanonis tanpa PII), fungsi `redactSensitiveLogText` (menyensor `code`, `code_verifier`, `client_secret`, `siska_session`, `Bearer`, PEM key, JWT), dan 6 kebijakan rate limit baru (`SSO_LAUNCH`, `SSO_CALLBACK`, `SSO_BACKCHANNEL_LOGOUT`, `LOCAL_LOGIN`, `FIREBASE_BRIDGE`, `AUTH_ACTIVITY`).

### Protokol SSO & Verifikasi Kriptografi
- **PKCE S256 & Transaksi ([transaction.service.ts](../src/server/sso/transaction.service.ts)):** Pembangkitan CSPRNG `state`, PKCE `S256`, `browserBindingHash` (hash di Firestore, nilai mentah di cookie `siska_sso_tx`), validator ketat `returnTo` anti-open-redirect, dan konsumsi transaksi atomik sekali pakai.
- **JWT RS256/JWKS, JTI Replay, & Exchange ([jwt-verifier.ts](../src/server/sso/jwt-verifier.ts), [jti-replay.service.ts](../src/server/sso/jti-replay.service.ts), [idp-client.ts](../src/server/sso/idp-client.ts)):** Verifier RS256 berbasis `node:crypto` (tolak `none`/`HS256`), cache JWKS dengan auto-refresh otomatis saat rotasi `kid`, 12 pengecekan klaim handoff JWT, verifier token *back-channel logout*, replay guard `jti` atomik pada `ssoJtiReplay` (tolak replay handoff, idempoten untuk logout), serta klien server-to-server `POST /api/sso/exchange` sesuai Kontrak §5.5 & §13.

### Pemetaan Identitas `sub`, JIT Provisioning, & Rekonsiliasi
- **JIT Provisioning 1-ke-1 ([sso-identity.service.ts](../src/server/services/sso-identity.service.ts)):** Memetakan `sub` My-SUKA ke Firebase UID via `mysukaIdentityMappings/{sub}`. Login pertama membuat user Firebase Auth tanpa password dengan role default lokal `{ role: 'reporter' }` dalam transaksi atomik disertai *compensating cleanup* (`deleteUser`) bila terjadi race condition; login berikutnya memakai UID sama dan menyinkronkan profil minimal tanpa menimpa role lokal; akun lokal `disabled` ditolak `403`.
- **Anti-Auto-Link & Rekonsiliasi Admin ([reconciliation/route.ts](../src/app/api/v1/admin/sso/reconciliation/route.ts), [link/route.ts](../src/app/api/v1/admin/sso/reconciliation/[id]/link/route.ts)):** Konflik email dengan akun lama ditolak (`409`) dan dimasukkan ke `ssoReconciliationQueue` untuk ditautkan manual oleh admin (`{ targetUid }`) tanpa mengganggu riwayat laporan, bukti, atau percakapan lama.
- **Penguncian Profil ([profile.service.ts](../src/server/services/profile.service.ts)):** `updateMyProfile` menolak `403 FORBIDDEN` untuk mutasi profil pada akun `authSource === 'mysuka'`.

### Sesi Server-Side, Autentikasi Terpadu, & Firebase Bridge (Opsi A)
- **Session Store & Cookie ([session.service.ts](../src/server/sso/session.service.ts)):** Sesi disimpan di `siskaSessions/{sessionHash}` (hanya SHA-256 hash token), `authSource` (`'mysuka' | 'local'`) ditetapkan backend, idle timeout 30 menit khusus SSO, absolute lifetime 8 jam tetap terjaga saat rotasi via `expiresAtOverride`, dan cookie `siska_session` diset `HttpOnly; SameSite=Lax; Path=/siska` (+ `Secure` di HTTPS/produksi).
- **Endpoint Auth & Callback:** Menambahkan `/api/v1/auth/sso/launch`, `/sso-callback` (redirect diturunkan ketat dari origin `callbackUrl` tervalidasi tanpa mempercayai `X-Forwarded-Host`), `/api/v1/auth/session`, `/api/v1/auth/local/session` (operasional admin; reporter dikontrol flag), dan `/api/v1/auth/local/logout` (tolak `403` pada sesi `mysuka`).
- **Firebase Bridge & Unified Auth ([firebase-bridge/route.ts](../src/app/api/v1/auth/firebase-bridge/route.ts), [verify-token.ts](../src/server/authz/verify-token.ts), [route-handler.ts](../src/server/authz/route-handler.ts)):** Mempertahankan `onSnapshot` chat lewat custom token berklaim `{ role, authSource, siskaSid }` setelah cek sesi pusat & admin claim (`SEC-F13`); `verifyRequestAuth` memprioritaskan cookie + CSRF ([csrf.ts](../src/server/sso/csrf.ts)), memblokir raw Bearer token (`!siskaSid`) untuk akun `mysuka` non-admin dan reporter saat enforcement, serta memblokir registrasi mandiri di `POST /api/v1/profile` saat flag off.

### Global Logout, Validasi Sesi Pusat, Idle Sync, & Isolasi Anonim
- **Back-Channel Logout & Sesi Pusat ([backchannel-logout/route.ts](../src/app/api/v1/auth/sso/backchannel-logout/route.ts), [central-session.service.ts](../src/server/sso/central-session.service.ts)):** Endpoint logout server-to-server tanpa cookie CSRF yang mendukung 4 format amplop (`Bearer`, JSON `logout_token`/`token`, form-urlencoded, raw JWT), idempoten per `jti`, mencabut sesi SSO (+ filter `sid`) dan `revokeRefreshTokens(uid)` tanpa menyentuh sesi `local`/anonim. `ensureCentralSessionActive` mengecek `MYSUKA_SESSION_STATUS_URL` per interval (default 180 dtk) dan operasi sensitif (`401 session_revoked` + hapus cookie bila pusat nonaktif; `'unconfigured'` bila URL kosong).
- **Sinkronisasi Aktivitas & Pengecualian Polling ([activity/route.ts](../src/app/api/v1/auth/activity/route.ts)):** `POST /api/v1/auth/activity` memakai jam server (abaikan timestamp browser) dan sync ke pusat ter-throttle (45 dtk). Request `/notifications/unread-count`, `/auth/session`, serta fetch otomatis berheader `X-Siska-Background: 1` (badge/listener `onSnapshot`) tidak memperpanjang idle timer, sedangkan aksi manusia & operasi sensitif ditandai eksplisit di route handler.
- **Guardrail Isolasi Anonim ([anonymous-isolation.ts](../src/server/sso/anonymous-isolation.ts), [sso-storage-cleanup.ts](../src/lib/sso-storage-cleanup.ts)):** Menolak akun/data anonim di jalur JIT, rekonsiliasi, sesi SSO, maupun downgrade saat sesi kedaluwarsa; cleanup klien hanya menghapus key privat UID (`siska-ai-chat:${uid}`, `siska_ai_chat_${uid}`, `siska-sso-private:${uid}`) tanpa `.clear()` dan mempertahankan key `siska-anon:*`/`siska_anon_*`.

### Middleware, Client, UI SSO, & Hardening
- **Middleware, Client SDK, & UI ([middleware.ts](../src/middleware.ts), [dashboard/page.tsx](../src/app/dashboard/page.tsx), [api-client.ts](../src/lib/api-client.ts), [use-current-user.ts](../src/lib/use-current-user.ts), [shell.tsx](../src/components/shell.tsx)):** Proteksi `/dashboard`, `/user/*`, `/admin/*` bebas bug double `/siska` dan penonaktifan `/register` saat flag off; `api-client` cookie-first + penanganan `401`/silent expiry (`sessionStatus` & cleanup storage privat + lepas listener); re-validasi `getIdTokenResult(true)` pada `ensureFirebaseBridgeAuth()`; penambahan [idle-warning-banner.tsx](../src/components/idle-warning-banner.tsx), tombol navigasi murni **Kembali ke My-SUKA** tanpa `signOut`, profil institusi read-only & sembunyi form ubah password di [live-pages.tsx](../src/components/live-pages.tsx), serta CTA login My-SUKA & keselarasan rollout flag server di halaman auth/publik.
- **Hardening, Manifest, & Suite Uji ([next.config.ts](../next.config.ts), [backend-api.manifest.ts](../src/server/contracts/backend-api.manifest.ts)):** `resolveBasePath()` overridable (`NEXT_PUBLIC_BASE_PATH ?? BASE_PATH ?? '/siska'`), CSP `img-src`/`form-action` untuk origin My-SUKA, `Cache-Control: no-store, max-age=0` + `Pragma: no-cache` pada `/sso-callback`, rute privat, dan `/api/:path*` (+ `Vary: Origin, Cookie`), `Referrer-Policy: no-referrer` di `/sso-callback`, CORS allowlist ketat tanpa `*`/`'null'` di `csrf.ts` & `route-handler.ts`, serta pembuatan suite uji otomatis `src/tests/unit/sso-phase*.test.mjs` dan E2E Mock HTTP IdP di [sso-flow.test.mjs](../src/tests/integration/sso-flow.test.mjs).

*(Catatan: Tidak ada perubahan pada logika inti laporan, bukti, enkripsi AES-256-GCM, percakapan, AI service RAG, edukasi, maupun notifikasi di luar anotasi aktivitas/sensitivitas route.)*

---

## 4. Hasil Pengujian

| Perintah | Hasil | Keterangan & Cakupan |
| --- | --- | --- |
| `npm run lint` (`tsc --noEmit`) | **PASS** (exit `0`) | Typecheck pada commit final `b1690c1` |
| `npm test` | **PASS — 78/78** (0 fail, 0 skipped) | Seluruh 15 file unit & mock integration test pada `b1690c1` |
| `npm run test:sso` | **PASS — 25/25** (0 fail, 0 skipped) | 6 (`phase1-2`), 5 (`phase3-4`), 4 (`phase5-6`), 6 (`phase7`), 3 (`phase8`), & 1 E2E Mock HTTP IdP (`sso-flow.test.mjs`) pada `b1690c1` |
| `npm run test:backend` | **PASS — 10/10** (0 fail, 0 skipped) | Kontrak API & authz domain pada commit `b1690c1` |
| `npm run test:ai-service` | **PASS — 42/42** (0 fail, 0 skipped) | Guardrail, RAG, & kontrak AI service pada commit `b1690c1` |
| `npm run test:rules` | **PASS — 47/47** (`29` Firestore + `18` Storage) | Firebase Emulator (termasuk `SSO-RULES-01` & `SSO-RULES-02`) pada `b1690c1` |
| `npm run test:idor` | **PASS — 32/32** (0 fail) | Firebase Emulator + `next start` (`http://127.0.0.1:3105/siska`) pada `b1690c1`; `ALLOW_LOCAL_REPORTER_LOGIN=true` khusus harness akun demo synthetic Bearer |
| `npm run build` | **PASS** (exit `0`, 45 halaman statis, Middleware `34,6 kB`) | Production build Next.js 15 pada `b1690c1` |

> [!WARNING]
> Uji protokol SSO menggunakan mock in-memory `firebase-admin`, Firebase Emulator, dan Mock HTTP IdP (`node:http`, 2 keypair RSA-2048 rotasi `kid`). **Belum ada pengujian terhadap server My-SUKA nyata maupun browser nyata.**

---

## 5. Artefak Teknis

### 5.1 Skema Firestore Aditif
- **`users/{uid}` (opsional):** `mysukaUserId`, `authSource` (`mysuka`|`local`), `status` (`active`|`disabled`), `nimNip`, `faculty`, `department`, `profileSyncedAt`, `isAnonymous`, `identityChannel`. Tidak menyimpan `password`/`passwordHash`.
- **`reports/{id}` (opsional):** `isAnonymous`, `identityChannel`.
- **5 Koleksi Server-Only** *(Rules: `allow read, write: if false`)*: `mysukaIdentityMappings/{sub}`, `ssoTransactions/{state}`, `ssoJtiReplay/{purpose}_{jtiHash}`, `siskaSessions/{sessionHash}`, `ssoReconciliationQueue/{reconciliationId}`.
- **3 Composite Indexes Baru:** `siskaSessions` (`mysukaUserId ASC, revokedAt ASC` dan `uid ASC, revokedAt ASC`), `ssoReconciliationQueue` (`status ASC, createdAt DESC`).

### 5.2 Endpoint Baru & Diperbarui
| Endpoint | Fungsi |
| --- | --- |
| `GET /api/v1/auth/sso/launch` | Buat transaksi PKCE S256 + `state` + binding cookie, redirect ke launch My-SUKA |
| `GET /sso-callback` (`/siska/sso-callback`) | Exchange kode, verifikasi JWT RS256 + `jti`, JIT/mapping `sub`, set `siska_session`, redirect `/siska/dashboard` |
| `GET /api/v1/auth/session` | Status sesi & `authSource` (`touchActivity: false`), disertai CORS allowlist headers |
| `POST /api/v1/auth/sso/backchannel-logout` | Revoke sesi SSO + Firebase bridge secara idempoten (4 amplop JWT) |
| `POST /api/v1/auth/activity` | Perpanjang idle di server & sync aktivitas ke pusat |
| `POST /api/v1/auth/local/session` & `POST .../logout` | Sesi & logout lokal operasional admin/petugas |
| `POST /api/v1/auth/firebase-bridge` | Terbitkan custom token terikat `siskaSid` untuk `onSnapshot` |
| `GET /api/v1/admin/sso/reconciliation` & `POST .../[id]/link` | Lihat antrean konflik email & tautkan `mysukaUserId` ke `uid` lama |
| `PATCH /api/v1/profile` & `POST /api/v1/profile` | Tolak `403` update profil akun `mysuka`; blokir registrasi lokal bila flag off |
| `POST /api/v1/conversations/{id}/read` | Ditambahkan ke `BACKEND_API_MANIFEST` (route sudah ada) |

### 5.3 Environment Variables Baru (Tanpa Nilai Secret)
| Variabel | Default Kode (`config.ts`) | Template `.env.example` / Catatan |
| --- | --- | --- |
| `MYSUKA_ISSUER` | `https://mysuka.web.id` | Wajib HTTPS di `production` |
| `MYSUKA_CLIENT_ID` | `siska` | ID layanan di registry My-SUKA |
| `MYSUKA_CLIENT_SECRET` | `null` *(wajib diset)* | Secret server-only; `.env.local` saat ini belum terisi |
| `MYSUKA_CALLBACK_URL` | `https://mysuka.web.id/siska/sso-callback` | Harus exact-match di IdP |
| `MYSUKA_JWKS_URL` | `https://mysuka.web.id/.well-known/jwks.json` | Endpoint public key RS256 IdP |
| `MYSUKA_DASHBOARD_URL` / `MYSUKA_PORTAL_DASHBOARD_URL` | `/siska/dashboard` / `https://mysuka.web.id/dashboard` | Target post-login & navigasi kembali |
| `MYSUKA_LAUNCH_URL` / `MYSUKA_EXCHANGE_URL` | `https://mysuka.web.id/api/sso/launch` / `.../exchange` | Endpoint inisiasi dan pertukaran kode IdP |
| `MYSUKA_SESSION_STATUS_URL` / `MYSUKA_SESSION_ACTIVITY_URL` | `null` *(kosong = nonaktif)* | **Menunggu spesifikasi live dari tim My-SUKA** |
| `SSO_IDLE_TIMEOUT_SEC` / `SSO_IDLE_WARNING_SEC` / `SSO_ABSOLUTE_LIFETIME_SEC` | `1800` / `120` / `28800` | Idle 30 menit, warning 2 menit, max lifetime 8 jam |
| `SSO_CENTRAL_CHECK_INTERVAL_SEC` / `SSO_ACTIVITY_SYNC_THROTTLE_SEC` | `180` (`60..300`) / `45` (`15..120`) | Interval cek status pusat & throttle push aktivitas |
| `SSO_JWKS_CACHE_TTL_SEC` / `SSO_IDP_TIMEOUT_MS` | `300` (`30..3600`) / `10000` (`2000..30000`) | Cache JWKS & timeout HTTP server-to-server |
| `ALLOW_LOCAL_REPORTER_REGISTRATION` / `ALLOW_LOCAL_REPORTER_LOGIN` | `false` di `production`, `true` di non-prod | `.env.example` menyetel `"true"` untuk dev; wajib `"false"` di produksi |
| `SISKA_CORS_ALLOWED_ORIGINS` | `""` | Allowlist origin HTTPS dipisah koma (menolak `*`/`null`) |
| `NEXT_PUBLIC_BASE_PATH` / `BASE_PATH` | `/siska` | Override `basePath`/`assetPrefix` di `next.config.ts` |

### 5.4 Catatan Origin, Rotasi Key/Secret, & Rollback
- **Origin bersama:** Path `/siska` di `https://mysuka.web.id/siska` bukan batas isolasi DOM/JavaScript antar-microapp (Kontrak §12). Mitigasi diterapkan lewat cookie `HttpOnly; SameSite=Lax`, token sesi hashed di server, CSRF guard, CORS allowlist tanpa wildcard, CSP, `no-store`, `Referrer-Policy: no-referrer`, dan cleanup storage per UID.
- **Rotasi key/secret:** Rotasi key RS256 JWKS (`kid` baru) diterima otomatis tanpa restart; rotasi `MYSUKA_CLIENT_SECRET` dilakukan via pembaruan Secret Manager + rolling restart Next.js + pencabutan secret lama di IdP.
- **Rollback aman:** Kosongkan `MYSUKA_SESSION_STATUS_URL`/`MYSUKA_SESSION_ACTIVITY_URL` bila endpoint pusat bermasalah; aktifkan fallback `ALLOW_LOCAL_REPORTER_LOGIN=true` sementara hanya jika disetujui kebijakan keamanan; pencabutan sesi massal dilakukan via `revokedAt` di `siskaSessions` atau revert build tanpa kehilangan data bisnis karena skema bersifat aditif dan 5 koleksi SSO terisolasi.

---

## 6. Yang Belum Dikerjakan

### 6.1 Ketergantungan Eksternal (Tim My-SUKA / Lintas Tim — Pemblokir Go-Live)
| # | Item | Kondisi Saat Ini | Dampak | Pihak |
| --- | --- | --- | --- | --- |
| E1 | Endpoint resmi **validasi status sesi pusat** | `MYSUKA_SESSION_STATUS_URL` kosong → `'unconfigured'` | Validasi status pusat nonaktif; global logout belum lengkap sesuai `Integration §10` poin 8 | Tim My-SUKA |
| E2 | Endpoint resmi **sinkronisasi aktivitas idle** | `MYSUKA_SESSION_ACTIVITY_URL` kosong | Aktivitas SISKA belum memperbarui idle timer pusat | Tim My-SUKA |
| E3 | Verifikasi parameter `GET /api/sso/launch` | Memakai konvensi `app`, `state`, `code_challenge`, `code_challenge_method=S256` | Login gagal bila parameter PKCE/state IdP berbeda | Tim My-SUKA |
| E4 | Format *back-channel logout* & klaim `sid` nyata | Menerima 4 format amplop & `sid` opsional | Belum teruji terhadap event kiriman server IdP asli | Tim My-SUKA |
| E5 | Registrasi client `siska` & `MYSUKA_CLIENT_SECRET` | Secret belum diterima; `.env.local` belum memiliki `MYSUKA_*` | Tidak bisa login SSO live di lokal maupun staging | Tim My-SUKA |
| E6 | Uji *source-to-contract* (Kontrak Lampiran B) | Baru diuji ke dokumen kontrak & Mock HTTP IdP | Belum boleh dinyatakan *conformant* sebelum diuji ke API berjalan | My-SUKA + SISKA |
| E7 | Perilaku sisi IdP/Portal pada Checklist §16 | Code TTL 30 dtk, reject client/redirect salah, global logout `/dashboard`, & idle portal baru dimock | Memerlukan verifikasi terhadap portal & IdP hidup | Tim My-SUKA |
| E8 | Rollout lintas layanan (Kontrak §17) | Tahap IdP foundation, pilot, layanan lain, aktivasi global logout di luar kendali SISKA | SISKA belum boleh mencabut total login lokal sebelum tahapan ini siap | PM + Lintas Tim |

### 6.2 Pekerjaan Internal Sisi SISKA
| # | Item | Kondisi / Bukti | Tindak Lanjut |
| --- | --- | --- | --- |
| S1 | **Uji browser nyata / E2E UI** | Belum ada Playwright/Cypress; tombol **Kembali ke My-SUKA**, idle banner, & profil baru diuji statis + `next build` | Jalankan uji E2E browser nyata di staging |
| S2 | **Deploy Firestore Rules & Indexes** | Verifikasi rules baru di Firebase Emulator; belum pernah `firebase deploy` ke project target | Jalankan `firebase deploy --only firestore:rules,firestore:indexes` sebelum deploy staging |
| S3 | **TTL / Pembersihan dokumen kedaluwarsa** | `firestore.indexes.json` memiliki `fieldOverrides: []` dan belum ada job cleanup untuk `ssoTransactions`, `ssoJtiReplay`, `siskaSessions`, & antrean | Pasang Firestore TTL policy pada `expiresAt` atau cleanup terjadwal |
| S4 | **Rate limiter terdistribusi (`SEC-F09`)** | `limiter.ts` memakai `Map` in-memory per instance (termasuk 6 rule baru SSO/auth) | Pindah ke store terdistribusi bila deployment > 1 instance |
| S5 | **Pembaruan dokumen `docs/01–17`** | Dokumen lama (`04-API-SPEC.yaml`, `05`, `08`, `09`, dll.) belum memuat skema/endpoint SSO; baru laporan ini yang mencatatnya | Perbarui dokumen arsitektur/API setelah kontrak live terkonfirmasi |
| S6 | **Fitur pelapor anonim** | Belum ada `signInAnonymously`/UI anonim di codebase; baru tersedia guardrail isolasi (Keputusan #6) | Uji ulang seluruh skenario `Integration §11` bila fitur anonim dibangun |
| S7 | **Uji PWA / Service Worker domain asli** | Repo SISKA tidak memasang service worker (`public/` hanya berisi 2 gambar), namun cache PWA portal di origin `mysuka.web.id` belum diuji | Validasi header `no-store` `/siska/sso-callback` di balik domain asli |
| S8 | **Migrasi data nyata & SOP promosi admin** | Rekonsiliasi baru diuji di mock; belum ada migrasi akun pengguna lama nyata maupun SOP adminisasi petugas SSO (JIT default = `reporter`) | Susun SOP admin & uji rekonsiliasi di staging |
| S9 | **Evaluasi subdomain terpisah** | Masih memakai `https://mysuka.web.id/siska` (risiko berbagi origin §5.4 hanya dimitigasi) | Review ulang bersama PM & keamanan untuk subdomain khusus |
| S10 | **Backlog keamanan `docs/13` non-SSO** | `next.config.ts` baris 41–42 masih memuat `'unsafe-inline'` & `'unsafe-eval'` (`SEC-F10`); `SEC-F03`, `F05`–`F08`, `F11` terbuka; `docs/13` `SEC-F12` masih tertulis pending walau `test:rules` sudah lulus | Selesaikan terpisah & perbarui `docs/11` dan `docs/13` |
| S11 | **Konfigurasi staging/produksi** | `.env.example` menyetel flag lokal `"true"`; produksi wajib memverifikasi `NODE_ENV=production` / flag eksplisit `"false"` & mengisi env `MYSUKA_*` | Checklist deploy sebelum rilis staging & produksi |

---

## 7. Pemetaan Acceptance Checklist

Legenda: **Selesai (Lokal)** = terimplementasi & lulus uji mock/emulator; **Perlu Live** = implementasi SISKA tersedia, menunggu IdP/infra/browser nyata; **Belum** = komponen belum tersedia.

### Checklist `My-SUKA-SSO-Contract-v1.1.md §16`
| Kriteria | Status |
| --- | --- |
| Tanpa sesi lokal diarahkan ke My-SUKA; callback hanya terima `state` valid | **Selesai (Lokal)** |
| Belum login diminta login di My-SUKA; sudah login kembali tanpa login ulang | **Perlu Live** *(perilaku IdP)* |
| Code sekali pakai, TTL maks 30 dtk, PKCE S256, tolak client/redirect URI salah | **Perlu Live** *(ditegakkan IdP; SISKA teruji vs Mock IdP)* |
| JWT signature / `iss` / `aud` / `service_id` / `exp` / `typ` salah ditolak; akun nonaktif ditolak | **Selesai (Lokal)** |
| Mapping pertama otomatis, login berikutnya sama, role lokal tidak tertimpa, tanpa password | **Selesai (Lokal)** |
| Callback sukses ke `/siska/dashboard`; profil benar; **Kembali ke My-SUKA** → `/dashboard` tanpa logout/hapus sesi | **Perlu Live** *(redirect selesai; tampilan data IdP nyata & klik browser belum diuji)* |
| Dashboard portal menyediakan logout global | *Di luar SISKA (Portal)* |
| Global logout mencabut sesi SSO via back-channel / validasi sesi pusat | **Perlu Live** *(kode SISKA teruji vs mock; E1 & E4 menunggu IdP)* |
| Petugas/admin punya logout lokal; `auth_source` ditetapkan backend; `mysuka_user_id` unik | **Selesai (Lokal)** |
| Aktivitas bermakna memperbarui idle pusat; polling tidak memperpanjang idle | **Perlu Live** untuk sync pusat *(E2)*; **Selesai (Lokal)** untuk isolasi polling |
| Idle/absolute diuji dari portal & microapp; sesi pusat expired mencabut sesi lokal | **Perlu Live** *(sisi SISKA selesai; sisi portal & E1 belum live)* |
| Back-channel idempoten; log bebas bocor token/code/secret; data bisnis lama utuh (regresi) | **Selesai (Lokal)** *(migrasi data nyata belum, S8)* |
| Fitur anonim SISKA tetap berjalan tanpa akun My-SUKA | **Belum** *(fitur anonim belum dibangun, S6)* |

### Kriteria Tambahan `SISKA-My-SUKA-SSO-Integration.md §9 & §11`
| Kriteria | Status |
| --- | --- |
| Pengguna utama tidak bisa buat akun/password lokal; secret/token tidak di frontend, Git, atau log | **Selesai (Lokal)** *(flag `"false"` saat produksi, S11)* |
| Dokumentasi deployment, env, migrasi, rollback, dan hasil test | **Sebagian** *(tercakup di laporan ini; `docs/01–17` belum diperbarui, S5)* |
| Mahasiswa login → UID tepat, tanpa duplikat, role admin tidak turun dari claim global | **Selesai (Lokal)** *(vs mock)* |
| Anonymous tidak pernah tertaut otomatis ke akun SSO | **Selesai (Lokal)** *(guardrail teruji)* |
| Anonymous buat/kelola laporan & global logout tidak ubah kepemilikan data anonim | **Belum** *(S6)* |
| **Kembali ke My-SUKA** tidak panggil `signOut`; PWA cache tidak hidupkan tampilan privat setelah revoke | **Perlu Live** *(S1, S7)* |
