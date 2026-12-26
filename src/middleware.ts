import { NextResponse, type NextRequest } from 'next/server';
import { getBasePath, resolveCanonicalOrigin, withBasePath } from '@/lib/base-path';
import {
  SSO_SESSION_COOKIE_NAME,
  resolveMiddlewareAction,
  stripBasePath,
} from '@/lib/middleware-routing';

function buildMiddlewareRedirectUrl(
  request: NextRequest,
  internalPath: string,
  query: Record<string, string>,
): URL {
  const cleanInternal = stripBasePath(internalPath, getBasePath());
  const nextUrlCandidate = request.nextUrl as
    | (URL & { basePath?: string; clone?: () => URL })
    | undefined;

  if (
    nextUrlCandidate &&
    typeof nextUrlCandidate.clone === 'function' &&
    'basePath' in nextUrlCandidate
  ) {
    const cloned = nextUrlCandidate.clone();
    cloned.pathname = cleanInternal;
    cloned.search = '';
    for (const [key, value] of Object.entries(query)) {
      cloned.searchParams.set(key, value);
    }
    return cloned;
  }

  const fallbackUrl = new URL(withBasePath(cleanInternal), request.url);
  for (const [key, value] of Object.entries(query)) {
    fallbackUrl.searchParams.set(key, value);
  }
  return fallbackUrl;
}

export function middleware(request: NextRequest) {
  const rawSessionCookie =
    request.cookies.get(SSO_SESSION_COOKIE_NAME)?.value?.trim() ?? '';
  const hasSessionCookie = rawSessionCookie.length > 0;

  const decision = resolveMiddlewareAction({
    pathname: request.nextUrl.pathname,
    search: request.nextUrl.search,
    hasSessionCookie,
  });

  if (decision.action === 'redirect') {
    const isRscFetch =
      request.headers?.get('rsc') === '1' ||
      request.headers?.get('next-router-prefetch') === '1';
    if (isRscFetch && decision.internalTarget === '/api/v1/auth/sso/launch') {
      // Hindari redirect lintas-origin ke IdP pada RSC/prefetch fetch yang terblokir CSP connect-src.
      return new NextResponse(null, {
        status: 401,
        headers: { 'Cache-Control': 'no-store, max-age=0' },
      });
    }
    const canonicalOrigin =
      decision.internalTarget === '/api/v1/auth/sso/launch'
        ? resolveCanonicalOrigin()
        : '';
    const targetUrl = canonicalOrigin
      ? (() => {
          const url = new URL(withBasePath(decision.internalTarget), canonicalOrigin);
          for (const [key, value] of Object.entries(decision.query)) {
            url.searchParams.set(key, value);
          }
          return url;
        })()
      : buildMiddlewareRedirectUrl(
          request,
          decision.internalTarget,
          decision.query,
        );
    const response = NextResponse.redirect(targetUrl, 307);
    response.headers.set('Cache-Control', 'no-store, max-age=0');
    return response;
  }

  const response = NextResponse.next();
  if (decision.noStore) {
    response.headers.set('Cache-Control', 'no-store, max-age=0');
  }
  return response;
}

export const config = {
  matcher: [
    '/dashboard',
    '/dashboard/:path*',
    '/user',
    '/user/:path*',
    '/admin',
    '/admin/:path*',
    '/register',
    '/register/:path*',
  ],
};
