// Singleton Client Upstash Redis (Server-Only)

import { Redis } from '@upstash/redis';
import { resolveRedisKeyPrefix } from '@/server/cache/key-builder';

if (typeof window !== 'undefined') {
  throw new Error(
    '[SISKA Security Violation] src/server/cache/redis-client.ts tidak boleh diimpor di sisi browser/client.',
  );
}

export interface RedisSetOptions {
  ex?: number;
  px?: number;
  nx?: boolean;
}

export interface RedisZAddItem {
  score: number;
  member: string;
}

export interface RedisZRangeOptions {
  withScores?: boolean;
  rev?: boolean;
  byScore?: boolean;
  offset?: number;
  count?: number;
}

export interface RedisClientLike {
  get<T = unknown>(key: string): Promise<T | null>;
  getdel<T = unknown>(key: string): Promise<T | null>;
  set(key: string, value: unknown, opts?: RedisSetOptions): Promise<unknown>;
  del(...keys: string[]): Promise<number>;
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  sadd(key: string, ...members: string[]): Promise<number>;
  smembers<T = string[]>(key: string): Promise<T>;
  srem(key: string, ...members: string[]): Promise<number>;
  ping(): Promise<string>;
  zremrangebyscore(key: string, min: number | string, max: number | string): Promise<number>;
  zadd(key: string, item: RedisZAddItem): Promise<number | null>;
  zcard(key: string): Promise<number>;
  zrange<T = unknown[]>(
    key: string,
    min: number | string,
    max: number | string,
    opts?: RedisZRangeOptions,
  ): Promise<T>;
  pexpire(key: string, milliseconds: number): Promise<number>;
}

export interface RedisRuntimeConfig {
  enabled: boolean;
  configured: boolean;
  keyPrefix: string;
}

export interface RedisHealthStatus {
  enabled: boolean;
  status: 'disabled' | 'ok' | 'degraded';
  latencyMs: number | null;
}

let cachedClient: RedisClientLike | null = null;
let cachedCredentialFingerprint = '';
let testOverrideClient: RedisClientLike | null | undefined = undefined;

function isValidUpstashUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:') {
      return true;
    }
    if (
      process.env.NODE_ENV !== 'production' &&
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function resolveRedisConfig(): RedisRuntimeConfig {
  const explicitFlag = process.env.REDIS_ENABLED?.trim().toLowerCase();
  const rawUrl = process.env.UPSTASH_REDIS_REST_URL?.trim() ?? '';
  const rawToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim() ?? '';
  const configured = Boolean(rawUrl && rawToken && isValidUpstashUrl(rawUrl));

  let enabled: boolean;
  if (testOverrideClient !== undefined) {
    enabled = testOverrideClient !== null;
  } else if (explicitFlag === 'false' || explicitFlag === '0') {
    enabled = false;
  } else if (explicitFlag === 'true' || explicitFlag === '1') {
    enabled = configured;
  } else {
    enabled = configured;
  }

  return {
    enabled,
    configured: testOverrideClient !== undefined ? testOverrideClient !== null : configured,
    keyPrefix: resolveRedisKeyPrefix(),
  };
}

export function getRedisClient(): RedisClientLike | null {
  if (testOverrideClient !== undefined) {
    return testOverrideClient;
  }

  const config = resolveRedisConfig();
  if (!config.enabled) {
    return null;
  }

  const url = process.env.UPSTASH_REDIS_REST_URL?.trim() ?? '';
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim() ?? '';
  const fingerprint = `${url}::${token.length}`;

  if (cachedClient && cachedCredentialFingerprint === fingerprint) {
    return cachedClient;
  }

  const instance = new Redis({ url, token });
  cachedClient = instance as unknown as RedisClientLike;
  cachedCredentialFingerprint = fingerprint;
  return cachedClient;
}

export function setRedisClientForTesting(client: RedisClientLike | null | undefined): void {
  testOverrideClient = client;
  if (client === undefined) {
    cachedClient = null;
    cachedCredentialFingerprint = '';
  }
}

export async function checkRedisHealth(timeoutMs = 2000): Promise<RedisHealthStatus> {
  const client = getRedisClient();
  if (!client) {
    return {
      enabled: false,
      status: 'disabled',
      latencyMs: null,
    };
  }

  const startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const pingPromise = client.ping();
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Redis ping timeout')), timeoutMs);
    });
    const pong = await Promise.race([pingPromise, timeoutPromise]);
    const ok = String(pong).toUpperCase() === 'PONG';
    return {
      enabled: true,
      status: ok ? 'ok' : 'degraded',
      latencyMs: Date.now() - startedAt,
    };
  } catch {
    return {
      enabled: true,
      status: 'degraded',
      latencyMs: Date.now() - startedAt,
    };
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}
