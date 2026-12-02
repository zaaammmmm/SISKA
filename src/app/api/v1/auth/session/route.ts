import { NextRequest } from 'next/server';
import { toIsoDateString } from '@/lib/firebase/firestore';
import {
  ApiError,
  jsonSuccess,
  resolveRequestId,
  toErrorResponse,
} from '@/server/errors/api-error';
import { serializeUserDoc } from '@/server/services/profile.service';
import { ensureCentralSessionActive } from '@/server/sso/central-session.service';
import {
  SSO_COOKIE_NAMES,
  resolveMysukaSsoConfig,
} from '@/server/sso/config';
import { applyCorsHeaders } from '@/server/sso/csrf';
import {
  clearSessionCookie,
  readCookieFromRequest,
  verifySiskaSessionToken,
} from '@/server/sso/session.service';
import type { SessionInfoResponse } from '@/types/api';

// GET /api/v1/auth/session
export async function GET(request: NextRequest) {
  const requestId = resolveRequestId(request);
  const cfg = resolveMysukaSsoConfig();

  const buildUnauthenticatedPayload = (
    sessionStatus?: string | null,
  ): SessionInfoResponse => ({
    authenticated: false,
    authSource: null,
    profile: null,
    idleTimeoutSeconds: cfg.idleTimeoutSeconds,
    warningBeforeSeconds: cfg.idleWarningSeconds,
    remainingIdleSeconds: null,
    expiresAt: null,
    portalDashboardUrl: cfg.portalDashboardUrl,
    ...(sessionStatus ? { sessionStatus } : {}),
    rollout: {
      allowLocalReporterRegistration: cfg.rollout.allowLocalReporterRegistration,
      allowLocalReporterLogin: cfg.rollout.allowLocalReporterLogin,
    },
  });

  const rawCookie = readCookieFromRequest(request, SSO_COOKIE_NAMES.SESSION);
  if (!rawCookie) {
    return applyCorsHeaders(
      request,
      jsonSuccess(buildUnauthenticatedPayload(), requestId, 200),
      cfg,
    );
  }

  try {
    const verified = await verifySiskaSessionToken(rawCookie, {
      touchActivity: false,
      config: cfg,
      requestId,
    });

    await ensureCentralSessionActive({
      sessionHash: verified.sessionHash,
      session: verified.session,
      sensitiveOperation: false,
      requestId,
      config: cfg,
    });

    const profile = serializeUserDoc(verified.session.uid, {
      ...verified.user,
      role: verified.role,
      authSource: verified.session.authSource,
    });

    return applyCorsHeaders(
      request,
      jsonSuccess<SessionInfoResponse>(
        {
          authenticated: true,
          authSource: verified.session.authSource,
          profile,
          idleTimeoutSeconds: cfg.idleTimeoutSeconds,
          warningBeforeSeconds: cfg.idleWarningSeconds,
          remainingIdleSeconds: verified.remainingIdleSeconds,
          expiresAt: toIsoDateString(verified.session.expiresAt),
          portalDashboardUrl: cfg.portalDashboardUrl,
          rollout: {
            allowLocalReporterRegistration:
              cfg.rollout.allowLocalReporterRegistration,
            allowLocalReporterLogin: cfg.rollout.allowLocalReporterLogin,
          },
        },
        requestId,
        200,
      ),
      cfg,
    );
  } catch (error) {
    if (
      error instanceof ApiError &&
      (error.status === 401 || error.status === 403)
    ) {
      const statusReason =
        error.reason ??
        error.headers?.['X-Siska-Session-Status'] ??
        error.headers?.['x-siska-session-status'] ??
        'session_expired';
      const response = jsonSuccess(
        buildUnauthenticatedPayload(statusReason),
        requestId,
        200,
        error.headers,
      );
      clearSessionCookie(response, { request });
      return applyCorsHeaders(request, response, cfg);
    }
    return applyCorsHeaders(request, toErrorResponse(error, requestId), cfg);
  }
}
