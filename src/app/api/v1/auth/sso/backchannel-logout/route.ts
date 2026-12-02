import { NextRequest } from 'next/server';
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
import { resolveMysukaSsoConfig } from '@/server/sso/config';
import { recordBackchannelLogoutJti } from '@/server/sso/jti-replay.service';
import { verifyMysukaBackchannelLogoutJwt } from '@/server/sso/jwt-verifier';
import { revokeMysukaSessionsBySubject } from '@/server/sso/session.service';
import type { BackchannelLogoutResponse } from '@/types/api';

function resolveClientIpKey(request: Request): string {
  const xff = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  const xRealIp = request.headers.get('x-real-ip')?.trim();
  return xff || xRealIp || 'unknown';
}

function readTokenFieldFromObject(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const candidate = obj.logout_token ?? obj.token;
  if (typeof candidate !== 'string') {
    return null;
  }
  const trimmed = candidate.trim();
  return trimmed.length > 0 ? trimmed : null;
}

async function extractBackchannelLogoutToken(request: Request): Promise<string> {
  const authHeader =
    request.headers.get('authorization') || request.headers.get('Authorization');
  if (authHeader) {
    const bearerMatch = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
    if (bearerMatch?.[1]) {
      return bearerMatch[1].trim();
    }
  }

  let rawBody = '';
  try {
    rawBody = await request.text();
  } catch {
    throw ApiError.validation('Payload back-channel logout tidak dapat dibaca.');
  }

  const trimmed = rawBody.trim();
  const contentType = (request.headers.get('content-type') || '').toLowerCase();

  if (contentType.includes('application/x-www-form-urlencoded')) {
    const params = new URLSearchParams(trimmed);
    const token =
      params.get('logout_token')?.trim() || params.get('token')?.trim() || '';
    if (!token) {
      throw ApiError.validation('Parameter logout_token wajib disertakan.');
    }
    return token;
  }

  if (contentType.includes('application/json') || trimmed.startsWith('{')) {
    if (!trimmed) {
      throw ApiError.validation('Parameter logout_token wajib disertakan.');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw ApiError.validation('Format JSON back-channel logout tidak valid.');
    }
    const token = readTokenFieldFromObject(parsed);
    if (!token) {
      throw ApiError.validation('Parameter logout_token wajib disertakan.');
    }
    return token;
  }

  if (trimmed.includes('logout_token=') || trimmed.includes('token=')) {
    const params = new URLSearchParams(trimmed);
    const token =
      params.get('logout_token')?.trim() || params.get('token')?.trim() || '';
    if (token) {
      return token;
    }
  }

  if (trimmed.length > 0) {
    return trimmed;
  }

  throw ApiError.validation('Parameter logout_token wajib disertakan.');
}

// POST /api/v1/auth/sso/backchannel-logout (Server-to-Server, tanpa CSRF cookie)
export async function POST(request: NextRequest) {
  const requestId = resolveRequestId(request);
  try {
    enforceRateLimit(
      resolveClientIpKey(request),
      RATE_LIMIT_POLICIES.SSO_BACKCHANNEL_LOGOUT,
    );

    const logoutToken = await extractBackchannelLogoutToken(request);
    const cfg = resolveMysukaSsoConfig();
    const verified = await verifyMysukaBackchannelLogoutJwt(logoutToken, {
      config: cfg,
    });

    const { isDuplicate } = await recordBackchannelLogoutJti({
      jti: verified.jti,
      sub: verified.sub,
      expiresAt: new Date(verified.exp * 1000),
    });

    if (isDuplicate) {
      return jsonSuccess<BackchannelLogoutResponse>(
        {
          status: 'already_processed',
          idempotent: true,
          revokedCount: 0,
        },
        requestId,
        200,
      );
    }

    const revoked = await revokeMysukaSessionsBySubject({
      mysukaUserId: verified.sub,
      mysukaSid: verified.sid,
      reason: 'backchannel_logout',
    });

    await recordAuditEvent({
      actorUid: 'system:mysuka_idp',
      action: 'sso.backchannel_logout',
      targetType: 'sso_session',
      targetId: verified.sid ? `${verified.sub}:${verified.sid}` : verified.sub,
      requestId,
    });

    return jsonSuccess<BackchannelLogoutResponse>(
      {
        status: 'processed',
        idempotent: false,
        revokedCount: revoked.revokedCount,
      },
      requestId,
      200,
    );
  } catch (error) {
    return toErrorResponse(error, requestId);
  }
}
