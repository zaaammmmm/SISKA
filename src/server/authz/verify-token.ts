// Verifikasi Token Firebase & Sesi Server SISKA

import type { DecodedIdToken } from 'firebase-admin/auth';
import { getAdminAuth, getAdminDb } from '@/lib/firebase/admin';
import { ApiError } from '@/server/errors/api-error';
import {
  SSO_COOKIE_NAMES,
  resolveSsoRolloutFlags,
} from '@/server/sso/config';
import { assertValidCsrfRequest } from '@/server/sso/csrf';
import {
  ensureCentralSessionActive,
  syncCentralSessionActivity,
} from '@/server/sso/central-session.service';
import {
  getActiveSiskaSessionByHash,
  readCookieFromRequest,
  touchSiskaSessionActivity,
  verifySiskaSessionToken,
} from '@/server/sso/session.service';
import {
  USER_ROLES,
  type AuthSource,
  type UserDocument,
  type UserRole,
} from '@/types/domain';

export interface AuthenticatedCaller {
  uid: string;
  email: string | null;
  role: UserRole | null;
  claimVerified: boolean;
  authSource?: AuthSource;
  sessionId?: string | null;
  mysukaUserId?: string | null;
  authMethod?: 'session_cookie' | 'bearer_token';
}

function isValidRole(value: unknown): value is UserRole {
  return typeof value === 'string' && (USER_ROLES as readonly string[]).includes(value);
}

// Ekstraksi Bearer Token
export function extractBearerToken(request: Request): string {
  const authHeader = request.headers.get('authorization') || request.headers.get('Authorization');
  if (!authHeader) {
    throw ApiError.unauthenticated('Header otorisasi (Bearer token) wajib disertakan.');
  }

  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  if (!match || !match[1]) {
    throw ApiError.unauthenticated('Format header Authorization tidak valid. Gunakan: Bearer <token>.');
  }

  return match[1];
}

// Verifikasi Identitas Pemanggil via Firebase Bearer Token
export async function verifyBearerToken(
  request: Request,
  options?: { sensitiveOperation?: boolean; requestId?: string },
): Promise<AuthenticatedCaller> {
  const rawToken = extractBearerToken(request);

  let decoded: DecodedIdToken;
  try {
    decoded = await getAdminAuth().verifyIdToken(rawToken, true);
  } catch {
    throw ApiError.unauthenticated('Token autentikasi tidak valid, telah kedaluwarsa, atau telah dicabut.');
  }

  // Jika token berasal dari Firebase bridge terikat sesi SSO, wajib pastikan sesi server & pusat masih aktif
  const siskaSid =
    typeof decoded.siskaSid === 'string' && decoded.siskaSid.trim().length > 0
      ? decoded.siskaSid.trim()
      : null;
  if (siskaSid) {
    const activeBridgeSession = await getActiveSiskaSessionByHash(siskaSid, {
      requestId: options?.requestId,
    });
    if (!activeBridgeSession) {
      throw ApiError.unauthenticated(
        'Sesi bridge autentikasi telah berakhir atau dicabut.',
        {
          reason: 'session_revoked',
          headers: { 'X-Siska-Session-Status': 'session_revoked' },
        },
      );
    }

    if (activeBridgeSession.session.authSource === 'mysuka') {
      await ensureCentralSessionActive({
        sessionHash: siskaSid,
        session: activeBridgeSession.session,
        sensitiveOperation: options?.sensitiveOperation,
        requestId: options?.requestId ?? 'req_bearer_bridge',
      });
    }
  }

  let userDoc: UserDocument | null = null;
  try {
    const userSnap = await getAdminDb().collection('users').doc(decoded.uid).get();
    if (userSnap.exists) {
      userDoc = userSnap.data() as UserDocument;
    }
  } catch {
    // Abaikan kegagalan baca tambahan jika tidak tersedia
  }

  if (userDoc?.status === 'disabled') {
    throw ApiError.forbidden(
      'Akun SISKA Anda sedang dinonaktifkan. Hubungi administrator.',
    );
  }

  const claimRole = decoded.role;
  const resolvedRole: UserRole | null = isValidRole(claimRole)
    ? claimRole
    : userDoc?.role === 'reporter'
      ? 'reporter'
      : null;

  // SEC: Tutup celah bypass IdP melalui token Bearer Firebase mentah (tanpa siskaSid).
  if (!siskaSid) {
    if (userDoc?.authSource === 'mysuka' && resolvedRole !== 'admin') {
      throw ApiError.forbidden(
        'Akun terhubung My-SUKA wajib masuk melalui alur SSO My-SUKA.',
      );
    }

    if (
      resolvedRole === 'reporter' &&
      !resolveSsoRolloutFlags().allowLocalReporterLogin
    ) {
      throw ApiError.forbidden(
        'Login pelapor langsung melalui Firebase dinonaktifkan. Gunakan SSO My-SUKA.',
      );
    }
  }

  if (isValidRole(claimRole)) {
    return {
      uid: decoded.uid,
      email: decoded.email ?? userDoc?.email ?? null,
      role: claimRole,
      claimVerified: true,
      ...(userDoc?.authSource ? { authSource: userDoc.authSource } : {}),
      ...(userDoc?.mysukaUserId ? { mysukaUserId: userDoc.mysukaUserId } : {}),
      ...(siskaSid ? { sessionId: siskaSid } : {}),
      authMethod: 'bearer_token',
    };
  }

  // Fallback Profil Reporter
  if (userDoc?.role === 'reporter') {
    return {
      uid: decoded.uid,
      email: decoded.email ?? userDoc.email ?? null,
      role: 'reporter',
      claimVerified: false,
      ...(userDoc.authSource ? { authSource: userDoc.authSource } : {}),
      ...(userDoc.mysukaUserId ? { mysukaUserId: userDoc.mysukaUserId } : {}),
      ...(siskaSid ? { sessionId: siskaSid } : {}),
      authMethod: 'bearer_token',
    };
  }

  return {
    uid: decoded.uid,
    email: decoded.email ?? null,
    role: null,
    claimVerified: false,
    ...(siskaSid ? { sessionId: siskaSid } : {}),
    authMethod: 'bearer_token',
  };
}

// Verifikasi Terpadu (Prioritas Server-Side Session Cookie, Fallback Bearer Token)
export async function verifyRequestAuth(
  request: Request,
  options?: {
    touchActivity?: boolean;
    enforceCsrf?: boolean;
    sensitiveOperation?: boolean;
    requestId?: string;
  },
): Promise<AuthenticatedCaller> {
  const sessionCookie = readCookieFromRequest(request, SSO_COOKIE_NAMES.SESSION);

  if (sessionCookie) {
    if (options?.enforceCsrf !== false) {
      assertValidCsrfRequest(request);
    }

    const verified = await verifySiskaSessionToken(sessionCookie, {
      touchActivity: false,
      requestId: options?.requestId,
    });

    await ensureCentralSessionActive({
      sessionHash: verified.sessionHash,
      session: verified.session,
      sensitiveOperation: options?.sensitiveOperation,
      requestId: options?.requestId ?? 'req_session_check',
    });

    if (options?.touchActivity === true) {
      const touched = await touchSiskaSessionActivity(
        verified.sessionHash,
        verified,
      );
      verified.session.lastActivityAt = touched.lastActivityAt;
      await syncCentralSessionActivity({
        sessionHash: verified.sessionHash,
        session: verified.session,
        requestId: options?.requestId ?? 'req_activity_sync',
      });
    }

    return {
      uid: verified.session.uid,
      email: verified.user.email ?? null,
      role: verified.role,
      claimVerified: verified.claimVerified,
      authSource: verified.session.authSource,
      sessionId: verified.sessionHash,
      mysukaUserId: verified.session.mysukaUserId,
      authMethod: 'session_cookie',
    };
  }

  return verifyBearerToken(request, {
    sensitiveOperation: options?.sensitiveOperation,
    requestId: options?.requestId,
  });
}

// Verifikasi Token/Sesi Opsional
export async function tryVerifyBearerToken(
  request: Request,
): Promise<AuthenticatedCaller | null> {
  const hasCookie = Boolean(readCookieFromRequest(request, SSO_COOKIE_NAMES.SESSION));
  const hasAuthHeader = Boolean(
    request.headers.get('authorization') || request.headers.get('Authorization'),
  );
  if (!hasCookie && !hasAuthHeader) {
    return null;
  }

  try {
    return await verifyRequestAuth(request, {
      touchActivity: false,
      enforceCsrf: false,
    });
  } catch {
    return null;
  }
}
