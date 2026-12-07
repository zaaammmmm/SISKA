// Proteksi Replay JTI

import { firestoreCollections } from '@/lib/firebase/firestore';
import { getRedisClient, redisKeys } from '@/server/cache';
import { ApiError } from '@/server/errors/api-error';
import { SSO_LIMITS } from '@/server/sso/config';
import { sha256Hex } from '@/server/sso/transaction.service';
import type { SsoJtiReplayDocument } from '@/types/domain';

if (typeof window !== 'undefined') {
  throw new Error(
    '[SISKA Security Violation] src/server/sso/jti-replay.service.ts tidak boleh diimpor di sisi browser/client.',
  );
}

export type JtiPurpose = 'mysuka_sso' | 'mysuka_backchannel_logout';

export interface ConsumeJtiResult {
  accepted: boolean;
  alreadyUsed: boolean;
}

// Cek Error Duplikat
export function isFirestoreAlreadyExistsError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }

  const candidate = error as { code?: unknown; message?: unknown };
  if (
    candidate.code === 6 ||
    candidate.code === 'ALREADY_EXISTS' ||
    candidate.code === 'already-exists'
  ) {
    return true;
  }

  const msg = error instanceof Error ? error.message : String(candidate.message ?? '');
  return /already exists/i.test(msg);
}

// Konsumsi Klaim JTI
export async function consumeJtiOnce(input: {
  jti: string;
  purpose: JtiPurpose;
  sub: string;
  expiresAt: Date;
  now?: Date;
}): Promise<ConsumeJtiResult> {
  const trimmedJti = typeof input.jti === 'string' ? input.jti.trim() : '';
  if (!trimmedJti || trimmedJti.length > 256) {
    throw ApiError.unauthenticated('Klaim jti token SSO tidak valid.');
  }

  const now = input.now ?? new Date();
  const jtiHash = sha256Hex(`${input.purpose}:${trimmedJti}`);
  const docData: SsoJtiReplayDocument = {
    jtiHash,
    purpose: input.purpose,
    sub: input.sub,
    consumedAt: now,
    expiresAt: input.expiresAt,
  };

  const redis = getRedisClient();
  if (redis) {
    const remainingSeconds = Math.ceil(
      (input.expiresAt.getTime() - now.getTime()) / 1000,
    );
    const ttlSeconds = Math.max(
      60,
      remainingSeconds + SSO_LIMITS.CLOCK_SKEW_MAX_SECONDS,
    );

    try {
      const setResult = await redis.set(redisKeys.ssoJtiReplay(jtiHash), '1', {
        nx: true,
        ex: ttlSeconds,
      });
      if (setResult === null || setResult === undefined) {
        return { accepted: false, alreadyUsed: true };
      }
      return { accepted: true, alreadyUsed: false };
    } catch (error) {
      throw ApiError.internal(
        error instanceof Error
          ? error.message
          : 'Gagal mencatat replay store jti SSO di Redis.',
        'Layanan validasi replay token SSO sedang mengalami kendala.',
      );
    }
  }

  try {
    await firestoreCollections.ssoJtiReplay().doc(jtiHash).create(docData);
    return { accepted: true, alreadyUsed: false };
  } catch (error) {
    if (isFirestoreAlreadyExistsError(error)) {
      return { accepted: false, alreadyUsed: true };
    }
    throw ApiError.internal(
      error instanceof Error
        ? error.message
        : 'Gagal mencatat replay store jti SSO.',
      'Layanan validasi replay token SSO sedang mengalami kendala.',
    );
  }
}

// Validasi Handoff JTI
export async function assertFreshHandoffJti(input: {
  jti: string;
  sub: string;
  expiresAt: Date;
  now?: Date;
}): Promise<void> {
  const result = await consumeJtiOnce({
    jti: input.jti,
    purpose: 'mysuka_sso',
    sub: input.sub,
    expiresAt: input.expiresAt,
    now: input.now,
  });

  if (result.alreadyUsed) {
    throw ApiError.unauthenticated('Token handoff SSO sudah pernah digunakan.');
  }
}

// Catat Logout JTI
export async function recordBackchannelLogoutJti(input: {
  jti: string;
  sub: string;
  expiresAt: Date;
  now?: Date;
}): Promise<{ isDuplicate: boolean }> {
  const result = await consumeJtiOnce({
    jti: input.jti,
    purpose: 'mysuka_backchannel_logout',
    sub: input.sub,
    expiresAt: input.expiresAt,
    now: input.now,
  });

  return { isDuplicate: result.alreadyUsed };
}
