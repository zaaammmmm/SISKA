/**
 * SISKA — Full Acceptance & Integration Test Suite untuk My-SUKA SSO v1.1.0 (T8.2)
 * Menjalankan Mock HTTP My-SUKA IdP server nyata (127.0.0.1:0) dengan rotasi key RS256 JWKS,
 * memverifikasi 100% Acceptance Checklist Contract §16 & Integration §9, §11.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { NextRequest } from 'next/server';

import {
  resetMockFirebaseAdmin,
  seedMockDocs,
  getMockDoc,
  listMockCollectionDocs,
  seedMockAuthUser,
  getMockAuthUser,
  listMockAuthUsers,
  getMockRevokedUids,
} from '../firebase-admin-mock.mjs';

import { middleware } from '@/middleware';
import { ApiError, redactSensitiveLogText, toErrorResponse } from '@/server/errors/api-error';
import { clearJwksCache } from '@/server/sso/jwt-verifier';
import { exchangeAuthorizationCode } from '@/server/sso/idp-client';
import { verifyMysukaHandoffJwt } from '@/server/sso/jwt-verifier';
import {
  createSiskaSession,
  revokeMysukaSessionsBySubject,
  serializeHttpOnlyCookie,
  verifySiskaSessionToken,
} from '@/server/sso/session.service';
import {
  isAnonymousSessionRecord,
  isAnonymousReportRecord,
} from '@/server/sso/anonymous-isolation';
import { clearPrivateSsoClientStorage } from '@/lib/sso-storage-cleanup';
import { resolveMysukaSsoConfig } from '@/server/sso/config';
import { updateMyProfile } from '@/server/services/profile.service';
import { sha256Hex } from '@/server/sso/transaction.service';

import { GET as ssoLaunchGet } from '@/app/api/v1/auth/sso/launch/route';
import { GET as ssoCallbackGet } from '@/app/sso-callback/route';
import { GET as authSessionGet } from '@/app/api/v1/auth/session/route';
import { POST as authActivityPost } from '@/app/api/v1/auth/activity/route';
import { POST as localSessionPost } from '@/app/api/v1/auth/local/session/route';
import { POST as localLogoutPost } from '@/app/api/v1/auth/local/logout/route';
import { POST as firebaseBridgePost } from '@/app/api/v1/auth/firebase-bridge/route';
import { POST as backchannelLogoutPost } from '@/app/api/v1/auth/sso/backchannel-logout/route';
import { POST as adminReconLinkPost } from '@/app/api/v1/admin/sso/reconciliation/[id]/link/route';
import { GET as reportsGet, POST as reportsPost } from '@/app/api/v1/reports/route';
import { GET as unreadCountGet } from '@/app/api/v1/notifications/unread-count/route';
import { GET as notificationsGet } from '@/app/api/v1/notifications/route';
import { PATCH as profilePatch } from '@/app/api/v1/profile/route';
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

function extractCookieValue(setCookies, name) {
  for (const header of setCookies) {
    const first = header.split(';')[0] ?? '';
    const eqIdx = first.indexOf('=');
    if (eqIdx > 0 && first.slice(0, eqIdx).trim() === name) {
      return decodeURIComponent(first.slice(eqIdx + 1));
    }
  }
  return null;
}

function extractCookieHeader(setCookies, name) {
  return setCookies.find((h) => h.startsWith(`${name}=`)) ?? null;
}

function signCustomJwt({ header, payload, privateKey }) {
  const h = Buffer.from(JSON.stringify(header), 'utf8').toString('base64url');
  const p = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  if (header.alg === 'none') {
    return `${h}.${p}.unsigned_none`;
  }
  const sig = sign('RSA-SHA256', Buffer.from(`${h}.${p}`, 'ascii'), privateKey).toString(
    'base64url',
  );
  return `${h}.${p}.${sig}`;
}

async function startMockMysukaIdp({ clientId = 'siska', clientSecret = 'sec_siska_integration_key_001' } = {}) {
  const pairV1 = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pairV2 = generateKeyPairSync('rsa', { modulusLength: 2048 });

  const jwkV1 = {
    ...pairV1.publicKey.export({ format: 'jwk' }),
    kid: 'mysuka-key-2026-v1',
    alg: 'RS256',
    use: 'sig',
  };
  const jwkV2 = {
    ...pairV2.publicKey.export({ format: 'jwk' }),
    kid: 'mysuka-key-2026-v2',
    alg: 'RS256',
    use: 'sig',
  };

  let publishedKeys = [jwkV1];
  let activeKeyId = 'mysuka-key-2026-v1';
  let centralSessionActive = true;

  const authCodes = new Map();
  const stats = {
    jwksCalls: 0,
    exchangeCalls: 0,
    statusCalls: 0,
    activityCalls: 0,
    activityPayloads: [],
  };

  let baseUrl = '';

  const readJson = (req) =>
    new Promise((resolve, reject) => {
      let buf = '';
      req.on('data', (chunk) => {
        buf += chunk;
      });
      req.on('end', () => {
        try {
          resolve(buf ? JSON.parse(buf) : {});
        } catch (err) {
          reject(err);
        }
      });
      req.on('error', reject);
    });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/.well-known/jwks.json') {
      stats.jwksCalls += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ keys: publishedKeys }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/sso/exchange') {
      stats.exchangeCalls += 1;
      const body = await readJson(req);

      if (body.client_id !== clientId || body.client_secret !== clientSecret) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            error: 'invalid_client',
            error_description: 'Client credentials invalid.',
          }),
        );
        return;
      }

      const entry = authCodes.get(body.code);
      if (!entry || entry.used) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            error: 'invalid_grant',
            error_description: 'Code is invalid or already used.',
          }),
        );
        return;
      }

      entry.used = true;

      if (Date.now() > entry.expiresAtMs || body.redirect_uri !== entry.redirectUri) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            error: 'invalid_grant',
            error_description: 'Code expired or redirect mismatch.',
          }),
        );
        return;
      }

      const derivedChallenge = createHash('sha256')
        .update(String(body.code_verifier || ''), 'ascii')
        .digest('base64url');
      if (derivedChallenge !== entry.codeChallenge) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            error: 'invalid_grant',
            error_description: 'PKCE code_verifier mismatch.',
          }),
        );
        return;
      }

      const nowSec = Math.floor(Date.now() / 1000);
      const signingKey =
        activeKeyId === 'mysuka-key-2026-v2' ? pairV2.privateKey : pairV1.privateKey;
      const accessToken = signCustomJwt({
        header: { alg: 'RS256', typ: 'JWT', kid: activeKeyId },
        payload: {
          iss: baseUrl,
          aud: clientId,
          iat: nowSec,
          exp: nowSec + 60,
          typ: 'mysuka_sso',
          service_id: clientId,
          ...entry.claims,
        },
        privateKey: signingKey,
      });

      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          token_type: 'Bearer',
          access_token: accessToken,
          expires_in: 60,
        }),
      );
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/sso/session-status') {
      stats.statusCalls += 1;
      const body = await readJson(req);
      if (body.client_id !== clientId || body.client_secret !== clientSecret) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid_client' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify(
          centralSessionActive
            ? { active: true, status: 'active' }
            : { active: false, status: 'revoked' },
        ),
      );
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/sso/session-activity') {
      stats.activityCalls += 1;
      const body = await readJson(req);
      stats.activityPayloads.push(body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify(
          centralSessionActive
            ? { ok: true, active: true, status: 'active' }
            : { ok: false, active: false, status: 'revoked' },
        ),
      );
      return;
    }

    res.writeHead(404);
    res.end('not found');
  });

  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    get baseUrl() {
      return baseUrl;
    },
    stats,
    pairV1,
    pairV2,
    rotateToV2({ keepV1ForTransition = true } = {}) {
      publishedKeys = keepV1ForTransition ? [jwkV1, jwkV2] : [jwkV2];
      activeKeyId = 'mysuka-key-2026-v2';
    },
    setCentralSessionActive(flag) {
      centralSessionActive = Boolean(flag);
    },
    issueAuthorizationCode({ code, codeChallenge, redirectUri, claims, ttlMs = 30_000 }) {
      authCodes.set(code, {
        codeChallenge,
        redirectUri,
        claims,
        used: false,
        expiresAtMs: Date.now() + ttlMs,
      });
    },
    async close() {
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

test('T8.2 Integration: Alur penuh My-SUKA SSO (Middleware → Launch → Mock HTTP IdP → JWKS Rotasi → JIT → Dashboard → Back-Channel Logout → Idle/Polling → Anonymous → Redaksi Log)', async () => {
  resetMockFirebaseAdmin();
  clearJwksCache();

  const clientId = 'siska';
  const clientSecret = 'sec_siska_integration_key_001';
  const idp = await startMockMysukaIdp({ clientId, clientSecret });

  const baseOrigin = idp.baseUrl;
  const callbackUrl = `${baseOrigin}/siska/sso-callback`;

  try {
    await withEnv(
      {
        NODE_ENV: 'test',
        MYSUKA_ISSUER: baseOrigin,
        MYSUKA_CLIENT_ID: clientId,
        MYSUKA_CLIENT_SECRET: clientSecret,
        MYSUKA_CALLBACK_URL: callbackUrl,
        MYSUKA_JWKS_URL: `${baseOrigin}/.well-known/jwks.json`,
        MYSUKA_LAUNCH_URL: `${baseOrigin}/api/sso/launch`,
        MYSUKA_EXCHANGE_URL: `${baseOrigin}/api/sso/exchange`,
        MYSUKA_SESSION_STATUS_URL: `${baseOrigin}/api/sso/session-status`,
        MYSUKA_SESSION_ACTIVITY_URL: `${baseOrigin}/api/sso/session-activity`,
        MYSUKA_PORTAL_DASHBOARD_URL: 'https://mysuka.web.id/dashboard',
        ALLOW_LOCAL_REPORTER_REGISTRATION: 'false',
        ALLOW_LOCAL_REPORTER_LOGIN: 'false',
        SSO_IDLE_TIMEOUT_SEC: '1800',
        SSO_IDLE_WARNING_SEC: '120',
        SSO_ABSOLUTE_LIFETIME_SEC: '28800',
        SSO_CENTRAL_CHECK_INTERVAL_SEC: '120',
        SSO_ACTIVITY_SYNC_THROTTLE_SEC: '30',
      },
      async () => {
        const cfg = resolveMysukaSsoConfig();

        // ── 1. Pengguna tanpa cookie pada /siska/dashboard diarahkan middleware ke SSO launch; /register diblokir ──
        const anonDash = middleware(new NextRequest(`${baseOrigin}/siska/dashboard`));
        assert.equal(anonDash.status, 307);
        assert.equal(
          anonDash.headers.get('location'),
          `${baseOrigin}/siska/api/v1/auth/sso/launch?return_to=%2Fsiska%2Fdashboard`,
        );

        const regDisabled = middleware(new NextRequest(`${baseOrigin}/siska/register`));
        assert.equal(regDisabled.status, 307);
        assert.match(
          regDisabled.headers.get('location'),
          /\/siska\/login\?sso_notice=registration_disabled/,
        );

        // Self-register backend endpoint menolak 403 saat rollout flag nonaktif
        const regApiForbidden = await profilePost(
          new NextRequest(`${baseOrigin}/siska/api/v1/profile`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${makeBearerToken({ uid: 'rogue_u', email: 'rogue@student.uin-suka.ac.id' })}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ displayName: 'Rogue Reporter' }),
          }),
          { params: Promise.resolve({}) },
        );
        assert.equal(regApiForbidden.status, 403);

        // Open redirect ditolak pada SSO launch
        const openRedirectRes = await ssoLaunchGet(
          new NextRequest(`${baseOrigin}/siska/api/v1/auth/sso/launch?return_to=https://evil.example`, {
            headers: { 'x-forwarded-for': '198.51.100.1' },
          }),
        );
        assert.equal(openRedirectRes.status, 400);

        // ── 2. Launch -> Mock HTTP IdP Exchange (kid v1) -> Callback -> /siska/dashboard ──
        const launchRes1 = await ssoLaunchGet(
          new NextRequest(`${baseOrigin}/siska/api/v1/auth/sso/launch?return_to=%2Fsiska%2Fdashboard`, {
            headers: { 'x-forwarded-for': '198.51.100.2' },
          }),
        );
        assert.equal(launchRes1.status, 302);
        const launchLocation1 = new URL(launchRes1.headers.get('location'));
        const state1 = launchLocation1.searchParams.get('state');
        const codeChallenge1 = launchLocation1.searchParams.get('code_challenge');
        assert.equal(launchLocation1.searchParams.get('code_challenge_method'), 'S256');
        const txCookie1 = extractCookieValue(launchRes1.headers.getSetCookie(), 'siska_sso_tx');
        assert.ok(state1 && codeChallenge1 && txCookie1);

        const sub1 = '2b9f7e8a-5e4d-4a73-a87f-6b8c0d1f1234';
        idp.issueAuthorizationCode({
          code: 'code_v1_valid_1',
          codeChallenge: codeChallenge1,
          redirectUri: callbackUrl,
          claims: {
            sub: sub1,
            jti: 'jti-v1-first',
            sid: 'sid-portal-001',
            profile: {
              nim_nip: '22106050123',
              email: 'mahasiswa.satu@student.uin-suka.ac.id',
              name: 'Mahasiswa Satu',
              role: 'MAHASISWA',
              faculty: 'Sains dan Teknologi',
              department: 'Informatika',
              status: 'active',
              photo_url: 'https://mysuka.web.id/avatars/mhs1.webp',
            },
          },
        });

        const cbRes1 = await ssoCallbackGet(
          new NextRequest(`${callbackUrl}?code=code_v1_valid_1&state=${encodeURIComponent(state1)}`, {
            headers: {
              'x-forwarded-for': '198.51.100.3',
              Cookie: `siska_sso_tx=${encodeURIComponent(txCookie1)}`,
            },
          }),
        );
        assert.equal(cbRes1.status, 302);
        assert.equal(cbRes1.headers.get('location'), `${baseOrigin}/siska/dashboard`);
        assert.equal(cbRes1.headers.get('cache-control'), 'no-store, max-age=0');
        assert.equal(cbRes1.headers.get('referrer-policy'), 'no-referrer');
        assert.equal(idp.stats.exchangeCalls, 1);
        assert.equal(idp.stats.jwksCalls, 1);

        const cbCookies1 = cbRes1.headers.getSetCookie();
        const sessToken1 = extractCookieValue(cbCookies1, 'siska_session');
        const sessHeader1 = extractCookieHeader(cbCookies1, 'siska_session');
        assert.ok(sessToken1);
        assert.match(sessHeader1, /HttpOnly/i);
        assert.match(sessHeader1, /Path=\/siska/i);
        // Verifikasi cookie produksi selalu menyertakan Secure + HttpOnly
        const prodCookieStr = serializeHttpOnlyCookie('siska_session', sessToken1, {
          maxAgeSeconds: 3600,
          path: '/siska',
          secure: true,
          sameSite: 'Lax',
        });
        assert.match(prodCookieStr, /HttpOnly/);
        assert.match(prodCookieStr, /Secure/);

        // Middleware mengizinkan akses /siska/dashboard setelah cookie aktif
        const authedDashMiddleware = middleware(
          new NextRequest(`${baseOrigin}/siska/dashboard`, {
            headers: { Cookie: `siska_session=${encodeURIComponent(sessToken1)}` },
          }),
        );
        assert.equal(authedDashMiddleware.status, 200);
        assert.equal(authedDashMiddleware.headers.get('cache-control'), 'no-store, max-age=0');

        // Mapping sub, role lokal reporter (tidak menimpa admin), dan tidak ada password tersimpan
        const mappingDoc = getMockDoc(`mysukaIdentityMappings/${sub1}`);
        assert.ok(mappingDoc);
        const mappedUid = mappingDoc.firebaseUid;
        assert.ok(mappedUid);
        const userDoc1 = getMockDoc(`users/${mappedUid}`);
        assert.equal(userDoc1.authSource, 'mysuka');
        assert.equal(userDoc1.role, 'reporter');
        assert.equal(userDoc1.mysukaUserId, sub1);
        assert.equal('password' in userDoc1 || 'passwordHash' in userDoc1, false);

        // Replay authorization code & state yang sama wajib ditolak (one-time code/state)
        const replayCbRes = await ssoCallbackGet(
          new NextRequest(`${callbackUrl}?code=code_v1_valid_1&state=${encodeURIComponent(state1)}`, {
            headers: {
              'x-forwarded-for': '198.51.100.4',
              Cookie: `siska_sso_tx=${encodeURIComponent(txCookie1)}`,
            },
          }),
        );
        assert.equal(replayCbRes.status, 302);
        assert.match(replayCbRes.headers.get('location'), /sso_error=sso_invalid_state/);

        // GET /api/v1/auth/session mengembalikan authSource=mysuka, profil, dan portalDashboardUrl
        const sessionInfoRes = await authSessionGet(
          new NextRequest(`${baseOrigin}/siska/api/v1/auth/session`, {
            headers: { Cookie: `siska_session=${encodeURIComponent(sessToken1)}` },
          }),
        );
        assert.equal(sessionInfoRes.status, 200);
        const sessionInfoJson = await sessionInfoRes.json();
        assert.equal(sessionInfoJson.authenticated, true);
        assert.equal(sessionInfoJson.authSource, 'mysuka');
        assert.equal(sessionInfoJson.portalDashboardUrl, 'https://mysuka.web.id/dashboard');
        assert.equal(sessionInfoJson.profile.nimNip, '22106050123');

        // PATCH /api/v1/profile & POST /api/v1/auth/local/logout ditolak 403 pada sesi SSO
        const patchReadOnlyRes = await profilePatch(
          new NextRequest(`${baseOrigin}/siska/api/v1/profile`, {
            method: 'PATCH',
            headers: {
              Cookie: `siska_session=${encodeURIComponent(sessToken1)}`,
              Origin: baseOrigin,
              'X-Requested-With': 'XMLHttpRequest',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ displayName: 'Ubah Paksa' }),
          }),
          { params: Promise.resolve({}) },
        );
        assert.equal(patchReadOnlyRes.status, 403);

        const localLogoutBlockedRes = await localLogoutPost(
          new NextRequest(`${baseOrigin}/siska/api/v1/auth/local/logout`, {
            method: 'POST',
            headers: {
              Cookie: `siska_session=${encodeURIComponent(sessToken1)}`,
              Origin: baseOrigin,
              'X-Requested-With': 'XMLHttpRequest',
            },
          }),
        );
        assert.equal(localLogoutBlockedRes.status, 403);

        // ── 3. Login ke-2 setelah IdP rotasi JWKS ke v2: JWKS auto-refresh, UID sama, role lokal tetap aman ──
        idp.rotateToV2({ keepV1ForTransition: true });
        const launchRes2 = await ssoLaunchGet(
          new NextRequest(`${baseOrigin}/siska/api/v1/auth/sso/launch`, {
            headers: { 'x-forwarded-for': '198.51.100.5' },
          }),
        );
        const launchUrl2 = new URL(launchRes2.headers.get('location'));
        const state2 = launchUrl2.searchParams.get('state');
        const cc2 = launchUrl2.searchParams.get('code_challenge');
        const tx2 = extractCookieValue(launchRes2.headers.getSetCookie(), 'siska_sso_tx');

        idp.issueAuthorizationCode({
          code: 'code_v2_second',
          codeChallenge: cc2,
          redirectUri: callbackUrl,
          claims: {
            sub: sub1,
            jti: 'jti-v2-second',
            sid: 'sid-portal-002',
            profile: {
              nim_nip: '22106050123',
              email: 'mahasiswa.satu@student.uin-suka.ac.id',
              name: 'Mahasiswa Satu Updated',
              role: 'ADMIN', // role global tinggi TIDAK boleh menimpa role lokal reporter!
              status: 'active',
            },
          },
        });

        const cbRes2 = await ssoCallbackGet(
          new NextRequest(`${callbackUrl}?code=code_v2_second&state=${encodeURIComponent(state2)}`, {
            headers: {
              'x-forwarded-for': '198.51.100.6',
              Cookie: `siska_sso_tx=${encodeURIComponent(tx2)}`,
            },
          }),
        );
        assert.equal(cbRes2.status, 302);
        assert.equal(cbRes2.headers.get('location'), `${baseOrigin}/siska/dashboard`);
        assert.equal(idp.stats.jwksCalls, 2); // refresh otomatis saat kid baru v2 muncul
        assert.equal(listMockAuthUsers().length, 1);
        assert.equal(listMockCollectionDocs('mysukaIdentityMappings').length, 1);
        assert.equal(getMockDoc(`users/${mappedUid}`).role, 'reporter');
        assert.equal(getMockDoc(`users/${mappedUid}`).displayName, 'Mahasiswa Satu Updated');

        // ── 4. Penolakan Keamanan Protokol (Code TTL >30s, Client Secret Salah, Redirect Mismatch, JWT Claims/Sig/Status, Disabled Local) ──
        idp.issueAuthorizationCode({
          code: 'code_expired_31s',
          codeChallenge: cc2,
          redirectUri: callbackUrl,
          ttlMs: -1000, // kedaluwarsa > 30 detik
          claims: { sub: sub1, jti: 'jti-exp-code', profile: { email: 'a@b.c', name: 'A', status: 'active' } },
        });
        await assert.rejects(
          () =>
            exchangeAuthorizationCode({
              code: 'code_expired_31s',
              codeVerifier: 'dummy_verifier',
              redirectUri: callbackUrl,
              requestId: 'req_exp_code',
              config: cfg,
            }),
          (err) => err instanceof ApiError && err.status === 401,
        );

        idp.issueAuthorizationCode({
          code: 'code_wrong_secret',
          codeChallenge: cc2,
          redirectUri: callbackUrl,
          claims: { sub: sub1, jti: 'jti-ws', profile: { email: 'a@b.c', name: 'A', status: 'active' } },
        });
        await assert.rejects(
          () =>
            exchangeAuthorizationCode({
              code: 'code_wrong_secret',
              codeVerifier: 'dummy_verifier',
              redirectUri: callbackUrl,
              requestId: 'req_ws',
              config: { ...cfg, clientSecret: 'secret_layanan_lain' },
            }),
          (err) => err instanceof ApiError && err.status === 500,
        );

        await assert.rejects(
          () =>
            exchangeAuthorizationCode({
              code: 'code_wrong_redirect',
              codeVerifier: 'dummy_verifier',
              redirectUri: 'https://evil.example/callback',
              requestId: 'req_wred',
              config: cfg,
            }),
          (err) => err instanceof ApiError && err.status === 400,
        );

        const nowSec = Math.floor(Date.now() / 1000);
        const validClaims = {
          iss: baseOrigin,
          aud: clientId,
          sub: sub1,
          iat: nowSec,
          exp: nowSec + 60,
          jti: 'jti-fresh-neg-base',
          typ: 'mysuka_sso',
          service_id: clientId,
          profile: { email: 'neg@uin-suka.ac.id', name: 'Neg', role: 'USER', status: 'active' },
        };

        // alg=none ditolak
        await assert.rejects(
          () =>
            verifyMysukaHandoffJwt(
              signCustomJwt({
                header: { alg: 'none', typ: 'JWT', kid: 'mysuka-key-2026-v2' },
                payload: { ...validClaims, jti: 'jti-alg-none' },
                privateKey: idp.pairV2.privateKey,
              }),
              { config: cfg },
            ),
          (err) => err instanceof ApiError && err.status === 401,
        );

        // profile.status=inactive ditolak 403
        await assert.rejects(
          () =>
            verifyMysukaHandoffJwt(
              signCustomJwt({
                header: { alg: 'RS256', typ: 'JWT', kid: 'mysuka-key-2026-v2' },
                payload: {
                  ...validClaims,
                  jti: 'jti-inactive-prof',
                  profile: { ...validClaims.profile, status: 'inactive' },
                },
                privateKey: idp.pairV2.privateKey,
              }),
              { config: cfg },
            ),
          (err) => err instanceof ApiError && err.status === 403,
        );

        // wrong service_id, exp lewat, iat skew >30 dtk ditolak 401
        for (const badPayload of [
          { ...validClaims, jti: 'jti-bad-svc', service_id: 'campusfix' },
          { ...validClaims, jti: 'jti-exp-jwt', iat: nowSec - 120, exp: nowSec - 61 },
          { ...validClaims, jti: 'jti-skew-iat', iat: nowSec + 45, exp: nowSec + 90 },
          { ...validClaims, jti: 'jti-bad-typ', typ: 'wrong_type' },
        ]) {
          await assert.rejects(
            () =>
              verifyMysukaHandoffJwt(
                signCustomJwt({
                  header: { alg: 'RS256', typ: 'JWT', kid: 'mysuka-key-2026-v2' },
                  payload: badPayload,
                  privateKey: idp.pairV2.privateKey,
                }),
                { config: cfg },
              ),
            (err) => err instanceof ApiError && err.status === 401,
          );
        }

        // ── 5. Sesi Lokal Petugas/Admin vs Global Logout (Back-Channel + Central Status) + Anonymous Isolation ──
        const adminUid = 'admin_ops_t82';
        seedMockAuthUser({
          uid: adminUid,
          email: 'petugas.t82@siska.test',
          displayName: 'Petugas Operasional',
          customClaims: { role: 'admin' },
        });
        seedMockDocs([
          {
            path: `users/${adminUid}`,
            data: {
              uid: adminUid,
              displayName: 'Petugas Operasional',
              email: 'petugas.t82@siska.test',
              role: 'admin',
              authSource: 'local',
              status: 'active',
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          },
          {
            path: 'reports/anon_rpt_t82',
            data: {
              reporterId: 'anon_session_999',
              category: 'Pelecehan',
              description: 'Laporan anonim terisolasi',
              status: 'submitted',
              isAnonymous: true,
              identityChannel: 'anonymous',
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          },
          {
            path: 'siskaSessions/anon_sess_999',
            data: {
              sessionHash: 'anon_sess_999',
              uid: 'anon_session_999',
              role: 'reporter',
              authSource: 'local',
              isAnonymous: true,
              identityChannel: 'anonymous',
              createdAt: new Date(),
              expiresAt: new Date(Date.now() + 3600_000),
              lastActivityAt: new Date(),
              revokedAt: null,
            },
          },
        ]);

        const localSessRes = await localSessionPost(
          new NextRequest(`${baseOrigin}/siska/api/v1/auth/local/session`, {
            method: 'POST',
            headers: {
              'x-forwarded-for': '198.51.100.7',
              Authorization: `Bearer ${makeBearerToken({
                uid: adminUid,
                email: 'petugas.t82@siska.test',
                role: 'admin',
              })}`,
            },
          }),
        );
        assert.equal(localSessRes.status, 200);
        const localToken = extractCookieValue(
          localSessRes.headers.getSetCookie(),
          'siska_session',
        );
        assert.ok(localToken);

        // Polling unread-count & background notification fetch TIDAK memajukan idle timer / mengirim activity ping
        const sess2Token = extractCookieValue(cbCookies1, 'siska_session')
          ? extractCookieValue(cbRes2.headers.getSetCookie(), 'siska_session')
          : sessToken1;
        assert.ok(sess2Token);
        const sess2Hash = sha256Hex(sess2Token);
        const staleAt = new Date(Date.now() - 10 * 60_000);
        seedMockDocs([
          {
            path: `siskaSessions/${sess2Hash}`,
            data: {
              ...getMockDoc(`siskaSessions/${sess2Hash}`),
              lastActivityAt: staleAt,
              centralActivitySyncedAt: new Date(Date.now() - 120_000),
            },
          },
        ]);
        const prevActivities = idp.stats.activityCalls;

        const pollUnread = await unreadCountGet(
          new NextRequest(`${baseOrigin}/siska/api/v1/notifications/unread-count`, {
            headers: { Cookie: `siska_session=${encodeURIComponent(sess2Token)}` },
          }),
          { params: Promise.resolve({}) },
        );
        assert.equal(pollUnread.status, 200);

        const bgNotif = await notificationsGet(
          new NextRequest(`${baseOrigin}/siska/api/v1/notifications?limit=10`, {
            headers: {
              Cookie: `siska_session=${encodeURIComponent(sess2Token)}`,
              'X-Siska-Background': '1',
            },
          }),
          { params: Promise.resolve({}) },
        );
        assert.equal(bgNotif.status, 200);
        assert.equal(idp.stats.activityCalls, prevActivities);
        assert.equal(
          new Date(getMockDoc(`siskaSessions/${sess2Hash}`).lastActivityAt).getTime(),
          staleAt.getTime(),
        );

        // Aksi manusia bermakna via POST /api/v1/auth/activity memperbarui SISKA + mengirim HTTP POST ke Mock IdP activity endpoint
        const humanActRes = await authActivityPost(
          new NextRequest(`${baseOrigin}/siska/api/v1/auth/activity`, {
            method: 'POST',
            headers: {
              Cookie: `siska_session=${encodeURIComponent(sess2Token)}`,
              Origin: baseOrigin,
              'X-Requested-With': 'XMLHttpRequest',
            },
          }),
        );
        assert.equal(humanActRes.status, 200);
        const humanActJson = await humanActRes.json();
        assert.equal(humanActJson.centralSynced, true);
        assert.equal(idp.stats.activityCalls, prevActivities + 1);
        assert.equal(idp.stats.activityPayloads.at(-1).sub, sub1);
        assert.ok(
          new Date(getMockDoc(`siskaSessions/${sess2Hash}`).lastActivityAt).getTime() >
            staleAt.getTime(),
        );

        // Back-channel logout untuk sub1 hanya mencabut sesi SSO milik sub1, idempoten pada jti sama,
        // DAN mempertahankan sesi lokal admin + data & sesi anonim
        const bclJwt = signCustomJwt({
          header: { alg: 'RS256', typ: 'JWT', kid: 'mysuka-key-2026-v2' },
          payload: {
            iss: baseOrigin,
            aud: clientId,
            sub: sub1,
            sid: 'sid-portal-001',
            iat: nowSec,
            exp: nowSec + 60,
            jti: 'jti-bcl-integration-1',
            typ: 'mysuka_backchannel_logout',
          },
          privateKey: idp.pairV2.privateKey,
        });

        const bclRes = await backchannelLogoutPost(
          new NextRequest(`${baseOrigin}/siska/api/v1/auth/sso/backchannel-logout`, {
            method: 'POST',
            headers: {
              'x-forwarded-for': '198.51.100.8',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ logout_token: bclJwt }),
          }),
        );
        assert.equal(bclRes.status, 200);
        const bclJson = await bclRes.json();
        assert.equal(bclJson.revokedCount, 1); // hanya sid-portal-001 (sessToken1) dicabut, sess2Token (sid-portal-002) tetap aktif!

        const bclReplayRes = await backchannelLogoutPost(
          new NextRequest(`${baseOrigin}/siska/api/v1/auth/sso/backchannel-logout`, {
            method: 'POST',
            headers: {
              'x-forwarded-for': '198.51.100.8',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ logout_token: bclJwt }),
          }),
        );
        assert.equal(bclReplayRes.status, 200);
        assert.equal((await bclReplayRes.json()).idempotent, true);

        // sessToken1 wajib ditolak 401; localToken tetap aktif; anon data/sesi tetap utuh!
        const revokedReportGet = await reportsGet(
          new NextRequest(`${baseOrigin}/siska/api/v1/reports`, {
            headers: { Cookie: `siska_session=${encodeURIComponent(sessToken1)}` },
          }),
          { params: Promise.resolve({}) },
        );
        assert.equal(revokedReportGet.status, 401);

        const localStillValid = await authSessionGet(
          new NextRequest(`${baseOrigin}/siska/api/v1/auth/session`, {
            headers: { Cookie: `siska_session=${encodeURIComponent(localToken)}` },
          }),
        );
        assert.equal((await localStillValid.json()).authenticated, true);
        assert.equal(getMockDoc('reports/anon_rpt_t82').reporterId, 'anon_session_999');
        assert.equal(isAnonymousReportRecord(getMockDoc('reports/anon_rpt_t82')), true);
        assert.equal(isAnonymousSessionRecord(getMockDoc('siskaSessions/anon_sess_999')), true);
        const anonStorageMap = new Map([
          [`siska-ai-chat:${mappedUid}`, 'privat'],
          ['siska-anon:draft-t82', 'anon-data'],
        ]);
        clearPrivateSsoClientStorage(mappedUid, {
          sessionStorage: {
            removeItem(k) {
              anonStorageMap.delete(k);
            },
          },
          localStorage: null,
        });
        assert.equal(anonStorageMap.has(`siska-ai-chat:${mappedUid}`), false);
        assert.equal(anonStorageMap.get('siska-anon:draft-t82'), 'anon-data');

        // Validasi status sesi pusat via Mock HTTP IdP: ketika pusat nonaktif -> firebase-bridge & sensitive report ditolak 401
        idp.setCentralSessionActive(false);
        const bridgeRevokedRes = await firebaseBridgePost(
          new NextRequest(`${baseOrigin}/siska/api/v1/auth/firebase-bridge`, {
            method: 'POST',
            headers: {
              Cookie: `siska_session=${encodeURIComponent(sess2Token)}`,
              Origin: baseOrigin,
              'X-Requested-With': 'XMLHttpRequest',
            },
          }),
        );
        assert.equal(bridgeRevokedRes.status, 401);
        assert.ok(getMockRevokedUids().has(mappedUid));

        // Sesi lokal petugas bisa logout lokal cleanly tanpa menyentuh yang lain
        const localLogoutOk = await localLogoutPost(
          new NextRequest(`${baseOrigin}/siska/api/v1/auth/local/logout`, {
            method: 'POST',
            headers: {
              Cookie: `siska_session=${encodeURIComponent(localToken)}`,
              Origin: baseOrigin,
              'X-Requested-With': 'XMLHttpRequest',
            },
          }),
        );
        assert.equal(localLogoutOk.status, 200);
        assert.equal(
          (
            await reportsGet(
              new NextRequest(`${baseOrigin}/siska/api/v1/reports`, {
                headers: { Cookie: `siska_session=${encodeURIComponent(localToken)}` },
              }),
              { params: Promise.resolve({}) },
            )
          ).status,
          401,
        );

        // ── 6. Konflik Email → Antrean Rekonsiliasi → Linking Admin Menjaga Data Laporan Lama ──
        idp.setCentralSessionActive(true);
        const adminUid2 = 'admin_ops_2_t82';
        seedMockAuthUser({
          uid: adminUid2,
          email: 'petugas2.t82@siska.test',
          displayName: 'Petugas Rekonsiliasi',
          customClaims: { role: 'admin' },
        });
        seedMockDocs([
          {
            path: `users/${adminUid2}`,
            data: {
              uid: adminUid2,
              displayName: 'Petugas Rekonsiliasi',
              email: 'petugas2.t82@siska.test',
              role: 'admin',
              status: 'active',
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          },
        ]);

        const legacyUid = 'legacy_user_t82';
        seedMockAuthUser({
          uid: legacyUid,
          email: 'dosenvictim@uin-suka.ac.id',
          displayName: 'Dosen Lama',
          customClaims: { role: 'reporter' },
        });
        seedMockDocs([
          {
            path: `users/${legacyUid}`,
            data: {
              uid: legacyUid,
              displayName: 'Dosen Lama',
              email: 'dosenvictim@uin-suka.ac.id',
              role: 'reporter',
              status: 'active',
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          },
          {
            path: 'reports/rpt_legacy_t82',
            data: {
              reporterId: legacyUid,
              category: 'Verbal',
              description: 'Laporan lama sebelum SSO',
              status: 'in_review',
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          },
        ]);

        const launchConflict = await ssoLaunchGet(
          new NextRequest(`${baseOrigin}/siska/api/v1/auth/sso/launch`, {
            headers: { 'x-forwarded-for': '198.51.100.9' },
          }),
        );
        const launchConflictUrl = new URL(launchConflict.headers.get('location'));
        const conflictSub = '8a4e2190-77c5-4c88-b4d2-1234567890ab';
        idp.issueAuthorizationCode({
          code: 'code_email_conflict',
          codeChallenge: launchConflictUrl.searchParams.get('code_challenge'),
          redirectUri: callbackUrl,
          claims: {
            sub: conflictSub,
            jti: 'jti-conflict-email',
            profile: {
              email: 'dosenvictim@uin-suka.ac.id',
              name: 'Dosen SSO',
              role: 'DOSEN',
              status: 'active',
            },
          },
        });
        const cbConflict = await ssoCallbackGet(
          new NextRequest(
            `${callbackUrl}?code=code_email_conflict&state=${encodeURIComponent(
              launchConflictUrl.searchParams.get('state'),
            )}`,
            {
              headers: {
                'x-forwarded-for': '198.51.100.10',
                Cookie: `siska_sso_tx=${encodeURIComponent(
                  extractCookieValue(launchConflict.headers.getSetCookie(), 'siska_sso_tx'),
                )}`,
              },
            },
          ),
        );
        assert.equal(cbConflict.status, 302);
        assert.match(
          cbConflict.headers.get('location'),
          /sso_error=account_reconciliation_required/,
        );

        const reconItem = listMockCollectionDocs('ssoReconciliationQueue')[0];
        assert.ok(reconItem);
        const reconLinkRes = await adminReconLinkPost(
          new NextRequest(
            `${baseOrigin}/siska/api/v1/admin/sso/reconciliation/${reconItem.id}/link`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${makeBearerToken({ uid: adminUid2, email: 'petugas2.t82@siska.test', role: 'admin' })}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ targetUid: legacyUid }),
            },
          ),
          { params: Promise.resolve({ id: reconItem.id }) },
        );
        assert.equal(reconLinkRes.status, 200);
        assert.equal(getMockDoc(`users/${legacyUid}`).mysukaUserId, conflictSub);
        assert.equal(getMockDoc('reports/rpt_legacy_t82').reporterId, legacyUid);

        // ── 7. Verifikasi Redaksi Log (Tidak ada code/code_verifier/client_secret/token/cookie di output log) ──
        const originalConsoleError = console.error;
        const capturedLogs = [];
        console.error = (...args) => capturedLogs.push(args.map(String).join(' '));
        try {
          toErrorResponse(
            new ApiError({
              code: 'INTERNAL_ERROR',
              status: 500,
              message: 'Gagal internal.',
              internalReason: `Failed exchange client_secret=${clientSecret}&code=auth_code_secret_99&code_verifier=pkce_ver_xyz Bearer eyJhbGciOiJSUzI1NiIsImtpZCI6ImsxIn0.eyJzdWIiOiIxMjMifQ.signature123 siska_session=sess_cookie_val`,
            }),
            'req_log_redact_1',
          );
          const redactedDirect = redactSensitiveLogText(
            `cookie=siska_session=raw_tok; client_secret=${clientSecret}; access_token=tok_raw_1`,
          );
          assert.doesNotMatch(redactedDirect, new RegExp(clientSecret));
          assert.doesNotMatch(capturedLogs.join('\n'), new RegExp(clientSecret));
          assert.doesNotMatch(capturedLogs.join('\n'), /auth_code_secret_99/);
          assert.doesNotMatch(capturedLogs.join('\n'), /pkce_ver_xyz/);
          assert.doesNotMatch(capturedLogs.join('\n'), /signature123/);
          assert.doesNotMatch(capturedLogs.join('\n'), /sess_cookie_val/);
        } finally {
          console.error = originalConsoleError;
        }
      },
    );
  } finally {
    await idp.close();
  }
});
