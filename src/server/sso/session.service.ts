// Layanan Sesi Server

import { getBasePath } from '@/lib/base-path';
import { getAdminAuth, getAdminDb } from '@/lib/firebase/admin';
import { firestoreCollections, toIsoStringOrNull } from '@/lib/firebase/firestore';
import { getRedisClient, redisKeys, type RedisClientLike } from '@/server/cache';
import { ApiError } from '@/server/errors/api-error';
import { recordAuditEvent } from '@/server/services/audit.service';
import {
  assertInstitutionIdentityEligibleForSso,
  isAnonymousSessionRecord,
} from '@/server/sso/anonymous-isolation';
import {
  SSO_COOKIE_NAMES,
  resolveMysukaSsoConfig,
  type MysukaSsoConfig,
} from '@/server/sso/config';
import {
  generateSecureRandomToken,
  sha256Hex,
} from '@/server/sso/transaction.service';
import type {
  AuthSource,
  SiskaSessionDocument,
  UserDocument,
  UserRole,
} from '@/types/domain';

if (typeof window !== 'undefined') {
  throw new Error(
    '[SISKA Security Violation] src/server/sso/session.service.ts tidak boleh diimpor di sisi browser/client.',
  );
}

const OPAQUE_SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,256}$/;

export interface CreatedSiskaSession {
  rawToken: string;
  sessionHash: string;
  session: SiskaSessionDocument;
  maxAgeSeconds: number;
}

export interface VerifiedSiskaSession {
  sessionHash: string;
  session: SiskaSessionDocument;
  user: UserDocument;
  role: UserRole;
  claimVerified: boolean;
  remainingIdleSeconds: number | null;
}

function parseTimestampMs(value: unknown): number {
  const iso = toIsoStringOrNull(value);
  if (!iso) {
    return Number.NaN;
  }
  return new Date(iso).getTime();
}

function serializeSessionForRedis(
  session: SiskaSessionDocument,
): SiskaSessionDocument {
  return {
    ...session,
    createdAt: toIsoStringOrNull(session.createdAt) ?? new Date().toISOString(),
    expiresAt: toIsoStringOrNull(session.expiresAt) ?? new Date().toISOString(),
    lastActivityAt:
      toIsoStringOrNull(session.lastActivityAt) ?? new Date().toISOString(),
    lastCentralCheckAt: toIsoStringOrNull(session.lastCentralCheckAt),
    centralActivitySyncedAt: toIsoStringOrNull(session.centralActivitySyncedAt),
    revokedAt: toIsoStringOrNull(session.revokedAt),
    firebaseBridgeBoundAt: toIsoStringOrNull(session.firebaseBridgeBoundAt),
  };
}

function computeRemainingSessionTtlSeconds(
  expiresAt: Date | string,
  nowMs: number,
  minSeconds = 60,
): number {
  const expiresAtMs = parseTimestampMs(expiresAt);
  if (!Number.isFinite(expiresAtMs)) {
    return minSeconds;
  }
  return Math.max(minSeconds, Math.ceil((expiresAtMs - nowMs) / 1000));
}

async function removeSessionFromRedisIndexes(
  redis: RedisClientLike,
  sessionHash: string,
  session: SiskaSessionDocument,
): Promise<void> {
  const removals: Promise<unknown>[] = [];
  if (session.uid) {
    removals.push(
      redis.srem(redisKeys.sessionIndexUid(session.uid), sessionHash),
    );
  }
  if (session.mysukaUserId) {
    removals.push(
      redis.srem(
        redisKeys.sessionIndexMysukaUser(session.mysukaUserId),
        sessionHash,
      ),
    );
  }
  if (session.mysukaSid) {
    removals.push(
      redis.srem(
        redisKeys.sessionIndexMysukaSid(session.mysukaSid),
        sessionHash,
      ),
    );
  }
  if (removals.length > 0) {
    await Promise.all(removals);
  }
}

// Baca Dokumen Sesi Terpadu (Redis / Firestore Fallback)
export async function getSiskaSessionRecordByHash(
  sessionHash: string,
): Promise<SiskaSessionDocument | null> {
  const redis = getRedisClient();
  if (redis) {
    try {
      const record = await redis.get<SiskaSessionDocument>(
        redisKeys.session(sessionHash),
      );
      return record && typeof record === 'object' ? record : null;
    } catch (error) {
      throw ApiError.internal(
        error instanceof Error
          ? error.message
          : 'Gagal membaca sesi autentikasi dari Redis.',
        'Layanan sesi autentikasi sedang mengalami kendala.',
      );
    }
  }

  const snap = await firestoreCollections.siskaSessions().doc(sessionHash).get();
  if (!snap.exists) {
    return null;
  }
  return snap.data() as SiskaSessionDocument;
}

// Perbarui Sebagian Field Sesi Terpadu (Redis / Firestore Fallback)
export async function patchSiskaSessionFields(
  sessionHash: string,
  patch: Partial<SiskaSessionDocument>,
  now = new Date(),
  existingSession?: SiskaSessionDocument,
): Promise<void> {
  const redis = getRedisClient();
  if (redis) {
    try {
      const key = redisKeys.session(sessionHash);
      const existing =
        existingSession ?? (await redis.get<SiskaSessionDocument>(key));
      if (!existing || typeof existing !== 'object') {
        return;
      }
      const merged = serializeSessionForRedis({
        ...existing,
        ...patch,
      });
      const ttlSeconds = computeRemainingSessionTtlSeconds(
        merged.expiresAt,
        now.getTime(),
        60,
      );
      await redis.set(key, merged, { ex: ttlSeconds });
      return;
    } catch (error) {
      throw ApiError.internal(
        error instanceof Error
          ? error.message
          : 'Gagal memperbarui sesi autentikasi di Redis.',
        'Layanan sesi autentikasi sedang mengalami kendala.',
      );
    }
  }

  await firestoreCollections
    .siskaSessions()
    .doc(sessionHash)
    .update(patch as Record<string, unknown>);
}

// Utilitas Cookie HTTP

export function parseCookieHeader(
  cookieHeader: string | null,
): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) {
    return result;
  }

  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const rawKey = part.slice(0, eqIdx).trim();
    const rawVal = part.slice(eqIdx + 1).trim();
    if (!rawKey) continue;
    try {
      result[rawKey] = decodeURIComponent(rawVal);
    } catch {
      result[rawKey] = rawVal;
    }
  }

  return result;
}

export function readCookieFromRequest(
  request: Request,
  cookieName: string,
): string | null {
  const cookies = parseCookieHeader(request.headers.get('cookie'));
  const value = cookies[cookieName];
  return typeof value === 'string' && value.trim().length > 0
    ? value.trim()
    : null;
}

export function resolveCookiePath(): string {
  const bp = getBasePath();
  return bp || '/';
}

export function shouldUseSecureCookie(request?: Request): boolean {
  if (process.env.NODE_ENV === 'production') {
    return true;
  }
  if (!request) {
    return false;
  }
  const forwardedProto = request.headers
    .get('x-forwarded-proto')
    ?.split(',')[0]
    ?.trim()
    .toLowerCase();
  if (forwardedProto === 'https') {
    return true;
  }
  try {
    return new URL(request.url).protocol === 'https:';
  } catch {
    return false;
  }
}

export function serializeHttpOnlyCookie(
  name: string,
  value: string,
  options: {
    maxAgeSeconds: number;
    expiresAt?: Date;
    path: string;
    secure: boolean;
    sameSite?: 'Lax' | 'Strict' | 'None';
  },
): string {
  const safeMaxAge = Math.max(0, Math.floor(options.maxAgeSeconds));
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${options.path}`,
    `Max-Age=${safeMaxAge}`,
    'HttpOnly',
    `SameSite=${options.sameSite ?? 'Lax'}`,
  ];
  if (options.expiresAt) {
    parts.push(`Expires=${options.expiresAt.toUTCString()}`);
  }
  if (options.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function appendSessionCookie(
  response: Response,
  rawToken: string,
  options: { maxAgeSeconds: number; request?: Request },
): void {
  response.headers.append(
    'Set-Cookie',
    serializeHttpOnlyCookie(SSO_COOKIE_NAMES.SESSION, rawToken, {
      maxAgeSeconds: options.maxAgeSeconds,
      path: resolveCookiePath(),
      secure: shouldUseSecureCookie(options.request),
      sameSite: 'Lax',
    }),
  );
}

export function clearSessionCookie(
  response: Response,
  options?: { request?: Request },
): void {
  response.headers.append(
    'Set-Cookie',
    serializeHttpOnlyCookie(SSO_COOKIE_NAMES.SESSION, '', {
      maxAgeSeconds: 0,
      expiresAt: new Date(0),
      path: resolveCookiePath(),
      secure: shouldUseSecureCookie(options?.request),
      sameSite: 'Lax',
    }),
  );
}

export function appendTransactionCookie(
  response: Response,
  bindingToken: string,
  options: { maxAgeSeconds: number; request?: Request },
): void {
  response.headers.append(
    'Set-Cookie',
    serializeHttpOnlyCookie(SSO_COOKIE_NAMES.TRANSACTION, bindingToken, {
      maxAgeSeconds: options.maxAgeSeconds,
      path: resolveCookiePath(),
      secure: shouldUseSecureCookie(options.request),
      sameSite: 'Lax',
    }),
  );
}

export function clearTransactionCookie(
  response: Response,
  options?: { request?: Request },
): void {
  response.headers.append(
    'Set-Cookie',
    serializeHttpOnlyCookie(SSO_COOKIE_NAMES.TRANSACTION, '', {
      maxAgeSeconds: 0,
      expiresAt: new Date(0),
      path: resolveCookiePath(),
      secure: shouldUseSecureCookie(options?.request),
      sameSite: 'Lax',
    }),
  );
}

// Siklus Hidup Sesi

export async function createSiskaSession(input: {
  uid: string;
  role: UserRole;
  authSource: AuthSource;
  mysukaUserId?: string | null;
  mysukaSid?: string | null;
  rotatedFrom?: string | null;
  expiresAtOverride?: Date;
  now?: Date;
  config?: MysukaSsoConfig;
}): Promise<CreatedSiskaSession> {
  const cfg = input.config ?? resolveMysukaSsoConfig();
  const now = input.now ?? new Date();
  const rawToken = generateSecureRandomToken(32);
  const sessionHash = sha256Hex(rawToken);
  const defaultExpiresAt = new Date(
    now.getTime() + cfg.absoluteLifetimeSeconds * 1000,
  );
  let expiresAt = defaultExpiresAt;
  if (
    input.expiresAtOverride instanceof Date &&
    Number.isFinite(input.expiresAtOverride.getTime())
  ) {
    expiresAt =
      input.expiresAtOverride.getTime() < defaultExpiresAt.getTime()
        ? input.expiresAtOverride
        : defaultExpiresAt;
  }
  const maxAgeSeconds = Math.max(
    0,
    Math.floor((expiresAt.getTime() - now.getTime()) / 1000),
  );

  const session: SiskaSessionDocument = {
    sessionHash,
    uid: input.uid,
    role: input.role,
    authSource: input.authSource,
    mysukaUserId:
      input.authSource === 'mysuka' ? (input.mysukaUserId ?? null) : null,
    mysukaSid: input.authSource === 'mysuka' ? (input.mysukaSid ?? null) : null,
    createdAt: now,
    expiresAt,
    lastActivityAt: now,
    lastCentralCheckAt: input.authSource === 'mysuka' ? now : null,
    centralActivitySyncedAt: input.authSource === 'mysuka' ? now : null,
    revokedAt: null,
    revokeReason: null,
    rotatedFrom: input.rotatedFrom ?? null,
    firebaseBridgeBoundAt: null,
    identityChannel: 'institution',
  };

  const redis = getRedisClient();
  if (redis) {
    const sessionTtlSeconds = Math.max(60, maxAgeSeconds);
    const indexTtlSeconds = Math.max(
      sessionTtlSeconds,
      cfg.absoluteLifetimeSeconds + 300,
    );
    try {
      await redis.set(
        redisKeys.session(sessionHash),
        serializeSessionForRedis(session),
        { ex: sessionTtlSeconds },
      );

      const indexOps: Promise<unknown>[] = [
        redis.sadd(redisKeys.sessionIndexUid(session.uid), sessionHash),
        redis.expire(redisKeys.sessionIndexUid(session.uid), indexTtlSeconds),
      ];
      if (session.authSource === 'mysuka' && session.mysukaUserId) {
        const userIdxKey = redisKeys.sessionIndexMysukaUser(session.mysukaUserId);
        indexOps.push(
          redis.sadd(userIdxKey, sessionHash),
          redis.expire(userIdxKey, indexTtlSeconds),
        );
      }
      if (session.authSource === 'mysuka' && session.mysukaSid) {
        const sidIdxKey = redisKeys.sessionIndexMysukaSid(session.mysukaSid);
        indexOps.push(
          redis.sadd(sidIdxKey, sessionHash),
          redis.expire(sidIdxKey, indexTtlSeconds),
        );
      }
      await Promise.all(indexOps);
    } catch (error) {
      throw ApiError.internal(
        error instanceof Error
          ? error.message
          : 'Gagal menyimpan sesi autentikasi ke Redis.',
        'Layanan sesi autentikasi sedang mengalami kendala.',
      );
    }
  } else {
    await firestoreCollections.siskaSessions().doc(sessionHash).create(session);
  }

  return {
    rawToken,
    sessionHash,
    session,
    maxAgeSeconds,
  };
}

export async function revokeSiskaSessionByHash(
  sessionHash: string,
  reason: string,
  options?: { revokeFirebaseTokens?: boolean; now?: Date },
): Promise<{ revoked: boolean; uid: string | null }> {
  const now = options?.now ?? new Date();
  const redis = getRedisClient();

  if (redis) {
    let data: SiskaSessionDocument | null;
    try {
      data = await redis.get<SiskaSessionDocument>(
        redisKeys.session(sessionHash),
      );
    } catch (error) {
      throw ApiError.internal(
        error instanceof Error
          ? error.message
          : 'Gagal membaca sesi untuk pencabutan di Redis.',
        'Layanan sesi autentikasi sedang mengalami kendala.',
      );
    }

    if (!data || typeof data !== 'object') {
      return { revoked: false, uid: null };
    }

    const newlyRevoked = data.revokedAt === null || data.revokedAt === undefined;
    if (newlyRevoked) {
      const revokedSession = serializeSessionForRedis({
        ...data,
        revokedAt: now,
        revokeReason: reason,
      });
      const revokedTtl = computeRemainingSessionTtlSeconds(
        data.expiresAt,
        now.getTime(),
        300,
      );
      try {
        await redis.set(redisKeys.session(sessionHash), revokedSession, {
          ex: revokedTtl,
        });
        await removeSessionFromRedisIndexes(redis, sessionHash, data);
      } catch (error) {
        throw ApiError.internal(
          error instanceof Error
            ? error.message
            : 'Gagal mencabut sesi autentikasi di Redis.',
          'Layanan sesi autentikasi sedang mengalami kendala.',
        );
      }
    }

    if (
      data.uid &&
      (options?.revokeFirebaseTokens || Boolean(data.firebaseBridgeBoundAt))
    ) {
      await getAdminAuth()
        .revokeRefreshTokens(data.uid)
        .catch(() => undefined);
    }

    return {
      revoked: newlyRevoked,
      uid: data.uid ?? null,
    };
  }

  const ref = firestoreCollections.siskaSessions().doc(sessionHash);
  const snap = await ref.get();

  if (!snap.exists) {
    return { revoked: false, uid: null };
  }

  const data = snap.data() as SiskaSessionDocument;
  const newlyRevoked = data.revokedAt === null || data.revokedAt === undefined;

  if (newlyRevoked) {
    await ref.update({
      revokedAt: now,
      revokeReason: reason,
    });
  }

  if (
    data.uid &&
    (options?.revokeFirebaseTokens || Boolean(data.firebaseBridgeBoundAt))
  ) {
    await getAdminAuth()
      .revokeRefreshTokens(data.uid)
      .catch(() => undefined);
  }

  return {
    revoked: newlyRevoked,
    uid: data.uid ?? null,
  };
}

export async function verifySiskaSessionToken(
  rawToken: string,
  options?: {
    now?: Date;
    config?: MysukaSsoConfig;
    touchActivity?: boolean;
    requestId?: string;
  },
): Promise<VerifiedSiskaSession> {
  const trimmed = typeof rawToken === 'string' ? rawToken.trim() : '';
  if (!OPAQUE_SESSION_TOKEN_PATTERN.test(trimmed)) {
    throw ApiError.unauthenticated('Token sesi tidak valid atau tidak ditemukan.');
  }

  const cfg = options?.config ?? resolveMysukaSsoConfig();
  const now = options?.now ?? new Date();
  const sessionHash = sha256Hex(trimmed);
  const session = await getSiskaSessionRecordByHash(sessionHash);

  if (!session) {
    throw ApiError.unauthenticated('Sesi autentikasi tidak ditemukan atau telah berakhir.');
  }

  if (isAnonymousSessionRecord(session)) {
    throw ApiError.forbidden(
      'Sesi anonim tidak dapat diproses melalui jalur sesi SSO.',
    );
  }

  if (session.revokedAt !== null && session.revokedAt !== undefined) {
    throw ApiError.unauthenticated(
      'Sesi autentikasi Anda telah berakhir atau dicabut.',
      {
        reason: 'session_revoked',
        headers: { 'X-Siska-Session-Status': 'session_revoked' },
      },
    );
  }

  const expiresAtMs = parseTimestampMs(session.expiresAt);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= now.getTime()) {
    await revokeSiskaSessionByHash(sessionHash, 'absolute_expired', {
      revokeFirebaseTokens: Boolean(session.firebaseBridgeBoundAt),
      now,
    });
    throw ApiError.unauthenticated(
      'Batas waktu maksimum sesi telah berakhir. Silakan masuk kembali.',
      {
        reason: 'session_absolute_expired',
        headers: { 'X-Siska-Session-Status': 'session_absolute_expired' },
      },
    );
  }

  const lastActivityMs = parseTimestampMs(session.lastActivityAt);
  if (session.authSource === 'mysuka') {
    const idleWindowMs = cfg.idleTimeoutSeconds * 1000;
    if (
      !Number.isFinite(lastActivityMs) ||
      now.getTime() - lastActivityMs >= idleWindowMs
    ) {
      await revokeSiskaSessionByHash(sessionHash, 'idle_timeout', {
        revokeFirebaseTokens: Boolean(session.firebaseBridgeBoundAt),
        now,
      });
      await recordAuditEvent({
        actorUid: session.uid,
        action: 'sso.session_idle_expired',
        targetType: 'sso_session',
        targetId: sessionHash,
        requestId: options?.requestId ?? 'system:sso_idle',
        occurredAt: now,
      }).catch(() => undefined);
      throw ApiError.unauthenticated(
        'Sesi Anda telah berakhir karena tidak ada aktivitas.',
        {
          reason: 'session_idle_expired',
          headers: { 'X-Siska-Session-Status': 'session_idle_expired' },
        },
      );
    }
  }

  const userSnap = await firestoreCollections.users().doc(session.uid).get();
  if (!userSnap.exists) {
    await revokeSiskaSessionByHash(sessionHash, 'user_missing', {
      revokeFirebaseTokens: Boolean(session.firebaseBridgeBoundAt),
      now,
    });
    throw ApiError.unauthenticated('Akun pengguna sesi tidak ditemukan.');
  }

  const user = userSnap.data() as UserDocument;
  assertInstitutionIdentityEligibleForSso(user);

  if (user.status === 'disabled') {
    await revokeSiskaSessionByHash(sessionHash, 'account_disabled', {
      revokeFirebaseTokens: true,
      now,
    });
    throw ApiError.forbidden(
      'Akun SISKA Anda sedang dinonaktifkan. Hubungi administrator.',
    );
  }

  const effectiveRole: UserRole = user.role ?? session.role;
  let claimVerified = effectiveRole !== 'admin';
  if (effectiveRole === 'admin') {
    try {
      const authRecord = await getAdminAuth().getUser(session.uid);
      claimVerified = authRecord.customClaims?.role === 'admin';
    } catch {
      claimVerified = false;
    }
  }

  let effectiveLastActivityMs = lastActivityMs;

  if (options?.touchActivity === true) {
    await patchSiskaSessionFields(
      sessionHash,
      { lastActivityAt: now },
      now,
      session,
    );
    effectiveLastActivityMs = now.getTime();
  }

  let remainingIdleSeconds: number | null = null;
  if (session.authSource === 'mysuka') {
    const idleRemaining = Math.max(
      0,
      Math.floor(
        (effectiveLastActivityMs + cfg.idleTimeoutSeconds * 1000 - now.getTime()) /
          1000,
      ),
    );
    const absRemaining = Math.max(
      0,
      Math.floor((expiresAtMs - now.getTime()) / 1000),
    );
    remainingIdleSeconds = Math.min(idleRemaining, absRemaining);
  }

  return {
    sessionHash,
    session: {
      ...session,
      role: effectiveRole,
      ...(options?.touchActivity ? { lastActivityAt: now } : {}),
    },
    user,
    role: effectiveRole,
    claimVerified,
    remainingIdleSeconds,
  };
}

export async function rotateSiskaSession(
  rawToken: string,
  options?: { now?: Date; config?: MysukaSsoConfig },
): Promise<CreatedSiskaSession> {
  const now = options?.now ?? new Date();
  const verified = await verifySiskaSessionToken(rawToken, {
    now,
    config: options?.config,
    touchActivity: false,
  });

  const existingExpiresAtMs = parseTimestampMs(verified.session.expiresAt);
  const expiresAtOverride =
    Number.isFinite(existingExpiresAtMs) && existingExpiresAtMs > now.getTime()
      ? new Date(existingExpiresAtMs)
      : undefined;

  const created = await createSiskaSession({
    uid: verified.session.uid,
    role: verified.role,
    authSource: verified.session.authSource,
    mysukaUserId: verified.session.mysukaUserId,
    mysukaSid: verified.session.mysukaSid,
    rotatedFrom: verified.sessionHash,
    ...(expiresAtOverride ? { expiresAtOverride } : {}),
    now,
    config: options?.config,
  });

  await revokeSiskaSessionByHash(verified.sessionHash, 'rotated', {
    revokeFirebaseTokens: false,
    now,
  });

  return created;
}

// Cabut Sesi Subjek
export async function revokeMysukaSessionsBySubject(input: {
  mysukaUserId: string;
  mysukaSid?: string | null;
  reason: string;
  now?: Date;
}): Promise<{ revokedCount: number; affectedUids: string[] }> {
  const now = input.now ?? new Date();
  const redis = getRedisClient();

  if (redis) {
    const indexKey = input.mysukaSid
      ? redisKeys.sessionIndexMysukaSid(input.mysukaSid)
      : redisKeys.sessionIndexMysukaUser(input.mysukaUserId);

    let candidateHashes: string[];
    try {
      const rawMembers = await redis.smembers<string[]>(indexKey);
      candidateHashes = Array.isArray(rawMembers) ? rawMembers : [];
    } catch (error) {
      throw ApiError.internal(
        error instanceof Error
          ? error.message
          : 'Gagal membaca indeks sesi My-SUKA di Redis.',
        'Layanan pencabutan sesi SSO sedang mengalami kendala.',
      );
    }

    if (candidateHashes.length === 0) {
      return { revokedCount: 0, affectedUids: [] };
    }

    const affectedUidSet = new Set<string>();
    let revokedCount = 0;

    for (const hash of candidateHashes) {
      let data: SiskaSessionDocument | null;
      try {
        data = await redis.get<SiskaSessionDocument>(redisKeys.session(hash));
      } catch (error) {
        throw ApiError.internal(
          error instanceof Error
            ? error.message
            : 'Gagal membaca detail sesi My-SUKA di Redis.',
          'Layanan pencabutan sesi SSO sedang mengalami kendala.',
        );
      }

      if (!data || typeof data !== 'object') {
        await redis.srem(indexKey, hash).catch(() => undefined);
        continue;
      }

      if (data.revokedAt !== null && data.revokedAt !== undefined) {
        await removeSessionFromRedisIndexes(redis, hash, data).catch(
          () => undefined,
        );
        continue;
      }

      if (
        data.authSource !== 'mysuka' ||
        isAnonymousSessionRecord(data) ||
        data.mysukaUserId !== input.mysukaUserId
      ) {
        continue;
      }
      if (input.mysukaSid && data.mysukaSid !== input.mysukaSid) {
        continue;
      }

      const revokedSession = serializeSessionForRedis({
        ...data,
        revokedAt: now,
        revokeReason: input.reason,
      });
      const revokedTtl = computeRemainingSessionTtlSeconds(
        data.expiresAt,
        now.getTime(),
        300,
      );

      try {
        await redis.set(redisKeys.session(hash), revokedSession, {
          ex: revokedTtl,
        });
        await removeSessionFromRedisIndexes(redis, hash, data);
      } catch (error) {
        throw ApiError.internal(
          error instanceof Error
            ? error.message
            : 'Gagal mencabut sesi My-SUKA di Redis.',
          'Layanan pencabutan sesi SSO sedang mengalami kendala.',
        );
      }

      if (data.uid) {
        affectedUidSet.add(data.uid);
      }
      revokedCount += 1;
    }

    const affectedUids = Array.from(affectedUidSet);
    const adminAuth = getAdminAuth();
    await Promise.all(
      affectedUids.map((uid) =>
        adminAuth.revokeRefreshTokens(uid).catch(() => undefined),
      ),
    );

    return {
      revokedCount,
      affectedUids,
    };
  }

  const snap = await firestoreCollections
    .siskaSessions()
    .where('mysukaUserId', '==', input.mysukaUserId)
    .where('revokedAt', '==', null)
    .get();

  const targetDocs = snap.docs.filter((doc) => {
    const data = doc.data() as SiskaSessionDocument;
    if (data.authSource !== 'mysuka' || isAnonymousSessionRecord(data)) {
      return false;
    }
    if (input.mysukaSid && data.mysukaSid !== input.mysukaSid) return false;
    return true;
  });

  if (targetDocs.length === 0) {
    return { revokedCount: 0, affectedUids: [] };
  }

  const db = getAdminDb();
  const affectedUidSet = new Set<string>();

  for (let i = 0; i < targetDocs.length; i += 400) {
    const chunk = targetDocs.slice(i, i + 400);
    const batch = db.batch();
    for (const doc of chunk) {
      const data = doc.data() as SiskaSessionDocument;
      if (data.uid) {
        affectedUidSet.add(data.uid);
      }
      batch.update(doc.ref, {
        revokedAt: now,
        revokeReason: input.reason,
      });
    }
    await batch.commit();
  }

  const affectedUids = Array.from(affectedUidSet);
  const adminAuth = getAdminAuth();
  await Promise.all(
    affectedUids.map((uid) =>
      adminAuth.revokeRefreshTokens(uid).catch(() => undefined),
    ),
  );

  return {
    revokedCount: targetDocs.length,
    affectedUids,
  };
}

export async function touchSiskaSessionActivity(
  sessionHash: string,
  verified: VerifiedSiskaSession,
  options?: { now?: Date; config?: MysukaSsoConfig },
): Promise<{ lastActivityAt: Date; remainingIdleSeconds: number | null }> {
  const cfg = options?.config ?? resolveMysukaSsoConfig();
  const now = options?.now ?? new Date();

  await patchSiskaSessionFields(
    sessionHash,
    { lastActivityAt: now },
    now,
    verified.session,
  );

  let remainingIdleSeconds: number | null = null;
  if (verified.session.authSource === 'mysuka') {
    const expiresAtMs = parseTimestampMs(verified.session.expiresAt);
    const idleRemaining = Math.max(0, cfg.idleTimeoutSeconds);
    const absRemaining = Number.isFinite(expiresAtMs)
      ? Math.max(0, Math.floor((expiresAtMs - now.getTime()) / 1000))
      : idleRemaining;
    remainingIdleSeconds = Math.min(idleRemaining, absRemaining);
  }

  return {
    lastActivityAt: now,
    remainingIdleSeconds,
  };
}

export async function markSessionFirebaseBridgeBound(
  sessionHash: string,
  now = new Date(),
): Promise<void> {
  await patchSiskaSessionFields(
    sessionHash,
    { firebaseBridgeBoundAt: now },
    now,
  );
}

export async function getActiveSiskaSessionByHash(
  sessionHash: string,
  options?: { now?: Date; config?: MysukaSsoConfig; requestId?: string },
): Promise<{ sessionHash: string; session: SiskaSessionDocument } | null> {
  if (!/^[0-9a-f]{64}$/i.test(sessionHash)) {
    return null;
  }

  const cfg = options?.config ?? resolveMysukaSsoConfig();
  const now = options?.now ?? new Date();
  const session = await getSiskaSessionRecordByHash(sessionHash);
  if (!session) {
    return null;
  }

  if (isAnonymousSessionRecord(session)) {
    return null;
  }
  if (session.revokedAt !== null && session.revokedAt !== undefined) {
    return null;
  }

  const expiresAtMs = parseTimestampMs(session.expiresAt);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= now.getTime()) {
    await revokeSiskaSessionByHash(sessionHash, 'absolute_expired', {
      revokeFirebaseTokens: true,
      now,
    });
    return null;
  }

  if (session.authSource === 'mysuka') {
    const lastActivityMs = parseTimestampMs(session.lastActivityAt);
    if (
      !Number.isFinite(lastActivityMs) ||
      now.getTime() - lastActivityMs >= cfg.idleTimeoutSeconds * 1000
    ) {
      await revokeSiskaSessionByHash(sessionHash, 'idle_timeout', {
        revokeFirebaseTokens: true,
        now,
      });
      await recordAuditEvent({
        actorUid: session.uid,
        action: 'sso.session_idle_expired',
        targetType: 'sso_session',
        targetId: sessionHash,
        requestId: options?.requestId ?? 'system:sso_idle',
        occurredAt: now,
      }).catch(() => undefined);
      return null;
    }
  }

  return { sessionHash, session };
}

export async function isSiskaSessionActiveByHash(
  sessionHash: string,
  options?: { now?: Date; config?: MysukaSsoConfig },
): Promise<boolean> {
  const active = await getActiveSiskaSessionByHash(sessionHash, options);
  return active !== null;
}
