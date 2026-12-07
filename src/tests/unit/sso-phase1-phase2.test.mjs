/**
 * SISKA — Automated Verification Suite for My-SUKA SSO Phase 1 & Phase 2
 * Covers T1.1–T1.4 (Foundation, Schema, Rules, Redaction, Rate Limits)
 * and T2.1–T2.4 (PKCE S256, Transaction Store, JWKS/RS256, JTI Replay, Exchange Client).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { generateKeyPairSync, sign } from 'node:crypto';
import { resolve as resolvePath } from 'node:path';

import {
  resetMockFirebaseAdmin,
  getMockDoc,
} from '../firebase-admin-mock.mjs';

import { FIRESTORE_COLLECTIONS, firestoreCollections } from '@/lib/firebase/firestore';
import {
  ApiError,
  redactSensitiveLogText,
  toErrorResponse,
} from '@/server/errors/api-error';
import { RATE_LIMIT_POLICIES, enforceRateLimit } from '@/server/rate-limit/limiter';
import { buildAuditEventData } from '@/server/services/audit.service';
import {
  SSO_COOKIE_NAMES,
  SSO_JWT_TYPES,
  SSO_LIMITS,
  validateConfiguredUrl,
  resolveSsoRolloutFlags,
  resolveMysukaSsoConfig,
  requireMysukaSsoConfig,
} from '@/server/sso/config';
import {
  computePkceS256Challenge,
  validateInternalReturnTo,
  createSsoTransaction,
  consumeSsoTransaction,
} from '@/server/sso/transaction.service';
import {
  assertFreshHandoffJti,
  recordBackchannelLogoutJti,
} from '@/server/sso/jti-replay.service';
import {
  clearJwksCache,
  verifyMysukaHandoffJwt,
  verifyMysukaBackchannelLogoutJwt,
} from '@/server/sso/jwt-verifier';
import { exchangeAuthorizationCode } from '@/server/sso/idp-client';

process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8085';
process.env.FIREBASE_AUTH_EMULATOR_HOST ||= '127.0.0.1:9099';
process.env.FIREBASE_STORAGE_EMULATOR_HOST ||= '127.0.0.1:9199';
process.env.FIREBASE_PROJECT_ID ||= 'demo-siska';

const PROJECT_ROOT = resolvePath(process.cwd());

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
      const header = {
        alg: 'RS256',
        typ: 'JWT',
        kid,
        ...headerOverrides,
      };
      const headerB64 = Buffer.from(JSON.stringify(header), 'utf8').toString('base64url');
      const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
      const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'ascii');
      const signature = sign('RSA-SHA256', signingInput, privateKey).toString('base64url');
      return `${headerB64}.${payloadB64}.${signature}`;
    },
  };
}

function makeBaseTestConfig(overrides = {}) {
  return {
    enabled: true,
    issuer: 'https://mysuka.web.id',
    clientId: 'siska',
    clientSecret: 'test-super-secret-siska-only',
    callbackUrl: 'https://mysuka.web.id/siska/sso-callback',
    jwksUrl: 'https://mysuka.web.id/.well-known/jwks.json',
    dashboardPath: '/siska/dashboard',
    portalDashboardUrl: 'https://mysuka.web.id/dashboard',
    launchUrl: 'https://mysuka.web.id/api/sso/launch',
    exchangeUrl: 'https://mysuka.web.id/api/sso/exchange',
    sessionStatusUrl: null,
    sessionActivityUrl: null,
    idleTimeoutSeconds: 1800,
    idleWarningSeconds: 120,
    absoluteLifetimeSeconds: 28800,
    centralCheckIntervalSeconds: 180,
    jwksCacheTtlSeconds: 300,
    httpTimeoutMs: 5000,
    rollout: {
      allowLocalReporterRegistration: false,
      allowLocalReporterLogin: false,
    },
    ...overrides,
  };
}

function makeValidHandoffClaims(nowSec, overrides = {}) {
  return {
    iss: 'https://mysuka.web.id',
    aud: 'siska',
    sub: '2b9f7e8a-5e4d-4a73-a87f-6b8c0d1f1234',
    iat: nowSec,
    exp: nowSec + 60,
    jti: `jti-${Math.random().toString(36).slice(2)}`,
    typ: 'mysuka_sso',
    service_id: 'siska',
    sid: 'sid-portal-001',
    profile: {
      nim_nip: '22106050001',
      email: 'mahasiswa@student.uin-suka.ac.id',
      name: 'Mahasiswa Uji',
      role: 'MAHASISWA',
      faculty: 'Sains dan Teknologi',
      department: 'Informatika',
      status: 'active',
      photo_url: 'https://mysuka.web.id/avatar/u1.webp',
    },
    ...overrides,
  };
}

// ── T1.1: Konfigurasi SSO & Feature Flag Rollout ────────────────────────────

test('T1.1: Konfigurasi SSO memvalidasi URL HTTPS, clamping interval, fail-fast secret kosong, dan feature flag rollout', async () => {
  await withEnv(
    {
      NODE_ENV: 'production',
      MYSUKA_ISSUER: 'https://mysuka.web.id/',
      MYSUKA_CLIENT_ID: 'siska',
      MYSUKA_CLIENT_SECRET: 'siska-prod-secret',
      MYSUKA_CALLBACK_URL: 'https://mysuka.web.id/siska/sso-callback',
      MYSUKA_JWKS_URL: 'https://mysuka.web.id/.well-known/jwks.json',
      MYSUKA_DASHBOARD_URL: '/dashboard',
      SSO_CENTRAL_CHECK_INTERVAL_SEC: '999',
      ALLOW_LOCAL_REPORTER_REGISTRATION: undefined,
      ALLOW_LOCAL_REPORTER_LOGIN: undefined,
    },
    async () => {
      assert.equal(SSO_COOKIE_NAMES.SESSION, 'siska_session');
      assert.equal(SSO_JWT_TYPES.HANDOFF, 'mysuka_sso');
      assert.equal(SSO_LIMITS.HANDOFF_JWT_MAX_TTL_SECONDS, 60);

      const cfg = requireMysukaSsoConfig();
      assert.equal(cfg.enabled, true);
      assert.equal(cfg.issuer, 'https://mysuka.web.id');
      assert.equal(cfg.dashboardPath, '/siska/dashboard');
      assert.equal(cfg.centralCheckIntervalSeconds, 300); // clamped max 300
      assert.equal(cfg.rollout.allowLocalReporterRegistration, false);
      assert.equal(cfg.rollout.allowLocalReporterLogin, false);

      assert.throws(
        () => validateConfiguredUrl('http://mysuka.web.id/sso', 'MYSUKA_ISSUER'),
        (err) => err instanceof ApiError && err.status === 500,
      );
    },
  );

  await withEnv(
    {
      NODE_ENV: 'test',
      MYSUKA_CLIENT_SECRET: '   ',
      SSO_CENTRAL_CHECK_INTERVAL_SEC: '15',
      ALLOW_LOCAL_REPORTER_REGISTRATION: 'true',
      ALLOW_LOCAL_REPORTER_LOGIN: 'false',
    },
    async () => {
      const loopback = validateConfiguredUrl('http://127.0.0.1:4001/launch', 'MYSUKA_LAUNCH_URL');
      assert.equal(loopback, 'http://127.0.0.1:4001/launch');
      assert.throws(
        () => validateConfiguredUrl('http://remote.example.com/launch', 'MYSUKA_LAUNCH_URL'),
        (err) => err instanceof ApiError && err.status === 500,
      );

      const safeCfg = resolveMysukaSsoConfig();
      assert.equal(safeCfg.enabled, false);
      assert.equal(safeCfg.centralCheckIntervalSeconds, 60); // clamped min 60

      const flags = resolveSsoRolloutFlags();
      assert.equal(flags.allowLocalReporterRegistration, true);
      assert.equal(flags.allowLocalReporterLogin, false);

      assert.throws(
        () => requireMysukaSsoConfig(),
        (err) => err instanceof ApiError && err.status === 500,
      );
    },
  );
});

// ── T1.3: Koleksi Firestore, Indeks, & Security Rules ──────────────────────

test('T1.3: Koleksi SSO terdaftar di firestore.ts, firestore.indexes.json, dan dilindungi di firestore.rules', () => {
  resetMockFirebaseAdmin();

  assert.equal(FIRESTORE_COLLECTIONS.MYSUKA_IDENTITY_MAPPINGS, 'mysukaIdentityMappings');
  assert.equal(FIRESTORE_COLLECTIONS.SSO_TRANSACTIONS, 'ssoTransactions');
  assert.equal(FIRESTORE_COLLECTIONS.SSO_JTI_REPLAY, 'ssoJtiReplay');
  assert.equal(FIRESTORE_COLLECTIONS.SISKA_SESSIONS, 'siskaSessions');
  assert.equal(FIRESTORE_COLLECTIONS.SSO_RECONCILIATION_QUEUE, 'ssoReconciliationQueue');

  assert.equal(typeof firestoreCollections.mysukaIdentityMappings, 'function');
  assert.equal(typeof firestoreCollections.ssoTransactions, 'function');
  assert.equal(typeof firestoreCollections.ssoJtiReplay, 'function');
  assert.equal(typeof firestoreCollections.siskaSessions, 'function');
  assert.equal(typeof firestoreCollections.ssoReconciliationQueue, 'function');

  const indexesJson = JSON.parse(
    readFileSync(resolvePath(PROJECT_ROOT, 'firestore.indexes.json'), 'utf8'),
  );
  const collectionGroups = new Set(indexesJson.indexes.map((idx) => idx.collectionGroup));
  assert.ok(collectionGroups.has('siskaSessions'));
  assert.ok(collectionGroups.has('ssoReconciliationQueue'));

  const rulesText = readFileSync(resolvePath(PROJECT_ROOT, 'firestore.rules'), 'utf8');
  assert.match(rulesText, /function isAccountActive\(\)/);
  assert.match(rulesText, /match \/mysukaIdentityMappings\/\{docId\}/);
  assert.match(rulesText, /match \/ssoTransactions\/\{docId\}/);
  assert.match(rulesText, /match \/ssoJtiReplay\/\{docId\}/);
  assert.match(rulesText, /match \/siskaSessions\/\{docId\}/);
  assert.match(rulesText, /match \/ssoReconciliationQueue\/\{docId\}/);
});

// ── T1.4: Audit Actions, Log Redaction, & Rate Limit Policies ───────────────

test('T1.4: Audit SSO tetap 6 field kanonis, redaksi log menyensor token/code/secret, dan rate limit SSO aktif', async () => {
  const auditDoc = buildAuditEventData({
    actorUid: 'uid-sso-1',
    action: 'sso.login_succeeded',
    targetType: 'sso_session',
    targetId: 'sess-hash-1',
    requestId: 'req_sso_01',
  });
  assert.deepEqual(Object.keys(auditDoc).sort(), [
    'action',
    'actorUid',
    'occurredAt',
    'requestId',
    'targetId',
    'targetType',
  ]);

  const rawSensitive =
    'Callback https://mysuka.web.id/siska/sso-callback?code=SECRET_CODE_1&state=st ' +
    'client_secret=TOP_SECRET code_verifier=VERIFIER_99 siska_session=SESS_ABC ' +
    'Authorization: Bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.signature_here';
  const redacted = redactSensitiveLogText(rawSensitive);
  assert.ok(!redacted.includes('SECRET_CODE_1'));
  assert.ok(!redacted.includes('TOP_SECRET'));
  assert.ok(!redacted.includes('VERIFIER_99'));
  assert.ok(!redacted.includes('SESS_ABC'));
  assert.ok(!redacted.includes('signature_here'));

  const capturedLogs = [];
  const origConsoleError = console.error;
  console.error = (msg) => capturedLogs.push(String(msg));
  try {
    toErrorResponse(
      ApiError.internal('Failed with client_secret=LEAKED_SECRET and code_verifier=LEAKED_VERIFIER'),
      'req_redact_test',
    );
  } finally {
    console.error = origConsoleError;
  }
  assert.equal(capturedLogs.length, 1);
  assert.ok(!capturedLogs[0].includes('LEAKED_SECRET'));
  assert.ok(!capturedLogs[0].includes('LEAKED_VERIFIER'));

  assert.equal(RATE_LIMIT_POLICIES.SSO_LAUNCH.action, 'sso:launch');
  assert.equal(RATE_LIMIT_POLICIES.SSO_CALLBACK.action, 'sso:callback');
  assert.equal(RATE_LIMIT_POLICIES.SSO_BACKCHANNEL_LOGOUT.action, 'sso:backchannel_logout');
  assert.equal(RATE_LIMIT_POLICIES.LOCAL_LOGIN.action, 'auth:local_login');
  assert.equal(RATE_LIMIT_POLICIES.FIREBASE_BRIDGE.action, 'auth:firebase_bridge');

  const ssoBurst = { ...RATE_LIMIT_POLICIES.SSO_LAUNCH, maxRequests: 1 };
  await enforceRateLimit('ip-sso-test', ssoBurst);
  await assert.rejects(
    () => enforceRateLimit('ip-sso-test', ssoBurst),
    (err) => err instanceof ApiError && err.code === 'RATE_LIMITED' && err.status === 429,
  );
});

// ── T2.1: PKCE S256, Anti-Open-Redirect, & Transaction Store ────────────────

test('T2.1: PKCE S256 sesuai RFC 7636, validator returnTo menolak open redirect, dan transaksi SSO sekali pakai', async () => {
  resetMockFirebaseAdmin();
  const cfg = makeBaseTestConfig();

  // RFC 7636 Appendix B test vector
  assert.equal(
    computePkceS256Challenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'),
    'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
  );

  // ReturnTo sanitization
  assert.equal(validateInternalReturnTo(null, cfg.dashboardPath), '/siska/dashboard');
  assert.equal(validateInternalReturnTo('/dashboard', cfg.dashboardPath), '/siska/dashboard');
  assert.equal(
    validateInternalReturnTo('/user/reports?status=submitted', cfg.dashboardPath),
    '/siska/user/reports?status=submitted',
  );
  for (const badReturn of [
    'https://evil.example/steal',
    'http://evil.example/steal',
    '//evil.example/steal',
    '/\\evil.example',
    '/siska/%2e%2e/other',
    'javascript:alert(1)',
    '/siska/sso-callback?code=123',
    '/siska/api/v1/reports',
  ]) {
    assert.throws(
      () => validateInternalReturnTo(badReturn, cfg.dashboardPath),
      (err) => err instanceof ApiError && err.status === 400,
      `Seharusnya menolak returnTo berbahaya: ${badReturn}`,
    );
  }

  const now = new Date('2026-12-02T12:00:00Z');
  const created = await createSsoTransaction({
    returnTo: '/user/reports',
    now,
    config: cfg,
  });

  const launch = new URL(created.launchUrl);
  assert.equal(launch.origin + launch.pathname, cfg.launchUrl);
  assert.equal(launch.searchParams.get('app'), 'siska');
  assert.equal(launch.searchParams.get('state'), created.state);
  assert.equal(launch.searchParams.get('code_challenge'), created.codeChallenge);
  assert.equal(launch.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(launch.searchParams.get('redirect_uri'), null);

  // Wrong browser binding must fail and NOT consume the transaction
  await assert.rejects(
    () =>
      consumeSsoTransaction({
        state: created.state,
        browserBindingToken: 'wrong-binding-token',
        now: new Date(now.getTime() + 5_000),
        config: cfg,
      }),
    (err) => err instanceof ApiError && err.status === 400,
  );

  // Valid consume succeeds and wipes codeVerifier
  const consumed = await consumeSsoTransaction({
    state: created.state,
    browserBindingToken: created.browserBindingToken,
    now: new Date(now.getTime() + 10_000),
    config: cfg,
  });
  assert.equal(consumed.returnTo, '/siska/user/reports');
  assert.equal(computePkceS256Challenge(consumed.codeVerifier), created.codeChallenge);

  const storedAfter = getMockDoc(`ssoTransactions/${created.state}`);
  assert.ok(storedAfter.consumedAt);
  assert.equal(storedAfter.codeVerifier, '');

  // Replay same state must fail
  await assert.rejects(
    () =>
      consumeSsoTransaction({
        state: created.state,
        browserBindingToken: created.browserBindingToken,
        now: new Date(now.getTime() + 11_000),
        config: cfg,
      }),
    (err) => err instanceof ApiError && err.status === 400,
  );

  // Expired transaction must fail
  const expiredTx = await createSsoTransaction({ now, config: cfg });
  await assert.rejects(
    () =>
      consumeSsoTransaction({
        state: expiredTx.state,
        browserBindingToken: expiredTx.browserBindingToken,
        now: new Date(now.getTime() + 301_000),
        config: cfg,
      }),
    (err) => err instanceof ApiError && err.status === 400,
  );
});

// ── T2.2 & T2.3: Verifikasi JWT RS256, Rotasi JWKS, & JTI Replay ────────────

test('T2.2 & T2.3: Verifier JWT RS256 menangani rotasi kid JWKS, menolak semua klaim/signature invalid, dan menegakkan JTI replay', async () => {
  resetMockFirebaseAdmin();
  clearJwksCache();

  const key1 = createRsaSigner('mysuka-key-1');
  const key2 = createRsaSigner('mysuka-key-2');
  let activeJwksKeys = [key1.jwk];
  let jwksFetchCount = 0;

  const mockFetch = async (url) => {
    assert.equal(url, 'https://mysuka.web.id/.well-known/jwks.json');
    jwksFetchCount += 1;
    return new Response(JSON.stringify({ keys: activeJwksKeys }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const cfg = makeBaseTestConfig();
  const now = new Date('2026-12-02T12:00:00Z');
  const nowSec = Math.floor(now.getTime() / 1000);

  // 1. Valid handoff JWT dengan key-1 (populates JWKS cache)
  const claims1 = makeValidHandoffClaims(nowSec, { jti: 'jti-valid-001' });
  const token1 = key1.signJwt(claims1);
  const verified1 = await verifyMysukaHandoffJwt(token1, {
    config: cfg,
    now,
    fetchFn: mockFetch,
  });
  assert.equal(verified1.sub, claims1.sub);
  assert.equal(verified1.profile.email, claims1.profile.email);
  assert.equal(verified1.sid, 'sid-portal-001');
  assert.equal(jwksFetchCount, 1);

  // 2. Cache hit untuk key-1 tidak melakukan fetch ulang
  const token1b = key1.signJwt(makeValidHandoffClaims(nowSec, { jti: 'jti-valid-002' }));
  await verifyMysukaHandoffJwt(token1b, { config: cfg, now, fetchFn: mockFetch });
  assert.equal(jwksFetchCount, 1);

  // 3. Key rotation: IdP menambahkan key-2; cache miss kid memicu auto-refresh JWKS
  activeJwksKeys = [key1.jwk, key2.jwk];
  const token2 = key2.signJwt(makeValidHandoffClaims(nowSec, { jti: 'jti-valid-003' }));
  const verified2 = await verifyMysukaHandoffJwt(token2, {
    config: cfg,
    now,
    fetchFn: mockFetch,
  });
  assert.equal(verified2.sub, claims1.sub);
  assert.equal(jwksFetchCount, 2);

  // 4. Replay JTI pada handoff JWT ditolak keras (401)
  await assert.rejects(
    () => verifyMysukaHandoffJwt(token1, { config: cfg, now, fetchFn: mockFetch }),
    (err) => err instanceof ApiError && err.status === 401,
  );

  // 5. Unknown kid gagal aman
  const unknownKey = createRsaSigner('kid-unknown');
  await assert.rejects(
    () =>
      verifyMysukaHandoffJwt(
        unknownKey.signJwt(makeValidHandoffClaims(nowSec)),
        { config: cfg, now, fetchFn: mockFetch },
      ),
    (err) => err instanceof ApiError && err.status === 401,
  );

  // 6. Penolakan manipulasi signature & header alg
  const parts = token1.split('.');
  const tamperedSig = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -2)}AA`;
  await assert.rejects(
    () => verifyMysukaHandoffJwt(tamperedSig, { config: cfg, now, fetchFn: mockFetch }),
    (err) => err instanceof ApiError && err.status === 401,
  );

  const algNoneToken = key1.signJwt(makeValidHandoffClaims(nowSec), { alg: 'none' });
  await assert.rejects(
    () => verifyMysukaHandoffJwt(algNoneToken, { config: cfg, now, fetchFn: mockFetch }),
    (err) => err instanceof ApiError && err.status === 401,
  );

  // 7. Penolakan seluruh klaim invalid & status nonaktif
  const invalidCases = [
    [{ iss: 'https://other.idp.invalid' }, 401],
    [{ aud: 'campusfix' }, 401],
    [{ service_id: 'campusfix' }, 401],
    [{ typ: 'mysuka_backchannel_logout' }, 401],
    [{ sub: 'not-a-uuid' }, 401],
    [{ iat: nowSec - 120, exp: nowSec - 60 }, 401], // expired > 30s skew
    [{ iat: nowSec + 60, exp: nowSec + 120 }, 401], // iat > 30s future
    [{ iat: nowSec, exp: nowSec + 120 }, 401], // TTL > 60s
    [{ profile: { ...claims1.profile, status: 'inactive' } }, 403], // inactive account -> 403
  ];

  for (const [override, expectedStatus] of invalidCases) {
    const badJwt = key2.signJwt(makeValidHandoffClaims(nowSec, override));
    await assert.rejects(
      () => verifyMysukaHandoffJwt(badJwt, { config: cfg, now, fetchFn: mockFetch }),
      (err) => err instanceof ApiError && err.status === expectedStatus,
    );
  }

  // 8. Back-channel logout JWT valid & idempotency JTI
  const logoutToken = key2.signJwt({
    iss: 'https://mysuka.web.id',
    aud: 'siska',
    sub: claims1.sub,
    iat: nowSec,
    exp: nowSec + 60,
    jti: 'jti-logout-001',
    typ: 'mysuka_backchannel_logout',
    sid: 'sid-portal-001',
  });
  const verifiedLogout = await verifyMysukaBackchannelLogoutJwt(logoutToken, {
    config: cfg,
    now,
    fetchFn: mockFetch,
  });
  assert.equal(verifiedLogout.typ, 'mysuka_backchannel_logout');
  assert.equal(verifiedLogout.sid, 'sid-portal-001');

  // Handoff JWT ditolak oleh verifier back-channel
  await assert.rejects(
    () =>
      verifyMysukaBackchannelLogoutJwt(
        key2.signJwt(makeValidHandoffClaims(nowSec)),
        { config: cfg, now, fetchFn: mockFetch },
      ),
    (err) => err instanceof ApiError && err.status === 401,
  );

  // JTI replay store: idempoten pada back-channel logout & terisolasi antar-purpose
  const firstLogout = await recordBackchannelLogoutJti({
    jti: 'shared-jti-id',
    sub: claims1.sub,
    expiresAt: new Date((nowSec + 60) * 1000),
    now,
  });
  assert.equal(firstLogout.isDuplicate, false);

  const secondLogout = await recordBackchannelLogoutJti({
    jti: 'shared-jti-id',
    sub: claims1.sub,
    expiresAt: new Date((nowSec + 60) * 1000),
    now,
  });
  assert.equal(secondLogout.isDuplicate, true);

  // Purpose 'mysuka_sso' tidak bertabrakan dengan 'mysuka_backchannel_logout'
  await assertFreshHandoffJti({
    jti: 'shared-jti-id',
    sub: claims1.sub,
    expiresAt: new Date((nowSec + 60) * 1000),
    now,
  });
});

// ── T2.4: Backend Code Exchange Client ──────────────────────────────────────

test('T2.4: exchangeAuthorizationCode mengirim payload kontrak §5.5, memvalidasi redirect URI/TTL, dan memetakan error dengan aman', async () => {
  const cfg = makeBaseTestConfig();
  let capturedBody = null;

  const successFetch = async (url, init) => {
    assert.equal(url, cfg.exchangeUrl);
    assert.equal(init.method, 'POST');
    capturedBody = JSON.parse(init.body);
    return new Response(
      JSON.stringify({
        token_type: 'Bearer',
        access_token: 'handoff.jwt.token',
        expires_in: 60,
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const exchanged = await exchangeAuthorizationCode({
    code: 'one-time-code-123',
    codeVerifier: 'verifier-abc',
    redirectUri: cfg.callbackUrl,
    requestId: 'req_ex_1',
    config: cfg,
    fetchFn: successFetch,
  });

  assert.deepEqual(capturedBody, {
    grant_type: 'authorization_code',
    client_id: 'siska',
    client_secret: 'test-super-secret-siska-only',
    code: 'one-time-code-123',
    redirect_uri: 'https://mysuka.web.id/siska/sso-callback',
    code_verifier: 'verifier-abc',
  });
  assert.deepEqual(exchanged, {
    tokenType: 'Bearer',
    accessToken: 'handoff.jwt.token',
    expiresIn: 60,
  });

  // Redirect URI mismatch ditolak sebelum request
  await assert.rejects(
    () =>
      exchangeAuthorizationCode({
        code: 'c',
        codeVerifier: 'v',
        redirectUri: 'https://evil.example/callback',
        requestId: 'req_ex_bad_uri',
        config: cfg,
        fetchFn: successFetch,
      }),
    (err) => err instanceof ApiError && err.status === 400,
  );

  // Handoff expires_in > 60 ditolak
  await assert.rejects(
    () =>
      exchangeAuthorizationCode({
        code: 'c',
        codeVerifier: 'v',
        requestId: 'req_ex_long_ttl',
        config: cfg,
        fetchFn: async () =>
          new Response(
            JSON.stringify({ token_type: 'Bearer', access_token: 'jwt', expires_in: 300 }),
            { status: 200 },
          ),
      }),
    (err) => err instanceof ApiError && err.status === 500,
  );

  // Mapping error kontrak §13
  const errorMappings = [
    [400, { error: 'invalid_grant' }, 401, 'UNAUTHENTICATED'],
    [401, { error: 'invalid_client' }, 500, 'INTERNAL_ERROR'],
    [403, { error: 'access_denied' }, 403, 'FORBIDDEN'],
    [404, { error: 'unknown_service' }, 500, 'INTERNAL_ERROR'],
    [429, { error: 'rate_limited' }, 429, 'RATE_LIMITED'],
  ];

  for (const [httpStatus, payload, expectedStatus, expectedCode] of errorMappings) {
    await assert.rejects(
      () =>
        exchangeAuthorizationCode({
          code: 'c',
          codeVerifier: 'v',
          requestId: 'req_ex_err',
          config: cfg,
          fetchFn: async () =>
            new Response(JSON.stringify(payload), {
              status: httpStatus,
              headers: httpStatus === 429 ? { 'Retry-After': '15' } : {},
            }),
        }),
      (err) =>
        err instanceof ApiError &&
        err.status === expectedStatus &&
        err.code === expectedCode &&
        !err.message.includes('test-super-secret'),
    );
  }

  // Network / timeout error
  await assert.rejects(
    () =>
      exchangeAuthorizationCode({
        code: 'c',
        codeVerifier: 'v',
        requestId: 'req_ex_net',
        config: cfg,
        fetchFn: async () => {
          throw new Error('ECONNREFUSED');
        },
      }),
    (err) => err instanceof ApiError && err.status === 500,
  );
});
