import { NextRequest, NextResponse } from 'next/server';
import { resolveRequestId, toErrorResponse } from '@/server/errors/api-error';
import {
  RATE_LIMIT_POLICIES,
  enforceRateLimit,
} from '@/server/rate-limit/limiter';
import { appendTransactionCookie } from '@/server/sso/session.service';
import { createSsoTransaction } from '@/server/sso/transaction.service';

function resolveClientIpKey(request: Request): string {
  const xff = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  const xRealIp = request.headers.get('x-real-ip')?.trim();
  return xff || xRealIp || 'unknown';
}

// GET /api/v1/auth/sso/launch
export async function GET(request: NextRequest) {
  const requestId = resolveRequestId(request);
  try {
    await enforceRateLimit(
      resolveClientIpKey(request),
      RATE_LIMIT_POLICIES.SSO_LAUNCH,
    );

    const url = new URL(request.url);
    const returnTo = url.searchParams.get('return_to');
    const created = await createSsoTransaction({ returnTo });

    const response = NextResponse.redirect(created.launchUrl, 302);
    response.headers.set('Cache-Control', 'no-store, max-age=0');
    response.headers.set('Referrer-Policy', 'no-referrer');
    response.headers.set('X-Request-Id', requestId);
    appendTransactionCookie(response, created.browserBindingToken, {
      maxAgeSeconds: created.maxAgeSeconds,
      request,
    });

    return response;
  } catch (error) {
    return toErrorResponse(error, requestId);
  }
}
