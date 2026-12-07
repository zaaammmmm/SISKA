import test from 'node:test';
import assert from 'node:assert/strict';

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

// In-memory mock implementing RedisClientLike (Upstash Redis subset)
function createMockUpstashRedis(options = {}) {
  const kv = new Map();
  const zsets = new Map();
  const counters = new Map();
  const stats = {
    gets: 0,
    sets: 0,
    dels: 0,
    incrs: 0,
    zadds: 0,
  };

  return {
    kv,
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
      return entry.value;
    },
    async set(key, value, opts) {
      stats.sets += 1;
      if (options.failWrite) throw new Error('Simulated Redis SET failure');
      const expiresAt = opts?.ex
        ? Date.now() + opts.ex * 1000
        : opts?.px
          ? Date.now() + opts.px
          : null;
      kv.set(key, { value, expiresAt });
      return 'OK';
    },
    async del(...keys) {
      stats.dels += 1;
      if (options.failWrite) throw new Error('Simulated Redis DEL failure');
      let deleted = 0;
      for (const key of keys) {
        if (kv.delete(key)) deleted += 1;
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
