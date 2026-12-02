# My-SUKA SSO v1.1.0 Handover, Migration & Rollback Guide (SISKA)

Dokumen serah terima operasional, migrasi aditif, konfigurasi environment, threat-model keamanan, dan rollback untuk integrasi **My-SUKA SSO v1.1.0** pada sistem **SISKA** (`basePath: '/siska'`).

> [!IMPORTANT]
> Dokumen ini **tidak boleh berisi credential atau secret nyata** (`MYSUKA_CLIENT_SECRET`, API key, token, atau private key). Pastikan file kontrak eksternal [My-SUKA-SSO-Contract-v1.1.md](file:///d:/Semester%207/Capstone/SISKA/My-SUKA-SSO-Contract-v1.1.md) dan [SISKA-My-SUKA-SSO-Integration.md](file:///d:/Semester%207/Capstone/SISKA/SISKA-My-SUKA-SSO-Integration.md) serta `.env*` lokal tetap berada dalam cakupan `.gitignore` dan tidak pernah di-commit ke Git.

---

## 1. Ringkasan Audit Implementasi Existing (Baseline Sebelum & Sesudah SSO)

Sebelum integrasi SSO, SISKA menggunakan arsitektur Next.js App Router (`next ^15.5.29`, `react ^19.0.0`, `firebase ^11.8.1`, `firebase-admin ^13.0.0`) dengan autentikasi Firebase Auth lokal dan Firestore database. Implementasi SSO dilakukan secara aditif tanpa memutus jalur layanan existing:

1. **Single Origin & Base Path (`/siska`)**:
   - SISKA dijalankan pada single origin `https://mysuka.web.id` dengan `basePath` dan `assetPrefix` default `/siska` (dapat di-override via `NEXT_PUBLIC_BASE_PATH` atau `BASE_PATH` di [next.config.ts](file:///d:/Semester%207/Capstone/SISKA/next.config.ts)).
   - Middleware ([middleware.ts](file:///d:/Semester%207/Capstone/SISKA/src/middleware.ts)) dan helper routing ([middleware-routing.ts](file:///d:/Semester%207/Capstone/SISKA/src/lib/middleware-routing.ts)) memproteksi rute privat (`/dashboard`, `/user`, `/admin`) menggunakan cookie sesi `siska_session` dan mengarahkan akses portal/SSO ke alur yang sesuai.
2. **Dual Auth Architecture & Pemisahan Peran**:
   - **Pengguna Utama (Reporter / Civitas Akademika)**: Autentikasi utama melalui **My-SUKA SSO** (Authorization Code + PKCE `S256`, verifikasi JWT RS256 JWKS, cookie `HttpOnly` server-side `siska_session` yang tersimpan sebagai `sessionHash` pada koleksi `siskaSessions`). Registrasi dan login reporter lokal (`ALLOW_LOCAL_REPORTER_REGISTRATION`, `ALLOW_LOCAL_REPORTER_LOGIN`) nonaktif secara default pada `NODE_ENV=production`.
   - **Petugas / Admin SISKA**: Tetap mendukung sesi lokal aman melalui [local/session/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/auth/local/session/route.ts) dan [local/logout/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/auth/local/logout/route.ts) sehingga peran operasional admin/petugas tetap berjalan terpisah dari jalur SSO reporter.
   - **Option A Firebase Client Bridge**: API REST memakai cookie `siska_session`, sedangkan listener real-time Firestore (`onSnapshot`, misal chat) memperoleh Firebase Custom Token terikat `siskaSid` dari endpoint `POST /api/v1/auth/firebase-bridge` ([firebase-bridge/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/auth/firebase-bridge/route.ts)) setelah pengecekan sesi pusat (`ensureCentralSessionActive`) dan validasi claim admin.
3. **Pemisahan Kanal Identitas (Institusi vs Anonim)**:
   - Sesi institusional SSO terisolasi dari kanal pelaporan anonim via [anonymous-isolation.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/sso/anonymous-isolation.ts) serta pembersihan state sisi klien per UID (`siska-ai-chat:${uid}`) via [sso-storage-cleanup.ts](file:///d:/Semester%207/Capstone/SISKA/src/lib/sso-storage-cleanup.ts).
4. **Role & Otorisasi Server-Side**:
   - Role dikelola secara otoritatif pada sisi server SISKA (`users/{uid}`) dan tidak di-overwrite dari IdP; pengguna SSO baru dibuat melalui JIT provisioning (`sub` -> `uid`) dengan role default `reporter` serta profil institusional dari IdP (`authSource === 'mysuka'`) bersifat read-only (`403` saat mencoba ubah via `profile.update` di [profile/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/profile/route.ts)).

---

## 2. Daftar Lengkap File Diubah / Ditambah (Fase 1–8)

### A. Konfigurasi Root, Security Rules & Indexes
- [next.config.ts](file:///d:/Semester%207/Capstone/SISKA/next.config.ts) — `resolveBasePath()` (`NEXT_PUBLIC_BASE_PATH ?? BASE_PATH ?? '/siska'`), `resolveTrustedMysukaOrigins()`, CSP (`img-src`, `form-action`, `object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'none'`), `NO_STORE_HEADERS` (`Cache-Control: no-store, max-age=0`, `Pragma: no-cache`) + `Referrer-Policy: no-referrer` (`/sso-callback`), dan `Vary: Origin, Cookie` (`/api/:path*`).
- [.env.example](file:///d:/Semester%207/Capstone/SISKA/.env.example) — Template seluruh variabel SSO, timeout/throttle, feature flags lokal, dan `SISKA_CORS_ALLOWED_ORIGINS`.
- [.gitignore](file:///d:/Semester%207/Capstone/SISKA/.gitignore) — Memastikan `.env*` (kecuali `!.env.example`), `*-debug.log*`, serta [My-SUKA-SSO-Contract-v1.1.md](file:///d:/Semester%207/Capstone/SISKA/My-SUKA-SSO-Contract-v1.1.md) dan [SISKA-My-SUKA-SSO-Integration.md](file:///d:/Semester%207/Capstone/SISKA/SISKA-My-SUKA-SSO-Integration.md) tidak ikut ter-commit ke Git.
- [package.json](file:///d:/Semester%207/Capstone/SISKA/package.json) — Skrip `test:sso`, `test:sso:integration`, serta penyertaan suite unit/integration baru dalam `test`.
- [firestore.rules](file:///d:/Semester%207/Capstone/SISKA/firestore.rules) — Penambahan `isAccountActive()` dan `allow read, write: if false` pada 5 koleksi server-only SSO (`mysukaIdentityMappings`, `ssoTransactions`, `ssoJtiReplay`, `siskaSessions`, `ssoReconciliationQueue`).
- [firestore.indexes.json](file:///d:/Semester%207/Capstone/SISKA/firestore.indexes.json) — Composite index untuk `siskaSessions` (`mysukaUserId`+`revokedAt`, `uid`+`revokedAt`) dan `ssoReconciliationQueue` (`status`+`createdAt`).
- Penghapusan file log terlacak dari indeks Git: `firestore-debug.log`.

### B. Tipe Domain, Client Helper & Middleware Routing
- [domain.ts](file:///d:/Semester%207/Capstone/SISKA/src/types/domain.ts) — Field aditif `UserDocument` serta interface `MysukaIdentityMappingDocument`, `SsoTransactionDocument`, `SsoJtiReplayDocument`, `SiskaSessionDocument`, `SsoReconciliationDocument`, dan pembaruan `ReportDocument`.
- [api.ts](file:///d:/Semester%207/Capstone/SISKA/src/types/api.ts) — Kontrak tipe request/response API SSO dan autentikasi.
- [firestore.ts](file:///d:/Semester%207/Capstone/SISKA/src/lib/firebase/firestore.ts) — Helper/referensi koleksi Firestore.
- [middleware-routing.ts](file:///d:/Semester%207/Capstone/SISKA/src/lib/middleware-routing.ts) *(baru)* — Helper logika routing middleware, proteksi rute privat, dan validasi `returnTo`.
- [middleware.ts](file:///d:/Semester%207/Capstone/SISKA/src/middleware.ts) *(baru)* — Middleware Next.js untuk proteksi halaman privat dan redirect alur SSO.
- [sso-storage-cleanup.ts](file:///d:/Semester%207/Capstone/SISKA/src/lib/sso-storage-cleanup.ts) *(baru)* — Pembersihan state klien (`siska-ai-chat:${uid}`) saat logout / pergantian sesi.
- [api-client.ts](file:///d:/Semester%207/Capstone/SISKA/src/lib/api-client.ts) — Klien HTTP dengan `basePath`, pengiriman cookie credentials, dan header CSRF.
- [use-current-user.ts](file:///d:/Semester%207/Capstone/SISKA/src/lib/use-current-user.ts) — Sinkronisasi state pengguna sesi cookie & Firebase bridge.
- [use-unread-summary.ts](file:///d:/Semester%207/Capstone/SISKA/src/lib/use-unread-summary.ts) — Pemisahan polling latar agar tidak mengganggu pelacakan idle sesi.

### C. Core Server SSO, Authz & Services
- [config.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/sso/config.ts) *(baru)* — Loader dan validator konfigurasi environment SSO.
- [transaction.service.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/sso/transaction.service.ts) *(baru)* — Pengelolaan transaksi `ssoTransactions` (PKCE S256, `state`, `browserBindingHash`, single-use).
- [jti-replay.service.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/sso/jti-replay.service.ts) *(baru)* — Replay guard `jti` pada `ssoJtiReplay`.
- [jwt-verifier.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/sso/jwt-verifier.ts) *(baru)* — Verifikasi JWT RS256, cache JWKS (`SSO_JWKS_CACHE_TTL_SEC`), dan rotasi `kid`.
- [idp-client.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/sso/idp-client.ts) *(baru)* — Klien server-to-server ke endpoint IdP dengan timeout `SSO_IDP_TIMEOUT_MS` dan sanitasi log.
- [session.service.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/sso/session.service.ts) *(baru)* — Pengelolaan `siskaSessions` (create, lookup, idle timeout, absolute lifetime, rotasi, revoke).
- [csrf.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/sso/csrf.ts) *(baru)* — Validasi CSRF dan CORS allowlist ketat (`resolveAllowedOrigins`, `buildCorsHeaders`, `applyCorsHeaders`, tanpa wildcard `*`).
- [central-session.service.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/sso/central-session.service.ts) *(baru)* — Cek status sesi pusat (`ensureCentralSessionActive`) dan throttling push aktivitas (`SSO_ACTIVITY_SYNC_THROTTLE_SEC`, `SSO_CENTRAL_CHECK_INTERVAL_SEC`).
- [anonymous-isolation.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/sso/anonymous-isolation.ts) *(baru)* — Isolasi sesi institusional vs jalur anonim.
- [index.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/sso/index.ts) *(baru)* — Barrel export modul `src/server/sso`.
- [sso-identity.service.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/services/sso-identity.service.ts) *(baru)* — Pemetaan `mysukaIdentityMappings`, JIT provisioning reporter, pencatatan `ssoReconciliationQueue`, dan linking manual admin.
- [profile.service.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/services/profile.service.ts) — Proteksi read-only `403` untuk profil `authSource === 'mysuka'`.
- [audit.service.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/services/audit.service.ts) & [index.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/services/index.ts) — Pencatatan 6 canonical fields audit tanpa kebocoran token/PII sensitif.
- [verify-token.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/authz/verify-token.ts), [route-handler.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/authz/route-handler.ts), [index.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/authz/index.ts) — Verifikasi sesi `siska_session` / Bearer, validasi `isAccountActive()`, wrapper route, dan penyematan header CORS (`withAuthenticatedRoute`, `withVerifiedTokenRoute`, `buildRouteErrorResponse`).
- [api-error.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/errors/api-error.ts), [limiter.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/rate-limit/limiter.ts), [backend-api.manifest.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/contracts/backend-api.manifest.ts), [index.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/index.ts) — Redaksi log (`redactSensitiveLogText`), rate limiter endpoint auth/SSO, dan kontrak API manifest.

### D. App Router Pages, API Routes & UI Components
- **10 Endpoint Auth/SSO/Admin Baru**:
  - [launch/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/auth/sso/launch/route.ts)
  - [sso-callback/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/sso-callback/route.ts)
  - [session/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/auth/session/route.ts)
  - [backchannel-logout/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/auth/sso/backchannel-logout/route.ts)
  - [activity/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/auth/activity/route.ts)
  - [local/session/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/auth/local/session/route.ts)
  - [local/logout/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/auth/local/logout/route.ts)
  - [firebase-bridge/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/auth/firebase-bridge/route.ts)
  - [reconciliation/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/admin/sso/reconciliation/route.ts)
  - [reconciliation/[id]/link/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/admin/sso/reconciliation/[id]/link/route.ts)
- **Endpoint API Existing yang Diperbarui**:
  - [profile/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/profile/route.ts)
  - [reports/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/reports/route.ts), [reports/summary/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/reports/summary/route.ts), [reports/[id]/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/reports/[id]/route.ts), [reports/[id]/evidence/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/reports/[id]/evidence/route.ts), [reports/[id]/evidence/[evidenceId]/download/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/reports/[id]/evidence/[evidenceId]/download/route.ts)
  - [conversations/[id]/messages/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/conversations/[id]/messages/route.ts), [conversations/[id]/messages/[messageId]/attachment/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/conversations/[id]/messages/[messageId]/attachment/route.ts)
  - [ai/chat/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/ai/chat/route.ts), [notifications/unread-count/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/notifications/unread-count/route.ts)
- **Halaman App Router & Komponen UI**:
  - [dashboard/page.tsx](file:///d:/Semester%207/Capstone/SISKA/src/app/dashboard/page.tsx) *(baru)*, [page.tsx](file:///d:/Semester%207/Capstone/SISKA/src/app/page.tsx), [login/page.tsx](file:///d:/Semester%207/Capstone/SISKA/src/app/login/page.tsx), [register/page.tsx](file:///d:/Semester%207/Capstone/SISKA/src/app/register/page.tsx), [layanan/page.tsx](file:///d:/Semester%207/Capstone/SISKA/src/app/layanan/page.tsx), [about/page.tsx](file:///d:/Semester%207/Capstone/SISKA/src/app/about/page.tsx), [education/page.tsx](file:///d:/Semester%207/Capstone/SISKA/src/app/education/page.tsx), [education/detail/[id]/page.tsx](file:///d:/Semester%207/Capstone/SISKA/src/app/education/detail/[id]/page.tsx), [globals.css](file:///d:/Semester%207/Capstone/SISKA/src/app/globals.css)
  - [idle-warning-banner.tsx](file:///d:/Semester%207/Capstone/SISKA/src/components/idle-warning-banner.tsx) *(baru)*, [shell.tsx](file:///d:/Semester%207/Capstone/SISKA/src/components/shell.tsx), [live-pages.tsx](file:///d:/Semester%207/Capstone/SISKA/src/components/live-pages.tsx), [auth-pages.tsx](file:///d:/Semester%207/Capstone/SISKA/src/components/auth-pages.tsx), [auth-page.tsx](file:///d:/Semester%207/Capstone/SISKA/src/components/auth-page.tsx), [public-chrome.tsx](file:///d:/Semester%207/Capstone/SISKA/src/components/public-chrome.tsx), [public-pages.tsx](file:///d:/Semester%207/Capstone/SISKA/src/components/public-pages.tsx), [notification-center.tsx](file:///d:/Semester%207/Capstone/SISKA/src/components/notification-center.tsx), [ai-chat.tsx](file:///d:/Semester%207/Capstone/SISKA/src/components/ai-chat.tsx)

### E. Test Suite & Harness
- [firebase-admin-mock.mjs](file:///d:/Semester%207/Capstone/SISKA/src/tests/firebase-admin-mock.mjs), [ts-alias-loader.mjs](file:///d:/Semester%207/Capstone/SISKA/src/tests/ts-alias-loader.mjs), [firestore.rules.test.mjs](file:///d:/Semester%207/Capstone/SISKA/src/tests/rules/firestore.rules.test.mjs)
- [sso-phase1-phase2.test.mjs](file:///d:/Semester%207/Capstone/SISKA/src/tests/unit/sso-phase1-phase2.test.mjs)
- [sso-phase3-phase4.test.mjs](file:///d:/Semester%207/Capstone/SISKA/src/tests/unit/sso-phase3-phase4.test.mjs)
- [sso-phase5-phase6.test.mjs](file:///d:/Semester%207/Capstone/SISKA/src/tests/unit/sso-phase5-phase6.test.mjs)
- [sso-phase7.test.mjs](file:///d:/Semester%207/Capstone/SISKA/src/tests/unit/sso-phase7.test.mjs)
- [sso-phase8-hardening.test.mjs](file:///d:/Semester%207/Capstone/SISKA/src/tests/unit/sso-phase8-hardening.test.mjs) *(baru)*
- [sso-flow.test.mjs](file:///d:/Semester%207/Capstone/SISKA/src/tests/integration/sso-flow.test.mjs) *(baru)*

---

## 3. Rencana Migrasi Aditif & Rencana Rollback Aman

### A. Migrasi Skema Firestore (Aditif / Zero Destructive Changes)
Seluruh pembaruan Firestore bersifat aditif sehingga laporan, percakapan, bukti, dan pengguna existing tetap valid tanpa migrasi paksa:

1. **Field Opsional Baru pada `users/{uid}`**:
   - `mysukaUserId`, `authSource` (`'mysuka' | 'local'`), `status` (`'active' | 'disabled'`), `nimNip`, `faculty`, `department`, `profileSyncedAt`, `isAnonymous`, `identityChannel` (`'institution' | 'anonymous'`).
   - Koleksi `users/{uid}` **tidak pernah** menyimpan `password` atau `passwordHash`.
2. **Koleksi Server-Only Baru** (diblokir untuk klien di [firestore.rules](file:///d:/Semester%207/Capstone/SISKA/firestore.rules) dengan `allow read, write: if false`):
   - `mysukaIdentityMappings/{sub}`: `mysukaUserId`, `firebaseUid`, `createdAt`, `updatedAt`, `linkedBy`
   - `ssoTransactions/{state}`: `state`, `codeVerifier`, `codeChallenge`, `codeChallengeMethod` (`'S256'`), `browserBindingHash`, `redirectUri`, `returnTo`, `createdAt`, `expiresAt`, `consumedAt`
   - `ssoJtiReplay/{purpose}_{jtiHash}`: `jtiHash`, `purpose`, `sub`, `consumedAt`, `expiresAt`
   - `siskaSessions/{sessionHash}`: `sessionHash`, `uid`, `role`, `authSource`, `mysukaUserId`, `mysukaSid`, `createdAt`, `expiresAt`, `lastActivityAt`, `lastCentralCheckAt`, `centralActivitySyncedAt`, `revokedAt`, `revokeReason`, `rotatedFrom`, `firebaseBridgeBoundAt`, `identityChannel`
   - `ssoReconciliationQueue/{reconciliationId}`: `mysukaUserId`, `email`, `displayName`, `nimNip`, `candidateUids`, `reason`, `status`, `resolvedBy`, `resolvedUid`, `resolvedAt`, `createdAt`, `updatedAt`
3. **Composite Indexes Baru ([firestore.indexes.json](file:///d:/Semester%207/Capstone/SISKA/firestore.indexes.json))**:
   - `siskaSessions`: `(mysukaUserId, revokedAt)` dan `(uid, revokedAt)`.
   - `ssoReconciliationQueue`: `(status, createdAt)`.
4. **Prosedur Rekonsiliasi Akun Lama (`ssoReconciliationQueue`)**:
   - Saat login SSO menemukan kecocokan email/kandidat akun lama yang belum tertaut ke `mysukaIdentityMappings/{sub}`, SISKA **tidak** menggabungkan akun secara otomatis dan mencatatnya ke `ssoReconciliationQueue`.
   - Admin memeriksa antrean melalui [reconciliation/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/admin/sso/reconciliation/route.ts) dan menautkan akun via [reconciliation/[id]/link/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/admin/sso/reconciliation/[id]/link/route.ts), sehingga riwayat laporan lama pada `uid` tersebut tetap utuh.

### B. Rencana Rollback Aman (Zero Data Loss)
1. **Rollback Operasional (Feature Flag Environment)**:
   - Kosongkan `MYSUKA_SESSION_STATUS_URL=""` dan `MYSUKA_SESSION_ACTIVITY_URL=""` jika endpoint sinkronisasi pusat IdP bermasalah agar pengecekan sesi tetap berjalan aman secara lokal via `siskaSessions`.
   - Jika fallback darurat diperlukan dan disetujui kebijakan keamanan, ubah `ALLOW_LOCAL_REPORTER_LOGIN=true` pada environment deployment dan restart instance Next.js.
   - Pencabutan massal sesi SSO dilakukan dengan menandai `revokedAt` & `revokeReason` pada `siskaSessions` atau mekanisme back-channel logout tanpa menghapus dokumen `users`, `reports`, maupun `mysukaIdentityMappings`.
2. **Rollback Kode Aplikasi**:
   - Kembalikan container/build ke rilis sebelum integrasi SSO. Karena penambahan field `users/{uid}` bersifat opsional dan 5 koleksi SSO terisolasi dengan aturan `allow read, write: if false`, rollback kode tidak merusak data laporan existing.

---

## 4. Environment Variables Baru & Panduan Rotasi Key / Secret

### A. Daftar Environment Variables ([.env.example](file:///d:/Semester%207/Capstone/SISKA/.env.example) & [config.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/sso/config.ts))

| Variabel | Default / Batas | Keterangan |
| --- | --- | --- |
| `MYSUKA_ISSUER` | `https://mysuka.web.id` | Issuer resmi My-SUKA IdP (HTTPS di produksi) |
| `MYSUKA_CLIENT_ID` | `siska` | Client ID SISKA di registry My-SUKA |
| `MYSUKA_CLIENT_SECRET` | *(wajib server-only)* | Secret pertukaran authorization code (**dilarang** masuk `NEXT_PUBLIC_*` atau Git) |
| `MYSUKA_CALLBACK_URL` | `https://mysuka.web.id/siska/sso-callback` | Callback URL terdaftar pada IdP |
| `MYSUKA_JWKS_URL` | `https://mysuka.web.id/.well-known/jwks.json` | Endpoint JWKS RS256 publik IdP |
| `MYSUKA_DASHBOARD_URL` | `/siska/dashboard` | Target redirect pasca-login di SISKA |
| `MYSUKA_PORTAL_DASHBOARD_URL` | `https://mysuka.web.id/dashboard` | URL portal induk My-SUKA |
| `MYSUKA_LAUNCH_URL` | `https://mysuka.web.id/api/sso/launch` | Endpoint launch SSO portal IdP |
| `MYSUKA_EXCHANGE_URL` | `https://mysuka.web.id/api/sso/exchange` | Endpoint exchange kode server-to-server |
| `MYSUKA_SESSION_STATUS_URL` | `""` *(kosong = nonaktif)* | Endpoint cek status sesi pusat IdP *(menunggu endpoint live My-SUKA)* |
| `MYSUKA_SESSION_ACTIVITY_URL` | `""` *(kosong = nonaktif)* | Endpoint push aktivitas pusat IdP *(menunggu endpoint live My-SUKA)* |
| `SSO_IDLE_TIMEOUT_SEC` | `1800` (min `60`) | Batas idle sesi SISKA |
| `SSO_IDLE_WARNING_SEC` | `120` (`10..idleTimeout-1`) | Jendela peringatan idle sebelum sesi berakhir |
| `SSO_ABSOLUTE_LIFETIME_SEC` | `28800` (min `300`) | Batas maksimum umur sesi |
| `SSO_CENTRAL_CHECK_INTERVAL_SEC` | `180` (`60..300`) | Interval pengecekan status sesi pusat |
| `SSO_ACTIVITY_SYNC_THROTTLE_SEC` | `45` (`15..120`) | Throttle push aktivitas ke IdP |
| `SSO_JWKS_CACHE_TTL_SEC` | `300` (`30..3600`) | TTL cache JWKS di server SISKA |
| `SSO_IDP_TIMEOUT_MS` | `10000` (`2000..30000`) | Timeout panggilan HTTP server-to-server ke IdP |
| `ALLOW_LOCAL_REPORTER_REGISTRATION` | `false` di `production` (`true` non-prod) | Menonaktifkan registrasi reporter lokal di produksi |
| `ALLOW_LOCAL_REPORTER_LOGIN` | `false` di `production` (`true` non-prod) | Menonaktifkan login password reporter lokal di produksi |
| `SISKA_CORS_ALLOWED_ORIGINS` | `""` | Allowlist origin HTTPS dipisah koma (menolak `*`, `null`, path/credential) |
| `NEXT_PUBLIC_BASE_PATH` / `BASE_PATH` | `/siska` | Override `basePath` dan `assetPrefix` di [next.config.ts](file:///d:/Semester%207/Capstone/SISKA/next.config.ts) |

### B. Panduan Rotasi `MYSUKA_CLIENT_SECRET` & JWKS `kid`
1. **Rotasi Key JWKS RS256 (`kid`)**:
   - IdP memublikasikan key baru (`kid` baru) pada `/.well-known/jwks.json` sambil tetap mempertahankan key sebelumnya selama masa transisi.
   - `jwt-verifier.ts` memilih key berdasarkan `kid` dan mendukung key rotation tanpa perlu restart server SISKA (terverifikasi dalam simulasi rotasi `mysuka-key-2026-v1` -> `mysuka-key-2026-v2` pada `sso-flow.test.mjs`).
2. **Rotasi `MYSUKA_CLIENT_SECRET`**:
   - Perbarui nilai secret pada Secret Manager / runtime environment server SISKA lalu lakukan rolling restart instance, dan cabut secret lama pada registry My-SUKA setelah deployment selesai.

---

## 5. Spesifikasi Endpoint SSO & Autentikasi

Seluruh endpoint terdokumentasi di [backend-api.manifest.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/contracts/backend-api.manifest.ts):

| Route Handler | Peran & Proteksi |
| --- | --- |
| [launch/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/auth/sso/launch/route.ts) (`/api/v1/auth/sso/launch`) | Inisiasi transaksi `ssoTransactions` (PKCE `S256`, `state`, `browserBindingHash`) dan pengalihan ke `MYSUKA_LAUNCH_URL` |
| [sso-callback/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/sso-callback/route.ts) (`/sso-callback`) | Validasi transaksi, exchange ke `/api/sso/exchange`, verifikasi JWT RS256 + `ssoJtiReplay`, resolusi/JIT mapping `sub`, penerbitan cookie `HttpOnly` `siska_session`, serta header `Cache-Control: no-store, max-age=0`, `Pragma: no-cache`, dan `Referrer-Policy: no-referrer` |
| [session/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/auth/session/route.ts) (`GET /api/v1/auth/session`) | Mengembalikan status sesi aktif serta menerapkan `applyCorsHeaders` (`Vary: Origin`) tanpa membocorkan credential/secret |
| [backchannel-logout/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/auth/sso/backchannel-logout/route.ts) (`/api/v1/auth/sso/backchannel-logout`) | Memvalidasi token back-channel logout RS256, idempotensi/anti-replay `jti` di `ssoJtiReplay`, dan mencabut sesi di `siskaSessions` |
| [activity/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/auth/activity/route.ts) (`/api/v1/auth/activity`) | Memperbarui `lastActivityAt` serta sinkronisasi activity ter-throttle ke IdP pusat tanpa terpicu oleh polling latar |
| [local/session/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/auth/local/session/route.ts) (`/api/v1/auth/local/session`) | Penerbitan sesi cookie `HttpOnly` lokal (khusus Admin di produksi, atau reporter bila `ALLOW_LOCAL_REPORTER_LOGIN=true` pada lingkungan non-prod/test) |
| [local/logout/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/auth/local/logout/route.ts) (`/api/v1/auth/local/logout`) | Pencabutan sesi lokal pada `siskaSessions` dan pembersihan cookie sesi |
| [firebase-bridge/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/auth/firebase-bridge/route.ts) (`POST /api/v1/auth/firebase-bridge`) | Penerbitan Firebase Custom Token terikat `siskaSid` untuk listener Firestore setelah memeriksa `ensureCentralSessionActive` dan validasi claim admin |
| [reconciliation/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/admin/sso/reconciliation/route.ts) (`/api/v1/admin/sso/reconciliation`) | Daftar antrean konflik identitas `ssoReconciliationQueue` khusus Admin |
| [reconciliation/[id]/link/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/admin/sso/reconciliation/[id]/link/route.ts) (`/api/v1/admin/sso/reconciliation/[id]/link`) | Penautan manual `mysukaUserId` ke `uid` target oleh Admin dengan menjaga riwayat laporan lama |
| [profile/route.ts](file:///d:/Semester%207/Capstone/SISKA/src/app/api/v1/profile/route.ts) (`profile.update`) | Menolak (`403`) pengubahan profil identitas institusional saat `authSource === 'mysuka'` |
| `conversations.markRead` (`POST /api/v1/conversations/{id}/read`) | Terdokumentasi lengkap dalam [backend-api.manifest.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/contracts/backend-api.manifest.ts) bersama seluruh 10 endpoint SSO baru |

---

## 6. Threat-Model Isolasi Origin, Hardening & Rencana Rollout Bertahap

### A. Threat-Model Origin Bersama (`/siska`) vs Subdomain Khusus
- Karena SISKA saat ini berjalan pada single origin `https://mysuka.web.id/siska`, pembatasan path `/siska` (termasuk cookie path) **bukan** batas isolasi JavaScript/XSS antar-microapp di origin yang sama.
- **Mitigasi Aktif di SISKA**:
  1. Cookie `siska_session` memakai flag `HttpOnly` (`SameSite=Lax`) dan token rahasia hanya disimpan sebagai `sessionHash` pada koleksi `siskaSessions` (tidak disimpan dalam `localStorage`).
  2. State browser yang terikat akun dipisahkan berdasarkan UID (`siska-ai-chat:${uid}`) dan dibersihkan via [sso-storage-cleanup.ts](file:///d:/Semester%207/Capstone/SISKA/src/lib/sso-storage-cleanup.ts), disertai pemisahan kanal anonim via [anonymous-isolation.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/sso/anonymous-isolation.ts).
  3. **Rekomendasi Arsitektur Lanjutan**: Migrasi ke dedicated origin (misalnya `https://siska.mysuka.web.id`), yang sudah didukung melalui `NEXT_PUBLIC_BASE_PATH` / `BASE_PATH` di [next.config.ts](file:///d:/Semester%207/Capstone/SISKA/next.config.ts) dan `MYSUKA_CALLBACK_URL`.

### B. Ringkasan Hardening Keamanan (`next.config.ts`, `csrf.ts`, `route-handler.ts`)
1. **Content Security Policy ([next.config.ts](file:///d:/Semester%207/Capstone/SISKA/next.config.ts))**: `object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'none'`, dan pembatasan `img-src` serta `form-action` melalui `resolveTrustedMysukaOrigins()` (default `https://mysuka.web.id` + `MYSUKA_ISSUER` tervalidasi).
2. **CORS Allowlist Tanpa Wildcard & Proteksi CSRF ([csrf.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/sso/csrf.ts), [route-handler.ts](file:///d:/Semester%207/Capstone/SISKA/src/server/authz/route-handler.ts))**: `resolveAllowedOrigins()` hanya mengizinkan origin `MYSUKA_CALLBACK_URL` dan daftar tervalidasi dari `SISKA_CORS_ALLOWED_ORIGINS` (menolak `*`, `null`, path/credential, dan non-HTTPS di produksi); `Access-Control-Allow-Origin` + `Access-Control-Allow-Credentials: true` + `Vary: Origin` hanya dikirim pada kecocokan exact origin. Request mutasi tetap diverifikasi via `X-Requested-With`, Origin, dan `Sec-Fetch-Site`.
3. **Anti-Cache / Anti-PWA Stale Cache ([next.config.ts](file:///d:/Semester%207/Capstone/SISKA/next.config.ts))**: `NO_STORE_HEADERS` (`Cache-Control: no-store, max-age=0`, `Pragma: no-cache`) diterapkan pada `/sso-callback` (ditambah `Referrer-Policy: no-referrer`), `/dashboard`, `/dashboard/:path*`, `/user`, `/user/:path*`, `/admin`, `/admin/:path*`, dan `/api/:path*` (ditambah `Vary: Origin, Cookie`).

### C. Rencana Rollout Bertahap (Sesuai Contract §17)
1. Deploy `firestore.rules` dan `firestore.indexes.json` ke project Firebase target.
2. Sinkronisasi spesifikasi endpoint IdP resmi (`MYSUKA_SESSION_STATUS_URL`, `MYSUKA_SESSION_ACTIVITY_URL`) dan registrasi client (`MYSUKA_CLIENT_ID`, `MYSUKA_CALLBACK_URL`, `MYSUKA_CLIENT_SECRET`) bersama tim My-SUKA.
3. Deploy SISKA ke lingkungan staging dan jalankan checklist kompatibilitas live (Contract Appendix B) terhadap server My-SUKA staging.
4. Uji rekonsiliasi akun lama melalui `ssoReconciliationQueue` bersama admin operasional.
5. Lakukan rollout bertahap produksi sesuai Contract §17 (mulai akses uji terkendali sambil memantau log `audit` yang sudah teredaksi dan metrik error auth).
6. Setelah stabil, kunci enforcement produksi penuh dengan memastikan `ALLOW_LOCAL_REPORTER_REGISTRATION=false` dan `ALLOW_LOCAL_REPORTER_LOGIN=false` (sementara login lokal admin tetap dipertahankan).

---

## 7. Instruksi Deployment & Verifikasi

### A. Development / Firebase Emulator
1. Salin [.env.example](file:///d:/Semester%207/Capstone/SISKA/.env.example) menjadi `.env.local`. Untuk pengujian emulator tanpa live IdP, `MYSUKA_SESSION_STATUS_URL` dan `MYSUKA_SESSION_ACTIVITY_URL` dapat dibiarkan kosong.
2. Jalankan pemeriksaan kualitas & pengujian terotomasi:
   - `npm run lint` (`tsc --noEmit`)
   - `npm run test:sso` (termasuk `test:sso:integration` menggunakan Mock HTTP IdP lokal)
   - `npm test`
   - `npm run test:backend`
   - `npm run test:ai-service`
   - `npm run test:rules` (membutuhkan Firebase Emulator)
   - `npm run test:idor` (catatan: saat menjalankan harness demo `scripts/idor-check.mjs` terhadap `next start` dengan `NODE_ENV=production`, set `ALLOW_LOCAL_REPORTER_LOGIN=true` khusus selama sesi emulator agar akun demo synthetic Bearer dapat login).

### B. Staging & Produksi
1. Deploy security rules dan composite indexes Firestore terlebih dahulu:
   ```bash
   firebase deploy --only firestore:rules,firestore:indexes
   ```
2. Konfigurasikan seluruh environment variable produksi pada Secret Manager / runtime host (termasuk `MYSUKA_CLIENT_SECRET`, `ALLOW_LOCAL_REPORTER_REGISTRATION=false`, `ALLOW_LOCAL_REPORTER_LOGIN=false`).
3. Jalankan build produksi (`npm run build`) dan pastikan endpoint `/siska/sso-callback` serta `/siska/api/v1/auth/session` mengembalikan header `Cache-Control: no-store, max-age=0` sesuai konfigurasi.

---

## 8. Ringkasan Hasil Uji Aktual & Daftar Gap Terbuka

### A. Hasil Verifikasi Otomatis Terakhir (Emulator + Mock HTTP IdP)
Seluruh pemeriksaan berikut dijalankan setelah edit kode terakhir dan seluruhnya lulus tanpa skip:
- `npm run lint` (`tsc --noEmit`): **PASS** (exit 0).
- `npm run test:sso`: **PASS — 25/25** (`sso-phase1-phase2` 6/6, `sso-phase3-phase4` 5/5, `sso-phase5-phase6` 4/4, `sso-phase7` 6/6, `sso-phase8-hardening` 3/3, `sso-flow.test.mjs` 1/1 dengan live `node:http` Mock My-SUKA IdP & rotasi 2 key RSA-2048).
- `npm test`: **PASS — 78/78** pada seluruh 15 file test unit/integration.
- `npm run test:backend`: **PASS — 10/10** (`backend-test-plan.test.mjs`).
- `npm run test:ai-service`: **PASS — 42/42**.
- `npm run test:rules`: **PASS — 47/47** (`firestore.rules.test.mjs` 29/29 termasuk `SSO-RULES-01` & `SSO-RULES-02`; `storage.rules.test.mjs` 18/18).
- `npm run test:idor` (emulator Auth/Firestore/Storage + `next start` pada `http://127.0.0.1:3105/siska`, `ALLOW_LOCAL_REPORTER_LOGIN=true` khusus demo Bearer test harness): **PASS — 32/32**.
- `npm run build` (`next build`): **PASS** (`45/45` halaman statis, Middleware `34.6 kB`).

### B. Daftar Gap Terbuka (Ketergantungan Eksternal Tim My-SUKA & Infrastruktur Live)
Implementasi kode aplikasi di sisi SISKA untuk Fase 1–8 telah selesai dan terverifikasi pada emulator serta Mock HTTP IdP. Namun **integrasi live end-to-end dengan server My-SUKA produksi belum dapat diklaim beroperasi** sebelum 3 gap eksternal berikut diselesaikan:

1. **Dokumentasi & Endpoint Live `MYSUKA_SESSION_STATUS_URL` dan `MYSUKA_SESSION_ACTIVITY_URL`**:
   - URL dan spesifikasi endpoint live untuk `session-status` dan `session-activity` belum diserahkan oleh tim My-SUKA (saat ini terverifikasi terhadap adapter konfigurabel & Mock HTTP IdP).
2. **Registrasi Client Live & Verifikasi Schema Launch/Back-Channel Portal My-SUKA (Appendix B)**:
   - Penyediaan `MYSUKA_CLIENT_SECRET` live, pendaftaran client `siska` + `MYSUKA_CALLBACK_URL`, serta verifikasi live parameter `GET /api/sso/launch` (`app`, `state`, `code_challenge`, `code_challenge_method`) dan payload `POST /api/sso/logout` (ketersediaan field `sid`) pada server My-SUKA nyata belum dieksekusi.
3. **Verifikasi Browser/Proxy Produksi & Perilaku Service Worker/PWA Lintas Origin**:
   - Belum ada pengujian pada reverse proxy produksi `https://mysuka.web.id/siska` maupun perilaku Service Worker/PWA induk (bila aktif di origin `https://mysuka.web.id`) terhadap header anti-cache `/siska/sso-callback`.
