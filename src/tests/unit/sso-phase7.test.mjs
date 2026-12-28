/**
 * SISKA — Automated Verification Suite for My-SUKA SSO Phase 7
 * Covers T7.1 (Canonical /siska/dashboard & Next.js Middleware basePath protection),
 * T7.2 (Cookie-first api-client, 401 private cleanup & redirect, & Opsi A Firebase bridge hook),
 * and T7.3 (AppShell Kembali ke My-SUKA vs Logout, IdleWarningBanner, LiveProfilePage SSO lock, & Auth/Public UI).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';

import {
  resetMockFirebaseAdmin,
  seedMockDocs,
  getMockDoc,
  getMockRevokedUids,
} from '../firebase-admin-mock.mjs';

import { ApiError } from '@/server/errors/api-error';
import { createSiskaSession } from '@/server/sso/session.service';
import { sha256Hex } from '@/server/sso/transaction.service';
import { updateMyProfile } from '@/server/services/profile.service';
import { GET as authSessionGet } from '@/app/api/v1/auth/session/route';
import { POST as firebaseBridgePost } from '@/app/api/v1/auth/firebase-bridge/route';
import { GET as notificationsGet } from '@/app/api/v1/notifications/route';
import { clearPrivateSsoClientStorage } from '@/lib/sso-storage-cleanup';

import { middleware, config as middlewareConfig } from '@/middleware';
import { buildSsoLaunchHref } from '@/lib/base-path';
import {
  resolveMiddlewareAction,
  stripBasePath,
  isProtectedPrivateRoute,
  isSelfRegistrationRoute,
} from '@/lib/middleware-routing';
import {
  buildApiUrl,
  fetchAuthSession,
  fetchConversationMessages,
  fetchConversations,
  fetchMyProfile,
  fetchNotifications,
  fetchReportsSummary,
  fetchUnreadNotificationCount,
  logoutLocalSession,
  markConversationAsRead,
  reportMeaningfulActivity,
  setActiveApiSessionContext,
  submitNewReport,
} from '@/lib/api-client';
import {
  applyServerSessionInfo,
  clearClientSessionState,
  getServerSessionSnapshot,
  refreshServerSession,
  updateSessionIdleFromActivity,
} from '@/lib/use-current-user';

process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8085';
process.env.FIREBASE_AUTH_EMULATOR_HOST ||= '127.0.0.1:9099';
process.env.FIREBASE_STORAGE_EMULATOR_HOST ||= '127.0.0.1:9199';
process.env.FIREBASE_PROJECT_ID ||= 'demo-siska';
process.env.DATA_ENCRYPTION_KEY ||=
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function withEnv(overrides, fn) {
  const keys = Object.keys(overrides);
  const previous = new Map();
  for (const key of keys) {
    previous.set(key, process.env[key]);
    if (overrides[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = overrides[key];
    }
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [key, val] of previous.entries()) {
        if (val === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = val;
        }
      }
    });
}

// ── T7.1: Canonical /siska/dashboard & Next.js Middleware ──────────────────

test('T7.1: Middleware melindungi rute privat, menonaktifkan /register saat flag off, dan bebas bug double /siska', async () => {
  assert.ok(Array.isArray(middlewareConfig.matcher));
  assert.ok(middlewareConfig.matcher.includes('/dashboard'));
  assert.ok(middlewareConfig.matcher.includes('/user/:path*'));
  assert.ok(middlewareConfig.matcher.includes('/admin/:path*'));
  assert.ok(middlewareConfig.matcher.includes('/register'));

  assert.equal(stripBasePath('/siska/dashboard', '/siska'), '/dashboard');
  assert.equal(stripBasePath('/dashboard', '/siska'), '/dashboard');
  assert.equal(isProtectedPrivateRoute('/dashboard'), true);
  assert.equal(isProtectedPrivateRoute('/user/reports'), true);
  assert.equal(isProtectedPrivateRoute('/admin/audit'), true);
  assert.equal(isProtectedPrivateRoute('/user-help'), false);
  assert.equal(isSelfRegistrationRoute('/register'), true);
  assert.equal(isSelfRegistrationRoute('/register/terms'), false);

  await withEnv(
    {
      ALLOW_LOCAL_REPORTER_REGISTRATION: 'false',
      NEXT_PUBLIC_BASE_PATH: '/siska',
    },
    async () => {
      // 1. Akses /dashboard, /user/*, /admin/* tanpa cookie siska_session diarahkan ke SSO launch tanpa double /siska
      const dashRes = middleware(
        new NextRequest('https://mysuka.web.id/siska/dashboard'),
      );
      assert.equal(dashRes.status, 307);
      assert.equal(
        dashRes.headers.get('location'),
        'https://mysuka.web.id/siska/api/v1/auth/sso/launch?return_to=%2Fsiska%2Fdashboard',
      );
      assert.equal(dashRes.headers.get('cache-control'), 'no-store, max-age=0');

      const userRepRes = middleware(
        new NextRequest(
          'https://mysuka.web.id/siska/user/reports?status=submitted',
        ),
      );
      assert.equal(userRepRes.status, 307);
      assert.equal(
        userRepRes.headers.get('location'),
        'https://mysuka.web.id/siska/api/v1/auth/sso/launch?return_to=%2Fsiska%2Fuser%2Freports%3Fstatus%3Dsubmitted',
      );

      const adminAuditRes = middleware(
        new NextRequest('https://mysuka.web.id/siska/admin/audit'),
      );
      assert.equal(adminAuditRes.status, 307);
      assert.equal(
        adminAuditRes.headers.get('location'),
        'https://mysuka.web.id/siska/api/v1/auth/sso/launch?return_to=%2Fsiska%2Fadmin%2Faudit',
      );

      // 2. Dengan cookie sesi aktif -> lolos dengan Cache-Control: no-store
      const authedDashRes = middleware(
        new NextRequest('https://mysuka.web.id/siska/dashboard', {
          headers: { Cookie: 'siska_session=opaque_valid_token_001' },
        }),
      );
      assert.equal(authedDashRes.status, 200);
      assert.equal(authedDashRes.headers.get('x-middleware-next'), '1');
      assert.equal(
        authedDashRes.headers.get('cache-control'),
        'no-store, max-age=0',
      );

      // 3. /register dialihkan saat ALLOW_LOCAL_REPORTER_REGISTRATION=false; /register/terms tetap terbuka
      const regBlockedRes = middleware(
        new NextRequest('https://mysuka.web.id/siska/register'),
      );
      assert.equal(regBlockedRes.status, 307);
      assert.equal(
        regBlockedRes.headers.get('location'),
        'https://mysuka.web.id/siska/login?sso_notice=registration_disabled',
      );

      const termsRes = middleware(
        new NextRequest('https://mysuka.web.id/siska/register/terms'),
      );
      assert.equal(termsRes.status, 200);
      assert.equal(termsRes.headers.get('x-middleware-next'), '1');

      // 4. Verifikasi NextURL style object dengan clone() & basePath tidak menggandakan /siska
      const fakeNextUrlReq = {
        url: 'https://mysuka.web.id/siska/user/chat',
        cookies: { get: () => undefined },
        nextUrl: {
          basePath: '/siska',
          pathname: '/user/chat',
          search: '',
          clone() {
            const u = new URL('https://mysuka.web.id/siska/user/chat');
            return {
              basePath: '/siska',
              _pathname: '/user/chat',
              _search: '',
              searchParams: u.searchParams,
              get pathname() {
                return this._pathname;
              },
              set pathname(val) {
                this._pathname = val;
              },
              get search() {
                return this._search;
              },
              set search(val) {
                this._search = val;
                u.search = val;
              },
              toString() {
                const qs = u.searchParams.toString();
                return `https://mysuka.web.id/siska${this._pathname}${qs ? `?${qs}` : ''}`;
              },
            };
          },
        },
      };
      const clonedRedirectRes = middleware(fakeNextUrlReq);
      assert.equal(clonedRedirectRes.status, 307);
      assert.equal(
        clonedRedirectRes.headers.get('location'),
        'https://mysuka.web.id/siska/api/v1/auth/sso/launch?return_to=%2Fsiska%2Fuser%2Fchat',
      );

      // 4b. RSC / prefetch fetch ke rute privat tanpa cookie tidak di-redirect ke /sso/launch (mencegah CSP connect-src block)
      const rscFetchRes = middleware(
        new NextRequest('https://siska-theta.vercel.app/siska/user/ai', {
          headers: { rsc: '1' },
        }),
      );
      assert.equal(rscFetchRes.status, 401);
      assert.equal(rscFetchRes.headers.get('location'), null);
      assert.equal(rscFetchRes.headers.get('cache-control'), 'no-store, max-age=0');

      const prefetchRes = middleware(
        new NextRequest('https://siska-theta.vercel.app/siska/user/ai', {
          headers: { 'next-router-prefetch': '1' },
        }),
      );
      assert.equal(prefetchRes.status, 401);
    },
  );

  // 5. Saat ALLOW_LOCAL_REPORTER_REGISTRATION=true, /register tetap dapat diakses
  await withEnv({ ALLOW_LOCAL_REPORTER_REGISTRATION: 'true' }, async () => {
    const allowedRegDecision = resolveMiddlewareAction({
      pathname: '/siska/register',
      hasSessionCookie: false,
      basePath: '/siska',
    });
    assert.equal(allowedRegDecision.action, 'next');

    const regAllowedRes = middleware(
      new NextRequest('https://mysuka.web.id/siska/register'),
    );
    assert.equal(regAllowedRes.status, 200);
    assert.equal(regAllowedRes.headers.get('x-middleware-next'), '1');
  });

  // 6. Kontrak Server Component /dashboard/page.tsx (verifikasi sesi + central check + app-relative redirect tanpa dobel /siska)
  const dashboardSrc = readFileSync(
    new URL('../../app/dashboard/page.tsx', import.meta.url),
    'utf8',
  );
  assert.match(dashboardSrc, /export const dynamic = ['"]force-dynamic['"]/);
  assert.match(dashboardSrc, /verifySiskaSessionToken/);
  assert.match(dashboardSrc, /ensureCentralSessionActive/);
  assert.match(
    dashboardSrc,
    /redirect\(\s*resolveCanonicalOrigin\(\)\s*\?\s*buildSsoLaunchHref\(returnTo\)\s*:\s*`\/api\/v1\/auth\/sso\/launch\?return_to=/,
  );
  assert.match(dashboardSrc, /let redirectReason = ['"]session_expired['"]/);
  assert.match(
    dashboardSrc,
    /redirect\(`\/login\?sso_error=\$\{encodeURIComponent\(redirectReason\)\}`\)/,
  );
  assert.match(dashboardSrc, /<LiveAdminDashboard\s*\/>/);
  assert.match(dashboardSrc, /<LiveUserDashboard\s*\/>/);
});

// ── T7.2: Cookie-First api-client.ts, 401 Private Cleanup, & Opsi A Bridge ─

test('T7.2: api-client mengirim cookie + X-Requested-With, membedakan polling vs aktivitas, & membersihkan state privat pada 401', async () => {
  assert.equal(
    buildApiUrl('/reports', 'https://mysuka.web.id').toString(),
    'https://mysuka.web.id/siska/api/v1/reports',
  );

  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;

  const dispatchedEvents = [];
  const sessionStore = new Map([
    ['siska-ai-chat:uid_sso_72', '{"messages":["rahasia"]}'],
    ['siska_ai_chat_uid_sso_72', 'legacy'],
    ['siska-sso-private:uid_sso_72', 'meta'],
    ['siska-anon:draft-report-1', '{"draft":"anon-aman"}'],
  ]);
  const localStore = new Map([
    ['siska-sso-private:uid_sso_72', 'local-meta'],
    ['siska-anon:key', 'anon-local-aman'],
  ]);
  const redirectHistory = [];

  globalThis.window = {
    location: {
      origin: 'https://mysuka.web.id',
      pathname: '/siska/dashboard',
      assign(target) {
        redirectHistory.push(target);
      },
    },
    sessionStorage: {
      removeItem(k) {
        sessionStore.delete(k);
      },
    },
    localStorage: {
      removeItem(k) {
        localStore.delete(k);
      },
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent(event) {
      dispatchedEvents.push(event);
      return true;
    },
  };

  const fetchCalls = [];
  let force401 = false;

  globalThis.fetch = async (url, init = {}) => {
    fetchCalls.push({ url, init });
    if (force401) {
      return new Response(
        JSON.stringify({
          code: 'UNAUTHENTICATED',
          message: 'Sesi pusat dicabut.',
          requestId: 'req_401_test',
          reason: 'session_revoked',
        }),
        {
          status: 401,
          headers: {
            'content-type': 'application/json',
            'x-request-id': 'req_401_test',
            'x-siska-session-status': 'session_revoked',
          },
        },
      );
    }

    if (String(url).includes('/api/v1/auth/session')) {
      return new Response(
        JSON.stringify({
          authenticated: true,
          authSource: 'mysuka',
          profile: {
            uid: 'uid_sso_72',
            displayName: 'Dian Mahasiswa',
            email: 'dian@student.uin-suka.ac.id',
            role: 'reporter',
            authSource: 'mysuka',
            nimNip: '22106050777',
            photoUrl: 'https://mysuka.web.id/avatar/dian.png',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          idleTimeoutSeconds: 1800,
          warningBeforeSeconds: 120,
          remainingIdleSeconds: 1800,
          expiresAt: new Date(Date.now() + 8 * 3600_000).toISOString(),
          portalDashboardUrl: 'https://mysuka.web.id/dashboard',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    return new Response(
      JSON.stringify({ ok: true, active: true, total: 0 }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  try {
    // 1. fetchAuthSession & store synchronization (server truth)
    const sessionInfo = await fetchAuthSession({ silent: true });
    applyServerSessionInfo(sessionInfo);
    assert.equal(getServerSessionSnapshot().authSource, 'mysuka');
    assert.equal(getServerSessionSnapshot().profile.uid, 'uid_sso_72');

    // 2. Polling unreadCount memakai cookie + CSRF header, TANPA memicu siska:activity-extended
    dispatchedEvents.length = 0;
    await fetchUnreadNotificationCount();
    assert.equal(
      dispatchedEvents.some((e) => e.type === 'siska:activity-extended'),
      false,
    );
    const unreadCall = fetchCalls.at(-1);
    assert.equal(unreadCall.init.credentials, 'include');
    assert.equal(unreadCall.init.headers['X-Requested-With'], 'XMLHttpRequest');
    assert.equal(unreadCall.init.headers.Authorization, undefined);

    // 3. Aksi manusia bermakna (fetchReportsSummary, submitNewReport, reportMeaningfulActivity) memakai cookie & memicu activity-extended
    await fetchMyProfile();
    await fetchReportsSummary();
    await submitNewReport({
      category: 'pelecehan',
      description: 'Kronologi uji fase 7.',
    });
    const actRes = await reportMeaningfulActivity();
    updateSessionIdleFromActivity({
      active: true,
      authSource: 'mysuka',
      idleTimeoutSeconds: 1800,
      warningBeforeSeconds: 120,
      remainingIdleSeconds: 1800,
      expiresAt: sessionInfo.expiresAt,
      centralSynced: true,
    });
    assert.equal(actRes.ok, true);
    assert.equal(
      dispatchedEvents.filter((e) => e.type === 'siska:activity-extended').length,
      4,
    );

    // 4. Saat backend mengembalikan 401 session_revoked -> bersihkan key AI chat/privat UID terkait,
    // pertahankan data anonim, dispatch event logout/revoked, dan arahkan ke /siska/login?sso_error=session_revoked
    setActiveApiSessionContext('uid_sso_72', 'mysuka');
    dispatchedEvents.length = 0;
    force401 = true;

    await assert.rejects(
      () => fetchReportsSummary(),
      (err) => err.status === 401 && err.reason === 'session_revoked',
    );

    assert.ok(dispatchedEvents.some((e) => e.type === 'siska:before-logout'));
    assert.ok(
      dispatchedEvents.some(
        (e) =>
          e.type === 'siska:session-revoked' &&
          e.detail?.reason === 'session_revoked',
      ),
    );
    assert.equal(sessionStore.has('siska-ai-chat:uid_sso_72'), false);
    assert.equal(sessionStore.has('siska_ai_chat_uid_sso_72'), false);
    assert.equal(sessionStore.has('siska-sso-private:uid_sso_72'), false);
    assert.equal(sessionStore.get('siska-anon:draft-report-1'), '{"draft":"anon-aman"}');
    assert.equal(localStore.has('siska-sso-private:uid_sso_72'), false);
    assert.equal(localStore.get('siska-anon:key'), 'anon-local-aman');
    assert.equal(
      redirectHistory[0],
      '/siska/login?sso_error=session_revoked',
    );

    clearClientSessionState();
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = originalWindow;
    }
  }

  // 5. Pastikan bridge Opsi A (signInWithCustomToken) dan pelepasan listener onSnapshot terpasang pada hook & chat
  const useCurrentUserSrc = readFileSync(
    new URL('../../lib/use-current-user.ts', import.meta.url),
    'utf8',
  );
  assert.match(useCurrentUserSrc, /export async function ensureFirebaseBridgeAuth/);
  assert.match(useCurrentUserSrc, /requestFirebaseBridgeToken/);
  assert.match(useCurrentUserSrc, /signInWithCustomToken\(auth,\s*bridge\.customToken\)/);

  const livePagesSrc = readFileSync(
    new URL('../../components/live-pages.tsx', import.meta.url),
    'utf8',
  );
  assert.match(livePagesSrc, /ensureFirebaseBridgeAuth/);
  assert.match(livePagesSrc, /siska:session-revoked/);
});

// ── T7.3: UI Contract — Shell Kembali ke My-SUKA, Idle Warning, Profil Read-Only, & Auth CTA ──

test('T7.3: UI dashboard/shell/profil/login mematuhi Contract §8.2, §9.7, rollout flag, & tanpa loading-flash logout/edit', () => {
  const shellSrc = readFileSync(
    new URL('../../components/shell.tsx', import.meta.url),
    'utf8',
  );
  assert.match(shellSrc, /const isMysukaSession = me\.authSource === "mysuka"/);
  assert.match(
    shellSrc,
    /const isLocalSession = !me\.loading && me\.authSource === "local"/,
  );
  assert.match(shellSrc, /href=\{me\.portalDashboardUrl\}/);
  assert.match(shellSrc, /Kembali ke My-SUKA/);
  assert.match(shellSrc, /logoutLocalSession/);
  assert.match(shellSrc, /Memuat sesi…/);
  assert.match(shellSrc, /<IdleWarningBanner user=\{me\} \/>/);
  assert.match(shellSrc, /me\.photoUrl/);
  assert.match(shellSrc, /me\.nimNip/);
  assert.match(shellSrc, /pathname === "\/dashboard"/);

  const idleBannerSrc = readFileSync(
    new URL('../../components/idle-warning-banner.tsx', import.meta.url),
    'utf8',
  );
  assert.match(idleBannerSrc, /secondsLeft > user\.warningBeforeSeconds/);
  assert.match(idleBannerSrc, /fallbackExpiredReason:\s*"session_idle_expired"/);
  assert.match(idleBannerSrc, /expiryCheckFailed/);
  assert.match(idleBannerSrc, /reportMeaningfulActivity/);
  assert.match(idleBannerSrc, /Lanjutkan Sesi/);
  assert.match(idleBannerSrc, /Kembali ke My-SUKA/);

  const livePagesSrc = readFileSync(
    new URL('../../components/live-pages.tsx', import.meta.url),
    'utf8',
  );
  assert.match(livePagesSrc, /isMysuka=effectiveAuthSource==="mysuka"/);
  assert.match(livePagesSrc, /isLocalAccount=effectiveAuthSource==="local"/);
  assert.match(livePagesSrc, /isReadOnlyProfile=!isLocalAccount/);
  assert.match(livePagesSrc, /if\(!isLocalAccount\)return;/);
  assert.match(livePagesSrc, /readOnly=\{isReadOnlyProfile\}/);
  assert.match(
    livePagesSrc,
    /\{isLocalAccount&&<form className="card stack" onSubmit=\{changePassword\}>/,
  );
  assert.match(livePagesSrc, /NIM \/ NIP/);

  const authPagesSrc = readFileSync(
    new URL('../../components/auth-pages.tsx', import.meta.url),
    'utf8',
  );
  assert.match(authPagesSrc, /buildSsoLaunchHref\(/);
  assert.match(authPagesSrc, /Masuk dengan My-SUKA/);
  assert.match(authPagesSrc, /createLocalAuthSession/);
  assert.match(authPagesSrc, /!allowLocalReporterRegistration/);
  assert.match(authPagesSrc, /central_check_unavailable/);
  assert.match(authPagesSrc, /err\.status === 429/);

  const authPageLegacySrc = readFileSync(
    new URL('../../components/auth-page.tsx', import.meta.url),
    'utf8',
  );
  assert.match(
    authPageLegacySrc,
    /withBasePath\(resolvedRole === 'admin' \? '\/admin' : '\/dashboard'\)/,
  );
  assert.doesNotMatch(
    authPageLegacySrc,
    /window\.location\.href\s*=\s*resolvedRole === 'admin' \? '\/admin' : '\/user'/,
  );
  assert.doesNotMatch(
    authPageLegacySrc,
    /credential\.user\.getIdTokenResult\(\)/,
  );

  const publicChromeSrc = readFileSync(
    new URL('../../components/public-chrome.tsx', import.meta.url),
    'utf8',
  );
  assert.match(publicChromeSrc, /href="\/login"/);
  assert.match(publicChromeSrc, /showRegistration && \(/);
  assert.doesNotMatch(
    publicChromeSrc,
    /NEXT_PUBLIC_ALLOW_LOCAL_REPORTER_REGISTRATION/,
  );

  const homeSrc = readFileSync(
    new URL('../../app/page.tsx', import.meta.url),
    'utf8',
  );
  assert.match(homeSrc, /if \(me\.loading\)/);
  assert.match(
    homeSrc,
    /allowRegistration=\{me\.rollout\.allowLocalReporterRegistration\}/,
  );

  for (const relPath of [
    '../../app/layanan/page.tsx',
    '../../app/about/page.tsx',
    '../../app/education/page.tsx',
    '../../app/education/detail/[id]/page.tsx',
  ]) {
    const src = readFileSync(new URL(relPath, import.meta.url), 'utf8');
    assert.match(src, /resolveSsoRolloutFlags/);
    assert.match(src, /allowRegistration=\{allowLocalReporterRegistration\}/);
  }
});

// ── Temuan #1 & #6: Silent Idle Expiry, Fallback Prefix Sweep, & sessionStatus ──

test('Temuan #1 & #6: silent expiry /auth/session menyertakan sessionStatus, menyapu key privat tanpa menyentuh anonim, & redirect di rute privat', async () => {
  resetMockFirebaseAdmin();

  const makeMapStorage = (map) => ({
    get length() {
      return map.size;
    },
    key(idx) {
      return Array.from(map.keys())[idx] ?? null;
    },
    removeItem(k) {
      map.delete(k);
    },
  });

  // 1. clearPrivateSsoClientStorage(null) menyapu prefix privat SSO dan mempertahankan anonim + key umum
  const sMap = new Map([
    ['siska-ai-chat:uid_old_1', '{"messages":[]}'],
    ['siska_ai_chat_uid_old_2', 'legacy'],
    ['siska-sso-private:uid_old_1', 'meta'],
    ['siska-anon:draft-report-1', '{"draft":"anon-tetap-aman"}'],
    ['siska_anon_draft_2', '{"draft":"anon-2"}'],
    ['ui-theme', 'calm'],
  ]);
  const lMap = new Map([
    ['siska-sso-private:uid_old_1', 'local-meta'],
    ['siska-anon:local-key', 'anon-local-tetap-aman'],
    ['other-app-key', 'keep'],
  ]);
  const removed = clearPrivateSsoClientStorage(null, {
    sessionStorage: makeMapStorage(sMap),
    localStorage: makeMapStorage(lMap),
  });
  assert.equal(removed.length, 3);
  assert.equal(sMap.has('siska-ai-chat:uid_old_1'), false);
  assert.equal(sMap.has('siska_ai_chat_uid_old_2'), false);
  assert.equal(sMap.has('siska-sso-private:uid_old_1'), false);
  assert.equal(sMap.get('siska-anon:draft-report-1'), '{"draft":"anon-tetap-aman"}');
  assert.equal(sMap.get('siska_anon_draft_2'), '{"draft":"anon-2"}');
  assert.equal(sMap.get('ui-theme'), 'calm');
  assert.equal(lMap.has('siska-sso-private:uid_old_1'), false);
  assert.equal(lMap.get('siska-anon:local-key'), 'anon-local-tetap-aman');
  assert.equal(lMap.get('other-app-key'), 'keep');

  // 2. Backend GET /api/v1/auth/session mengembalikan sessionStatus saat idle expired vs undefined tanpa cookie
  await withEnv(
    {
      MYSUKA_CLIENT_SECRET: 'sec_phase7_session_status_123',
      NODE_ENV: 'test',
    },
    async () => {
      const noCookieRes = await authSessionGet(
        new NextRequest('https://mysuka.web.id/siska/api/v1/auth/session?silent=1'),
      );
      assert.equal(noCookieRes.status, 200);
      const noCookieJson = await noCookieRes.json();
      assert.equal(noCookieJson.authenticated, false);
      assert.equal(noCookieJson.sessionStatus, undefined);

      const uid = 'uid_sso_idle_exp_1';
      const now = new Date();
      seedMockDocs([
        {
          path: `users/${uid}`,
          data: {
            uid,
            displayName: 'Budi Mahasiswa',
            email: 'budi@student.uin-suka.ac.id',
            role: 'reporter',
            authSource: 'mysuka',
            mysukaUserId: 'sub_budi_exp_1',
            status: 'active',
            createdAt: now,
            updatedAt: now,
          },
        },
      ]);

      const sess = await createSiskaSession({
        uid,
        role: 'reporter',
        authSource: 'mysuka',
        mysukaUserId: 'sub_budi_exp_1',
        mysukaSid: 'sid-exp-1',
      });
      const sessDoc = getMockDoc(`siskaSessions/${sess.sessionHash}`);
      seedMockDocs([
        {
          path: `siskaSessions/${sess.sessionHash}`,
          data: {
            ...sessDoc,
            lastActivityAt: new Date(Date.now() - 31 * 60_000),
          },
        },
      ]);

      const expiredSessionRes = await authSessionGet(
        new NextRequest('https://mysuka.web.id/siska/api/v1/auth/session?silent=1', {
          headers: {
            Cookie: `siska_session=${encodeURIComponent(sess.rawToken)}`,
          },
        }),
      );
      assert.equal(expiredSessionRes.status, 200);
      const expiredJson = await expiredSessionRes.json();
      assert.equal(expiredJson.authenticated, false);
      assert.equal(expiredJson.sessionStatus, 'session_idle_expired');
      assert.equal(
        expiredSessionRes.headers.get('x-siska-session-status'),
        'session_idle_expired',
      );

      // 3. Simulasi countdown 0 -> refreshServerSession({ silent: true, fallbackExpiredReason }) pada halaman privat
      const originalFetch = globalThis.fetch;
      const originalWindow = globalThis.window;
      const events = [];
      const redirects = [];
      const browserSessionMap = new Map([
        [`siska-ai-chat:${uid}`, '{"messages":["chat-rahasia"]}'],
        ['siska-anon:draft-safe', '{"draft":"tetap-ada"}'],
      ]);
      const browserLocalMap = new Map([
        [`siska-sso-private:${uid}`, 'priv'],
        ['siska-anon:local-safe', 'aman'],
      ]);

      globalThis.window = {
        location: {
          origin: 'https://mysuka.web.id',
          pathname: '/siska/user/chat',
          assign(target) {
            redirects.push(target);
          },
        },
        sessionStorage: makeMapStorage(browserSessionMap),
        localStorage: makeMapStorage(browserLocalMap),
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent(ev) {
          events.push(ev);
          return true;
        },
      };

      globalThis.fetch = async () =>
        new Response(JSON.stringify(expiredJson), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'x-siska-session-status': 'session_idle_expired',
          },
        });

      try {
        clearClientSessionState();
        applyServerSessionInfo({
          authenticated: true,
          authSource: 'mysuka',
          profile: {
            uid,
            displayName: 'Budi Mahasiswa',
            email: 'budi@student.uin-suka.ac.id',
            role: 'reporter',
            authSource: 'mysuka',
            createdAt: now.toISOString(),
            updatedAt: now.toISOString(),
          },
          idleTimeoutSeconds: 1800,
          warningBeforeSeconds: 120,
          remainingIdleSeconds: 1,
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          portalDashboardUrl: 'https://mysuka.web.id/dashboard',
        });

        await refreshServerSession({
          silent: true,
          fallbackExpiredReason: 'session_idle_expired',
        });

        assert.equal(getServerSessionSnapshot().authenticated, false);
        assert.ok(events.some((e) => e.type === 'siska:before-logout'));
        assert.ok(
          events.some(
            (e) =>
              e.type === 'siska:session-revoked' &&
              e.detail?.reason === 'session_idle_expired',
          ),
        );
        assert.equal(browserSessionMap.has(`siska-ai-chat:${uid}`), false);
        assert.equal(browserLocalMap.has(`siska-sso-private:${uid}`), false);
        assert.equal(browserSessionMap.get('siska-anon:draft-safe'), '{"draft":"tetap-ada"}');
        assert.equal(browserLocalMap.get('siska-anon:local-safe'), 'aman');
        assert.equal(
          redirects[0],
          '/siska/login?sso_error=session_idle_expired',
        );

        // Di rute publik (/siska) tanpa sessionStatus -> tidak ada redirect/cleanup
        events.length = 0;
        redirects.length = 0;
        globalThis.window.location.pathname = '/siska';
        clearClientSessionState();
        applyServerSessionInfo({
          authenticated: false,
          authSource: null,
          profile: null,
          idleTimeoutSeconds: 1800,
          warningBeforeSeconds: 120,
          remainingIdleSeconds: null,
          expiresAt: null,
          portalDashboardUrl: 'https://mysuka.web.id/dashboard',
        });
        assert.equal(events.length, 0);
        assert.equal(redirects.length, 0);
      } finally {
        clearClientSessionState();
        globalThis.fetch = originalFetch;
        if (originalWindow === undefined) {
          delete globalThis.window;
        } else {
          globalThis.window = originalWindow;
        }
      }
    },
  );
});

// ── Temuan #3: Background Auto-Fetch Tidak Memperpanjang Idle Timer ────────

test('Temuan #3: request background=true mengirim X-Siska-Background dan tidak memperpanjang lastActivityAt client/server', async () => {
  resetMockFirebaseAdmin();

  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  const clientCalls = [];
  const activityEvents = [];

  globalThis.window = {
    location: { origin: 'https://mysuka.web.id', pathname: '/siska/user/chat' },
    sessionStorage: { removeItem() {} },
    localStorage: { removeItem() {} },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent(ev) {
      activityEvents.push(ev);
      return true;
    },
  };
  globalThis.fetch = async (url, init = {}) => {
    clientCalls.push({ url: String(url), headers: init.headers || {} });
    return new Response(
      JSON.stringify({
        items: [],
        nextCursor: null,
        conversationId: 'conv_bg_1',
        readAt: new Date().toISOString(),
        previousReadAt: null,
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  try {
    await fetchNotifications({ limit: 20, background: true });
    await fetchConversations({ background: true });
    await fetchConversationMessages('conv_bg_1', { background: true });
    await markConversationAsRead('conv_bg_1', { background: true });

    assert.equal(
      activityEvents.filter((e) => e.type === 'siska:activity-extended').length,
      0,
    );
    for (const call of clientCalls) {
      assert.equal(call.headers['X-Siska-Background'], '1');
    }

    await fetchNotifications({ limit: 20 });
    assert.equal(
      clientCalls.at(-1).headers['X-Siska-Background'],
      undefined,
    );
    assert.equal(
      activityEvents.filter((e) => e.type === 'siska:activity-extended').length,
      1,
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = originalWindow;
    }
  }

  // Server side: withAuthenticatedRoute memeriksa X-Siska-Background
  const uid = 'uid_sso_bg_1';
  const staleActivity = new Date(Date.now() - 8 * 60_000);
  seedMockDocs([
    {
      path: `users/${uid}`,
      data: {
        uid,
        displayName: 'Sari Pelapor',
        email: 'sari@student.uin-suka.ac.id',
        role: 'reporter',
        authSource: 'mysuka',
        mysukaUserId: 'sub_sari_bg_1',
        status: 'active',
        createdAt: staleActivity,
        updatedAt: staleActivity,
      },
    },
  ]);

  const sess = await createSiskaSession({
    uid,
    role: 'reporter',
    authSource: 'mysuka',
    mysukaUserId: 'sub_sari_bg_1',
    mysukaSid: 'sid-bg-1',
  });
  seedMockDocs([
    {
      path: `siskaSessions/${sess.sessionHash}`,
      data: {
        ...getMockDoc(`siskaSessions/${sess.sessionHash}`),
        lastActivityAt: staleActivity,
      },
    },
  ]);

  const bgRes = await notificationsGet(
    new NextRequest('https://mysuka.web.id/siska/api/v1/notifications?limit=20', {
      headers: {
        Cookie: `siska_session=${encodeURIComponent(sess.rawToken)}`,
        'X-Siska-Background': '1',
      },
    }),
    { params: Promise.resolve({}) },
  );
  assert.equal(bgRes.status, 200);
  assert.equal(
    new Date(getMockDoc(`siskaSessions/${sess.sessionHash}`).lastActivityAt).getTime(),
    staleActivity.getTime(),
  );

  const manualRes = await notificationsGet(
    new NextRequest('https://mysuka.web.id/siska/api/v1/notifications?limit=20', {
      headers: {
        Cookie: `siska_session=${encodeURIComponent(sess.rawToken)}`,
      },
    }),
    { params: Promise.resolve({}) },
  );
  assert.equal(manualRes.status, 200);
  assert.ok(
    new Date(getMockDoc(`siskaSessions/${sess.sessionHash}`).lastActivityAt).getTime() >
      staleActivity.getTime(),
  );
});

// ── Temuan #2 & #4: Bridge Central Check, Stale Token Re-validation, & Profile Lock ──

test('Temuan #2 & #4: firebase-bridge memvalidasi sesi pusat, ensureFirebaseBridgeAuth menguji ulang token lama, & updateMyProfile menolak akun mysuka', async () => {
  resetMockFirebaseAdmin();

  const uidSso = 'uid_sso_bridge_lock_1';
  const uidLocal = 'uid_local_ok_1';
  const now = new Date();
  seedMockDocs([
    {
      path: `users/${uidSso}`,
      data: {
        uid: uidSso,
        displayName: 'Nama Institusi Resmi',
        email: 'institusi@student.uin-suka.ac.id',
        role: 'reporter',
        authSource: 'mysuka',
        mysukaUserId: 'sub_inst_1',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      },
    },
    {
      path: `users/${uidLocal}`,
      data: {
        uid: uidLocal,
        displayName: 'Petugas Lokal',
        email: 'petugas@siska.test',
        role: 'admin',
        authSource: 'local',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      },
    },
  ]);

  // 1. updateMyProfile menolak akun mysuka (baik lewat caller.authSource maupun lookup dokumen Firestore)
  await assert.rejects(
    () =>
      updateMyProfile(
        {
          uid: uidSso,
          email: 'institusi@student.uin-suka.ac.id',
          role: 'reporter',
          claimVerified: false,
          authSource: 'mysuka',
        },
        { displayName: 'Coba Ubah' },
        'req_prof_sso_1',
      ),
    (err) => err instanceof ApiError && err.status === 403,
  );

  await assert.rejects(
    () =>
      updateMyProfile(
        {
          uid: uidSso,
          email: 'institusi@student.uin-suka.ac.id',
          role: 'reporter',
          claimVerified: false,
        },
        { displayName: 'Coba Bypass Caller' },
        'req_prof_sso_2',
      ),
    (err) => err instanceof ApiError && err.status === 403,
  );
  assert.equal(getMockDoc(`users/${uidSso}`).displayName, 'Nama Institusi Resmi');

  const updatedLocal = await updateMyProfile(
    {
      uid: uidLocal,
      email: 'petugas@siska.test',
      role: 'admin',
      claimVerified: true,
      authSource: 'local',
    },
    { displayName: 'Petugas Lokal Baru' },
    'req_prof_local_1',
  );
  assert.equal(updatedLocal.displayName, 'Petugas Lokal Baru');

  // 2. firebase-bridge menolak sesi SSO ketika portal pusat menyatakan revoked
  const sess = await createSiskaSession({
    uid: uidSso,
    role: 'reporter',
    authSource: 'mysuka',
    mysukaUserId: 'sub_inst_1',
    mysukaSid: 'sid-bridge-revoked',
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url) === 'https://mysuka.web.id/api/sso/session-status') {
      return new Response(JSON.stringify({ active: false, status: 'revoked' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  try {
    await withEnv(
      {
        MYSUKA_CLIENT_SECRET: 'sec_bridge_central_test_1234',
        MYSUKA_SESSION_STATUS_URL: 'https://mysuka.web.id/api/sso/session-status',
      },
      async () => {
        const res = await firebaseBridgePost(
          new NextRequest('https://mysuka.web.id/siska/api/v1/auth/firebase-bridge', {
            method: 'POST',
            headers: {
              Cookie: `siska_session=${encodeURIComponent(sess.rawToken)}`,
              Origin: 'https://mysuka.web.id',
              'X-Requested-With': 'XMLHttpRequest',
            },
          }),
        );
        assert.equal(res.status, 401);
        const body = await res.json();
        assert.equal(body.reason, 'session_revoked');
        assert.equal(body.customToken, undefined);
        assert.ok(getMockDoc(`siskaSessions/${sess.sessionHash}`).revokedAt);
        assert.ok(getMockRevokedUids().has(uidSso));
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  // 3. ensureFirebaseBridgeAuth menguji getIdTokenResult(true) sebelum memakai sesi client lama
  const useCurrentUserSrc = readFileSync(
    new URL('../../lib/use-current-user.ts', import.meta.url),
    'utf8',
  );
  assert.match(useCurrentUserSrc, /auth\.currentUser\.getIdTokenResult\(true\)/);
  assert.match(useCurrentUserSrc, /tokenResult\.claims\?\.role === current\.profile\.role/);
  assert.match(useCurrentUserSrc, /tokenResult\.claims\?\.authSource === "mysuka"/);
});

test('buildSsoLaunchHref & middleware arahkan SSO launch ke origin kanonik di production', async () => {
  await withEnv(
    {
      NODE_ENV: 'test',
      NEXT_PUBLIC_BASE_PATH: '/siska',
      NEXT_PUBLIC_CANONICAL_ORIGIN: undefined,
      VERCEL_ENV: undefined,
      NEXT_PUBLIC_VERCEL_ENV: undefined,
    },
    async () => {
      assert.equal(buildSsoLaunchHref(), '/siska/api/v1/auth/sso/launch');
      assert.equal(
        buildSsoLaunchHref('/siska/dashboard'),
        '/siska/api/v1/auth/sso/launch?return_to=%2Fsiska%2Fdashboard',
      );
    },
  );

  await withEnv(
    {
      NODE_ENV: 'production',
      NEXT_PUBLIC_BASE_PATH: '/siska',
      NEXT_PUBLIC_CANONICAL_ORIGIN: undefined,
      VERCEL_ENV: 'production',
      NEXT_PUBLIC_VERCEL_ENV: 'production',
    },
    async () => {
      assert.equal(
        buildSsoLaunchHref(),
        'https://mysuka.web.id/siska/api/v1/auth/sso/launch',
      );
      assert.equal(
        buildSsoLaunchHref('/siska/user/new-report'),
        'https://mysuka.web.id/siska/api/v1/auth/sso/launch?return_to=%2Fsiska%2Fuser%2Fnew-report',
      );

      const vercelDashRes = middleware(
        new NextRequest('https://siska-theta.vercel.app/siska/dashboard'),
      );
      assert.equal(vercelDashRes.status, 307);
      assert.equal(
        vercelDashRes.headers.get('location'),
        'https://mysuka.web.id/siska/api/v1/auth/sso/launch?return_to=%2Fsiska%2Fdashboard',
      );
    },
  );

  await withEnv(
    {
      NODE_ENV: 'production',
      NEXT_PUBLIC_BASE_PATH: '/siska',
      NEXT_PUBLIC_CANONICAL_ORIGIN: undefined,
      VERCEL_ENV: 'preview',
      NEXT_PUBLIC_VERCEL_ENV: 'preview',
    },
    async () => {
      assert.equal(buildSsoLaunchHref(), '/siska/api/v1/auth/sso/launch');
    },
  );

  await withEnv(
    {
      NODE_ENV: 'production',
      NEXT_PUBLIC_BASE_PATH: '/siska',
      NEXT_PUBLIC_CANONICAL_ORIGIN: 'https://siska.mysuka.web.id/ignored-path',
    },
    async () => {
      assert.equal(
        buildSsoLaunchHref(),
        'https://siska.mysuka.web.id/siska/api/v1/auth/sso/launch',
      );
    },
  );
});
