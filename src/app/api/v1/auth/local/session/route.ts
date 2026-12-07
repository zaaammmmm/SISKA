import { NextRequest } from 'next/server';
import { firestoreCollections, toIsoDateString } from '@/lib/firebase/firestore';
import {
  requireAdmin,
  requireAuthorizedUser,
} from '@/server/authz/permissions';
import { verifyBearerToken } from '@/server/authz/verify-token';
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
import { recordAuditEvent } from '@/server/services/audit.service';
import { serializeUserDoc } from '@/server/services/profile.service';
import {
  resolveMysukaSsoConfig,
  resolveSsoRolloutFlags,
} from '@/server/sso/config';
import {
  appendSessionCookie,
  createSiskaSession,
} from '@/server/sso/session.service';
import type { SessionInfoResponse } from '@/types/api';
import type { UserDocument } from '@/types/domain';

function resolveClientIpKey(request: Request): string {
  const xff = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  const xRealIp = request.headers.get('x-real-ip')?.trim();
  return xff || xRealIp || 'unknown';
}

// POST /api/v1/auth/local/session
export async function POST(request: NextRequest) {
  const requestId = resolveRequestId(request);
  try {
    await enforceRateLimit(
      resolveClientIpKey(request),
      RATE_LIMIT_POLICIES.LOCAL_LOGIN,
    );

    const caller = await verifyBearerToken(request);
    const authorized = requireAuthorizedUser(caller);

    const userSnap = await firestoreCollections
      .users()
      .doc(authorized.uid)
      .get();
    if (!userSnap.exists) {
      throw ApiError.forbidden('Akun SISKA belum terdaftar pada layanan.');
    }

    const userData = userSnap.data() as UserDocument;
    if (userData.status === 'disabled') {
      throw ApiError.forbidden(
        'Akun SISKA Anda sedang dinonaktifkan. Hubungi administrator.',
      );
    }

    if (authorized.role === 'admin') {
      requireAdmin(authorized);
    } else {
      if (userData.authSource === 'mysuka') {
        throw ApiError.forbidden(
          'Akun pengguna institusi wajib masuk melalui portal My-SUKA.',
        );
      }
      const rollout = resolveSsoRolloutFlags();
      if (!rollout.allowLocalReporterLogin) {
        throw ApiError.forbidden(
          'Login lokal pengguna utama dinonaktifkan. Silakan masuk melalui portal My-SUKA.',
        );
      }
    }

    const cfg = resolveMysukaSsoConfig();
    const created = await createSiskaSession({
      uid: authorized.uid,
      role: authorized.role,
      authSource: 'local',
      config: cfg,
    });

    await recordAuditEvent({
      actorUid: authorized.uid,
      action: 'local.login_succeeded',
      targetType: 'sso_session',
      targetId: created.sessionHash,
      requestId,
    });

    const profile = serializeUserDoc(authorized.uid, {
      ...userData,
      role: authorized.role,
      authSource: 'local',
    });

    const response = jsonSuccess<SessionInfoResponse>(
      {
        authenticated: true,
        authSource: 'local',
        profile,
        idleTimeoutSeconds: cfg.idleTimeoutSeconds,
        warningBeforeSeconds: cfg.idleWarningSeconds,
        remainingIdleSeconds: null,
        expiresAt: toIsoDateString(created.session.expiresAt),
        portalDashboardUrl: cfg.portalDashboardUrl,
      },
      requestId,
      200,
    );

    appendSessionCookie(response, created.rawToken, {
      maxAgeSeconds: created.maxAgeSeconds,
      request,
    });

    return response;
  } catch (error) {
    return toErrorResponse(error, requestId);
  }
}
