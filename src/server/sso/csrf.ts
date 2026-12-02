// Proteksi CSRF untuk Endpoint Berbasis Cookie Sesi

import { ApiError } from '@/server/errors/api-error';
import {
  resolveMysukaSsoConfig,
  type MysukaSsoConfig,
} from '@/server/sso/config';

if (typeof window !== 'undefined') {
  throw new Error(
    '[SISKA Security Violation] src/server/sso/csrf.ts tidak boleh diimpor di sisi browser/client.',
  );
}

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function tryParseOrigin(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed === 'null') return null;
  try {
    return new URL(trimmed).origin;
  } catch {
    return null;
  }
}

// Validasi Request Mutasi Berbasis Cookie Terhadap CSRF
export function assertValidCsrfRequest(
  request: Request,
  config?: MysukaSsoConfig,
): void {
  const method = (request.method || 'GET').toUpperCase();
  if (SAFE_HTTP_METHODS.has(method)) {
    return;
  }

  const fetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    throw ApiError.forbidden(
      'Permintaan ditolak oleh kebijakan proteksi CSRF (cross-site).',
    );
  }

  const cfg = config ?? resolveMysukaSsoConfig();
  const allowedOrigins = new Set<string>();

  const requestOrigin = tryParseOrigin(request.url);
  if (requestOrigin) allowedOrigins.add(requestOrigin);

  const callbackOrigin = tryParseOrigin(cfg.callbackUrl);
  if (callbackOrigin) allowedOrigins.add(callbackOrigin);

  const issuerOrigin = tryParseOrigin(cfg.issuer);
  if (issuerOrigin) allowedOrigins.add(issuerOrigin);

  const hostHeader = request.headers.get('host')?.trim();
  if (hostHeader) {
    const forwardedProto = request.headers
      .get('x-forwarded-proto')
      ?.split(',')[0]
      ?.trim()
      .toLowerCase();
    const fallbackProto =
      requestOrigin && requestOrigin.startsWith('https://') ? 'https' : 'http';
    const proto =
      forwardedProto === 'https' || forwardedProto === 'http'
        ? forwardedProto
        : fallbackProto;
    const hostOrigin = tryParseOrigin(`${proto}://${hostHeader}`);
    if (hostOrigin) {
      allowedOrigins.add(hostOrigin);
    }
  }

  const sourceOrigin =
    tryParseOrigin(request.headers.get('origin')) ??
    tryParseOrigin(request.headers.get('referer'));

  if (!sourceOrigin || !allowedOrigins.has(sourceOrigin)) {
    throw ApiError.forbidden(
      'Origin permintaan tidak diizinkan oleh proteksi CSRF.',
    );
  }

  const hasCustomHeader =
    Boolean(request.headers.get('x-requested-with')?.trim()) ||
    Boolean(request.headers.get('x-siska-csrf')?.trim());

  if (!hasCustomHeader) {
    throw ApiError.forbidden(
      'Header proteksi CSRF wajib disertakan pada permintaan mutasi berbasis sesi.',
    );
  }
}
