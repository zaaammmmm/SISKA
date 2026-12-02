/**
 * SISKA — Automated Verification Suite for My-SUKA SSO Phase 3 & Phase 4
 * Covers T3.1–T3.2 (JIT Provisioning, Atomic Mapping, Anti-Auto-Link, Admin Reconciliation)
 * and T4.1–T4.5 (Server Session Store, Cookies, Launch, /sso-callback, Local Session/Logout,
 * Firebase Bridge, Unified Auth + CSRF, Non-Polling Activity, & Registration Rollout Flag).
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
  setSimulateNextCommitFailure,
  seedMockAuthUser,
  getMockAuthUser,
  listMockAuthUsers,
  getMockCustomClaims,
  getMockRevokedUids,
} from '../firebase-admin-mock.mjs';

import { ApiError } from '@/server/errors/api-error';
import { clearJwksCache } from '@/server/sso/jwt-verifier';
import {
  SsoReconciliationRequiredError,
  resolveOrProvisionMysukaUser,
  listSsoReconciliations,
  linkSsoReconciliationAccount,
} from '@/server/services/sso-identity.service';
import {
  createSiskaSession,
  verifySiskaSessionToken,
  rotateSiskaSession,
  revokeMysukaSessionsBySubject,
  parseCookieHeader,
} from '@/server/sso/session.service';
import { computePkceS256Challenge, sha256Hex } from '@/server/sso/transaction.service';
import { assertValidCsrfRequest } from '@/server/sso/csrf';
import { resolveMysukaSsoConfig } from '@/server/sso/config';

import { GET as ssoLaunchGet } from '@/app/api/v1/auth/sso/launch/route';
import { GET as ssoCallbackGet } from '@/app/sso-callback/route';
import { GET as authSessionGet } from '@/app/api/v1/auth/session/route';
import { POST as localSessionPost } from '@/app/api/v1/auth/local/session/route';
import { POST as localLogoutPost } from '@/app/api/v1/auth/local/logout/route';
import { POST as firebaseBridgePost } from '@/app/api/v1/auth/firebase-bridge/route';
import { GET as adminReconListGet } from '@/app/api/v1/admin/sso/reconciliation/route';
import { POST as adminReconLinkPost } from '@/app/api/v1/admin/sso/reconciliation/[id]/link/route';
import { GET as reportsGet, POST as reportsPost } from '@/app/api/v1/reports/route';
import { GET as unreadCountGet } from '@/app/api/v1/notifications/unread-count/route';
import { POST as profilePost } from '@/app/api/v1/profile/route';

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
    signJwt(payload) {
      const header = { alg: 'RS256', typ: 'JWT', kid };
      const headerB64 = Buffer.from(JSON.stringify(header), 'utf8').toString('base64url');
      const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
      const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'ascii');
      const signature = sign('RSA-SHA256', signingInput, privateKey).toString('base64url');
      return `${headerB64}.${payloadB64}.${signature}`;
    },
  };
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

function makeVerifiedHandoffJwt(overrides = {}) {
  const profileOverrides = overrides.profile ?? {};
  return {
    iss: 'https://mysuka.web.id',
    aud: 'siska',
    sub: '11111111-2222-4333-8444-555555555555',
    iat: 1796227200,
    exp: 1796227260,
    jti: 'jti-jit-001',
    typ: 'mysuka_sso',
    service_id: 'siska',
    sid: 'sid-001',
    ...overrides,
    profile: {
      nim_nip: '22106050099',
      email: 'sari@student.uin-suka.ac.id',
      name: 'Sari Mahasiswa',
      role: 'STAF',
      faculty: 'Ushuluddin',
      department: 'Ilmu Al-Quran',
      status: 'active',
      photo_url: 'https://mysuka.web.id/photos/sari.webp',
      ...profileOverrides,
    },
  };
}

const ADMIN_CALLER = {
  uid: 'admin_local_1',
  email: 'admin@siska.test',
  role: 'admin',
  claimVerified: true,
};

const REPORTER_CALLER = {
  uid: 'reporter_local_1',
  email: 'rep@siska.test',
  role: 'reporter',
  claimVerified: true,
};

const SSO_BASE_ENV = {
  NODE_ENV: 'test',
  MYSUKA_ISSUER: 'https://mysuka.web.id',
  MYSUKA_CLIENT_ID: 'siska',
  MYSUKA_CLIENT_SECRET: 'siska-test-secret-001',
  MYSUKA_CALLBACK_URL: 'https://mysuka.web.id/siska/sso-callback',
  MYSUKA_JWKS_URL: 'https://mysuka.web.id/.well-known/jwks.json',
  MYSUKA_DASHBOARD_URL: '/siska/dashboard',
  MYSUKA_PORTAL_DASHBOARD_URL: 'https://mysuka.web.id/dashboard',
  MYSUKA_LAUNCH_URL: 'https://mysuka.web.id/api/sso/launch',
  MYSUKA_EXCHANGE_URL: 'https://mysuka.web.id/api/sso/exchange',
  ALLOW_LOCAL_REPORTER_REGISTRATION: 'false',
  ALLOW_LOCAL_REPORTER_LOGIN: 'false',
};

// ── T3.1: JIT Provisioning, Pemetaan 1-to-1, Anti-Auto-Link, & Race Cleanup ──

test('T3.1: JIT provisioning membuat tepat 1 akun/mapping tanpa menyalin role global, menjaga role lokal, & kompensasi race', async () => {
  resetMockFirebaseAdmin();
  const sub = '11111111-2222-4333-8444-555555555555';
  const jwt1 = makeVerifiedHandoffJwt({ sub, profile: { role: 'ADMIN' } });

  // 1. Login pertama membuat user baru tanpa password, role lokal tetap 'reporter'
  const first = await resolveOrProvisionMysukaUser(jwt1, 'req_jit_1', {
    now: new Date('2026-12-02T10:00:00Z'),
  });
  assert.equal(first.provisioned, true);
  assert.equal(first.role, 'reporter');
  assert.equal(first.authSource, 'mysuka');
  assert.equal(listMockAuthUsers().length, 1);
  assert.deepEqual(getMockCustomClaims(first.uid), { role: 'reporter' });

  const mapping = getMockDoc(`mysukaIdentityMappings/${sub}`);
  assert.equal(mapping.firebaseUid, first.uid);

  const userDoc = getMockDoc(`users/${first.uid}`);
  assert.equal(userDoc.role, 'reporter');
  assert.equal(userDoc.mysukaUserId, sub);
  assert.equal(userDoc.authSource, 'mysuka');
  assert.equal(userDoc.nimNip, '22106050099');

  const audits = listMockCollectionDocs('auditEvents');
  assert.ok(audits.some((a) => a.data.action === 'sso.jit_provisioned' && a.data.targetId === first.uid));

  // 2. Simulasi admin menaikkan role lokal ke 'admin' — login ke-2 TIDAK boleh menimpa role lokal
  seedMockDocs([
    {
      path: `users/${first.uid}`,
      data: { ...userDoc, role: 'admin' },
    },
  ]);

  const jwt2 = makeVerifiedHandoffJwt({
    sub,
    profile: {
      role: 'MAHASISWA',
      name: 'Sari Terbaru',
      faculty: 'Syariah',
    },
  });
  const second = await resolveOrProvisionMysukaUser(jwt2, 'req_jit_2', {
    now: new Date('2026-12-02T10:05:00Z'),
  });
  assert.equal(second.provisioned, false);
  assert.equal(second.uid, first.uid);
  assert.equal(second.role, 'admin');
  assert.equal(listMockAuthUsers().length, 1);
  assert.equal(getMockDoc(`users/${first.uid}`).displayName, 'Sari Terbaru');
  assert.equal(getMockDoc(`users/${first.uid}`).role, 'admin');

  // 3. Akun lokal status=disabled ditolak meskipun token IdP active
  seedMockDocs([
    {
      path: `users/${first.uid}`,
      data: { ...getMockDoc(`users/${first.uid}`), status: 'disabled' },
    },
  ]);
  await assert.rejects(
    () => resolveOrProvisionMysukaUser(jwt2, 'req_jit_disabled'),
    (err) => err instanceof ApiError && err.status === 403,
  );

  // 4. Kegagalan transaksi saat JIT melakukan compensating delete Auth user agar tidak ada yatim
  const subRace = '22222222-3333-4444-8555-666666666666';
  const authCountBefore = listMockAuthUsers().length;
  setSimulateNextCommitFailure(true);
  await assert.rejects(() =>
    resolveOrProvisionMysukaUser(
      makeVerifiedHandoffJwt({
        sub: subRace,
        profile: { email: 'race@student.uin-suka.ac.id' },
      }),
      'req_jit_race_fail',
    ),
  );
  assert.equal(listMockAuthUsers().length, authCountBefore);
});

// ── T3.1 Anti-Auto-Link & T3.2 Endpoint Rekonsiliasi Admin ─────────────────

test('T3.1 & T3.2: Konflik email tidak auto-link, ditahan ke antrean, lalu di-link admin tanpa merusak data lama', async () => {
  await withEnv(SSO_BASE_ENV, async () => {
    resetMockFirebaseAdmin();

    const legacyUid = 'legacy_user_001';
    const sub = '33333333-4444-4555-8666-777777777777';
    seedMockAuthUser({
      uid: legacyUid,
      email: 'citra@uin-suka.ac.id',
      displayName: 'Citra Lama',
    });
    seedMockDocs([
      {
        path: `users/${ADMIN_CALLER.uid}`,
        data: {
          uid: ADMIN_CALLER.uid,
          displayName: 'Admin SISKA',
          email: ADMIN_CALLER.email,
          role: 'admin',
          status: 'active',
          createdAt: new Date('2026-01-01T00:00:00Z'),
          updatedAt: new Date('2026-01-01T00:00:00Z'),
        },
      },
      {
        path: `users/${legacyUid}`,
        data: {
          uid: legacyUid,
          displayName: 'Citra Lama',
          email: 'citra@uin-suka.ac.id',
          role: 'admin',
          status: 'active',
          createdAt: new Date('2026-01-01T00:00:00Z'),
          updatedAt: new Date('2026-01-01T00:00:00Z'),
        },
      },
      {
        path: 'reports/SK-2601-0101',
        data: {
          reporterId: legacyUid,
          category: 'Pelecehan',
          description: 'Laporan lama tetap utuh',
          status: 'under_review',
          createdAt: new Date('2026-01-02T00:00:00Z'),
          updatedAt: new Date('2026-01-02T00:00:00Z'),
        },
      },
    ]);

    const conflictJwt = makeVerifiedHandoffJwt({
      sub,
      profile: {
        email: 'citra@uin-suka.ac.id',
        name: 'Citra SSO',
        role: 'MAHASISWA',
      },
    });

    // 1. Login SSO pertama ditolak aman & tidak membuat mapping maupun akun duplikat
    await assert.rejects(
      () => resolveOrProvisionMysukaUser(conflictJwt, 'req_conflict_1'),
      (err) => err instanceof SsoReconciliationRequiredError && err.status === 409,
    );
    assert.equal(getMockDoc(`mysukaIdentityMappings/${sub}`), null);
    assert.equal(listMockAuthUsers().length, 1);

    const queueDocs = listMockCollectionDocs('ssoReconciliationQueue');
    assert.equal(queueDocs.length, 1);
    assert.equal(queueDocs[0].data.status, 'pending');
    assert.deepEqual(queueDocs[0].data.candidateUids, [legacyUid]);

    // 2. Non-admin dilarang melihat atau menautkan rekonsiliasi
    await assert.rejects(
      () => listSsoReconciliations(REPORTER_CALLER, { cursor: null, limit: 20 }),
      (err) => err instanceof ApiError && err.status === 403,
    );
    await assert.rejects(
      () =>
        linkSsoReconciliationAccount(
          REPORTER_CALLER,
          queueDocs[0].id,
          { targetUid: legacyUid },
          'req_recon_forbid',
        ),
      (err) => err instanceof ApiError && err.status === 403,
    );

    // 3. Admin memanggil route GET /api/v1/admin/sso/reconciliation dan POST .../link
    const adminBearer = makeBearerToken({
      uid: ADMIN_CALLER.uid,
      email: ADMIN_CALLER.email,
      role: 'admin',
    });

    const listRes = await adminReconListGet(
      new NextRequest('https://mysuka.web.id/siska/api/v1/admin/sso/reconciliation?status=pending', {
        method: 'GET',
        headers: { Authorization: `Bearer ${adminBearer}` },
      }),
      { params: Promise.resolve({}) },
    );
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.equal(listJson.items.length, 1);
    assert.equal(listJson.items[0].id, queueDocs[0].id);

    const linkRes = await adminReconLinkPost(
      new NextRequest(
        `https://mysuka.web.id/siska/api/v1/admin/sso/reconciliation/${queueDocs[0].id}/link`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminBearer}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ targetUid: legacyUid }),
        },
      ),
      { params: Promise.resolve({ id: queueDocs[0].id }) },
    );
    assert.equal(linkRes.status, 200);
    const linkJson = await linkRes.json();
    assert.equal(linkJson.status, 'linked');
    assert.equal(linkJson.resolvedUid, legacyUid);

    // Role lokal & data laporan lama tetap utuh
    assert.equal(getMockDoc(`users/${legacyUid}`).role, 'admin');
    assert.equal(getMockDoc(`users/${legacyUid}`).mysukaUserId, sub);
    assert.equal(getMockDoc('reports/SK-2601-0101').reporterId, legacyUid);

    // 4. Login SSO berikutnya langsung masuk ke legacyUid dengan role lokal tetap 'admin'
    const loggedIn = await resolveOrProvisionMysukaUser(conflictJwt, 'req_post_recon');
    assert.equal(loggedIn.uid, legacyUid);
    assert.equal(loggedIn.role, 'admin');
    assert.equal(loggedIn.provisioned, false);

    // 5. Mencoba link ulang antrean yang sudah linked ditolak 409
    const relinkRes = await adminReconLinkPost(
      new NextRequest(
        `https://mysuka.web.id/siska/api/v1/admin/sso/reconciliation/${queueDocs[0].id}/link`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminBearer}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ targetUid: legacyUid }),
        },
      ),
      { params: Promise.resolve({ id: queueDocs[0].id }) },
    );
    assert.equal(relinkRes.status, 409);
  });
});

// ── T4.1: Server Session Store, Timeout, Rotation, & Revokasi per Subject ──

test('T4.1: Sesi server menyimpan hash token, menegakkan idle 30m / max 8h, rotasi, dan revokasi SSO tanpa mengganggu sesi lokal', async () => {
  resetMockFirebaseAdmin();
  const uid = 'user_sess_1';
  const sub = '44444444-5555-4666-8777-888888888888';

  seedMockDocs([
    {
      path: `users/${uid}`,
      data: {
        uid,
        displayName: 'User Sesi',
        email: 'user@uin-suka.ac.id',
        role: 'reporter',
        status: 'active',
        createdAt: new Date('2026-12-01T00:00:00Z'),
        updatedAt: new Date('2026-12-01T00:00:00Z'),
      },
    },
  ]);

  const t0 = new Date('2026-12-02T10:00:00Z');
  const ssoSess1 = await createSiskaSession({
    uid,
    role: 'reporter',
    authSource: 'mysuka',
    mysukaUserId: sub,
    mysukaSid: 'sid-A',
    now: t0,
  });
  const ssoSess2 = await createSiskaSession({
    uid,
    role: 'reporter',
    authSource: 'mysuka',
    mysukaUserId: sub,
    mysukaSid: 'sid-B',
    now: t0,
  });
  const localSess = await createSiskaSession({
    uid,
    role: 'admin',
    authSource: 'local',
    now: t0,
  });

  // Raw token tidak tersimpan langsung di Firestore
  assert.equal(getMockDoc(`siskaSessions/${ssoSess1.rawToken}`), null);
  assert.ok(getMockDoc(`siskaSessions/${ssoSess1.sessionHash}`));

  // Verifikasi masih aktif di menit ke-20
  const verified20m = await verifySiskaSessionToken(ssoSess1.rawToken, {
    now: new Date(t0.getTime() + 20 * 60_000),
    touchActivity: true,
  });
  assert.equal(verified20m.session.authSource, 'mysuka');

  // Idle timeout 30 menit terhitung dari touch terakhir (menit ke-51 -> ditolak)
  await assert.rejects(
    () =>
      verifySiskaSessionToken(ssoSess1.rawToken, {
        now: new Date(t0.getTime() + 51 * 60_000),
      }),
    (err) => err instanceof ApiError && err.status === 401,
  );

  // Absolute lifetime 8 jam memutus sesi lokal maupun SSO meskipun tidak idle
  await assert.rejects(
    () =>
      verifySiskaSessionToken(localSess.rawToken, {
        now: new Date(t0.getTime() + 8 * 3600_000 + 1000),
      }),
    (err) => err instanceof ApiError && err.status === 401,
  );

  // Rotasi sesi menandai sesi lama sebagai revoked & menerbitkan token baru
  const activeSso = await createSiskaSession({
    uid,
    role: 'reporter',
    authSource: 'mysuka',
    mysukaUserId: sub,
    mysukaSid: 'sid-C',
    now: t0,
  });
  const rotated = await rotateSiskaSession(activeSso.rawToken, {
    now: new Date(t0.getTime() + 60_000),
  });
  assert.equal(rotated.session.rotatedFrom, activeSso.sessionHash);
  assert.equal(getMockDoc(`siskaSessions/${activeSso.sessionHash}`).revokeReason, 'rotated');

  // Revokasi per sid hanya mencabut sid terkait, tidak menyentuh local session
  const freshLocal = await createSiskaSession({
    uid,
    role: 'admin',
    authSource: 'local',
    now: t0,
  });
  const revBySid = await revokeMysukaSessionsBySubject({
    mysukaUserId: sub,
    mysukaSid: 'sid-B',
    reason: 'backchannel_logout',
    now: new Date(t0.getTime() + 120_000),
  });
  assert.equal(revBySid.revokedCount, 1);
  assert.ok(getMockRevokedUids().has(uid));
  assert.equal(getMockDoc(`siskaSessions/${ssoSess2.sessionHash}`).revokeReason, 'backchannel_logout');
  assert.equal(getMockDoc(`siskaSessions/${rotated.sessionHash}`).revokedAt, null);
  assert.equal(getMockDoc(`siskaSessions/${freshLocal.sessionHash}`).revokedAt, null);
});

// ── T4.2–T4.5: Alur End-to-End Launch, /sso-callback, Bridge, Local Auth, & Unified Auth + CSRF ──

test('T4.2–T4.5: Launch → Callback → Cookie Session → Bridge → Unified Auth + CSRF → Polling Exemption → Local Logout', async () => {
  await withEnv(SSO_BASE_ENV, async () => {
    resetMockFirebaseAdmin();
    clearJwksCache();

    const rsa = createRsaSigner('mysuka-e2e-key');
    const sub = '55555555-6666-4777-8888-999999999999';
    const originalFetch = globalThis.fetch;
    let capturedExchangeBody = null;

    globalThis.fetch = async (url, init = {}) => {
      if (url === 'https://mysuka.web.id/api/sso/exchange') {
        capturedExchangeBody = JSON.parse(init.body);
        const nowSec = Math.floor(Date.now() / 1000);
        const handoffJwt = rsa.signJwt({
          iss: 'https://mysuka.web.id',
          aud: 'siska',
          sub,
          iat: nowSec,
          exp: nowSec + 60,
          jti: `jti-cb-${Math.random().toString(36).slice(2)}`,
          typ: 'mysuka_sso',
          service_id: 'siska',
          sid: 'sid-e2e-1',
          profile: {
            nim_nip: '22106050123',
            email: 'budi@student.uin-suka.ac.id',
            name: 'Budi Pelapor',
            role: 'MAHASISWA',
            faculty: 'Sains dan Teknologi',
            department: 'Teknik Informatika',
            status: 'active',
            photo_url: null,
          },
        });
        return new Response(
          JSON.stringify({
            token_type: 'Bearer',
            access_token: handoffJwt,
            expires_in: 60,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url === 'https://mysuka.web.id/.well-known/jwks.json') {
        return new Response(JSON.stringify({ keys: [rsa.jwk] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      throw new Error(`Unexpected fetch URL in test: ${url}`);
    };

    try {
      // 1. GET /api/v1/auth/sso/launch
      const launchRes = await ssoLaunchGet(
        new NextRequest('https://mysuka.web.id/siska/api/v1/auth/sso/launch'),
      );
      assert.equal(launchRes.status, 302);
      const launchLocation = new URL(launchRes.headers.get('location'));
      assert.equal(launchLocation.origin + launchLocation.pathname, 'https://mysuka.web.id/api/sso/launch');
      assert.equal(launchLocation.searchParams.get('app'), 'siska');
      const state = launchLocation.searchParams.get('state');
      const codeChallenge = launchLocation.searchParams.get('code_challenge');
      assert.ok(state);
      assert.ok(codeChallenge);

      const txCookie = extractCookieValueFromSetCookies(
        launchRes.headers.getSetCookie(),
        'siska_sso_tx',
      );
      assert.ok(txCookie);

      // 2. GET /siska/sso-callback
      const callbackRes = await ssoCallbackGet(
        new NextRequest(
          `https://mysuka.web.id/siska/sso-callback?code=AUTH_CODE_XYZ&state=${encodeURIComponent(state)}`,
          { headers: { Cookie: `siska_sso_tx=${encodeURIComponent(txCookie)}` } },
        ),
      );
      assert.equal(callbackRes.status, 302);
      assert.equal(callbackRes.headers.get('location'), 'https://mysuka.web.id/siska/dashboard');
      assert.equal(callbackRes.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(callbackRes.headers.get('cache-control'), 'no-store, max-age=0');
      assert.equal(
        computePkceS256Challenge(capturedExchangeBody.code_verifier),
        codeChallenge,
      );

      const cbCookies = callbackRes.headers.getSetCookie();
      assert.equal(extractCookieValueFromSetCookies(cbCookies, 'siska_sso_tx'), '');
      const ssoSessionCookie = extractCookieValueFromSetCookies(cbCookies, 'siska_session');
      assert.ok(ssoSessionCookie);

      // 3. GET /api/v1/auth/session tidak boleh mengubah lastActivityAt
      const sessHash = sha256Hex(ssoSessionCookie);
      const staleTime = new Date(Date.now() - 5 * 60_000);
      seedMockDocs([
        {
          path: `siskaSessions/${sessHash}`,
          data: {
            ...getMockDoc(`siskaSessions/${sessHash}`),
            lastActivityAt: staleTime,
          },
        },
      ]);

      const infoRes = await authSessionGet(
        new NextRequest('https://mysuka.web.id/siska/api/v1/auth/session', {
          headers: { Cookie: `siska_session=${encodeURIComponent(ssoSessionCookie)}` },
        }),
      );
      assert.equal(infoRes.status, 200);
      const infoJson = await infoRes.json();
      assert.equal(infoJson.authenticated, true);
      assert.equal(infoJson.authSource, 'mysuka');
      assert.equal(infoJson.profile.role, 'reporter');
      assert.equal(
        new Date(getMockDoc(`siskaSessions/${sessHash}`).lastActivityAt).getTime(),
        staleTime.getTime(),
      );

      // 4. GET /api/v1/notifications/unread-count (polling 20 dtk) TIDAK boleh memajukan lastActivityAt
      const unreadRes = await unreadCountGet(
        new NextRequest('https://mysuka.web.id/siska/api/v1/notifications/unread-count', {
          headers: { Cookie: `siska_session=${encodeURIComponent(ssoSessionCookie)}` },
        }),
        { params: Promise.resolve({}) },
      );
      assert.equal(unreadRes.status, 200);
      assert.equal(
        new Date(getMockDoc(`siskaSessions/${sessHash}`).lastActivityAt).getTime(),
        staleTime.getTime(),
      );

      // 5. GET /api/v1/reports (aktivitas manusia) MEMPERPANJANG lastActivityAt
      const reportsRes = await reportsGet(
        new NextRequest('https://mysuka.web.id/siska/api/v1/reports', {
          headers: { Cookie: `siska_session=${encodeURIComponent(ssoSessionCookie)}` },
        }),
        { params: Promise.resolve({}) },
      );
      assert.equal(reportsRes.status, 200);
      assert.ok(
        new Date(getMockDoc(`siskaSessions/${sessHash}`).lastActivityAt).getTime() >
          staleTime.getTime(),
      );

      // 6. Mutasi POST dengan cookie tanpa CSRF header / cross-site Origin ditolak 403; dengan CSRF valid sukses 201
      const noCsrfRes = await reportsPost(
        new NextRequest('https://mysuka.web.id/siska/api/v1/reports', {
          method: 'POST',
          headers: {
            Cookie: `siska_session=${encodeURIComponent(ssoSessionCookie)}`,
            Origin: 'https://mysuka.web.id',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ category: 'Pelecehan', description: 'Kronologi uji' }),
        }),
        { params: Promise.resolve({}) },
      );
      assert.equal(noCsrfRes.status, 403);

      const crossOriginRes = await reportsPost(
        new NextRequest('https://mysuka.web.id/siska/api/v1/reports', {
          method: 'POST',
          headers: {
            Cookie: `siska_session=${encodeURIComponent(ssoSessionCookie)}`,
            Origin: 'https://attacker.example',
            'X-Requested-With': 'XMLHttpRequest',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ category: 'Pelecehan', description: 'Kronologi uji' }),
        }),
        { params: Promise.resolve({}) },
      );
      assert.equal(crossOriginRes.status, 403);

      const validPostRes = await reportsPost(
        new NextRequest('https://mysuka.web.id/siska/api/v1/reports', {
          method: 'POST',
          headers: {
            Cookie: `siska_session=${encodeURIComponent(ssoSessionCookie)}`,
            Origin: 'https://mysuka.web.id',
            'X-Requested-With': 'XMLHttpRequest',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ category: 'Pelecehan', description: 'Kronologi uji valid' }),
        }),
        { params: Promise.resolve({}) },
      );
      assert.equal(validPostRes.status, 201);

      // 7. POST /api/v1/auth/firebase-bridge menerbitkan custom token terikat siskaSid
      const bridgeRes = await firebaseBridgePost(
        new NextRequest('https://mysuka.web.id/siska/api/v1/auth/firebase-bridge', {
          method: 'POST',
          headers: {
            Cookie: `siska_session=${encodeURIComponent(ssoSessionCookie)}`,
            Origin: 'https://mysuka.web.id',
            'X-Requested-With': 'XMLHttpRequest',
          },
        }),
      );
      assert.equal(bridgeRes.status, 200);
      const bridgeJson = await bridgeRes.json();
      const decodedBridge = JSON.parse(
        Buffer.from(bridgeJson.customToken, 'base64url').toString('utf8'),
      );
      assert.equal(decodedBridge.claims.siskaSid, sessHash);
      assert.equal(decodedBridge.claims.authSource, 'mysuka');
      assert.ok(getMockDoc(`siskaSessions/${sessHash}`).firebaseBridgeBoundAt);

      // Bearer token bridge ditolak setelah sesi server SSO dicabut
      const bridgeBearer = makeBearerToken({
        uid: bridgeJson.uid,
        email: 'budi@student.uin-suka.ac.id',
        role: 'reporter',
        siskaSid: sessHash,
      });
      const activeBridgeApi = await reportsGet(
        new NextRequest('https://mysuka.web.id/siska/api/v1/reports', {
          headers: { Authorization: `Bearer ${bridgeBearer}` },
        }),
        { params: Promise.resolve({}) },
      );
      assert.equal(activeBridgeApi.status, 200);

      // 8. POST /api/v1/auth/local/logout menolak 403 bila dipanggil pada sesi mysuka tanpa menghapus sesi
      const rejectLocalLogout = await localLogoutPost(
        new NextRequest('https://mysuka.web.id/siska/api/v1/auth/local/logout', {
          method: 'POST',
          headers: {
            Cookie: `siska_session=${encodeURIComponent(ssoSessionCookie)}`,
            Origin: 'https://mysuka.web.id',
            'X-Requested-With': 'XMLHttpRequest',
          },
        }),
      );
      assert.equal(rejectLocalLogout.status, 403);
      assert.equal(getMockDoc(`siskaSessions/${sessHash}`).revokedAt, null);

      // Cabut sesi SSO via revokeMysukaSessionsBySubject -> bridge Bearer token langsung ditolak 401
      await revokeMysukaSessionsBySubject({
        mysukaUserId: sub,
        reason: 'global_logout_test',
      });
      const revokedBridgeApi = await reportsGet(
        new NextRequest('https://mysuka.web.id/siska/api/v1/reports', {
          headers: { Authorization: `Bearer ${bridgeBearer}` },
        }),
        { params: Promise.resolve({}) },
      );
      assert.equal(revokedBridgeApi.status, 401);

      // 9. Sesi lokal admin & logout lokal
      seedMockDocs([
        {
          path: `users/${ADMIN_CALLER.uid}`,
          data: {
            uid: ADMIN_CALLER.uid,
            displayName: 'Petugas Lokal',
            email: ADMIN_CALLER.email,
            role: 'admin',
            authSource: 'local',
            status: 'active',
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        },
        {
          path: `users/${REPORTER_CALLER.uid}`,
          data: {
            uid: REPORTER_CALLER.uid,
            displayName: 'Reporter Lama',
            email: REPORTER_CALLER.email,
            role: 'reporter',
            authSource: 'local',
            status: 'active',
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        },
      ]);

      // Reporter lokal ditolak saat ALLOW_LOCAL_REPORTER_LOGIN=false
      const repLocalAttempt = await localSessionPost(
        new NextRequest('https://mysuka.web.id/siska/api/v1/auth/local/session', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${makeBearerToken({
              uid: REPORTER_CALLER.uid,
              email: REPORTER_CALLER.email,
              role: 'reporter',
            })}`,
          },
        }),
      );
      assert.equal(repLocalAttempt.status, 403);

      // Admin lokal diizinkan mendapat cookie authSource=local & dapat local logout
      const adminLocalRes = await localSessionPost(
        new NextRequest('https://mysuka.web.id/siska/api/v1/auth/local/session', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${makeBearerToken({
              uid: ADMIN_CALLER.uid,
              email: ADMIN_CALLER.email,
              role: 'admin',
            })}`,
          },
        }),
      );
      assert.equal(adminLocalRes.status, 200);
      const localCookie = extractCookieValueFromSetCookies(
        adminLocalRes.headers.getSetCookie(),
        'siska_session',
      );
      assert.ok(localCookie);
      const localBody = await adminLocalRes.json();
      assert.equal(localBody.authSource, 'local');

      const okLocalLogout = await localLogoutPost(
        new NextRequest('https://mysuka.web.id/siska/api/v1/auth/local/logout', {
          method: 'POST',
          headers: {
            Cookie: `siska_session=${encodeURIComponent(localCookie)}`,
            Origin: 'https://mysuka.web.id',
            'X-Requested-With': 'XMLHttpRequest',
          },
        }),
      );
      assert.equal(okLocalLogout.status, 200);
      assert.equal(
        extractCookieValueFromSetCookies(okLocalLogout.headers.getSetCookie(), 'siska_session'),
        '',
      );
      assert.equal(
        getMockDoc(`siskaSessions/${sha256Hex(localCookie)}`).revokeReason,
        'local_logout',
      );

      // 10. Registrasi mandiri POST /api/v1/profile diblokir saat ALLOW_LOCAL_REPORTER_REGISTRATION=false
      const blockedRegRes = await profilePost(
        new NextRequest('https://mysuka.web.id/siska/api/v1/profile', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${makeBearerToken({ uid: 'new_reg_uid', email: 'new@siska.test' })}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ displayName: 'Pendaftar Mandiri' }),
        }),
        { params: Promise.resolve({}) },
      );
      assert.equal(blockedRegRes.status, 403);

      // Saat flag registration=true, tetap bekerja
      await withEnv({ ALLOW_LOCAL_REPORTER_REGISTRATION: 'true' }, async () => {
        const allowedRegRes = await profilePost(
          new NextRequest('https://mysuka.web.id/siska/api/v1/profile', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${makeBearerToken({ uid: 'new_reg_uid', email: 'new@siska.test' })}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ displayName: 'Pendaftar Mandiri' }),
          }),
          { params: Promise.resolve({}) },
        );
        assert.equal(allowedRegRes.status, 201);
      });

      // 11. Callback error redirect aman (state salah/replay tidak menyisakan cookie transaksi)
      const badCbRes = await ssoCallbackGet(
        new NextRequest(
          `https://mysuka.web.id/siska/sso-callback?code=REPLAY&state=${encodeURIComponent(state)}`,
          { headers: { Cookie: `siska_sso_tx=${encodeURIComponent(txCookie)}` } },
        ),
      );
      assert.equal(badCbRes.status, 302);
      assert.match(badCbRes.headers.get('location'), /\/siska\/login\?sso_error=sso_invalid_state/);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

// ── Audit Fixes #1–#5: Hardening Verification ───────────────────────────────

test('Audit Fixes #1–#5: Bearer bypass, X-Forwarded-Host redirect, 8h rotation, Admin claim cookie/bridge, & strict CSRF', async () => {
  await withEnv(SSO_BASE_ENV, async () => {
    resetMockFirebaseAdmin();
    clearJwksCache();

    // Fix #1: Raw Firebase Bearer token bypass ditutup
    seedMockDocs([
      {
        path: 'users/rep_local_bypass',
        data: {
          uid: 'rep_local_bypass',
          displayName: 'Reporter Lokal',
          email: 'replocal@siska.test',
          role: 'reporter',
          authSource: 'local',
          status: 'active',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
      {
        path: 'users/rep_mysuka_bypass',
        data: {
          uid: 'rep_mysuka_bypass',
          displayName: 'Reporter MySUKA',
          email: 'repmysuka@student.uin-suka.ac.id',
          role: 'reporter',
          authSource: 'mysuka',
          mysukaUserId: 'sub-byp-1',
          status: 'active',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
    ]);

    // 1a. Flag ALLOW_LOCAL_REPORTER_LOGIN=false menolak raw Bearer reporter (claim maupun fallback doc)
    const rawRepWithClaimRes = await reportsGet(
      new NextRequest('https://mysuka.web.id/siska/api/v1/reports', {
        headers: {
          Authorization: `Bearer ${makeBearerToken({
            uid: 'rep_local_bypass',
            email: 'replocal@siska.test',
            role: 'reporter',
          })}`,
        },
      }),
      { params: Promise.resolve({}) },
    );
    assert.equal(rawRepWithClaimRes.status, 403);

    const rawRepFallbackRes = await reportsGet(
      new NextRequest('https://mysuka.web.id/siska/api/v1/reports', {
        headers: {
          Authorization: `Bearer ${makeBearerToken({
            uid: 'rep_local_bypass',
            email: 'replocal@siska.test',
          })}`,
        },
      }),
      { params: Promise.resolve({}) },
    );
    assert.equal(rawRepFallbackRes.status, 403);

    // 1b. Flag true mengizinkan reporter lokal, namun TETAP menolak authSource='mysuka' tanpa siskaSid
    await withEnv({ ALLOW_LOCAL_REPORTER_LOGIN: 'true' }, async () => {
      const localAllowedRes = await reportsGet(
        new NextRequest('https://mysuka.web.id/siska/api/v1/reports', {
          headers: {
            Authorization: `Bearer ${makeBearerToken({
              uid: 'rep_local_bypass',
              email: 'replocal@siska.test',
              role: 'reporter',
            })}`,
          },
        }),
        { params: Promise.resolve({}) },
      );
      assert.equal(localAllowedRes.status, 200);

      const mysukaRawBlockedRes = await reportsGet(
        new NextRequest('https://mysuka.web.id/siska/api/v1/reports', {
          headers: {
            Authorization: `Bearer ${makeBearerToken({
              uid: 'rep_mysuka_bypass',
              email: 'repmysuka@student.uin-suka.ac.id',
              role: 'reporter',
            })}`,
          },
        }),
        { params: Promise.resolve({}) },
      );
      assert.equal(mysukaRawBlockedRes.status, 403);
    });

    // 1c. Firebase bridge token (dengan siskaSid aktif) tetap diizinkan meskipun flag false
    const bridgeSess = await createSiskaSession({
      uid: 'rep_mysuka_bypass',
      role: 'reporter',
      authSource: 'mysuka',
      mysukaUserId: 'sub-byp-1',
      mysukaSid: 'sid-byp-1',
    });
    const validBridgeRes = await reportsGet(
      new NextRequest('https://mysuka.web.id/siska/api/v1/reports', {
        headers: {
          Authorization: `Bearer ${makeBearerToken({
            uid: 'rep_mysuka_bypass',
            email: 'repmysuka@student.uin-suka.ac.id',
            role: 'reporter',
            siskaSid: bridgeSess.sessionHash,
          })}`,
        },
      }),
      { params: Promise.resolve({}) },
    );
    assert.equal(validBridgeRes.status, 200);

    // Fix #2: /sso-callback mengabaikan X-Forwarded-Host pada error maupun success redirect
    const errXfhRes = await ssoCallbackGet(
      new NextRequest('https://mysuka.web.id/siska/sso-callback?error=access_denied', {
        headers: {
          'x-forwarded-host': 'evil.example',
          'x-forwarded-proto': 'https',
        },
      }),
    );
    assert.equal(errXfhRes.status, 302);
    assert.equal(
      errXfhRes.headers.get('location'),
      'https://mysuka.web.id/siska/login?sso_error=access_denied',
    );

    const rsa = createRsaSigner('mysuka-xfh-key');
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      if (url === 'https://mysuka.web.id/api/sso/exchange') {
        const nowSec = Math.floor(Date.now() / 1000);
        const jwt = rsa.signJwt({
          iss: 'https://mysuka.web.id',
          aud: 'siska',
          sub: '66666666-7777-4888-9999-aaaaaaaaaaaa',
          iat: nowSec,
          exp: nowSec + 60,
          jti: `jti-xfh-${Math.random().toString(36).slice(2)}`,
          typ: 'mysuka_sso',
          service_id: 'siska',
          sid: 'sid-xfh-1',
          profile: {
            nim_nip: '22106050777',
            email: 'xfh.tester@student.uin-suka.ac.id',
            name: 'XFH Tester',
            role: 'MAHASISWA',
            faculty: 'FST',
            department: 'TI',
            status: 'active',
            photo_url: null,
          },
        });
        return new Response(
          JSON.stringify({ token_type: 'Bearer', access_token: jwt, expires_in: 60 }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url === 'https://mysuka.web.id/.well-known/jwks.json') {
        return new Response(JSON.stringify({ keys: [rsa.jwk] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    try {
      const launchRes = await ssoLaunchGet(
        new NextRequest('https://mysuka.web.id/siska/api/v1/auth/sso/launch'),
      );
      const launchLoc = new URL(launchRes.headers.get('location'));
      const state = launchLoc.searchParams.get('state');
      const txCookie = extractCookieValueFromSetCookies(
        launchRes.headers.getSetCookie(),
        'siska_sso_tx',
      );
      const okXfhRes = await ssoCallbackGet(
        new NextRequest(
          `https://mysuka.web.id/siska/sso-callback?code=OK_XFH&state=${encodeURIComponent(state)}`,
          {
            headers: {
              Cookie: `siska_sso_tx=${encodeURIComponent(txCookie)}`,
              'x-forwarded-host': 'evil.example',
              'x-forwarded-proto': 'https',
            },
          },
        ),
      );
      assert.equal(okXfhRes.status, 302);
      assert.equal(
        okXfhRes.headers.get('location'),
        'https://mysuka.web.id/siska/dashboard',
      );
    } finally {
      globalThis.fetch = originalFetch;
    }

    // Fix #3: rotateSiskaSession mempertahankan absolute lifetime 8 jam awal
    const t0 = new Date('2026-12-03T00:00:00Z');
    const sessToRotate = await createSiskaSession({
      uid: 'rep_mysuka_bypass',
      role: 'reporter',
      authSource: 'mysuka',
      mysukaUserId: 'sub-byp-1',
      mysukaSid: 'sid-rot-fix3',
      now: t0,
    });
    for (let m = 20; m <= 400; m += 20) {
      await verifySiskaSessionToken(sessToRotate.rawToken, {
        now: new Date(t0.getTime() + m * 60_000),
        touchActivity: true,
      });
    }
    const t7h = new Date(t0.getTime() + 7 * 3600_000);
    const rotated = await rotateSiskaSession(sessToRotate.rawToken, { now: t7h });
    assert.equal(
      new Date(rotated.session.expiresAt).getTime(),
      t0.getTime() + 8 * 3600_000,
    );
    assert.equal(rotated.maxAgeSeconds, 3600);

    await verifySiskaSessionToken(rotated.rawToken, {
      now: new Date(t0.getTime() + 440 * 60_000),
      touchActivity: true,
    });
    await verifySiskaSessionToken(rotated.rawToken, {
      now: new Date(t0.getTime() + 460 * 60_000),
      touchActivity: true,
    });
    await assert.rejects(
      () =>
        verifySiskaSessionToken(rotated.rawToken, {
          now: new Date(t0.getTime() + 8 * 3600_000 + 1000),
        }),
      (err) =>
        err instanceof ApiError &&
        err.status === 401 &&
        err.message.includes('Batas waktu maksimum'),
    );

    // Fix #4: SEC-F13 Custom Claim role='admin' wajib terverifikasi untuk siska_session & bridge
    seedMockDocs([
      {
        path: 'users/admin_spoofed_1',
        data: {
          uid: 'admin_spoofed_1',
          displayName: 'Spoofed Admin Doc',
          email: 'spoof@siska.test',
          role: 'admin',
          authSource: 'mysuka',
          mysukaUserId: 'sub-spoof-1',
          status: 'active',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
      {
        path: 'users/admin_claimed_1',
        data: {
          uid: 'admin_claimed_1',
          displayName: 'Real Claimed Admin',
          email: 'claimed@siska.test',
          role: 'admin',
          authSource: 'local',
          status: 'active',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
    ]);
    seedMockAuthUser({
      uid: 'admin_spoofed_1',
      email: 'spoof@siska.test',
      customClaims: { role: 'reporter' },
    });
    seedMockAuthUser({
      uid: 'admin_claimed_1',
      email: 'claimed@siska.test',
      customClaims: { role: 'admin' },
    });

    const spoofedAdminSess = await createSiskaSession({
      uid: 'admin_spoofed_1',
      role: 'admin',
      authSource: 'mysuka',
      mysukaUserId: 'sub-spoof-1',
      mysukaSid: 'sid-spoof-1',
    });
    const spoofedReconRes = await adminReconListGet(
      new NextRequest('https://mysuka.web.id/siska/api/v1/admin/sso/reconciliation', {
        headers: {
          Cookie: `siska_session=${encodeURIComponent(spoofedAdminSess.rawToken)}`,
        },
      }),
      { params: Promise.resolve({}) },
    );
    assert.equal(spoofedReconRes.status, 403);

    const spoofedBridgeRes = await firebaseBridgePost(
      new NextRequest('https://mysuka.web.id/siska/api/v1/auth/firebase-bridge', {
        method: 'POST',
        headers: {
          Cookie: `siska_session=${encodeURIComponent(spoofedAdminSess.rawToken)}`,
          Origin: 'https://mysuka.web.id',
          'X-Requested-With': 'XMLHttpRequest',
        },
      }),
    );
    assert.equal(spoofedBridgeRes.status, 403);
    assert.ok(
      JSON.stringify(await spoofedBridgeRes.json()).includes('Klaim otoritas admin'),
    );

    const claimedAdminSess = await createSiskaSession({
      uid: 'admin_claimed_1',
      role: 'admin',
      authSource: 'local',
    });
    const claimedReconRes = await adminReconListGet(
      new NextRequest('https://mysuka.web.id/siska/api/v1/admin/sso/reconciliation', {
        headers: {
          Cookie: `siska_session=${encodeURIComponent(claimedAdminSess.rawToken)}`,
        },
      }),
      { params: Promise.resolve({}) },
    );
    assert.equal(claimedReconRes.status, 200);

    const claimedBridgeRes = await firebaseBridgePost(
      new NextRequest('https://mysuka.web.id/siska/api/v1/auth/firebase-bridge', {
        method: 'POST',
        headers: {
          Cookie: `siska_session=${encodeURIComponent(claimedAdminSess.rawToken)}`,
          Origin: 'https://mysuka.web.id',
          'X-Requested-With': 'XMLHttpRequest',
        },
      }),
    );
    assert.equal(claimedBridgeRes.status, 200);
    const claimedBridgeJson = await claimedBridgeRes.json();
    const decodedClaimedBridge = JSON.parse(
      Buffer.from(claimedBridgeJson.customToken, 'base64url').toString('utf8'),
    );
    assert.equal(decodedClaimedBridge.claims.role, 'admin');

    // Fix #5: CSRF allowedOrigins tidak mempercayai issuer atau header Host/X-Forwarded-Proto
    await withEnv(
      {
        MYSUKA_ISSUER: 'https://mysuka.web.id',
        MYSUKA_CALLBACK_URL: 'https://siska.mysuka.web.id/siska/sso-callback',
      },
      async () => {
        const subCfg = resolveMysukaSsoConfig();

        assert.throws(
          () =>
            assertValidCsrfRequest(
              new NextRequest('https://siska.mysuka.web.id/siska/api/v1/reports', {
                method: 'POST',
                headers: {
                  Origin: 'https://mysuka.web.id',
                  'X-Requested-With': 'XMLHttpRequest',
                },
              }),
              subCfg,
            ),
          (err) =>
            err instanceof ApiError &&
            err.status === 403 &&
            err.message.includes('Origin permintaan'),
        );

        assert.throws(
          () =>
            assertValidCsrfRequest(
              new NextRequest('https://siska.mysuka.web.id/siska/api/v1/reports', {
                method: 'POST',
                headers: {
                  Host: 'evil.example',
                  Origin: 'https://evil.example',
                  'X-Requested-With': 'XMLHttpRequest',
                },
              }),
              subCfg,
            ),
          (err) =>
            err instanceof ApiError &&
            err.status === 403 &&
            err.message.includes('Origin permintaan'),
        );

        assert.doesNotThrow(() =>
          assertValidCsrfRequest(
            new NextRequest('https://siska.mysuka.web.id/siska/api/v1/reports', {
              method: 'POST',
              headers: {
                Origin: 'https://siska.mysuka.web.id',
                'X-Requested-With': 'XMLHttpRequest',
              },
            }),
            subCfg,
          ),
        );
      },
    );
  });
});
