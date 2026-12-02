import { NextRequest } from 'next/server';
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
import {
  ensureCentralSessionActive,
  syncCentralSessionActivity,
} from '@/server/sso/central-session.service';
import {
  SSO_COOKIE_NAMES,
  resolveMysukaSsoConfig,
} from '@/server/sso/config';
import { assertValidCsrfRequest } from '@/server/sso/csrf';
import {
  clearSessionCookie,
  readCookieFromRequest,
  touchSiskaSessionActivity,
  verifySiskaSessionToken,
} from '@/server/sso/session.service';
import type { SessionActivityResponse } from '@/types/api';

// POST /api/v1/auth/activity (Konfirmasi aktivitas manusia bermakna dengan otoritas waktu server)
export async function POST(request: NextRequest) {
  const requestId = resolveRequestId(request);
  const rawCookie = readCookieFromRequest(request, SSO_COOKIE_NAMES.SESSION);

  try {
    assertValidCsrfRequest(request);

    if (!rawCookie) {
      throw ApiError.unauthenticated(
        'Sesi autentikasi aktif diperlukan untuk memperbarui aktivitas.',
      );
    }

    const cfg = resolveMysukaSsoConfig();
    const now = new Date();
    const verified = await verifySiskaSessionToken(rawCookie, {
      touchActivity: false,
      now,
      config: cfg,
      requestId,
    });

    enforceRateLimit(verified.session.uid, RATE_LIMIT_POLICIES.AUTH_ACTIVITY);

    await ensureCentralSessionActive({
      sessionHash: verified.sessionHash,
      session: verified.session,
      forceCheck: true,
      requestId,
      now,
      config: cfg,
    });

    const touched = await touchSiskaSessionActivity(
      verified.sessionHash,
      verified,
      { now, config: cfg },
    );
    verified.session.lastActivityAt = touched.lastActivityAt;

    const syncResult = await syncCentralSessionActivity({
      sessionHash: verified.sessionHash,
      session: verified.session,
      forceSync: true,
      requestId,
      now,
      config: cfg,
    });

    return jsonSuccess<SessionActivityResponse>(
      {
        active: true,
        authSource: verified.session.authSource,
        idleTimeoutSeconds: cfg.idleTimeoutSeconds,
        warningBeforeSeconds: cfg.idleWarningSeconds,
        remainingIdleSeconds: touched.remainingIdleSeconds,
        expiresAt: toIsoDateString(verified.session.expiresAt),
        centralSynced: syncResult.synced,
      },
      requestId,
      200,
    );
  } catch (error) {
    const response = toErrorResponse(error, requestId);
    if (error instanceof ApiError && error.status === 401 && rawCookie) {
      clearSessionCookie(response, { request });
    }
    return response;
  }
}
