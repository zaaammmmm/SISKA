// Layanan Transaksi SSO

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { withBasePath } from '@/lib/base-path';
import { getAdminDb } from '@/lib/firebase/admin';
import { firestoreCollections, toIsoStringOrNull } from '@/lib/firebase/firestore';
import { getRedisClient, redisKeys } from '@/server/cache';
import { ApiError } from '@/server/errors/api-error';
import {
  SSO_LIMITS,
  requireMysukaSsoConfig,
  resolveMysukaSsoConfig,
  type MysukaSsoConfig,
} from '@/server/sso/config';
import type { SsoTransactionDocument } from '@/types/domain';

if (typeof window !== 'undefined') {
  throw new Error(
    '[SISKA Security Violation] src/server/sso/transaction.service.ts tidak boleh diimpor di sisi browser/client.',
  );
}

const STATE_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

export interface CreatedSsoTransaction {
  state: string;
  codeChallenge: string;
  browserBindingToken: string;
  launchUrl: string;
  returnTo: string;
  expiresAt: Date;
  maxAgeSeconds: number;
}

export interface ConsumedSsoTransaction {
  state: string;
  codeVerifier: string;
  redirectUri: string;
  returnTo: string;
}

export function generateSecureRandomToken(byteLength = 32): string {
  return randomBytes(byteLength).toString('base64url');
}

export function computePkceS256Challenge(codeVerifier: string): string {
  return createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function timingSafeEqualHex(
  expectedHex: string,
  actualHex: string,
): boolean {
  if (
    expectedHex.length === 0 ||
    expectedHex.length !== actualHex.length ||
    expectedHex.length % 2 !== 0 ||
    !/^[0-9a-f]+$/i.test(expectedHex) ||
    !/^[0-9a-f]+$/i.test(actualHex)
  ) {
    return false;
  }

  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = Buffer.from(actualHex, 'hex');
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }

  return timingSafeEqual(expectedBuf, actualBuf);
}

function parseTimestampMs(value: unknown): number {
  const iso = toIsoStringOrNull(value);
  if (!iso) {
    return Number.NaN;
  }
  return new Date(iso).getTime();
}

// Validasi Tujuan Redirect
export function validateInternalReturnTo(
  rawReturnTo: string | null | undefined,
  defaultDashboardPath?: string,
): string {
  const fallback =
    defaultDashboardPath ?? resolveMysukaSsoConfig().dashboardPath;

  if (rawReturnTo === null || rawReturnTo === undefined) {
    return fallback;
  }

  const trimmed = rawReturnTo.trim();
  if (!trimmed) {
    return fallback;
  }

  if (
    /[\r\n\t\0]/.test(trimmed) ||
    trimmed.includes('\\') ||
    trimmed.startsWith('//') ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ||
    !trimmed.startsWith('/')
  ) {
    throw ApiError.validation('Parameter tujuan redirect tidak valid.');
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {
    throw ApiError.validation('Parameter tujuan redirect tidak valid.');
  }

  if (
    /[\r\n\t\0]/.test(decoded) ||
    decoded.includes('\\') ||
    decoded.startsWith('//') ||
    decoded.split(/[/?#]/).includes('..')
  ) {
    throw ApiError.validation('Parameter tujuan redirect tidak valid.');
  }

  const normalized = withBasePath(trimmed);
  let parsed: URL;
  try {
    parsed = new URL(normalized, 'https://siska.internal');
  } catch {
    throw ApiError.validation('Parameter tujuan redirect tidak valid.');
  }

  if (parsed.origin !== 'https://siska.internal') {
    throw ApiError.validation('Parameter tujuan redirect tidak diizinkan.');
  }

  const pathname = parsed.pathname;
  if (
    pathname === '/sso-callback' ||
    pathname.startsWith('/sso-callback/') ||
    pathname === '/siska/sso-callback' ||
    pathname.startsWith('/siska/sso-callback/') ||
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname === '/siska/api' ||
    pathname.startsWith('/siska/api/')
  ) {
    throw ApiError.validation('Tujuan redirect internal tidak diizinkan.');
  }

  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

// Pembentukan URL Launch My-SUKA
export function buildMysukaLaunchUrl(params: {
  state: string;
  codeChallenge: string;
  config?: MysukaSsoConfig;
}): string {
  const cfg = params.config ?? requireMysukaSsoConfig();
  const launchUrl = new URL(cfg.launchUrl);
  launchUrl.searchParams.set('app', cfg.clientId);
  launchUrl.searchParams.set('state', params.state);
  launchUrl.searchParams.set('code_challenge', params.codeChallenge);
  launchUrl.searchParams.set('code_challenge_method', 'S256');
  return launchUrl.toString();
}

// Buat Transaksi SSO
export async function createSsoTransaction(options?: {
  returnTo?: string | null;
  now?: Date;
  config?: MysukaSsoConfig;
}): Promise<CreatedSsoTransaction> {
  const cfg = options?.config ?? requireMysukaSsoConfig();
  const now = options?.now ?? new Date();
  const returnTo = validateInternalReturnTo(
    options?.returnTo,
    cfg.dashboardPath,
  );

  const state = generateSecureRandomToken(32);
  const codeVerifier = generateSecureRandomToken(48);
  const codeChallenge = computePkceS256Challenge(codeVerifier);
  const browserBindingToken = generateSecureRandomToken(32);
  const browserBindingHash = sha256Hex(browserBindingToken);
  const expiresAt = new Date(
    now.getTime() + SSO_LIMITS.TRANSACTION_TTL_SECONDS * 1000,
  );

  const txDoc: SsoTransactionDocument = {
    state,
    codeVerifier,
    codeChallenge,
    codeChallengeMethod: 'S256',
    browserBindingHash,
    redirectUri: cfg.callbackUrl,
    returnTo,
    createdAt: now,
    expiresAt,
    consumedAt: null,
  };

  const redis = getRedisClient();
  if (redis) {
    try {
      const redisPayload: SsoTransactionDocument = {
        ...txDoc,
        createdAt: now.toISOString(),
        expiresAt: expiresAt.toISOString(),
      };
      await redis.set(redisKeys.ssoTransaction(state), redisPayload, {
        ex: SSO_LIMITS.TRANSACTION_TTL_SECONDS,
      });
    } catch (error) {
      throw ApiError.internal(
        error instanceof Error
          ? error.message
          : 'Gagal menyimpan transaksi SSO ke Redis.',
        'Layanan transaksi autentikasi SSO sedang mengalami kendala.',
      );
    }
  } else {
    await firestoreCollections.ssoTransactions().doc(state).create(txDoc);
  }

  return {
    state,
    codeChallenge,
    browserBindingToken,
    launchUrl: buildMysukaLaunchUrl({
      state,
      codeChallenge,
      config: cfg,
    }),
    returnTo,
    expiresAt,
    maxAgeSeconds: SSO_LIMITS.TRANSACTION_TTL_SECONDS,
  };
}

// Konsumsi Transaksi SSO
export async function consumeSsoTransaction(input: {
  state: string;
  browserBindingToken: string | null | undefined;
  now?: Date;
  config?: MysukaSsoConfig;
}): Promise<ConsumedSsoTransaction> {
  const cfg = input.config ?? requireMysukaSsoConfig();
  const now = input.now ?? new Date();

  const rawState = typeof input.state === 'string' ? input.state.trim() : '';
  if (!STATE_PATTERN.test(rawState)) {
    throw ApiError.validation(
      'Parameter state autentikasi SSO tidak valid atau tidak lengkap.',
    );
  }

  const bindingToken =
    typeof input.browserBindingToken === 'string'
      ? input.browserBindingToken.trim()
      : '';
  if (!bindingToken) {
    throw ApiError.validation(
      'Transaksi autentikasi SSO tidak valid atau sesi browser tidak cocok.',
    );
  }

  const bindingHash = sha256Hex(bindingToken);
  const redis = getRedisClient();

  if (redis) {
    let data: SsoTransactionDocument | null;
    try {
      data = await redis.getdel<SsoTransactionDocument>(
        redisKeys.ssoTransaction(rawState),
      );
    } catch (error) {
      throw ApiError.internal(
        error instanceof Error
          ? error.message
          : 'Gagal memvalidasi transaksi SSO dari Redis.',
        'Layanan transaksi autentikasi SSO sedang mengalami kendala.',
      );
    }

    if (!data || typeof data !== 'object') {
      throw ApiError.validation(
        'Transaksi autentikasi SSO tidak valid, kedaluwarsa, atau sudah digunakan.',
      );
    }

    if (data.consumedAt !== null && data.consumedAt !== undefined) {
      throw ApiError.validation(
        'Transaksi autentikasi SSO tidak valid, kedaluwarsa, atau sudah digunakan.',
      );
    }

    const expiresAtMs = parseTimestampMs(data.expiresAt);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= now.getTime()) {
      throw ApiError.validation(
        'Transaksi autentikasi SSO tidak valid, kedaluwarsa, atau sudah digunakan.',
      );
    }

    if (data.redirectUri !== cfg.callbackUrl) {
      throw ApiError.validation(
        'Transaksi autentikasi SSO tidak valid, kedaluwarsa, atau sudah digunakan.',
      );
    }

    if (
      !data.codeVerifier ||
      !timingSafeEqualHex(data.browserBindingHash, bindingHash)
    ) {
      throw ApiError.validation(
        'Transaksi autentikasi SSO tidak valid, kedaluwarsa, atau sudah digunakan.',
      );
    }

    return {
      state: rawState,
      codeVerifier: data.codeVerifier,
      redirectUri: data.redirectUri,
      returnTo: data.returnTo || cfg.dashboardPath,
    };
  }

  const db = getAdminDb();
  const txRef = firestoreCollections.ssoTransactions().doc(rawState);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(txRef);
    if (!snap.exists) {
      throw ApiError.validation(
        'Transaksi autentikasi SSO tidak valid, kedaluwarsa, atau sudah digunakan.',
      );
    }

    const data = snap.data() as SsoTransactionDocument;
    if (data.consumedAt !== null && data.consumedAt !== undefined) {
      throw ApiError.validation(
        'Transaksi autentikasi SSO tidak valid, kedaluwarsa, atau sudah digunakan.',
      );
    }

    const expiresAtMs = parseTimestampMs(data.expiresAt);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= now.getTime()) {
      throw ApiError.validation(
        'Transaksi autentikasi SSO tidak valid, kedaluwarsa, atau sudah digunakan.',
      );
    }

    if (data.redirectUri !== cfg.callbackUrl) {
      throw ApiError.validation(
        'Transaksi autentikasi SSO tidak valid, kedaluwarsa, atau sudah digunakan.',
      );
    }

    if (
      !data.codeVerifier ||
      !timingSafeEqualHex(data.browserBindingHash, bindingHash)
    ) {
      throw ApiError.validation(
        'Transaksi autentikasi SSO tidak valid, kedaluwarsa, atau sudah digunakan.',
      );
    }

    tx.update(txRef, {
      consumedAt: now,
      codeVerifier: '',
    });

    return {
      state: rawState,
      codeVerifier: data.codeVerifier,
      redirectUri: data.redirectUri,
      returnTo: data.returnTo || cfg.dashboardPath,
    };
  });
}
