// Helper Read-Through Cache & Invalidation (Fail-Open)

import { getRedisClient } from '@/server/cache/redis-client';

if (typeof window !== 'undefined') {
  throw new Error(
    '[SISKA Security Violation] src/server/cache/cache-helper.ts tidak boleh diimpor di sisi browser/client.',
  );
}

export const CACHE_TTL_SECONDS = {
  REPORTS_SUMMARY_REPORTER: 60,
  REPORTS_SUMMARY_ADMIN: 30,
  NOTIFICATIONS_UNREAD_COUNT: 30,
  EDUCATION_LIST: 300,
  EDUCATION_DETAIL: 600,
  PROFILE: 120,
} as const;

export interface GetOrSetCacheOptions<T> {
  key: string;
  ttlSeconds: number;
  fetcher: () => Promise<T>;
  context?: string;
}

function logCacheWarning(operation: string, context: string | undefined, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  console.warn(
    JSON.stringify({
      level: 'warn',
      subsystem: 'redis_cache',
      operation,
      context: context ?? 'general',
      error: message.slice(0, 200),
    }),
  );
}

// Read-Through Cache dengan Fail-Open ke Source of Truth (Firestore)
export async function getOrSetCache<T>(options: GetOrSetCacheOptions<T>): Promise<T> {
  const client = getRedisClient();
  if (!client) {
    return options.fetcher();
  }

  try {
    const cached = await client.get<T>(options.key);
    if (cached !== null && cached !== undefined) {
      return cached;
    }
  } catch (error) {
    logCacheWarning('get', options.context, error);
    return options.fetcher();
  }

  const fresh = await options.fetcher();

  try {
    await client.set(options.key, fresh, { ex: options.ttlSeconds });
  } catch (error) {
    logCacheWarning('set', options.context, error);
  }

  return fresh;
}

// Menghapus satu atau beberapa key cache (Fail-Open)
export async function invalidateCacheKeys(
  keys: readonly (string | null | undefined)[],
  context?: string,
): Promise<void> {
  const client = getRedisClient();
  if (!client) {
    return;
  }

  const uniqueKeys = Array.from(
    new Set(keys.filter((k): k is string => typeof k === 'string' && k.length > 0)),
  );
  if (uniqueKeys.length === 0) {
    return;
  }

  try {
    await client.del(...uniqueKeys);
  } catch (error) {
    logCacheWarning('del', context, error);
  }
}

// Membaca angka versi cache untuk versioned-key invalidation
export async function getCacheVersion(versionKey: string, context?: string): Promise<number> {
  const client = getRedisClient();
  if (!client) {
    return 1;
  }

  try {
    const raw = await client.get<number | string>(versionKey);
    const parsed = typeof raw === 'number' ? raw : Number(raw);
    if (Number.isInteger(parsed) && parsed > 0) {
      return parsed;
    }
    return 1;
  } catch (error) {
    logCacheWarning('get_version', context, error);
    return 1;
  }
}

// Menaikkan angka versi cache untuk invalidasi daftar publik tanpa SCAN/KEYS
export async function bumpCacheVersion(versionKey: string, context?: string): Promise<number> {
  const client = getRedisClient();
  if (!client) {
    return 1;
  }

  try {
    const next = await client.incr(versionKey);
    return Number.isFinite(next) && next > 0 ? next : 1;
  } catch (error) {
    logCacheWarning('bump_version', context, error);
    return 1;
  }
}
