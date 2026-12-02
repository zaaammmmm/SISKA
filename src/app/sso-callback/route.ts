import { NextRequest, NextResponse } from 'next/server';
import { withBasePath } from '@/lib/base-path';
import { ApiError, resolveRequestId } from '@/server/errors/api-error';
import {
  RATE_LIMIT_POLICIES,
  enforceRateLimit,
} from '@/server/rate-limit/limiter';
import { recordAuditEvent } from '@/server/services/audit.service';
import {
  SsoReconciliationRequiredError,
  resolveOrProvisionMysukaUser,
} from '@/server/services/sso-identity.service';
import {
  SSO_COOKIE_NAMES,
  requireMysukaSsoConfig,
} from '@/server/sso/config';
import { exchangeAuthorizationCode } from '@/server/sso/idp-client';
import { verifyMysukaHandoffJwt } from '@/server/sso/jwt-verifier';
import {
  appendSessionCookie,
  clearTransactionCookie,
  createSiskaSession,
  readCookieFromRequest,
} from '@/server/sso/session.service';
import {
  consumeSsoTransaction,
  validateInternalReturnTo,
} from '@/server/sso/transaction.service';

function resolveClientIpKey(request: Request): string {
  const xff = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  const xRealIp = request.headers.get('x-real-ip')?.trim();
  return xff || xRealIp || 'unknown';
}

function resolveRequestOrigin(
  request: Request,
  fallbackOrigin: string,
): string {
  const forwardedHost = request.headers
    .get('x-forwarded-host')
    ?.split(',')[0]
    ?.trim();
  const forwardedProto = request.headers
    .get('x-forwarded-proto')
    ?.split(',')[0]
    ?.trim()
    .toLowerCase();

  if (
    forwardedHost &&
    (forwardedProto === 'https' || forwardedProto === 'http')
  ) {
    return `${forwardedProto}://${forwardedHost}`;
  }

  try {
    return new URL(request.url).origin;
  } catch {
    return fallbackOrigin;
  }
}

function mapCallbackErrorCode(error: unknown): string {
  if (error instanceof SsoReconciliationRequiredError) {
    return 'account_reconciliation_required';
  }
  if (error instanceof ApiError) {
    if (error.status === 429) return 'rate_limited';
    if (error.status === 403) return 'access_denied';
    if (error.status === 400) return 'sso_invalid_state';
    if (error.status === 401) return 'sso_unauthorized';
    return 'sso_failed';
  }
  return 'sso_failed';
}

// GET /siska/sso-callback
export async function GET(request: NextRequest) {
  const requestId = resolveRequestId(request);
  let fallbackOrigin = 'https://mysuka.web.id';
  try {
    fallbackOrigin = new URL(requireMysukaSsoConfig().callbackUrl).origin;
  } catch {
    // Tetap gunakan fallback aman
  }
  const origin = resolveRequestOrigin(request, fallbackOrigin);

  const redirectWithSsoError = (errorCode: string): NextResponse => {
    const target = `${origin}${withBasePath('/login')}?sso_error=${encodeURIComponent(errorCode)}`;
    const response = NextResponse.redirect(target, 302);
    response.headers.set('Cache-Control', 'no-store, max-age=0');
    response.headers.set('Referrer-Policy', 'no-referrer');
    response.headers.set('X-Request-Id', requestId);
    clearTransactionCookie(response, { request });
    return response;
  };

  try {
    enforceRateLimit(
      resolveClientIpKey(request),
      RATE_LIMIT_POLICIES.SSO_CALLBACK,
    );

    const cfg = requireMysukaSsoConfig();
    const url = new URL(request.url);
    const idpError = url.searchParams.get('error')?.trim();
    const code = url.searchParams.get('code')?.trim() ?? '';
    const state = url.searchParams.get('state')?.trim() ?? '';

    if (idpError || !code || !state) {
      const errorCode =
        idpError === 'access_denied' ? 'access_denied' : 'sso_invalid_request';
      await recordAuditEvent({
        actorUid: 'system:sso',
        action: 'sso.login_failed',
        targetType: 'sso_session',
        targetId: errorCode,
        requestId,
      }).catch(() => undefined);
      return redirectWithSsoError(errorCode);
    }

    const bindingToken = readCookieFromRequest(
      request,
      SSO_COOKIE_NAMES.TRANSACTION,
    );
    const consumed = await consumeSsoTransaction({
      state,
      browserBindingToken: bindingToken,
      config: cfg,
    });

    const exchanged = await exchangeAuthorizationCode({
      code,
      codeVerifier: consumed.codeVerifier,
      redirectUri: consumed.redirectUri,
      requestId,
      config: cfg,
    });

    const verifiedJwt = await verifyMysukaHandoffJwt(exchanged.accessToken, {
      config: cfg,
    });

    const resolved = await resolveOrProvisionMysukaUser(verifiedJwt, requestId);

    const createdSession = await createSiskaSession({
      uid: resolved.uid,
      role: resolved.role,
      authSource: 'mysuka',
      mysukaUserId: verifiedJwt.sub,
      mysukaSid: verifiedJwt.sid,
      config: cfg,
    });

    await recordAuditEvent({
      actorUid: resolved.uid,
      action: 'sso.login_succeeded',
      targetType: 'sso_session',
      targetId: createdSession.sessionHash,
      requestId,
    });

    const safeReturnPath = validateInternalReturnTo(
      consumed.returnTo,
      cfg.dashboardPath,
    );
    const response = NextResponse.redirect(`${origin}${safeReturnPath}`, 302);
    response.headers.set('Cache-Control', 'no-store, max-age=0');
    response.headers.set('Referrer-Policy', 'no-referrer');
    response.headers.set('X-Request-Id', requestId);
    clearTransactionCookie(response, { request });
    appendSessionCookie(response, createdSession.rawToken, {
      maxAgeSeconds: createdSession.maxAgeSeconds,
      request,
    });

    return response;
  } catch (error) {
    const errorCode = mapCallbackErrorCode(error);
    await recordAuditEvent({
      actorUid: 'system:sso',
      action: 'sso.login_failed',
      targetType: 'sso_session',
      targetId: errorCode,
      requestId,
    }).catch(() => undefined);
    return redirectWithSsoError(errorCode);
  }
}
