/**
 * SISKA — Automated Verification Suite for My-SUKA SSO Phase 5 & Phase 6
 * Covers T5.1 (Server-to-Server Back-Channel Logout & jti Idempotency),
 * T5.2 (Central Session Validation on Interval & Sensitive Operations),
 * T5.3 (Meaningful Activity Sync, Polling Exclusion, POST /api/v1/auth/activity, & 8h Ceiling),
 * and T6.1 (Strict Anonymous Isolation Guardrails & Client Private Storage Cleanup).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { NextRequest } from 'next/server';

import {
  resetMockFirebaseAdmin,
  seedMockDocs,
  getMockDoc,
  listMockCollectionDocs,
  seedMockAuthUser,
  getMockRevokedUids,
} from '../firebase-admin-mock.mjs';

import { ApiError } from '@/server/errors/api-error';
import { clearJwksCache } from '@/server/sso/jwt-verifier';
import {
  resolveOrProvisionMysukaUser,
  linkSsoReconciliationAccount,
} from '@/server/services/sso-identity.service';
import {
  createSiskaSession,
  verifySiskaSessionToken,
} from '@/server/sso/session.service';
import { verifyRequestAuth } from '@/server/authz/verify-token';
import { clearPrivateSsoClientStorage } from '@/lib/sso-storage-cleanup';

import { POST as backchannelLogoutPost } from '@/app/api/v1/auth/sso/backchannel-logout/route';
import { POST as authActivityPost } from '@/app/api/v1/auth/activity/route';
import { GET as authSessionGet } from '@/app/api/v1/auth/session/route';
import { GET as reportsGet } from '@/app/api/v1/reports/route';
import { GET as reportsSummaryGet } from '@/app/api/v1/reports/summary/route';
import { GET as profileGet } from '@/app/api/v1/profile/route';
import { GET as unreadCountGet } from '@/app/api/v1/notifications/unread-count/route';
import { POST as messagesPost } from '@/app/api/v1/conversations/[id]/messages/route';
import { GET as adminReconListGet } from '@/app/api/v1/admin/sso/reconciliation/route';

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

function makeBearerToken(payload) {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function extractCookieValueFromSetCookies(setCookies, name) {
  for (const header of setCookies) {
    const firstPart = header.split(';')[0] ?? '';
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx > 0 && firstPart.slice(0, eqIdx).trim() === name) {
      return decodeURIComponent(firstPart.slice(eqIdx + 1).trim());
    }
  }
  return null;
}

function createRsaSigner(kid) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const jwk = publicKey.export({ format: 'jwk' });
  return {
    kid,
    jwk: {
      kty: 'RSA',
      use: 'sig',
      alg: 'RS256',
      kid,
      n: jwk.n,
      e: jwk.e,
    },
    signJwt(payload, headerOverrides = {}) {
      const header = { alg: 'RS256', typ: 'JWT', kid, ...headerOverrides };
      const headerB64 = Buffer.from(JSON.stringify(header), 'utf8').toString('base64url');
      const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
      const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'ascii');
      const signature = sign('RSA-SHA256', signingInput, privateKey).toString('base64url');
      return `${headerB64}.${payloadB64}.${signature}`;
    },
  };
}

const SSO_PHASE5_ENV = {
  NODE_ENV: 'test',
  MYSUKA_ISSUER: 'https://mysuka.web.id',
  MYSUKA_CLIENT_ID: 'siska',
  MYSUKA_CLIENT_SECRET: 'siska-phase5-secret-001',
  MYSUKA_CALLBACK_URL: 'https://mysuka.web.id/siska/sso-callback',
  MYSUKA_JWKS_URL: 'https://mysuka.web.id/.well-known/jwks.json',
  MYSUKA_DASHBOARD_URL: '/siska/dashboard',
  MYSUKA_PORTAL_DASHBOARD_URL: 'https://mysuka.web.id/dashboard',
  MYSUKA_LAUNCH_URL: 'https://mysuka.web.id/api/sso/launch',
  MYSUKA_EXCHANGE_URL: 'https://mysuka.web.id/api/sso/exchange',
  MYSUKA_SESSION_STATUS_URL: 'https://mysuka.web.id/api/sso/session/status',
  MYSUKA_SESSION_ACTIVITY_URL: 'https://mysuka.web.id/api/sso/session/activity',
  SSO_CENTRAL_CHECK_INTERVAL_SEC: '180',
  SSO_ACTIVITY_SYNC_THROTTLE_SEC: '45',
  SSO_IDLE_TIMEOUT_SEC: '1800',
  SSO_IDLE_WARNING_SEC: '120',
  SSO_ABSOLUTE_LIFETIME_SEC: '28800',
  ALLOW_LOCAL_REPORTER_REGISTRATION: 'false',
  ALLOW_LOCAL_REPORTER_LOGIN: 'false',
};

// ── T5.1: Back-Channel Logout Server-to-Server ─────────────────────────────

test('T5.1: Back-channel logout menerima JSON/form/Bearer, memvalidasi JWT & jti idempoten, mencabut sesi SSO tanpa menyentuh sesi lokal', async () => {
  await withEnv(SSO_PHASE5_ENV, async () => {
    resetMockFirebaseAdmin();
    clearJwksCache();

    const rsa = createRsaSigner('mysuka-bcl-key');
    const subA = 'aaaaaaaa-1111-4222-8333-444444444444';
    const uidA = 'uid_sso_bcl_a';
    const localUid = 'uid_admin_local_bcl';

    seedMockDocs([
      {
        path: `users/${uidA}`,
        data: {
          uid: uidA,
          displayName: 'Andi Mahasiswa',
          email: 'andi@student.uin-suka.ac.id',
          role: 'reporter',
          authSource: 'mysuka',
          mysukaUserId: subA,
          status: 'active',
          isAnonymous: false,
          identityChannel: 'institution',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
      {
        path: `users/${localUid}`,
        data: {
          uid: localUid,
          displayName: 'Admin Lokal',
          email: 'admin.local@siska.test',
          role: 'admin',
          authSource: 'local',
          mysukaUserId: subA, // Bahkan jika ada keterkaitan historis, sesi authSource=local tidak boleh dicabut BCL SSO
          status: 'active',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
    ]);
    seedMockAuthUser({
      uid: localUid,
      email: 'admin.local@siska.test',
      customClaims: { role: 'admin' },
    });

    const ssoDevice1 = await createSiskaSession({
      uid: uidA,
      role: 'reporter',
      authSource: 'mysuka',
      mysukaUserId: subA,
      mysukaSid: 'sid-dev-1',
    });
    const ssoDevice2 = await createSiskaSession({
      uid: uidA,
      role: 'reporter',
      authSource: 'mysuka',
      mysukaUserId: subA,
      mysukaSid: 'sid-dev-2',
    });
    const localSession = await createSiskaSession({
      uid: localUid,
      role: 'admin',
      authSource: 'local',
    });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      if (url === SSO_PHASE5_ENV.MYSUKA_JWKS_URL) {
        return new Response(JSON.stringify({ keys: [rsa.jwk] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    try {
      const nowSec = Math.floor(Date.now() / 1000);

      // 1. Missing logout_token -> 400 VALIDATION_ERROR
      const missingRes = await backchannelLogoutPost(
        new NextRequest('https://mysuka.web.id/siska/api/v1/auth/sso/backchannel-logout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        }),
      );
      assert.equal(missingRes.status, 400);

      // 2. Wrong typ / iss / aud / alg=none -> 401 UNAUTHENTICATED
      const wrongTypJwt = rsa.signJwt({
        iss: 'https://mysuka.web.id',
        aud: 'siska',
        sub: subA,
        iat: nowSec,
        exp: nowSec + 60,
        jti: 'bcl-bad-typ',
        typ: 'mysuka_sso',
      });
      const badTypRes = await backchannelLogoutPost(
        new NextRequest('https://mysuka.web.id/siska/api/v1/auth/sso/backchannel-logout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ logout_token: wrongTypJwt }),
        }),
      );
      assert.equal(badTypRes.status, 401);

      const algNoneHeader = Buffer.from(
        JSON.stringify({ alg: 'none', typ: 'JWT', kid: rsa.kid }),
        'utf8',
      ).toString('base64url');
      const algNonePayload = Buffer.from(
        JSON.stringify({
          iss: 'https://mysuka.web.id',
          aud: 'siska',
          sub: subA,
          iat: nowSec,
          exp: nowSec + 60,
          jti: 'bcl-alg-none',
          typ: 'mysuka_backchannel_logout',
        }),
        'utf8',
      ).toString('base64url');
      const algNoneRes = await backchannelLogoutPost(
        new NextRequest('https://mysuka.web.id/siska/api/v1/auth/sso/backchannel-logout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ logout_token: `${algNoneHeader}.${algNonePayload}.fake` }),
        }),
      );
      assert.equal(algNoneRes.status, 401);

      // 3. Valid event via JSON dengan sid='sid-dev-1' (tanpa CSRF cookie!) hanya mencabut sid-dev-1
      const jwtSid1 = rsa.signJwt({
        iss: 'https://mysuka.web.id',
        aud: 'siska',
        sub: subA,
        iat: nowSec,
        exp: nowSec + 60,
        jti: 'bcl-jti-001',
        typ: 'mysuka_backchannel_logout',
        sid: 'sid-dev-1',
      });
      const bclJsonRes = await backchannelLogoutPost(
        new NextRequest('https://mysuka.web.id/siska/api/v1/auth/sso/backchannel-logout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ logout_token: jwtSid1 }),
        }),
      );
      assert.equal(bclJsonRes.status, 200);
      const bclJsonBody = await bclJsonRes.json();
      assert.equal(bclJsonBody.status, 'processed');
      assert.equal(bclJsonBody.idempotent, false);
      assert.equal(bclJsonBody.revokedCount, 1);

      assert.equal(getMockDoc(`siskaSessions/${ssoDevice1.sessionHash}`).revokeReason, 'backchannel_logout');
      assert.equal(getMockDoc(`siskaSessions/${ssoDevice2.sessionHash}`).revokedAt, null);
      assert.equal(getMockDoc(`siskaSessions/${localSession.sessionHash}`).revokedAt, null);
      assert.ok(getMockRevokedUids().has(uidA));

      // Audit log kanonis tercatat
      const audits = listMockCollectionDocs('auditEvents');
      assert.ok(
        audits.some(
          (a) =>
            a.data.action === 'sso.backchannel_logout' &&
            a.data.targetId === `${subA}:sid-dev-1`,
        ),
      );

      // 4. Duplikat jti yang sama lewat form-urlencoded tetap idempoten 200 OK
      const dupRes = await backchannelLogoutPost(
        new NextRequest('https://mysuka.web.id/siska/api/v1/auth/sso/backchannel-logout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: `logout_token=${encodeURIComponent(jwtSid1)}`,
        }),
      );
      assert.equal(dupRes.status, 200);
      const dupBody = await dupRes.json();
      assert.equal(dupBody.status, 'already_processed');
      assert.equal(dupBody.idempotent, true);
      assert.equal(dupBody.revokedCount, 0);

      // 5. Event valid tanpa sid lewat Bearer header mencabut semua sisa sesi mysuka subA (sid-dev-2), tetapi sesi local aman
      const jwtAllSub = rsa.signJwt({
        iss: 'https://mysuka.web.id',
        aud: 'siska',
        sub: subA,
        iat: nowSec,
        exp: nowSec + 60,
        jti: 'bcl-jti-002',
        typ: 'mysuka_backchannel_logout',
      });
      const bclBearerRes = await backchannelLogoutPost(
        new NextRequest('https://mysuka.web.id/siska/api/v1/auth/sso/backchannel-logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${jwtAllSub}` },
        }),
      );
      assert.equal(bclBearerRes.status, 200);
      const bclBearerBody = await bclBearerRes.json();
      assert.equal(bclBearerBody.revokedCount, 1);
      assert.equal(getMockDoc(`siskaSessions/${ssoDevice2.sessionHash}`).revokeReason, 'backchannel_logout');
      assert.equal(getMockDoc(`siskaSessions/${localSession.sessionHash}`).revokedAt, null);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

// ── T5.2: Validasi Status Sesi Pusat (Interval & Operasi Sensitif) ──────────

test('T5.2: Validasi sesi pusat berjalan otomatis sesuai interval 1-5 mnt dan pada operasi sensitif, serta mencabut sesi lokal bila pusat revoked', async () => {
  await withEnv(SSO_PHASE5_ENV, async () => {
    resetMockFirebaseAdmin();

    const sub = 'bbbbbbbb-1111-4222-8333-555555555555';
    const uid = 'uid_sso_central_check';
    const localUid = 'uid_local_central_skip';

    seedMockDocs([
      {
        path: `users/${uid}`,
        data: {
          uid,
          displayName: 'Bima Pelapor',
          email: 'bima@student.uin-suka.ac.id',
          role: 'reporter',
          authSource: 'mysuka',
          mysukaUserId: sub,
          status: 'active',
          isAnonymous: false,
          identityChannel: 'institution',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
      {
        path: `users/${localUid}`,
        data: {
          uid: localUid,
          displayName: 'Admin Lokal Skip Central',
          email: 'admin.skip@siska.test',
          role: 'admin',
          authSource: 'local',
          status: 'active',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
    ]);
    seedMockAuthUser({
      uid: localUid,
      email: 'admin.skip@siska.test',
      customClaims: { role: 'admin' },
    });

    const ssoSess = await createSiskaSession({
      uid,
      role: 'reporter',
      authSource: 'mysuka',
      mysukaUserId: sub,
      mysukaSid: 'sid-cent-1',
    });
    const localSess = await createSiskaSession({
      uid: localUid,
      role: 'admin',
      authSource: 'local',
    });

    let centralActive = true;
    let statusCallCount = 0;
    let activityCallCount = 0;
    let lastStatusPayload = null;

    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => {
      if (url === SSO_PHASE5_ENV.MYSUKA_SESSION_STATUS_URL) {
        statusCallCount += 1;
        lastStatusPayload = JSON.parse(init.body);
        if (!centralActive) {
          return new Response(
            JSON.stringify({ active: false, status: 'revoked' }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({ active: true, status: 'active' }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url === SSO_PHASE5_ENV.MYSUKA_SESSION_ACTIVITY_URL) {
        activityCallCount += 1;
        return new Response(
          JSON.stringify({ ok: true, active: true }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    try {
      // 1. Sesi lokal tidak memanggil central check sama sekali
      const localAdminRes = await adminReconListGet(
        new NextRequest('https://mysuka.web.id/siska/api/v1/admin/sso/reconciliation', {
          headers: { Cookie: `siska_session=${encodeURIComponent(localSess.rawToken)}` },
        }),
        { params: Promise.resolve({}) },
      );
      assert.equal(localAdminRes.status, 200);
      assert.equal(statusCallCount, 0);

      // 2. Operasi non-sensitif dalam interval (< 180s) melewatinya tanpa memanggil pusat
      const recentCheckAt = new Date(Date.now() - 30_000);
      seedMockDocs([
        {
          path: `siskaSessions/${ssoSess.sessionHash}`,
          data: {
            ...getMockDoc(`siskaSessions/${ssoSess.sessionHash}`),
            lastCentralCheckAt: recentCheckAt,
          },
        },
      ]);

      const profFastRes = await profileGet(
        new NextRequest('https://mysuka.web.id/siska/api/v1/profile', {
          headers: { Cookie: `siska_session=${encodeURIComponent(ssoSess.rawToken)}` },
        }),
        { params: Promise.resolve({}) },
      );
      assert.equal(profFastRes.status, 200);
      assert.equal(statusCallCount, 0);

      // 3. Begitu interval (>= 180s) lewat, rute non-sensitif pun memanggil status pusat otomatis
      seedMockDocs([
        {
          path: `siskaSessions/${ssoSess.sessionHash}`,
          data: {
            ...getMockDoc(`siskaSessions/${ssoSess.sessionHash}`),
            lastCentralCheckAt: new Date(Date.now() - 185_000),
          },
        },
      ]);

      const summaryIntervalRes = await reportsSummaryGet(
        new NextRequest('https://mysuka.web.id/siska/api/v1/reports/summary', {
          headers: { Cookie: `siska_session=${encodeURIComponent(ssoSess.rawToken)}` },
        }),
        { params: Promise.resolve({}) },
      );
      assert.equal(summaryIntervalRes.status, 200);
      assert.equal(statusCallCount, 1);
      assert.equal(lastStatusPayload.client_id, 'siska');
      assert.equal(lastStatusPayload.client_secret, SSO_PHASE5_ENV.MYSUKA_CLIENT_SECRET);
      assert.equal(lastStatusPayload.sub, sub);
      assert.equal(lastStatusPayload.sid, 'sid-cent-1');

      // 4. Operasi sensitif (GET /api/v1/reports) memanggil pusat MESKI baru saja dicek (< 5s lalu)
      const reportsSensRes = await reportsGet(
        new NextRequest('https://mysuka.web.id/siska/api/v1/reports', {
          headers: { Cookie: `siska_session=${encodeURIComponent(ssoSess.rawToken)}` },
        }),
        { params: Promise.resolve({}) },
      );
      assert.equal(reportsSensRes.status, 200);
      assert.equal(statusCallCount, 2);

      // 5. Pusat mengembalikan revoked -> operasi berikutnya (cookie & bridge Bearer) ditolak 401, sesi dicabut, cookie dihapus
      centralActive = false;

      // Uji dulu Firebase bridge Bearer token saat pusat revoked
      const bridgeBearer = makeBearerToken({
        uid,
        email: 'bima@student.uin-suka.ac.id',
        role: 'reporter',
        siskaSid: ssoSess.sessionHash,
      });
      const revokedBridgeRes = await messagesPost(
        new NextRequest('https://mysuka.web.id/siska/api/v1/conversations/conv_1/messages', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${bridgeBearer}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ body: 'Halo petugas' }),
        }),
        { params: Promise.resolve({ id: 'conv_1' }) },
      );
      assert.equal(revokedBridgeRes.status, 401);
      assert.equal(revokedBridgeRes.headers.get('x-siska-session-status'), 'session_revoked');
      const revBridgeBody = await revokedBridgeRes.json();
      assert.equal(revBridgeBody.code, 'UNAUTHENTICATED');
      assert.equal(revBridgeBody.reason, 'session_revoked');
      assert.equal(
        getMockDoc(`siskaSessions/${ssoSess.sessionHash}`).revokeReason,
        'central_session_revoked',
      );
      assert.ok(getMockRevokedUids().has(uid));

      // Sesi kedua untuk memverifikasi penolakan cookie & Set-Cookie clear
      const ssoSess2 = await createSiskaSession({
        uid,
        role: 'reporter',
        authSource: 'mysuka',
        mysukaUserId: sub,
        mysukaSid: 'sid-cent-2',
      });
      const revokedCookieRes = await reportsGet(
        new NextRequest('https://mysuka.web.id/siska/api/v1/reports', {
          headers: { Cookie: `siska_session=${encodeURIComponent(ssoSess2.rawToken)}` },
        }),
        { params: Promise.resolve({}) },
      );
      assert.equal(revokedCookieRes.status, 401);
      assert.equal(revokedCookieRes.headers.get('x-siska-session-status'), 'session_revoked');
      assert.equal(
        extractCookieValueFromSetCookies(revokedCookieRes.headers.getSetCookie(), 'siska_session'),
        '',
      );
      const revCookieBody = await revokedCookieRes.json();
      assert.equal(revCookieBody.reason, 'session_revoked');
      assert.ok(
        listMockCollectionDocs('auditEvents').some(
          (a) =>
            a.data.action === 'sso.session_revoked_central' &&
            a.data.targetId === ssoSess2.sessionHash,
        ),
      );
      assert.ok(activityCallCount >= 0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

// ── T5.3: Sinkronisasi Aktivitas Bermakna, Pengecualian Polling, & /auth/activity ──

test('T5.3: Polling unread-count & silent session tidak memperpanjang idle timer, sedangkan aksi manusia & POST /auth/activity memperpanjang dengan throttling & tunduk batas 8 jam', async () => {
  await withEnv(SSO_PHASE5_ENV, async () => {
    resetMockFirebaseAdmin();

    const sub = 'cccccccc-1111-4222-8333-666666666666';
    const uid = 'uid_sso_activity_user';

    seedMockDocs([
      {
        path: `users/${uid}`,
        data: {
          uid,
          displayName: 'Citra Pelapor',
          email: 'citra@student.uin-suka.ac.id',
          role: 'reporter',
          authSource: 'mysuka',
          mysukaUserId: sub,
          status: 'active',
          isAnonymous: false,
          identityChannel: 'institution',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
    ]);

    const sess = await createSiskaSession({
      uid,
      role: 'reporter',
      authSource: 'mysuka',
      mysukaUserId: sub,
      mysukaSid: 'sid-act-1',
    });

    // Atur aktivitas terakhir 15 menit lalu & central sync baru saja terjadi
    const initialLastActivity = new Date(Date.now() - 15 * 60_000);
    const recentSync = new Date(Date.now() - 5_000);
    seedMockDocs([
      {
        path: `siskaSessions/${sess.sessionHash}`,
        data: {
          ...getMockDoc(`siskaSessions/${sess.sessionHash}`),
          lastActivityAt: initialLastActivity,
          lastCentralCheckAt: new Date(),
          centralActivitySyncedAt: recentSync,
        },
      },
    ]);

    let centralActive = true;
    const activityPings = [];
    const originalFetch = globalThis.fetch;

    globalThis.fetch = async (url, init = {}) => {
      if (url === SSO_PHASE5_ENV.MYSUKA_SESSION_STATUS_URL) {
        return new Response(
          JSON.stringify(
            centralActive ? { active: true, status: 'active' } : { active: false, status: 'revoked' },
          ),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url === SSO_PHASE5_ENV.MYSUKA_SESSION_ACTIVITY_URL) {
        activityPings.push(JSON.parse(init.body));
        return new Response(
          JSON.stringify({ ok: true, active: true }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    try {
      // 1. Polling GET /api/v1/notifications/unread-count & GET /api/v1/auth/session?silent=1 TIDAK memperpanjang idle
      const unreadRes = await unreadCountGet(
        new NextRequest('https://mysuka.web.id/siska/api/v1/notifications/unread-count', {
          headers: { Cookie: `siska_session=${encodeURIComponent(sess.rawToken)}` },
        }),
        { params: Promise.resolve({}) },
      );
      assert.equal(unreadRes.status, 200);
      assert.equal(
        new Date(getMockDoc(`siskaSessions/${sess.sessionHash}`).lastActivityAt).getTime(),
        initialLastActivity.getTime(),
      );
      assert.equal(activityPings.length, 0);

      const silentSessRes = await authSessionGet(
        new NextRequest('https://mysuka.web.id/siska/api/v1/auth/session?silent=1', {
          headers: { Cookie: `siska_session=${encodeURIComponent(sess.rawToken)}` },
        }),
      );
      assert.equal(silentSessRes.status, 200);
      assert.equal(
        new Date(getMockDoc(`siskaSessions/${sess.sessionHash}`).lastActivityAt).getTime(),
        initialLastActivity.getTime(),
      );
      assert.equal(activityPings.length, 0);

      // Karena tidak ada aktivitas bermakna sejak initialLastActivity, tepat lewat 30 menit -> idle expired
      await assert.rejects(
        () =>
          verifySiskaSessionToken(sess.rawToken, {
            now: new Date(initialLastActivity.getTime() + 30 * 60_000 + 1000),
            requestId: 'req_idle_check_1',
          }),
        (err) =>
          err instanceof ApiError &&
          err.status === 401 &&
          err.reason === 'session_idle_expired',
      );
      assert.ok(
        listMockCollectionDocs('auditEvents').some(
          (a) =>
            a.data.action === 'sso.session_idle_expired' &&
            a.data.targetId === sess.sessionHash,
        ),
      );

      // Buat sesi baru untuk menguji aktivitas manusia + throttling + POST /api/v1/auth/activity
      const sess2 = await createSiskaSession({
        uid,
        role: 'reporter',
        authSource: 'mysuka',
        mysukaUserId: sub,
        mysukaSid: 'sid-act-2',
      });
      const oldAct = new Date(Date.now() - 20 * 60_000);
      seedMockDocs([
        {
          path: `siskaSessions/${sess2.sessionHash}`,
          data: {
            ...getMockDoc(`siskaSessions/${sess2.sessionHash}`),
            lastActivityAt: oldAct,
            centralActivitySyncedAt: new Date(Date.now() - 60_000), // melewati throttle 45s
          },
        },
      ]);

      // 2. Interaksi manusia (GET /api/v1/reports) memperpanjang idle timer & mengirim sinkronisasi pusat
      const reportsActRes = await reportsGet(
        new NextRequest('https://mysuka.web.id/siska/api/v1/reports', {
          headers: { Cookie: `siska_session=${encodeURIComponent(sess2.rawToken)}` },
        }),
        { params: Promise.resolve({}) },
      );
      assert.equal(reportsActRes.status, 200);
      const updatedActMs = new Date(
        getMockDoc(`siskaSessions/${sess2.sessionHash}`).lastActivityAt,
      ).getTime();
      assert.ok(updatedActMs > oldAct.getTime());
      assert.equal(activityPings.length, 1);
      assert.equal(activityPings[0].sub, sub);
      assert.equal(activityPings[0].sid, 'sid-act-2');
      assert.equal(activityPings[0].source, 'siska');

      // 3. Request kedua dalam jendela throttle (< 45s) memperbarui DB idle, tetapi tidak menembak endpoint pusat ganda
      const summaryThrottleRes = await reportsSummaryGet(
        new NextRequest('https://mysuka.web.id/siska/api/v1/reports/summary', {
          headers: { Cookie: `siska_session=${encodeURIComponent(sess2.rawToken)}` },
        }),
        { params: Promise.resolve({}) },
      );
      assert.equal(summaryThrottleRes.status, 200);
      assert.equal(activityPings.length, 1);

      // 4. POST /api/v1/auth/activity menuntut CSRF & mengabaikan timestamp palsu dari browser
      const csrfFailActRes = await authActivityPost(
        new NextRequest('https://mysuka.web.id/siska/api/v1/auth/activity', {
          method: 'POST',
          headers: { Cookie: `siska_session=${encodeURIComponent(sess2.rawToken)}` },
        }),
      );
      assert.equal(csrfFailActRes.status, 403);

      const beforeActReqMs = Date.now();
      const spoofedBodyActRes = await authActivityPost(
        new NextRequest('https://mysuka.web.id/siska/api/v1/auth/activity', {
          method: 'POST',
          headers: {
            Cookie: `siska_session=${encodeURIComponent(sess2.rawToken)}`,
            Origin: 'https://mysuka.web.id',
            'X-Requested-With': 'XMLHttpRequest',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            occurredAt: '2099-01-01T00:00:00Z',
            timestamp: 9999999999999,
          }),
        }),
      );
      assert.equal(spoofedBodyActRes.status, 200);
      const actJson = await spoofedBodyActRes.json();
      assert.equal(actJson.active, true);
      assert.equal(actJson.authSource, 'mysuka');
      assert.equal(actJson.centralSynced, true);
      assert.ok(actJson.remainingIdleSeconds > 0 && actJson.remainingIdleSeconds <= 1800);
      assert.equal(activityPings.length, 2);

      // Pastikan server memakai jam server, BUKAN tahun 2099 dari browser
      const pingTimestampMs = new Date(activityPings[1].occurred_at).getTime();
      assert.ok(pingTimestampMs >= beforeActReqMs - 1000);
      assert.ok(pingTimestampMs < Date.UTC(2030, 0, 1));

      // 5. Jika batas absolut 8 jam terlewati, POST /api/v1/auth/activity tetap ditolak 401
      seedMockDocs([
        {
          path: `siskaSessions/${sess2.sessionHash}`,
          data: {
            ...getMockDoc(`siskaSessions/${sess2.sessionHash}`),
            lastActivityAt: new Date(),
            expiresAt: new Date(Date.now() - 1000),
          },
        },
      ]);
      const expiredAbsRes = await authActivityPost(
        new NextRequest('https://mysuka.web.id/siska/api/v1/auth/activity', {
          method: 'POST',
          headers: {
            Cookie: `siska_session=${encodeURIComponent(sess2.rawToken)}`,
            Origin: 'https://mysuka.web.id',
            'X-Requested-With': 'XMLHttpRequest',
          },
        }),
      );
      assert.equal(expiredAbsRes.status, 401);
      const expAbsBody = await expiredAbsRes.json();
      assert.equal(expAbsBody.reason, 'session_absolute_expired');
      assert.equal(
        extractCookieValueFromSetCookies(expiredAbsRes.headers.getSetCookie(), 'siska_session'),
        '',
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

// ── T6.1: Invariant Isolasi Jalur Anonymous vs SSO (Integration §11) ────────

test('T6.1: Jalur anonim terisolasi ketat dari JIT SSO, rekonsiliasi admin, back-channel logout, downgrade auth, dan cleanup storage klien', async () => {
  await withEnv(SSO_PHASE5_ENV, async () => {
    resetMockFirebaseAdmin();
    clearJwksCache();

    const anonUid = 'uid_anon_reporter_1';
    const sharedEmail = 'anon.alias@student.uin-suka.ac.id';
    const subNew = 'dddddddd-1111-4222-8333-777777777777';

    // Seed identitas & laporan anonim
    seedMockDocs([
      {
        path: `users/${anonUid}`,
        data: {
          uid: anonUid,
          displayName: 'Pelapor Anonim 01',
          email: sharedEmail,
          role: 'reporter',
          status: 'active',
          isAnonymous: true,
          identityChannel: 'anonymous',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
      {
        path: 'reports/rep_anon_001',
        data: {
          reporterId: anonUid,
          category: 'pelecehan',
          description: 'Laporan jalur anonim rahasia',
          status: 'submitted',
          isAnonymous: true,
          identityChannel: 'anonymous',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
      {
        path: 'ssoReconciliationQueue/recon_anon_attempt',
        data: {
          mysukaUserId: 'eeeeeeee-1111-4222-8333-888888888888',
          email: sharedEmail,
          displayName: 'Upaya Link Anonim',
          nimNip: null,
          candidateUids: [anonUid],
          reason: 'email_conflict',
          status: 'pending',
          resolvedBy: null,
          resolvedUid: null,
          resolvedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
    ]);

    // 1. JIT provisioning tidak boleh auto-link atau menganggap akun anonim sebagai kandidat konflik rekonsiliasi
    const jitRes = await resolveOrProvisionMysukaUser(
      {
        iss: 'https://mysuka.web.id',
        aud: 'siska',
        sub: subNew,
        iat: 1796227200,
        exp: 1796227260,
        jti: 'jti-anon-iso-1',
        typ: 'mysuka_sso',
        service_id: 'siska',
        sid: 'sid-iso-1',
        profile: {
          nim_nip: '22106050888',
          email: sharedEmail,
          name: 'Dian Mahasiswa SSO',
          role: 'MAHASISWA',
          faculty: 'Sains dan Teknologi',
          department: 'TI',
          status: 'active',
          photo_url: null,
        },
      },
      'req_anon_iso_1',
    );
    assert.equal(jitRes.provisioned, true);
    assert.notEqual(jitRes.uid, anonUid);
    assert.equal(jitRes.profile.isAnonymous ?? false, false);
    assert.equal(getMockDoc(`users/${jitRes.uid}`).identityChannel, 'institution');
    assert.equal(getMockDoc(`users/${anonUid}`).mysukaUserId ?? null, null);
    assert.equal(getMockDoc(`users/${anonUid}`).isAnonymous, true);

    // 2. Admin rekonsiliasi dilarang (403) menautkan identitas SSO ke akun bertipe anonim
    const adminCaller = {
      uid: 'admin_iso_1',
      email: 'admin.iso@siska.test',
      role: 'admin',
      claimVerified: true,
    };
    await assert.rejects(
      () =>
        linkSsoReconciliationAccount(
          adminCaller,
          'recon_anon_attempt',
          { targetUid: anonUid },
          'req_anon_link_block',
        ),
      (err) => err instanceof ApiError && err.status === 403,
    );

    // 3. Global back-channel logout mencabut sesi SSO tetapi TIDAK menyentuh laporan/identitas anonim
    const rsa = createRsaSigner('mysuka-iso-bcl');
    const ssoSess = await createSiskaSession({
      uid: jitRes.uid,
      role: 'reporter',
      authSource: 'mysuka',
      mysukaUserId: subNew,
      mysukaSid: 'sid-iso-1',
    });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      if (url === SSO_PHASE5_ENV.MYSUKA_JWKS_URL) {
        return new Response(JSON.stringify({ keys: [rsa.jwk] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    try {
      const nowSec = Math.floor(Date.now() / 1000);
      const bclJwt = rsa.signJwt({
        iss: 'https://mysuka.web.id',
        aud: 'siska',
        sub: subNew,
        iat: nowSec,
        exp: nowSec + 60,
        jti: 'jti-iso-bcl-1',
        typ: 'mysuka_backchannel_logout',
      });
      const bclRes = await backchannelLogoutPost(
        new NextRequest('https://mysuka.web.id/siska/api/v1/auth/sso/backchannel-logout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ logout_token: bclJwt }),
        }),
      );
      assert.equal(bclRes.status, 200);
      assert.equal(getMockDoc(`siskaSessions/${ssoSess.sessionHash}`).revokeReason, 'backchannel_logout');

      // Laporan & akun anonim 100% utuh
      const anonReport = getMockDoc('reports/rep_anon_001');
      assert.equal(anonReport.reporterId, anonUid);
      assert.equal(anonReport.isAnonymous, true);
      assert.equal(anonReport.identityChannel, 'anonymous');

      // 4. Cookie SSO yang sudah dicabut TIDAK pernah ter-downgrade ke Bearer token (meskipun header Authorization ada) maupun anonim
      await assert.rejects(
        () =>
          verifyRequestAuth(
            new NextRequest('https://mysuka.web.id/siska/api/v1/reports', {
              headers: {
                Cookie: `siska_session=${encodeURIComponent(ssoSess.rawToken)}`,
                Authorization: `Bearer ${makeBearerToken({
                  uid: anonUid,
                  email: sharedEmail,
                  role: 'reporter',
                })}`,
              },
            }),
            { enforceCsrf: false },
          ),
        (err) => err instanceof ApiError && err.status === 401,
      );
    } finally {
      globalThis.fetch = originalFetch;
    }

    // 5. Cleanup storage klien hanya menghapus key privat SSO UID terkait & mempertahankan data anonim
    const mockSessionMap = new Map([
      [`siska-ai-chat:${jitRes.uid}`, '{"messages":["privat"]}'],
      [`siska_ai_chat_${jitRes.uid}`, 'legacy-privat'],
      [`siska-sso-private:${jitRes.uid}`, 'meta'],
      ['siska-anon:draft-report-1', '{"draft":"rahasiaku"}'],
      ['siska_anon_session', 'anon-token-xyz'],
      ['siska-ai-chat:other_uid', 'keep-other-user'],
    ]);
    const mockLocalMap = new Map([
      [`siska-sso-private:${jitRes.uid}`, 'local-meta'],
      ['siska-anon:profile', 'anon-local'],
    ]);

    const removed = clearPrivateSsoClientStorage(jitRes.uid, {
      sessionStorage: { removeItem: (k) => mockSessionMap.delete(k) },
      localStorage: { removeItem: (k) => mockLocalMap.delete(k) },
    });
    assert.ok(removed.includes(`siska-ai-chat:${jitRes.uid}`));
    assert.equal(mockSessionMap.has(`siska-ai-chat:${jitRes.uid}`), false);
    assert.equal(mockSessionMap.has(`siska_ai_chat_${jitRes.uid}`), false);
    assert.equal(mockSessionMap.has(`siska-sso-private:${jitRes.uid}`), false);
    assert.equal(mockSessionMap.get('siska-anon:draft-report-1'), '{"draft":"rahasiaku"}');
    assert.equal(mockSessionMap.get('siska_anon_session'), 'anon-token-xyz');
    assert.equal(mockSessionMap.get('siska-ai-chat:other_uid'), 'keep-other-user');
    assert.equal(mockLocalMap.has(`siska-sso-private:${jitRes.uid}`), false);
    assert.equal(mockLocalMap.get('siska-anon:profile'), 'anon-local');
  });
});
