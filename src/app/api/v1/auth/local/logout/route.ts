import { NextRequest } from 'next/server';
import { firestoreCollections } from '@/lib/firebase/firestore';
import {
  ApiError,
  jsonSuccess,
  resolveRequestId,
  toErrorResponse,
} from '@/server/errors/api-error';
import { recordAuditEvent } from '@/server/services/audit.service';
import { SSO_COOKIE_NAMES } from '@/server/sso/config';
import { assertValidCsrfRequest } from '@/server/sso/csrf';
import {
  clearSessionCookie,
  readCookieFromRequest,
  revokeSiskaSessionByHash,
} from '@/server/sso/session.service';
import { sha256Hex } from '@/server/sso/transaction.service';
import type { SiskaSessionDocument } from '@/types/domain';

// POST /api/v1/auth/local/logout
export async function POST(request: NextRequest) {
  const requestId = resolveRequestId(request);
  try {
    assertValidCsrfRequest(request);

    const rawCookie = readCookieFromRequest(request, SSO_COOKIE_NAMES.SESSION);
    if (rawCookie) {
      const sessionHash = sha256Hex(rawCookie);
      const snap = await firestoreCollections
        .siskaSessions()
        .doc(sessionHash)
        .get();

      if (snap.exists) {
        const session = snap.data() as SiskaSessionDocument;
        const isActive =
          session.revokedAt === null || session.revokedAt === undefined;

        if (isActive && session.authSource === 'mysuka') {
          throw ApiError.forbidden(
            'Sesi My-SUKA hanya dapat diakhiri melalui logout global di dashboard portal My-SUKA.',
          );
        }

        if (session.authSource === 'local') {
          await revokeSiskaSessionByHash(sessionHash, 'local_logout', {
            revokeFirebaseTokens: true,
          });
          await recordAuditEvent({
            actorUid: session.uid,
            action: 'local.logout',
            targetType: 'sso_session',
            targetId: sessionHash,
            requestId,
          });
        }
      }
    }

    const response = jsonSuccess({ loggedOut: true }, requestId, 200);
    clearSessionCookie(response, { request });
    return response;
  } catch (error) {
    return toErrorResponse(error, requestId);
  }
}
