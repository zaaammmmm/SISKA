// Standarisasi Key Redis SISKA

import { createHash } from 'node:crypto';

if (typeof window !== 'undefined') {
  throw new Error(
    '[SISKA Security Violation] src/server/cache/key-builder.ts tidak boleh diimpor di sisi browser/client.',
  );
}

const DEFAULT_DEV_PREFIX = 'siska:dev';
const DEFAULT_PROD_PREFIX = 'siska:prod';

export function resolveRedisKeyPrefix(): string {
  const raw = process.env.REDIS_KEY_PREFIX?.trim();
  if (raw) {
    return raw.replace(/:+$/, '');
  }
  return process.env.NODE_ENV === 'production'
    ? DEFAULT_PROD_PREFIX
    : DEFAULT_DEV_PREFIX;
}

export function hashCachePart(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 16);
}

export const redisKeys = {
  rateLimit(action: string, subjectKey: string): string {
    return `${resolveRedisKeyPrefix()}:rl:${action}:${subjectKey}`;
  },

  reportsSummaryReporter(uid: string): string {
    return `${resolveRedisKeyPrefix()}:cache:reports:summary:reporter:${uid}`;
  },

  reportsSummaryAdmin(): string {
    return `${resolveRedisKeyPrefix()}:cache:reports:summary:admin`;
  },

  reportsListAll(): string {
    return `${resolveRedisKeyPrefix()}:cache:reports:list:all`;
  },

  unreadNotificationCount(uid: string): string {
    return `${resolveRedisKeyPrefix()}:cache:notif:unread:${uid}`;
  },

  educationVersion(): string {
    return `${resolveRedisKeyPrefix()}:cache:edu:ver`;
  },

  educationPublicList(version: number, queryFingerprint: string): string {
    return `${resolveRedisKeyPrefix()}:cache:edu:pub:v${version}:${hashCachePart(queryFingerprint)}`;
  },

  educationDetail(idOrSlug: string): string {
    return `${resolveRedisKeyPrefix()}:cache:edu:detail:${idOrSlug}`;
  },

  profile(uid: string): string {
    return `${resolveRedisKeyPrefix()}:cache:profile:${uid}`;
  },

  ssoTransaction(state: string): string {
    return `${resolveRedisKeyPrefix()}:sso:tx:${state}`;
  },

  ssoJtiReplay(jtiHash: string): string {
    return `${resolveRedisKeyPrefix()}:sso:jti:${jtiHash}`;
  },

  ssoJwks(jwksUrl: string): string {
    return `${resolveRedisKeyPrefix()}:sso:jwks:${hashCachePart(jwksUrl)}`;
  },

  session(sessionHash: string): string {
    return `${resolveRedisKeyPrefix()}:sess:${sessionHash}`;
  },

  sessionIndexUid(uid: string): string {
    return `${resolveRedisKeyPrefix()}:sess:uid:${uid}`;
  },

  sessionIndexMysukaUser(mysukaUserId: string): string {
    return `${resolveRedisKeyPrefix()}:sess:mysuka:${mysukaUserId}`;
  },

  sessionIndexMysukaSid(mysukaSid: string): string {
    return `${resolveRedisKeyPrefix()}:sess:sid:${mysukaSid}`;
  },
} as const;
