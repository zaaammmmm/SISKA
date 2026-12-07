// Verifikator JWT RS256

import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import { getRedisClient, redisKeys } from '@/server/cache';
import { ApiError } from '@/server/errors/api-error';
import {
  SSO_JWT_TYPES,
  SSO_LIMITS,
  resolveMysukaSsoConfig,
  type MysukaSsoConfig,
} from '@/server/sso/config';
import { assertFreshHandoffJti } from '@/server/sso/jti-replay.service';

if (typeof window !== 'undefined') {
  throw new Error(
    '[SISKA Security Violation] src/server/sso/jwt-verifier.ts tidak boleh diimpor di sisi browser/client.',
  );
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE64URL_SEGMENT_PATTERN = /^[A-Za-z0-9_-]+$/;

interface JwksCacheEntry {
  keysByKid: Map<string, KeyObject>;
  expiresAtMs: number;
}

const jwksCache = new Map<string, JwksCacheEntry>();

export function clearJwksCache(): void {
  jwksCache.clear();
}

export interface MysukaHandoffProfile {
  nim_nip: string | null;
  email: string;
  name: string;
  role: string;
  faculty: string | null;
  department: string | null;
  status: 'active';
  photo_url: string | null;
}

export interface VerifiedHandoffJwtPayload {
  iss: string;
  aud: string;
  sub: string;
  iat: number;
  exp: number;
  jti: string;
  typ: 'mysuka_sso';
  service_id: string;
  sid: string | null;
  profile: MysukaHandoffProfile;
}

export interface VerifiedBackchannelLogoutJwtPayload {
  iss: string;
  aud: string;
  sub: string;
  iat: number;
  exp: number;
  jti: string;
  typ: 'mysuka_backchannel_logout';
  sid: string | null;
}

interface ParsedJwtHeader {
  alg?: unknown;
  typ?: unknown;
  kid?: unknown;
}

function decodeJwtSegmentJson(segment: string): Record<string, unknown> {
  if (!segment || !BASE64URL_SEGMENT_PATTERN.test(segment)) {
    throw ApiError.unauthenticated('Format token SSO tidak valid.');
  }

  let parsed: unknown;
  try {
    const raw = Buffer.from(segment, 'base64url').toString('utf8');
    parsed = JSON.parse(raw);
  } catch {
    throw ApiError.unauthenticated('Format token SSO tidak valid.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw ApiError.unauthenticated('Format token SSO tidak valid.');
  }

  return parsed as Record<string, unknown>;
}

function parseOptionalNullableString(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseJwksKeyMap(payload: unknown): Map<string, KeyObject> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw ApiError.unauthenticated('Respons JWKS IdP tidak valid.');
  }

  const keys = (payload as { keys?: unknown }).keys;
  if (!Array.isArray(keys)) {
    throw ApiError.unauthenticated('Respons JWKS IdP tidak memuat daftar kunci.');
  }

  const keysByKid = new Map<string, KeyObject>();
  for (const item of keys) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue;
    }

    const jwk = item as Record<string, unknown>;
    if (jwk.kty !== 'RSA') continue;
    if (jwk.use !== undefined && jwk.use !== 'sig') continue;
    if (jwk.alg !== undefined && jwk.alg !== 'RS256') continue;
    if (
      typeof jwk.kid !== 'string' ||
      jwk.kid.trim().length === 0 ||
      typeof jwk.n !== 'string' ||
      jwk.n.length === 0 ||
      typeof jwk.e !== 'string' ||
      jwk.e.length === 0
    ) {
      continue;
    }

    try {
      const publicKey = createPublicKey({
        key: {
          kty: 'RSA',
          n: jwk.n,
          e: jwk.e,
        },
        format: 'jwk',
      });
      if (publicKey.asymmetricKeyType === 'rsa') {
        keysByKid.set(jwk.kid.trim(), publicKey);
      }
    } catch {
    }
  }

  return keysByKid;
}

// Ambil Key JWKS
export async function fetchJwksKeyByKid(params: {
  jwksUrl: string;
  kid: string;
  cacheTtlSeconds: number;
  timeoutMs: number;
  nowMs?: number;
  fetchFn?: typeof fetch;
}): Promise<KeyObject> {
  const effectiveNowMs = params.nowMs ?? Date.now();
  const cached = jwksCache.get(params.jwksUrl);

  if (cached && cached.expiresAtMs > effectiveNowMs) {
    const hit = cached.keysByKid.get(params.kid);
    if (hit) {
      return hit;
    }
  }

  // L2 Cache (Upstash Redis — Fail-Open): hemat fetch JWKS saat cold start serverless
  const redis = getRedisClient();
  const redisJwksKey = redisKeys.ssoJwks(params.jwksUrl);
  if (redis) {
    try {
      const l2Payload = await redis.get<unknown>(redisJwksKey);
      if (l2Payload && typeof l2Payload === 'object') {
        const l2KeysByKid = parseJwksKeyMap(l2Payload);
        const l2Hit = l2KeysByKid.get(params.kid);
        if (l2Hit) {
          jwksCache.set(params.jwksUrl, {
            keysByKid: l2KeysByKid,
            expiresAtMs: effectiveNowMs + params.cacheTtlSeconds * 1000,
          });
          return l2Hit;
        }
      }
    } catch {
      // Fail-open ke fetch JWKS langsung dari IdP jika Redis bermasalah
    }
  }

  const fetchImpl = params.fetchFn ?? globalThis.fetch;
  let response: Response;
  try {
    response = await fetchImpl(params.jwksUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(params.timeoutMs),
    });
  } catch {
    throw ApiError.unauthenticated(
      'Kunci verifikasi SSO tidak dapat diambil dari server IdP.',
    );
  }

  if (!response.ok) {
    throw ApiError.unauthenticated(
      'Kunci verifikasi SSO tidak dapat diambil dari server IdP.',
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw ApiError.unauthenticated('Respons JWKS IdP tidak valid.');
  }

  const keysByKid = parseJwksKeyMap(body);
  jwksCache.set(params.jwksUrl, {
    keysByKid,
    expiresAtMs: effectiveNowMs + params.cacheTtlSeconds * 1000,
  });

  if (redis) {
    await redis
      .set(redisJwksKey, body, { ex: Math.max(30, params.cacheTtlSeconds) })
      .catch(() => undefined);
  }

  const refreshedKey = keysByKid.get(params.kid);
  if (!refreshedKey) {
    throw ApiError.unauthenticated(
      'Kunci verifikasi SSO tidak valid atau tidak ditemukan.',
    );
  }

  return refreshedKey;
}

async function verifyRawRs256Jwt(
  token: string,
  options: {
    config: MysukaSsoConfig;
    now: Date;
    fetchFn?: typeof fetch;
  },
): Promise<{ header: ParsedJwtHeader; payload: Record<string, unknown> }> {
  const rawToken = typeof token === 'string' ? token.trim() : '';
  const parts = rawToken.split('.');
  if (parts.length !== 3) {
    throw ApiError.unauthenticated('Format token SSO tidak valid.');
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  if (
    !headerB64 ||
    !payloadB64 ||
    !signatureB64 ||
    !BASE64URL_SEGMENT_PATTERN.test(signatureB64)
  ) {
    throw ApiError.unauthenticated('Format token SSO tidak valid.');
  }

  const header = decodeJwtSegmentJson(headerB64) as ParsedJwtHeader;
  if (header.alg !== 'RS256') {
    throw ApiError.unauthenticated('Algoritma token SSO tidak diizinkan.');
  }
  if (
    header.typ !== undefined &&
    String(header.typ).toUpperCase() !== 'JWT'
  ) {
    throw ApiError.unauthenticated('Tipe header token SSO tidak valid.');
  }
  if (typeof header.kid !== 'string' || header.kid.trim().length === 0) {
    throw ApiError.unauthenticated('Key ID (kid) token SSO wajib disertakan.');
  }

  const payload = decodeJwtSegmentJson(payloadB64);

  const publicKey = await fetchJwksKeyByKid({
    jwksUrl: options.config.jwksUrl,
    kid: header.kid.trim(),
    cacheTtlSeconds: options.config.jwksCacheTtlSeconds,
    timeoutMs: options.config.httpTimeoutMs,
    nowMs: options.now.getTime(),
    fetchFn: options.fetchFn,
  });

  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'ascii');
  const signatureBytes = Buffer.from(signatureB64, 'base64url');
  const isSignatureValid = verify(
    'RSA-SHA256',
    signingInput,
    publicKey,
    signatureBytes,
  );

  if (!isSignatureValid) {
    throw ApiError.unauthenticated('Signature token SSO tidak valid.');
  }

  return { header, payload };
}

function validateCommonJwtClaims(
  payload: Record<string, unknown>,
  config: MysukaSsoConfig,
  now: Date,
): {
  iss: string;
  aud: string;
  sub: string;
  iat: number;
  exp: number;
  jti: string;
  sid: string | null;
} {
  if (payload.iss !== config.issuer) {
    throw ApiError.unauthenticated('Issuer token SSO tidak sesuai.');
  }

  if (payload.aud !== config.clientId) {
    throw ApiError.unauthenticated('Audience token SSO tidak sesuai.');
  }

  if (typeof payload.sub !== 'string' || !UUID_PATTERN.test(payload.sub.trim())) {
    throw ApiError.unauthenticated('Subject (sub) token SSO tidak valid.');
  }
  const sub = payload.sub.trim();

  if (
    typeof payload.iat !== 'number' ||
    !Number.isInteger(payload.iat) ||
    typeof payload.exp !== 'number' ||
    !Number.isInteger(payload.exp)
  ) {
    throw ApiError.unauthenticated('Klaim waktu token SSO tidak valid.');
  }

  const nowSec = Math.floor(now.getTime() / 1000);
  if (payload.exp <= payload.iat) {
    throw ApiError.unauthenticated('Rentang waktu token SSO tidak valid.');
  }
  if (nowSec > payload.exp + SSO_LIMITS.CLOCK_SKEW_MAX_SECONDS) {
    throw ApiError.unauthenticated('Token SSO telah kedaluwarsa.');
  }
  if (payload.iat > nowSec + SSO_LIMITS.CLOCK_SKEW_MAX_SECONDS) {
    throw ApiError.unauthenticated('Waktu penerbitan token SSO tidak valid.');
  }

  if (typeof payload.jti !== 'string' || payload.jti.trim().length === 0) {
    throw ApiError.unauthenticated('Klaim jti token SSO wajib disertakan.');
  }

  return {
    iss: payload.iss,
    aud: payload.aud,
    sub,
    iat: payload.iat,
    exp: payload.exp,
    jti: payload.jti.trim(),
    sid: parseOptionalNullableString(payload.sid),
  };
}

// Verifikasi Handoff JWT
export async function verifyMysukaHandoffJwt(
  token: string,
  options?: {
    config?: MysukaSsoConfig;
    now?: Date;
    fetchFn?: typeof fetch;
    enforceJtiReplay?: boolean;
  },
): Promise<VerifiedHandoffJwtPayload> {
  const cfg = options?.config ?? resolveMysukaSsoConfig();
  const now = options?.now ?? new Date();

  const { payload } = await verifyRawRs256Jwt(token, {
    config: cfg,
    now,
    fetchFn: options?.fetchFn,
  });

  const common = validateCommonJwtClaims(payload, cfg, now);

  if (common.exp - common.iat > SSO_LIMITS.HANDOFF_JWT_MAX_TTL_SECONDS) {
    throw ApiError.unauthenticated(
      'Masa berlaku handoff token SSO melebihi batas maksimum.',
    );
  }

  if (payload.typ !== SSO_JWT_TYPES.HANDOFF) {
    throw ApiError.unauthenticated('Tipe token SSO tidak sesuai.');
  }

  if (payload.service_id !== cfg.clientId) {
    throw ApiError.unauthenticated('Service ID token SSO tidak sesuai.');
  }

  const rawProfile = payload.profile;
  if (!rawProfile || typeof rawProfile !== 'object' || Array.isArray(rawProfile)) {
    throw ApiError.unauthenticated('Profil pengguna pada token SSO tidak valid.');
  }

  const profileObj = rawProfile as Record<string, unknown>;
  if (profileObj.status !== 'active') {
    throw ApiError.forbidden(
      'Akun My-SUKA Anda tidak aktif atau tidak diizinkan mengakses layanan ini.',
    );
  }

  const email =
    typeof profileObj.email === 'string' ? profileObj.email.trim().toLowerCase() : '';
  const name = typeof profileObj.name === 'string' ? profileObj.name.trim() : '';
  if (!email || !name) {
    throw ApiError.unauthenticated(
      'Atribut email atau nama pada profil token SSO tidak lengkap.',
    );
  }

  if (options?.enforceJtiReplay !== false) {
    await assertFreshHandoffJti({
      jti: common.jti,
      sub: common.sub,
      expiresAt: new Date(common.exp * 1000),
      now,
    });
  }

  return {
    iss: common.iss,
    aud: common.aud,
    sub: common.sub,
    iat: common.iat,
    exp: common.exp,
    jti: common.jti,
    typ: 'mysuka_sso',
    service_id: payload.service_id,
    sid: common.sid,
    profile: {
      nim_nip: parseOptionalNullableString(profileObj.nim_nip),
      email,
      name,
      role:
        typeof profileObj.role === 'string' && profileObj.role.trim().length > 0
          ? profileObj.role.trim()
          : 'USER',
      faculty: parseOptionalNullableString(profileObj.faculty),
      department: parseOptionalNullableString(profileObj.department),
      status: 'active',
      photo_url: parseOptionalNullableString(profileObj.photo_url),
    },
  };
}

// Verifikasi Logout JWT
export async function verifyMysukaBackchannelLogoutJwt(
  token: string,
  options?: {
    config?: MysukaSsoConfig;
    now?: Date;
    fetchFn?: typeof fetch;
  },
): Promise<VerifiedBackchannelLogoutJwtPayload> {
  const cfg = options?.config ?? resolveMysukaSsoConfig();
  const now = options?.now ?? new Date();

  const { payload } = await verifyRawRs256Jwt(token, {
    config: cfg,
    now,
    fetchFn: options?.fetchFn,
  });

  const common = validateCommonJwtClaims(payload, cfg, now);

  if (payload.typ !== SSO_JWT_TYPES.BACKCHANNEL_LOGOUT) {
    throw ApiError.unauthenticated('Tipe token back-channel logout tidak sesuai.');
  }

  return {
    iss: common.iss,
    aud: common.aud,
    sub: common.sub,
    iat: common.iat,
    exp: common.exp,
    jti: common.jti,
    typ: 'mysuka_backchannel_logout',
    sid: common.sid,
  };
}
