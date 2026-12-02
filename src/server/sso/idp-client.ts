// Client Server-to-Server untuk Penukaran Authorization Code My-SUKA

import { ApiError } from '@/server/errors/api-error';
import {
  SSO_LIMITS,
  requireMysukaSsoConfig,
  type MysukaSsoConfig,
} from '@/server/sso/config';

if (typeof window !== 'undefined') {
  throw new Error(
    '[SISKA Security Violation] src/server/sso/idp-client.ts tidak boleh diimpor di sisi browser/client.',
  );
}

export interface SsoCodeExchangeResult {
  tokenType: 'Bearer';
  accessToken: string;
  expiresIn: number;
}

// Penukaran Authorization Code ke Handoff JWT melalui POST /api/sso/exchange
export async function exchangeAuthorizationCode(input: {
  code: string;
  codeVerifier: string;
  redirectUri?: string;
  requestId: string;
  config?: MysukaSsoConfig;
  fetchFn?: typeof fetch;
}): Promise<SsoCodeExchangeResult> {
  const cfg = input.config ?? requireMysukaSsoConfig();
  if (!cfg.clientSecret) {
    throw ApiError.internal(
      'MYSUKA_CLIENT_SECRET belum dikonfigurasi pada environment server.',
      'Layanan My-SUKA SSO belum dikonfigurasi pada server.',
    );
  }

  const code = typeof input.code === 'string' ? input.code.trim() : '';
  const codeVerifier =
    typeof input.codeVerifier === 'string' ? input.codeVerifier.trim() : '';

  if (!code || !codeVerifier) {
    throw ApiError.validation('Authorization code dan PKCE verifier wajib ada.');
  }

  if (
    input.redirectUri !== undefined &&
    input.redirectUri !== cfg.callbackUrl
  ) {
    throw ApiError.validation(
      'Redirect URI callback SSO tidak cocok dengan konfigurasi terdaftar.',
    );
  }

  const fetchImpl = input.fetchFn ?? globalThis.fetch;
  let response: Response;
  try {
    response = await fetchImpl(cfg.exchangeUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Request-Id': input.requestId,
      },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        code,
        redirect_uri: cfg.callbackUrl,
        code_verifier: codeVerifier,
      }),
      cache: 'no-store',
      signal: AbortSignal.timeout(cfg.httpTimeoutMs),
    });
  } catch {
    throw ApiError.internal(
      'IdP code exchange request failed or timed out.',
      'Layanan autentikasi My-SUKA sedang tidak dapat dihubungi.',
    );
  }

  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = await response.json();
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    body = {};
  }

  if (!response.ok) {
    const idpError = typeof body.error === 'string' ? body.error : '';

    if (idpError === 'rate_limited' || response.status === 429) {
      const retryHeader = response.headers.get('retry-after');
      const retryAfter = retryHeader ? Number(retryHeader) : 60;
      throw ApiError.rateLimited(
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 60,
      );
    }

    if (idpError === 'access_denied' || response.status === 403) {
      throw ApiError.forbidden(
        'Akun My-SUKA Anda tidak aktif atau tidak diizinkan mengakses layanan ini.',
      );
    }

    if (idpError === 'invalid_client' || response.status === 401) {
      throw ApiError.internal(
        'IdP rejected client credentials (invalid_client).',
        'Konfigurasi klien SSO layanan tidak valid.',
      );
    }

    if (idpError === 'unknown_service' || response.status === 404) {
      throw ApiError.internal(
        'IdP returned unknown_service.',
        'Layanan belum terdaftar pada portal My-SUKA.',
      );
    }

    if (
      idpError === 'invalid_grant' ||
      idpError === 'invalid_request' ||
      response.status === 400
    ) {
      throw ApiError.unauthenticated(
        'Kode autentikasi SSO tidak valid atau telah kedaluwarsa.',
      );
    }

    throw ApiError.internal(
      `IdP exchange failed with HTTP ${response.status}.`,
      'Layanan autentikasi My-SUKA sedang mengalami kendala.',
    );
  }

  const tokenType = body.token_type;
  const accessToken =
    typeof body.access_token === 'string' ? body.access_token.trim() : '';
  const expiresIn = body.expires_in;

  if (
    tokenType !== 'Bearer' ||
    !accessToken ||
    typeof expiresIn !== 'number' ||
    !Number.isFinite(expiresIn) ||
    expiresIn <= 0 ||
    expiresIn > SSO_LIMITS.HANDOFF_JWT_MAX_TTL_SECONDS
  ) {
    throw ApiError.internal(
      'IdP exchange returned invalid token payload.',
      'Respons autentikasi My-SUKA tidak valid.',
    );
  }

  return {
    tokenType: 'Bearer',
    accessToken,
    expiresIn,
  };
}
