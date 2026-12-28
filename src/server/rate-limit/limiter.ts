// Pembatas Laju Permintaan (Upstash Redis Sliding Window + In-Memory Fallback)

import { randomUUID } from 'node:crypto';
import { getRedisClient, redisKeys } from '@/server/cache';
import { ApiError } from '@/server/errors/api-error';

export interface RateLimitRule {
  action: string;
  maxRequests: number;
  windowMs: number;
}

// Kebijakan Rate Limit
export const RATE_LIMIT_POLICIES = {
  CREATE_REPORT: {
    action: 'report:create',
    maxRequests: 10,
    windowMs: 60_000,
  },
  UPLOAD_EVIDENCE: {
    action: 'evidence:upload',
    maxRequests: 15,
    windowMs: 60_000,
  },
  SEND_MESSAGE: {
    action: 'chat:send_message',
    maxRequests: 30,
    windowMs: 60_000,
  },
  AI_CHAT: {
    action: 'ai:chat',
    maxRequests: 20,
    windowMs: 60_000,
  },
  ADMIN_MUTATION: {
    action: 'admin:mutation',
    maxRequests: 30,
    windowMs: 60_000,
  },
  SSO_LAUNCH: {
    action: 'sso:launch',
    maxRequests: 20,
    windowMs: 60_000,
  },
  SSO_CALLBACK: {
    action: 'sso:callback',
    maxRequests: 20,
    windowMs: 60_000,
  },
  SSO_BACKCHANNEL_LOGOUT: {
    action: 'sso:backchannel_logout',
    maxRequests: 60,
    windowMs: 60_000,
  },
  LOCAL_LOGIN: {
    action: 'auth:local_login',
    maxRequests: 10,
    windowMs: 60_000,
  },
  FIREBASE_BRIDGE: {
    action: 'auth:firebase_bridge',
    maxRequests: 20,
    windowMs: 60_000,
  },
  AUTH_ACTIVITY: {
    action: 'auth:activity',
    maxRequests: 30,
    windowMs: 60_000,
  },
  PROFILE_ALIAS: {
    action: 'profile:alias',
    maxRequests: 20,
    windowMs: 60_000,
  },
} as const satisfies Record<string, RateLimitRule>;

interface WindowEntry {
  timestamps: number[];
}

const buckets = new Map<string, WindowEntry>();
const MAX_IN_MEMORY_BUCKETS = 1000;

export function clearInMemoryRateLimitBuckets(): void {
  buckets.clear();
}

// Prioritaskan header proxy platform terpercaya sebelum x-forwarded-for agar tidak mudah di-spoof
export function resolveClientIpKey(request: Request): string {
  const vercelIp = request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim();
  const cfIp = request.headers.get('cf-connecting-ip')?.trim();
  const xRealIp = request.headers.get('x-real-ip')?.trim();
  const xff = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return vercelIp || cfIp || xRealIp || xff || 'unknown';
}

function pruneExpiredBuckets(now: number, maxWindowMs: number): void {
  if (buckets.size <= MAX_IN_MEMORY_BUCKETS) return;
  const cutoff = now - maxWindowMs;
  for (const [k, entry] of buckets) {
    if (entry.timestamps.length === 0 || entry.timestamps[entry.timestamps.length - 1] <= cutoff) {
      buckets.delete(k);
    }
  }
}

function enforceInMemoryRateLimit(subjectKey: string, rule: RateLimitRule): void {
  const now = Date.now();
  pruneExpiredBuckets(now, rule.windowMs);
  const windowStart = now - rule.windowMs;
  const mapKey = `${rule.action}:${subjectKey}`;

  const existing = buckets.get(mapKey);
  const validTimestamps = existing
    ? existing.timestamps.filter((ts) => ts > windowStart)
    : [];

  if (validTimestamps.length >= rule.maxRequests) {
    const oldestInWindow = validTimestamps[0] ?? now;
    const retryAfterMs = Math.max(1000, oldestInWindow + rule.windowMs - now);
    const retryAfterSeconds = Math.ceil(retryAfterMs / 1000);
    throw ApiError.rateLimited(retryAfterSeconds);
  }

  validTimestamps.push(now);
  buckets.set(mapKey, { timestamps: validTimestamps });
}

// Pemeriksaan Kuota Permintaan (Redis Sliding Window dengan Fallback In-Memory)
export async function enforceRateLimit(
  subjectKey: string,
  rule: RateLimitRule,
): Promise<void> {
  const client = getRedisClient();
  if (!client) {
    enforceInMemoryRateLimit(subjectKey, rule);
    return;
  }

  const now = Date.now();
  const windowStart = now - rule.windowMs;
  const key = redisKeys.rateLimit(rule.action, subjectKey);

  try {
    await client.zremrangebyscore(key, 0, windowStart);
    const currentCount = await client.zcard(key);

    if (currentCount >= rule.maxRequests) {
      const oldest = await client.zrange<(string | number)[]>(key, 0, 0, {
        withScores: true,
      });
      const parsedOldest =
        Array.isArray(oldest) && oldest.length >= 2 ? Number(oldest[1]) : now;
      const oldestInWindow = Number.isFinite(parsedOldest) ? parsedOldest : now;
      const retryAfterMs = Math.max(1000, oldestInWindow + rule.windowMs - now);
      const retryAfterSeconds = Math.ceil(retryAfterMs / 1000);
      throw ApiError.rateLimited(retryAfterSeconds);
    }

    const member = `${now}:${randomUUID()}`;
    await Promise.all([
      client.zadd(key, { score: now, member }),
      client.pexpire(key, rule.windowMs),
    ]);
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }

    // Fail-open ke in-memory fallback agar layanan pelaporan tetap tersedia saat Redis gangguan
    const message = error instanceof Error ? error.message : String(error);
    console.warn(
      JSON.stringify({
        level: 'warn',
        subsystem: 'rate_limiter',
        action: rule.action,
        fallback: 'in_memory',
        error: message.slice(0, 200),
      }),
    );
    enforceInMemoryRateLimit(subjectKey, rule);
  }
}
