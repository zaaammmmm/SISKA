// Utilitas Keputusan Routing Middleware SISKA (Edge-Compatible, Bebas Dependensi Server/Node)

import { getBasePath } from '@/lib/base-path';

export const SSO_SESSION_COOKIE_NAME = 'siska_session';

export type MiddlewareRouteDecision =
  | {
      action: 'redirect';
      internalTarget: string;
      query: Record<string, string>;
    }
  | {
      action: 'next';
      noStore: boolean;
    };

export function stripBasePath(pathname: string, basePath?: string): string {
  const effectiveBasePath = (basePath ?? getBasePath()).replace(/\/+$/, '');
  const trimmed = (pathname ?? '/').trim() || '/';
  const normalized = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;

  if (!effectiveBasePath) {
    return normalized;
  }

  if (normalized === effectiveBasePath) {
    return '/';
  }

  if (normalized.startsWith(`${effectiveBasePath}/`)) {
    return normalized.slice(effectiveBasePath.length) || '/';
  }

  return normalized;
}

export function isProtectedPrivateRoute(internalPathname: string): boolean {
  const path = internalPathname.replace(/\/+$/, '') || '/';
  return (
    path === '/dashboard' ||
    path.startsWith('/dashboard/') ||
    path === '/user' ||
    path.startsWith('/user/') ||
    path === '/admin' ||
    path.startsWith('/admin/')
  );
}

export function isSelfRegistrationRoute(internalPathname: string): boolean {
  const path = internalPathname.replace(/\/+$/, '') || '/';
  // Tetap biarkan /register/terms dapat diakses publik
  return path === '/register';
}

export function isLocalRegistrationEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const normalized = env.ALLOW_LOCAL_REPORTER_REGISTRATION?.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') {
    return true;
  }
  if (normalized === 'false' || normalized === '0') {
    return false;
  }
  return env.NODE_ENV !== 'production';
}

export function resolveMiddlewareAction(input: {
  pathname: string;
  search?: string;
  hasSessionCookie: boolean;
  basePath?: string;
  env?: Record<string, string | undefined>;
}): MiddlewareRouteDecision {
  const effectiveBasePath = (input.basePath ?? getBasePath()).replace(
    /\/+$/,
    '',
  );
  const internalPath = stripBasePath(input.pathname, effectiveBasePath);

  if (
    isSelfRegistrationRoute(internalPath) &&
    !isLocalRegistrationEnabled(input.env)
  ) {
    return {
      action: 'redirect',
      internalTarget: '/login',
      query: { sso_notice: 'registration_disabled' },
    };
  }

  if (isProtectedPrivateRoute(internalPath)) {
    if (!input.hasSessionCookie) {
      const searchSuffix = input.search || '';
      const returnTo = effectiveBasePath
        ? `${effectiveBasePath}${internalPath}${searchSuffix}`
        : `${internalPath}${searchSuffix}`;

      return {
        action: 'redirect',
        internalTarget: '/api/v1/auth/sso/launch',
        query: { return_to: returnTo },
      };
    }

    return {
      action: 'next',
      noStore: true,
    };
  }

  return {
    action: 'next',
    noStore: false,
  };
}
