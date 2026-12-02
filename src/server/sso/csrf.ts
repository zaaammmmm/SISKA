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
  if (!trimmed || trimmed === 'null' || trimmed === '*') return null;
  try {
    return new URL(trimmed).origin;
  } catch {
    return null;
  }
}

// Resolusi Origin Terpercaya untuk CSRF & CORS Allowlist (Tanpa Wildcard)
export function resolveAllowedOrigins(
  request: Request,
  config?: MysukaSsoConfig,
): Set<string> {
  const cfg = config ?? resolveMysukaSsoConfig();
  const allowedOrigins = new Set<string>();

  const callbackOrigin = tryParseOrigin(cfg.callbackUrl);
  if (callbackOrigin) {
    allowedOrigins.add(callbackOrigin);
  }

  const rawExtra = process.env.SISKA_CORS_ALLOWED_ORIGINS ?? '';
  for (const entry of rawExtra.split(',')) {
    const trimmed = entry.trim();
    if (!trimmed || trimmed === '*' || trimmed === 'null') {
      continue;
    }
    try {
      const parsed = new URL(trimmed);
      if (
        parsed.username ||
        parsed.password ||
        parsed.pathname !== '/' ||
        parsed.search ||
        parsed.hash
      ) {
        continue;
      }
      const isHttps = parsed.protocol === 'https:';
      const isLocalHttp =
        process.env.NODE_ENV !== 'production' &&
        parsed.protocol === 'http:' &&
        (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
      if (isHttps || isLocalHttp) {
        allowedOrigins.add(parsed.origin);
      }
    } catch {
      // Abaikan origin tidak valid
    }
  }

  if (process.env.NODE_ENV !== 'production') {
    const requestOrigin = tryParseOrigin(request.url);
    if (requestOrigin) {
      try {
        const parsedReqOrigin = new URL(requestOrigin);
        if (
          parsedReqOrigin.hostname === 'localhost' ||
          parsedReqOrigin.hostname === '127.0.0.1'
        ) {
          allowedOrigins.add(requestOrigin);
        }
      } catch {
        // Abaikan origin tidak valid
      }
    }
  }

  return allowedOrigins;
}

// Bangun Header CORS Allowlist Eksplisit (Tanpa Wildcard + Credentials)
export function buildCorsHeaders(
  request: Request,
  config?: MysukaSsoConfig,
): Record<string, string> {
  const headers: Record<string, string> = {
    Vary: 'Origin',
  };

  const origin = tryParseOrigin(request.headers.get('origin'));
  if (!origin) {
    return headers;
  }

  const allowedOrigins = resolveAllowedOrigins(request, config);
  if (allowedOrigins.has(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Credentials'] = 'true';
  }

  return headers;
}

export function applyCorsHeaders<T extends Response>(
  request: Request,
  response: T,
  config?: MysukaSsoConfig,
): T {
  const corsHeaders = buildCorsHeaders(request, config);
  for (const [key, value] of Object.entries(corsHeaders)) {
    if (key.toLowerCase() === 'vary') {
      const existingVary = response.headers.get('Vary');
      if (existingVary) {
        const tokens = new Set(
          existingVary
            .split(',')
            .map((part) => part.trim())
            .filter(Boolean),
        );
        tokens.add(value);
        response.headers.set('Vary', Array.from(tokens).join(', '));
        continue;
      }
    }
    response.headers.set(key, value);
  }
  return response;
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

  const allowedOrigins = resolveAllowedOrigins(request, config);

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
