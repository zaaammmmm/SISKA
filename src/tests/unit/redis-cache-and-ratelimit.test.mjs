import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';

import {
  resetMockFirebaseAdmin,
  seedMockDocs,
} from '../firebase-admin-mock.mjs';

process.env.FIREBASE_PROJECT_ID = 'demo-siska';
process.env.FIREBASE_STORAGE_BUCKET = 'demo-siska.appspot.com';
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8085';
process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
process.env.DATA_ENCRYPTION_KEY =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

import {
  bumpCacheVersion,
  checkRedisHealth,
  getCacheVersion,
  getOrSetCache,
  invalidateCacheKeys,
  redisKeys,
  setRedisClientForTesting,
} from '@/server/cache';
import { ApiError } from '@/server/errors/api-error';
import {
  clearInMemoryRateLimitBuckets,
  enforceRateLimit,
} from '@/server/rate-limit/limiter';
import {
  createEducationMaterial,
  deleteEducationMaterial,
  getEducationDetail,
  listEducationMaterials,
  updateEducationMaterial,
} from '@/server/services/education.service';
import {
  createNotification,
  getUnreadNotificationCount,
  markNotificationAsRead,
} from '@/server/services/notification.service';
import {
  getMyProfile,
  updateMyChatAlias,
} from '@/server/services/profile.service';
import {
  createReport,
  getReportsSummary,
  updateReportStatus,
} from '@/server/services/report.service';
import {
  assertFreshHandoffJti,
  recordBackchannelLogoutJti,
} from '@/server/sso/jti-replay.service';
import {
  clearJwksCache,
  fetchJwksKeyByKid,
} from '@/server/sso/jwt-verifier';
import {
  createSiskaSession,
  getSiskaSessionRecordByHash,
  patchSiskaSessionFields,
  revokeMysukaSessionsBySubject,
  rotateSiskaSession,
  verifySiskaSessionToken,
} from '@/server/sso/session.service';
import {
  consumeSsoTransaction,
  createSsoTransaction,
} from '@/server/sso/transaction.service';

// In-memory mock implementing RedisClientLike (Upstash Redis subset)
function createMockUpstashRedis(options = {}) {
  const kv = new Map();
  const sets = new Map();
  const zsets = new Map();
  const counters = new Map();
  const stats = {
    gets: 0,
    getdels: 0,
    sets: 0,
    dels: 0,
    incrs: 0,
    sadds: 0,
    smembers: 0,
    srems: 0,
    zadds: 0,
  };

  return {
    kv,
    sets,
    zsets,
    stats,
    async ping() {
      if (options.failPing) throw new Error('Simulated ping failure');
      return 'PONG';
    },
    async get(key) {
      stats.gets += 1;
      if (options.failRead) throw new Error('Simulated Redis GET failure');
      const entry = kv.get(key);
      if (!entry) return null;
      if (entry.expiresAt && Date.now() > entry.expiresAt) {
        kv.delete(key);
        return null;
      }
      return structuredClone(entry.value);
    },
    async getdel(key) {
      stats.getdels += 1;
      if (options.failRead || options.failWrite) {
        throw new Error('Simulated Redis GETDEL failure');
      }
      const entry = kv.get(key);
      kv.delete(key);
      if (!entry) return null;
      if (entry.expiresAt && Date.now() > entry.expiresAt) {
        return null;
      }
      return structuredClone(entry.value);
    },
    async set(key, value, opts) {
      stats.sets += 1;
      if (options.failWrite) throw new Error('Simulated Redis SET failure');
      if (opts?.nx) {
        const existing = kv.get(key);
        if (existing && (!existing.expiresAt || Date.now() <= existing.expiresAt)) {
          return null;
        }
      }
      const expiresAt = opts?.ex
        ? Date.now() + opts.ex * 1000
        : opts?.px
          ? Date.now() + opts.px
          : null;
      kv.set(key, { value: structuredClone(value), expiresAt });
      return 'OK';
    },
    async del(...keys) {
      stats.dels += 1;
      if (options.failWrite) throw new Error('Simulated Redis DEL failure');
      let deleted = 0;
      for (const key of keys) {
        if (kv.delete(key)) deleted += 1;
        if (sets.delete(key)) deleted += 1;
        if (zsets.delete(key)) deleted += 1;
      }
      return deleted;
    },
    async incr(key) {
      stats.incrs += 1;
      if (options.failWrite) throw new Error('Simulated Redis INCR failure');
      const current = Number(counters.get(key) ?? kv.get(key)?.value ?? 0) + 1;
      counters.set(key, current);
      kv.set(key, { value: current, expiresAt: null });
      return current;
    },
    async expire(_key, _seconds) {
      if (options.failWrite) throw new Error('Simulated Redis EXPIRE failure');
      return 1;
    },
    async sadd(key, ...members) {
      stats.sadds += 1;
      if (options.failWrite) throw new Error('Simulated Redis SADD failure');
      const set = sets.get(key) ?? new Set();
      let added = 0;
      for (const m of members) {
        if (!set.has(m)) {
          set.add(m);
          added += 1;
        }
      }
      sets.set(key, set);
      return added;
    },
    async smembers(key) {
      stats.smembers += 1;
      if (options.failRead) throw new Error('Simulated Redis SMEMBERS failure');
      const set = sets.get(key);
      return set ? Array.from(set) : [];
    },
    async srem(key, ...members) {
      stats.srems += 1;
      if (options.failWrite) throw new Error('Simulated Redis SREM failure');
      const set = sets.get(key);
      if (!set) return 0;
      let removed = 0;
      for (const m of members) {
        if (set.delete(m)) removed += 1;
      }
      return removed;
    },
    async zremrangebyscore(key, min, max) {
      if (options.failRateLimit) throw new Error('Simulated Redis ZSET failure');
      const list = zsets.get(key) ?? [];
      const minNum = Number(min);
      const maxNum = Number(max);
      const kept = list.filter((item) => item.score < minNum || item.score > maxNum);
      zsets.set(key, kept);
      return list.length - kept.length;
    },
    async zadd(key, item) {
      stats.zadds += 1;
      if (options.failRateLimit) throw new Error('Simulated Redis ZADD failure');
      const list = zsets.get(key) ?? [];
      list.push({ score: item.score, member: item.member });
      list.sort((a, b) => a.score - b.score);
      zsets.set(key, list);
      return 1;
    },
    async zcard(key) {
      if (options.failRateLimit) throw new Error('Simulated Redis ZCARD failure');
      return (zsets.get(key) ?? []).length;
    },
    async zrange(key, start, stop, opts) {
      if (options.failRateLimit) throw new Error('Simulated Redis ZRANGE failure');
      const list = zsets.get(key) ?? [];
      const slice = list.slice(Number(start), Number(stop) + 1);
      if (opts?.withScores) {
        const out = [];
        for (const item of slice) {
          out.push(item.member, item.score);
        }
        return out;
      }
      return slice.map((item) => item.member);
    },
    async pexpire(_key, _ms) {
      return 1;
    },
  };
}

test.afterEach(() => {
  setRedisClientForTesting(undefined);
  clearInMemoryRateLimitBuckets();
  resetMockFirebaseAdmin();
});

test('Fase 1: checkRedisHealth melaporkan status disabled, ok, dan degraded dengan aman', async () => {
  setRedisClientForTesting(null);
  const disabled = await checkRedisHealth();
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.status, 'disabled');

  setRedisClientForTesting(createMockUpstashRedis());
  const healthy = await checkRedisHealth();
  assert.equal(healthy.enabled, true);
  assert.equal(healthy.status, 'ok');
  assert.equal(typeof healthy.latencyMs, 'number');

  setRedisClientForTesting(createMockUpstashRedis({ failPing: true }));
  const degraded = await checkRedisHealth();
  assert.equal(degraded.enabled, true);
  assert.equal(degraded.status, 'degraded');
});

test('Fase 1: enforceRateLimit memakai Redis ZSET sliding window dan menolak ke-(N+1) dengan 429', async () => {
  const mockRedis = createMockUpstashRedis();
  setRedisClientForTesting(mockRedis);

  const rule = { action: 'test:redis_rl', maxRequests: 2, windowMs: 60_000 };
  await enforceRateLimit('uid_alpha', rule);
  await enforceRateLimit('uid_alpha', rule);

  assert.equal(mockRedis.stats.zadds, 2);

  await assert.rejects(
    () => enforceRateLimit('uid_alpha', rule),
    (err) =>
      err instanceof ApiError &&
      err.code === 'RATE_LIMITED' &&
      err.status === 429 &&
      Number(err.headers?.['Retry-After']) >= 1,
  );
});

test('Fase 1: enforceRateLimit fail-open ke in-memory fallback saat Redis gangguan', async () => {
  const brokenRedis = createMockUpstashRedis({ failRateLimit: true });
  setRedisClientForTesting(brokenRedis);

  const rule = { action: 'test:fallback_rl', maxRequests: 1, windowMs: 60_000 };
  await enforceRateLimit('uid_beta', rule);

  await assert.rejects(
    () => enforceRateLimit('uid_beta', rule),
    (err) => err instanceof ApiError && err.code === 'RATE_LIMITED' && err.status === 429,
  );
});

test('Fase 2: getOrSetCache melakukan cache hit/miss, invalidation, version bump, dan fail-open', async () => {
  const mockRedis = createMockUpstashRedis();
  setRedisClientForTesting(mockRedis);

  let fetchCalls = 0;
  const key = 'siska:test:sample';

  const first = await getOrSetCache({
    key,
    ttlSeconds: 60,
    fetcher: async () => {
      fetchCalls += 1;
      return { count: 42 };
    },
  });
  assert.deepEqual(first, { count: 42 });
  assert.equal(fetchCalls, 1);

  const second = await getOrSetCache({
    key,
    ttlSeconds: 60,
    fetcher: async () => {
      fetchCalls += 1;
      return { count: 99 };
    },
  });
  assert.deepEqual(second, { count: 42 });
  assert.equal(fetchCalls, 1);

  await invalidateCacheKeys([key]);
  const third = await getOrSetCache({
    key,
    ttlSeconds: 60,
    fetcher: async () => {
      fetchCalls += 1;
      return { count: 99 };
    },
  });
  assert.deepEqual(third, { count: 99 });
  assert.equal(fetchCalls, 2);

  // Version bump
  const verKey = redisKeys.educationVersion();
  assert.equal(await getCacheVersion(verKey), 1);
  const nextVer = await bumpCacheVersion(verKey);
  assert.equal(nextVer, 1); // 0 -> 1 on first INCR
  const nextVer2 = await bumpCacheVersion(verKey);
  assert.equal(nextVer2, 2);
  assert.equal(await getCacheVersion(verKey), 2);

  // Fail-open saat Redis down
  setRedisClientForTesting(createMockUpstashRedis({ failRead: true, failWrite: true }));
  const fallbackVal = await getOrSetCache({
    key,
    ttlSeconds: 60,
    fetcher: async () => ({ ok: true }),
  });
  assert.deepEqual(fallbackVal, { ok: true });
});

test('Fase 2: getReportsSummary, getUnreadNotificationCount, education, dan profile ter-cache serta ter-invalidasi saat mutasi', async () => {
  const mockRedis = createMockUpstashRedis();
  setRedisClientForTesting(mockRedis);

  seedMockDocs([
    {
      path: 'users/uid_rep1',
      data: {
        uid: 'uid_rep1',
        displayName: 'Pelapor Satu',
        email: 'rep1@test.local',
        role: 'reporter',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    },
    {
      path: 'users/uid_adm1',
      data: {
        uid: 'uid_adm1',
        displayName: 'Admin Satu',
        email: 'adm1@test.local',
        role: 'admin',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    },
  ]);

  const reporterCaller = {
    uid: 'uid_rep1',
    email: 'rep1@test.local',
    role: 'reporter',
    claimVerified: true,
  };
  const adminCaller = {
    uid: 'uid_adm1',
    email: 'adm1@test.local',
    role: 'admin',
    claimVerified: true,
  };

  // 1. Report Summary cache + invalidation pada createReport & updateReportStatus
  const initialSummary = await getReportsSummary(reporterCaller);
  assert.equal(initialSummary.total, 0);
  assert.equal(mockRedis.kv.has(redisKeys.reportsSummaryReporter('uid_rep1')), true);

  const created = await createReport(
    reporterCaller,
    {
      category: 'verbal',
      description: 'Laporan uji coba integrasi cache Redis pada dashboard.',
      location: 'Gedung A',
      incidentAt: null,
    },
    'req_redis_rep_1',
  );

  // Cache reporter & admin summary harus sudah ter-invalidasi
  assert.equal(mockRedis.kv.has(redisKeys.reportsSummaryReporter('uid_rep1')), false);

  const afterCreateSummary = await getReportsSummary(reporterCaller);
  assert.equal(afterCreateSummary.total, 1);
  assert.equal(afterCreateSummary.byStatus.submitted, 1);

  const adminSummaryBefore = await getReportsSummary(adminCaller);
  assert.equal(adminSummaryBefore.total, 1);
  assert.equal(mockRedis.kv.has(redisKeys.reportsSummaryAdmin()), true);

  await updateReportStatus(
    adminCaller,
    created.id,
    { status: 'under_review', note: 'Mulai peninjauan' },
    'req_redis_rep_2',
  );
  assert.equal(mockRedis.kv.has(redisKeys.reportsSummaryAdmin()), false);
  assert.equal(mockRedis.kv.has(redisKeys.reportsSummaryReporter('uid_rep1')), false);

  const afterReviewSummary = await getReportsSummary(reporterCaller);
  assert.equal(afterReviewSummary.byStatus.under_review, 1);

  // 2. Notification unread count cache + invalidation
  const unread1 = await getUnreadNotificationCount(reporterCaller);
  assert.equal(unread1.unreadCount, 1); // dari updateReportStatus
  assert.equal(mockRedis.kv.has(redisKeys.unreadNotificationCount('uid_rep1')), true);

  const createdNotif = await createNotification({
    recipientUid: 'uid_rep1',
    type: 'system_announcement',
    title: 'Info Sistem',
    body: 'Pesan pengujian cache notifikasi',
  });
  assert.equal(mockRedis.kv.has(redisKeys.unreadNotificationCount('uid_rep1')), false);

  const unread2 = await getUnreadNotificationCount(reporterCaller);
  assert.equal(unread2.unreadCount, 2);

  await markNotificationAsRead(reporterCaller, createdNotif.id);
  assert.equal(mockRedis.kv.has(redisKeys.unreadNotificationCount('uid_rep1')), false);

  const unread3 = await getUnreadNotificationCount(reporterCaller);
  assert.equal(unread3.unreadCount, 1);

  // 3. Education public list & detail cache + versioned invalidation
  const edu = await createEducationMaterial(
    adminCaller,
    {
      title: 'Panduan Keamanan Kampus',
      slug: 'panduan-keamanan-kampus',
      tag: 'Panduan',
      category: 'guide',
      icon: 'shield',
      excerpt: 'Ringkasan panduan keamanan kampus.',
      content: 'Konten lengkap panduan keamanan kampus untuk mahasiswa.',
      readingTimeMinutes: 4,
      isPublished: true,
      sortOrder: 1,
    },
    'req_redis_edu_1',
  );

  const list1 = await listEducationMaterials({ limit: 10 }, null);
  assert.equal(list1.items.length, 1);

  const detail1 = await getEducationDetail(edu.slug, null);
  assert.equal(detail1.title, 'Panduan Keamanan Kampus');
  assert.equal(mockRedis.kv.has(redisKeys.educationDetail(edu.slug)), true);

  await updateEducationMaterial(
    adminCaller,
    edu.id,
    { title: 'Panduan Keamanan Kampus (Revisi)' },
    'req_redis_edu_2',
  );
  assert.equal(mockRedis.kv.has(redisKeys.educationDetail(edu.slug)), false);

  const detail2 = await getEducationDetail(edu.slug, null);
  assert.equal(detail2.title, 'Panduan Keamanan Kampus (Revisi)');

  await deleteEducationMaterial(adminCaller, edu.id, 'req_redis_edu_3');
  const listAfterDelete = await listEducationMaterials({ limit: 10 }, null);
  assert.equal(listAfterDelete.items.length, 0);

  // 4. Profile cache + invalidation saat update chatAlias
  const prof1 = await getMyProfile(reporterCaller);
  assert.equal(prof1.displayName, 'Pelapor Satu');
  assert.equal(mockRedis.kv.has(redisKeys.profile('uid_rep1')), true);

  await updateMyChatAlias(
    reporterCaller,
    { action: 'set', chatAlias: 'Bunga Melati' },
    'req_redis_alias_1',
  );
  assert.equal(mockRedis.kv.has(redisKeys.profile('uid_rep1')), false);

  const prof2 = await getMyProfile(reporterCaller);
  assert.equal(prof2.chatAlias, 'Bunga Melati');
});

function makeTestSsoConfig() {
  return {
    enabled: true,
    issuer: 'https://mysuka.web.id',
    clientId: 'siska',
    clientSecret: 'test_secret_value_123456',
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
    activitySyncThrottleSeconds: 45,
    jwksCacheTtlSeconds: 300,
    httpTimeoutMs: 5000,
    rollout: {
      allowLocalReporterRegistration: false,
      allowLocalReporterLogin: false,
    },
  };
}

test('Fase 3: ssoTransactions di Redis memakai SETEX + GETDEL sekali pakai dan fail-closed saat Redis error', async () => {
  const mockRedis = createMockUpstashRedis();
  setRedisClientForTesting(mockRedis);
  const cfg = makeTestSsoConfig();

  const created = await createSsoTransaction({
    returnTo: '/siska/user/reports',
    config: cfg,
  });
  assert.equal(mockRedis.kv.has(redisKeys.ssoTransaction(created.state)), true);

  const consumed = await consumeSsoTransaction({
    state: created.state,
    browserBindingToken: created.browserBindingToken,
    config: cfg,
  });
  assert.equal(consumed.state, created.state);
  assert.equal(consumed.returnTo, '/siska/user/reports');
  assert.equal(mockRedis.stats.getdels, 1);
  assert.equal(mockRedis.kv.has(redisKeys.ssoTransaction(created.state)), false);

  // Replay attempt harus ditolak (sekali pakai)
  await assert.rejects(
    () =>
      consumeSsoTransaction({
        state: created.state,
        browserBindingToken: created.browserBindingToken,
        config: cfg,
      }),
    (err) => err instanceof ApiError && err.status === 400,
  );

  // Fail-closed saat Redis down
  setRedisClientForTesting(createMockUpstashRedis({ failRead: true, failWrite: true }));
  await assert.rejects(
    () => createSsoTransaction({ returnTo: '/siska/dashboard', config: cfg }),
    (err) => err instanceof ApiError && err.status === 500,
  );
});

test('Fase 3: ssoJtiReplay di Redis menegakkan anti-replay atomik (SET NX EX) dan fail-closed saat Redis error', async () => {
  const mockRedis = createMockUpstashRedis();
  setRedisClientForTesting(mockRedis);

  const now = new Date();
  const expiresAt = new Date(now.getTime() + 60_000);

  await assertFreshHandoffJti({
    jti: 'jti-redis-handoff-1',
    sub: 'mysuka-sub-1',
    expiresAt,
    now,
  });

  await assert.rejects(
    () =>
      assertFreshHandoffJti({
        jti: 'jti-redis-handoff-1',
        sub: 'mysuka-sub-1',
        expiresAt,
        now,
      }),
    (err) => err instanceof ApiError && err.status === 401,
  );

  const firstLogout = await recordBackchannelLogoutJti({
    jti: 'jti-redis-logout-1',
    sub: 'mysuka-sub-1',
    expiresAt,
    now,
  });
  assert.equal(firstLogout.isDuplicate, false);

  const secondLogout = await recordBackchannelLogoutJti({
    jti: 'jti-redis-logout-1',
    sub: 'mysuka-sub-1',
    expiresAt,
    now,
  });
  assert.equal(secondLogout.isDuplicate, true);

  // Fail-closed saat Redis error
  setRedisClientForTesting(createMockUpstashRedis({ failWrite: true }));
  await assert.rejects(
    () =>
      assertFreshHandoffJti({
        jti: 'jti-redis-fail-closed',
        sub: 'mysuka-sub-1',
        expiresAt,
        now,
      }),
    (err) => err instanceof ApiError && err.status === 500,
  );
});

test('Fase 3: jwksCache L2 Redis menghemat fetch saat cold start L1 dan mendukung rotasi kid', async () => {
  clearJwksCache();
  const mockRedis = createMockUpstashRedis();
  setRedisClientForTesting(mockRedis);

  const kp1 = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const kp2 = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk1 = { ...kp1.publicKey.export({ format: 'jwk' }), kid: 'kid-v1', use: 'sig', alg: 'RS256' };
  const jwk2 = { ...kp2.publicKey.export({ format: 'jwk' }), kid: 'kid-v2', use: 'sig', alg: 'RS256' };

  let fetchCount = 0;
  let activeKeys = [jwk1];
  const mockFetch = async () => {
    fetchCount += 1;
    return new Response(JSON.stringify({ keys: activeKeys }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const jwksUrl = 'https://mysuka.web.id/.well-known/jwks.json';
  const key1 = await fetchJwksKeyByKid({
    jwksUrl,
    kid: 'kid-v1',
    cacheTtlSeconds: 300,
    timeoutMs: 3000,
    fetchFn: mockFetch,
  });
  assert.ok(key1);
  assert.equal(fetchCount, 1);
  assert.equal(mockRedis.kv.has(redisKeys.ssoJwks(jwksUrl)), true);

  // Simulasi cold start serverless: hapus L1 Map, seharusnya hit L2 Redis tanpa fetch ulang
  clearJwksCache();
  const key1FromL2 = await fetchJwksKeyByKid({
    jwksUrl,
    kid: 'kid-v1',
    cacheTtlSeconds: 300,
    timeoutMs: 3000,
    fetchFn: mockFetch,
  });
  assert.ok(key1FromL2);
  assert.equal(fetchCount, 1);

  // Rotasi kid baru: L1 & L2 tidak punya kid-v2 -> harus fetch ulang
  activeKeys = [jwk1, jwk2];
  const key2 = await fetchJwksKeyByKid({
    jwksUrl,
    kid: 'kid-v2',
    cacheTtlSeconds: 300,
    timeoutMs: 3000,
    fetchFn: mockFetch,
  });
  assert.ok(key2);
  assert.equal(fetchCount, 2);
});

test('Fase 4: siskaSessions di Redis mendukung siklus hidup sesi, rotasi, secondary index SET back-channel logout, dan fail-closed', async () => {
  const mockRedis = createMockUpstashRedis();
  setRedisClientForTesting(mockRedis);
  const cfg = makeTestSsoConfig();

  seedMockDocs([
    {
      path: 'users/uid_sso_rep',
      data: {
        uid: 'uid_sso_rep',
        displayName: 'Mahasiswa SSO',
        email: 'mhs@uin-suka.ac.id',
        role: 'reporter',
        authSource: 'mysuka',
        mysukaUserId: 'mysuka-u-100',
        status: 'active',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    },
    {
      path: 'users/uid_local_op',
      data: {
        uid: 'uid_local_op',
        displayName: 'Operator Lokal',
        email: 'op@siska.local',
        role: 'reporter',
        authSource: 'local',
        status: 'active',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    },
  ]);

  const now = new Date();
  const ssoCreated = await createSiskaSession({
    uid: 'uid_sso_rep',
    role: 'reporter',
    authSource: 'mysuka',
    mysukaUserId: 'mysuka-u-100',
    mysukaSid: 'sid-100',
    now,
    config: cfg,
  });
  const localCreated = await createSiskaSession({
    uid: 'uid_local_op',
    role: 'reporter',
    authSource: 'local',
    now,
    config: cfg,
  });

  // Cek sesi & secondary index SET terbentuk di Redis
  assert.equal(mockRedis.kv.has(redisKeys.session(ssoCreated.sessionHash)), true);
  assert.equal(
    mockRedis.sets.get(redisKeys.sessionIndexMysukaUser('mysuka-u-100'))?.has(ssoCreated.sessionHash),
    true,
  );
  assert.equal(
    mockRedis.sets.get(redisKeys.sessionIndexMysukaSid('sid-100'))?.has(ssoCreated.sessionHash),
    true,
  );

  // Verifikasi & patch aktivitas
  const verified = await verifySiskaSessionToken(ssoCreated.rawToken, {
    now: new Date(now.getTime() + 60_000),
    config: cfg,
    touchActivity: true,
  });
  assert.equal(verified.session.uid, 'uid_sso_rep');

  await patchSiskaSessionFields(
    ssoCreated.sessionHash,
    { lastCentralCheckAt: new Date(now.getTime() + 120_000) },
    new Date(now.getTime() + 120_000),
  );
  const patchedRecord = await getSiskaSessionRecordByHash(ssoCreated.sessionHash);
  assert.ok(patchedRecord?.lastCentralCheckAt);

  // Rotasi sesi: token baru aktif, token lama berstatus session_revoked
  const rotated = await rotateSiskaSession(ssoCreated.rawToken, {
    now: new Date(now.getTime() + 180_000),
    config: cfg,
  });
  await assert.rejects(
    () =>
      verifySiskaSessionToken(ssoCreated.rawToken, {
        now: new Date(now.getTime() + 181_000),
        config: cfg,
      }),
    (err) => err instanceof ApiError && err.status === 401 && err.reason === 'session_revoked',
  );

  // Back-channel logout via secondary index SET mencabut sesi SSO tanpa menyentuh sesi lokal
  const revokeRes = await revokeMysukaSessionsBySubject({
    mysukaUserId: 'mysuka-u-100',
    mysukaSid: 'sid-100',
    reason: 'backchannel_logout',
    now: new Date(now.getTime() + 200_000),
  });
  assert.equal(revokeRes.revokedCount, 1);
  assert.deepEqual(revokeRes.affectedUids, ['uid_sso_rep']);

  await assert.rejects(
    () =>
      verifySiskaSessionToken(rotated.rawToken, {
        now: new Date(now.getTime() + 201_000),
        config: cfg,
      }),
    (err) => err instanceof ApiError && err.status === 401 && err.reason === 'session_revoked',
  );

  // Sesi lokal tetap aktif dan tidak terpengaruh
  const localVerified = await verifySiskaSessionToken(localCreated.rawToken, {
    now: new Date(now.getTime() + 201_000),
    config: cfg,
  });
  assert.equal(localVerified.session.uid, 'uid_local_op');

  // Fail-closed saat Redis error
  setRedisClientForTesting(createMockUpstashRedis({ failRead: true, failWrite: true }));
  await assert.rejects(
    () => verifySiskaSessionToken(localCreated.rawToken, { now, config: cfg }),
    (err) => err instanceof ApiError && err.status === 500,
  );
});
