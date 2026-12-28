// Pembungkus Route Handler

import type { NextRequest, NextResponse } from 'next/server';
import {
  ApiError,
  resolveRequestId,
  toErrorResponse,
  type ApiErrorBody,
} from '@/server/errors/api-error';
import { SSO_COOKIE_NAMES } from '@/server/sso/config';
import { applyCorsHeaders } from '@/server/sso/csrf';
import {
  clearSessionCookie,
  readCookieFromRequest,
} from '@/server/sso/session.service';
import {
  verifyRequestAuth,
  type AuthenticatedCaller,
} from '@/server/authz/verify-token';
import {
  requireAdmin,
  requireAuthorizedUser,
  requireRole,
  type AuthorizedCaller,
} from '@/server/authz/permissions';
import type { UserRole } from '@/types/domain';

export interface RouteContext<TParams = Record<string, string>> {
  params: Promise<TParams>;
}

export interface AuthenticatedRouteContext<TParams = Record<string, string>> {
  request: NextRequest;
  requestId: string;
  caller: AuthorizedCaller;
  params: TParams;
}

export interface RawAuthRouteContext<TParams = Record<string, string>> {
  request: NextRequest;
  requestId: string;
  caller: AuthenticatedCaller;
  params: TParams;
}

export interface RouteAuthOptions {
  roles?: readonly UserRole[];
  adminOnly?: boolean;
  sensitiveOperation?: boolean;
  countsAsUserActivity?: boolean;
}

function buildRouteErrorResponse(
  error: unknown,
  request: NextRequest,
  requestId: string,
): NextResponse<ApiErrorBody> {
  const response = toErrorResponse(error, requestId);
  if (
    error instanceof ApiError &&
    error.status === 401 &&
    Boolean(readCookieFromRequest(request, SSO_COOKIE_NAMES.SESSION))
  ) {
    clearSessionCookie(response, { request });
  }
  return applyCorsHeaders(request, response);
}

// Rute Terautentikasi Penuh
export function withAuthenticatedRoute<
  TParams = Record<string, string>,
  TResponse = unknown,
>(
  handler: (
    ctx: AuthenticatedRouteContext<TParams>,
  ) => Promise<NextResponse<TResponse>>,
  options: RouteAuthOptions = {},
) {
  return async (
    request: NextRequest,
    context: RouteContext<TParams>,
  ): Promise<NextResponse<TResponse | ApiErrorBody>> => {
    const requestId = resolveRequestId(request);
    try {
      const isBackgroundPoll =
        request.headers.get('x-siska-background') === '1' ||
        request.nextUrl.searchParams.get('background') === '1';

      const isMutation = request.method !== 'GET' && request.method !== 'HEAD';
      const rawCaller = await verifyRequestAuth(request, {
        touchActivity: options.countsAsUserActivity !== false && !isBackgroundPoll,
        enforceCsrf: true,
        sensitiveOperation: Boolean(
          options.sensitiveOperation || (options.adminOnly && isMutation),
        ),
        requestId,
      });

      let caller: AuthorizedCaller;
      if (options.adminOnly) {
        caller = requireAdmin(rawCaller);
      } else if (options.roles && options.roles.length > 0) {
        caller = requireRole(rawCaller, options.roles);
      } else {
        caller = requireAuthorizedUser(rawCaller);
      }

      const resolvedParams = context?.params ? await context.params : ({} as TParams);

      const response = await handler({
        request,
        requestId,
        caller,
        params: resolvedParams,
      });
      return applyCorsHeaders(request, response);
    } catch (error) {
      return buildRouteErrorResponse(error, request, requestId);
    }
  };
}

// Rute Token Terverifikasi
export function withVerifiedTokenRoute<
  TParams = Record<string, string>,
  TResponse = unknown,
>(
  handler: (
    ctx: RawAuthRouteContext<TParams>,
  ) => Promise<NextResponse<TResponse>>,
) {
  return async (
    request: NextRequest,
    context: RouteContext<TParams>,
  ): Promise<NextResponse<TResponse | ApiErrorBody>> => {
    const requestId = resolveRequestId(request);
    try {
      const caller = await verifyRequestAuth(request, {
        touchActivity: false,
        enforceCsrf: true,
        requestId,
      });
      const resolvedParams = context?.params ? await context.params : ({} as TParams);

      const response = await handler({
        request,
        requestId,
        caller,
        params: resolvedParams,
      });
      return applyCorsHeaders(request, response);
    } catch (error) {
      return buildRouteErrorResponse(error, request, requestId);
    }
  };
}
