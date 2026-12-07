import { NextRequest } from 'next/server';
import { getAdminAuth } from '@/lib/firebase/admin';
import { toIsoDateString } from '@/lib/firebase/firestore';
import {
  ApiError,
  jsonSuccess,
  resolveRequestId,
  toErrorResponse,
} from '@/server/errors/api-error';
import {
  RATE_LIMIT_POLICIES,
  enforceRateLimit,
} from '@/server/rate-limit/limiter';
import { ensureCentralSessionActive } from '@/server/sso/central-session.service';
import { SSO_COOKIE_NAMES } from '@/server/sso/config';
import { assertValidCsrfRequest } from '@/server/sso/csrf';
import {
  markSessionFirebaseBridgeBound,
  readCookieFromRequest,
  verifySiskaSessionToken,
} from '@/server/sso/session.service';

// POST /api/v1/auth/firebase-bridge
export async function POST(request: NextRequest) {
  const requestId = resolveRequestId(request);
  try {
    assertValidCsrfRequest(request);

    const rawCookie = readCookieFromRequest(request, SSO_COOKIE_NAMES.SESSION);
    if (!rawCookie) {
      throw ApiError.unauthenticated(
        'Sesi server SISKA aktif diperlukan untuk mengakses bridge Firebase.',
      );
    }

    const verified = await verifySiskaSessionToken(rawCookie, {
      touchActivity: false,
      requestId,
    });

    await ensureCentralSessionActive({
      sessionHash: verified.sessionHash,
      session: verified.session,
      sensitiveOperation: true,
      requestId,
    });

    if (verified.role === 'admin' && !verified.claimVerified) {
      throw ApiError.forbidden('Klaim otoritas admin tidak terverifikasi.');
    }

    await enforceRateLimit(verified.session.uid, RATE_LIMIT_POLICIES.FIREBASE_BRIDGE);

    const customToken = await getAdminAuth().createCustomToken(
      verified.session.uid,
      {
        role: verified.role,
        authSource: verified.session.authSource,
        siskaSid: verified.sessionHash,
      },
    );

    await markSessionFirebaseBridgeBound(verified.sessionHash);

    return jsonSuccess(
      {
        customToken,
        uid: verified.session.uid,
        role: verified.role,
        authSource: verified.session.authSource,
        expiresAt: toIsoDateString(verified.session.expiresAt),
      },
      requestId,
      200,
    );
  } catch (error) {
    return toErrorResponse(error, requestId);
  }
}
