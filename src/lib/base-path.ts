export const DEFAULT_BASE_PATH = '/siska';
export const DEFAULT_CANONICAL_ORIGIN = 'https://mysuka.web.id';

export function getBasePath(): string {
  const configured = (process.env.NEXT_PUBLIC_BASE_PATH ?? process.env.BASE_PATH ?? DEFAULT_BASE_PATH).trim();
  if (!configured || configured === '/') {
    return '';
  }

  return configured.replace(/\/+$/, '');
}

export function withBasePath(path: string): string {
  const normalizedPath = (path ?? '').trim();
  if (!normalizedPath) {
    return getBasePath();
  }

  const basePath = getBasePath();
  const candidate = normalizedPath.startsWith('/') ? normalizedPath : `/${normalizedPath}`;

  if (!basePath) {
    return candidate;
  }

  if (candidate === basePath || candidate.startsWith(`${basePath}/`)) {
    return candidate;
  }

  return `${basePath}${candidate}`;
}

// Origin kanonik memastikan cookie siska_sso_tx diset pada host yang sama dengan MYSUKA_CALLBACK_URL.
export function resolveCanonicalOrigin(): string {
  const configured = process.env.NEXT_PUBLIC_CANONICAL_ORIGIN?.trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (
        parsed.protocol === 'https:' ||
        (process.env.NODE_ENV !== 'production' && parsed.protocol === 'http:')
      ) {
        return parsed.origin;
      }
    } catch {
      return '';
    }
    return '';
  }

  const isPreview =
    process.env.VERCEL_ENV === 'preview' ||
    process.env.NEXT_PUBLIC_VERCEL_ENV === 'preview';
  if (process.env.NODE_ENV === 'production' && !isPreview) {
    return DEFAULT_CANONICAL_ORIGIN;
  }

  return '';
}

export function buildSsoLaunchHref(returnTo?: string | null): string {
  const trimmedReturnTo = returnTo?.trim();
  const launchPath = withBasePath(
    trimmedReturnTo
      ? `/api/v1/auth/sso/launch?return_to=${encodeURIComponent(trimmedReturnTo)}`
      : '/api/v1/auth/sso/launch',
  );
  const origin = resolveCanonicalOrigin();
  return origin ? `${origin}${launchPath}` : launchPath;
}
