// Konfigurasi Integrasi My-SUKA SSO (HANYA Server)

import { withBasePath } from '@/lib/base-path';
import { ApiError } from '@/server/errors/api-error';

if (typeof window !== 'undefined') {
  throw new Error(
    '[SISKA Security Violation] src/server/sso/config.ts tidak boleh diimpor di sisi browser/client.',
  );
}

export const SSO_COOKIE_NAMES = {
  SESSION: 'siska_session',
  TRANSACTION: 'siska_sso_tx',
} as const;

export const SSO_JWT_TYPES = {
  HANDOFF: 'mysuka_sso',
  BACKCHANNEL_LOGOUT: 'mysuka_backchannel_logout',
} as const;

export const SSO_LIMITS = {
  AUTH_CODE_MAX_TTL_SECONDS: 30,
  HANDOFF_JWT_MAX_TTL_SECONDS: 60,
  CLOCK_SKEW_MAX_SECONDS: 30,
  TRANSACTION_TTL_SECONDS: 300,
  DEFAULT_IDLE_TIMEOUT_SECONDS: 1800,
  DEFAULT_IDLE_WARNING_SECONDS: 120,
  DEFAULT_ABSOLUTE_LIFETIME_SECONDS: 28800,
  DEFAULT_CENTRAL_CHECK_INTERVAL_SECONDS: 180,
  DEFAULT_ACTIVITY_SYNC_THROTTLE_SECONDS: 45,
  DEFAULT_JWKS_CACHE_TTL_SECONDS: 300,
  DEFAULT_IDP_HTTP_TIMEOUT_MS: 10000,
} as const;

export interface SsoRolloutFlags {
  allowLocalReporterRegistration: boolean;
  allowLocalReporterLogin: boolean;
}

export interface MysukaSsoConfig {
  enabled: boolean;
  issuer: string;
  clientId: string;
  clientSecret: string | null;
  callbackUrl: string;
  jwksUrl: string;
  dashboardPath: string;
  portalDashboardUrl: string;
  launchUrl: string;
  exchangeUrl: string;
  sessionStatusUrl: string | null;
  sessionActivityUrl: string | null;
  idleTimeoutSeconds: number;
  idleWarningSeconds: number;
  absoluteLifetimeSeconds: number;
  centralCheckIntervalSeconds: number;
  activitySyncThrottleSeconds: number;
  jwksCacheTtlSeconds: number;
  httpTimeoutMs: number;
  rollout: SsoRolloutFlags;
}

export type RequiredMysukaSsoConfig = MysukaSsoConfig & {
  enabled: true;
  clientSecret: string;
};

function parseBooleanFlag(raw: string | undefined, fallback: boolean): boolean {
  const normalized = raw?.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') {
    return true;
  }
  if (normalized === 'false' || normalized === '0') {
    return false;
  }
  return fallback;
}

function parseBoundedInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max?: number,
): number {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return fallback;
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  const floored = Math.floor(parsed);
  const clampedLow = Math.max(min, floored);
  return max !== undefined ? Math.min(max, clampedLow) : clampedLow;
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1';
}

// Validasi URL Konfigurasi SSO
export function validateConfiguredUrl(rawUrl: string, fieldName: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw ApiError.internal(
      `Konfigurasi URL SSO '${fieldName}' kosong.`,
      'Konfigurasi SSO server belum lengkap.',
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw ApiError.internal(
      `Konfigurasi URL SSO '${fieldName}' tidak valid.`,
      'Konfigurasi URL SSO server tidak valid.',
    );
  }

  if (parsed.username || parsed.password) {
    throw ApiError.internal(
      `Konfigurasi URL SSO '${fieldName}' tidak boleh memuat kredensial URL.`,
      'Konfigurasi URL SSO server tidak valid.',
    );
  }

  const isProduction = process.env.NODE_ENV === 'production';
  if (isProduction) {
    if (parsed.protocol !== 'https:') {
      throw ApiError.internal(
        `Konfigurasi URL SSO '${fieldName}' wajib menggunakan HTTPS pada lingkungan produksi.`,
        'Konfigurasi protokol SSO server tidak aman.',
      );
    }
  } else {
    const isHttps = parsed.protocol === 'https:';
    const isLocalHttp =
      parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname);
    if (!isHttps && !isLocalHttp) {
      throw ApiError.internal(
        `Konfigurasi URL SSO '${fieldName}' wajib menggunakan HTTPS (atau HTTP hanya untuk localhost/127.0.0.1 di non-produksi).`,
        'Konfigurasi URL SSO server tidak valid.',
      );
    }
  }

  return trimmed;
}

function resolveDashboardPath(rawPath: string | undefined): string {
  const trimmed = (rawPath ?? '/siska/dashboard').trim();
  if (
    !trimmed ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    trimmed.startsWith('//') ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ||
    !trimmed.startsWith('/')
  ) {
    throw ApiError.internal(
      `Konfigurasi MYSUKA_DASHBOARD_URL tidak valid.`,
      'Konfigurasi path dashboard SSO tidak valid.',
    );
  }
  const normalized = withBasePath(trimmed);
  return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized;
}

// Resolusi Feature Flag Rollout SSO
export function resolveSsoRolloutFlags(): SsoRolloutFlags {
  const defaultDevOpen = process.env.NODE_ENV !== 'production';
  return {
    allowLocalReporterRegistration: parseBooleanFlag(
      process.env.ALLOW_LOCAL_REPORTER_REGISTRATION,
      defaultDevOpen,
    ),
    allowLocalReporterLogin: parseBooleanFlag(
      process.env.ALLOW_LOCAL_REPORTER_LOGIN,
      defaultDevOpen,
    ),
  };
}

function buildConfigAndErrors(): {
  config: MysukaSsoConfig;
  validationErrors: string[];
} {
  const validationErrors: string[] = [];

  const rawIssuer =
    (process.env.MYSUKA_ISSUER?.trim() || 'https://mysuka.web.id').replace(
      /\/+$/,
      '',
    );
  const clientId = process.env.MYSUKA_CLIENT_ID?.trim() || 'siska';
  const clientSecret = process.env.MYSUKA_CLIENT_SECRET?.trim() || null;

  const rawCallbackUrl =
    process.env.MYSUKA_CALLBACK_URL?.trim() ||
    `${rawIssuer}/siska/sso-callback`;
  const rawJwksUrl =
    process.env.MYSUKA_JWKS_URL?.trim() ||
    `${rawIssuer}/.well-known/jwks.json`;
  const rawPortalDashboardUrl =
    process.env.MYSUKA_PORTAL_DASHBOARD_URL?.trim() ||
    `${rawIssuer}/dashboard`;
  const rawLaunchUrl =
    process.env.MYSUKA_LAUNCH_URL?.trim() || `${rawIssuer}/api/sso/launch`;
  const rawExchangeUrl =
    process.env.MYSUKA_EXCHANGE_URL?.trim() || `${rawIssuer}/api/sso/exchange`;
  const rawSessionStatusUrl =
    process.env.MYSUKA_SESSION_STATUS_URL?.trim() || null;
  const rawSessionActivityUrl =
    process.env.MYSUKA_SESSION_ACTIVITY_URL?.trim() || null;

  const tryValidateUrl = (value: string, fieldName: string): string => {
    try {
      return validateConfiguredUrl(value, fieldName);
    } catch (error) {
      validationErrors.push(
        error instanceof ApiError && error.internalReason
          ? error.internalReason
          : `URL SSO '${fieldName}' tidak valid.`,
      );
      return value;
    }
  };

  const issuer = tryValidateUrl(rawIssuer, 'MYSUKA_ISSUER').replace(
    /\/+$/,
    '',
  );
  const callbackUrl = tryValidateUrl(rawCallbackUrl, 'MYSUKA_CALLBACK_URL');
  const jwksUrl = tryValidateUrl(rawJwksUrl, 'MYSUKA_JWKS_URL');
  const portalDashboardUrl = tryValidateUrl(
    rawPortalDashboardUrl,
    'MYSUKA_PORTAL_DASHBOARD_URL',
  );
  const launchUrl = tryValidateUrl(rawLaunchUrl, 'MYSUKA_LAUNCH_URL');
  const exchangeUrl = tryValidateUrl(rawExchangeUrl, 'MYSUKA_EXCHANGE_URL');
  const sessionStatusUrl = rawSessionStatusUrl
    ? tryValidateUrl(rawSessionStatusUrl, 'MYSUKA_SESSION_STATUS_URL')
    : null;
  const sessionActivityUrl = rawSessionActivityUrl
    ? tryValidateUrl(rawSessionActivityUrl, 'MYSUKA_SESSION_ACTIVITY_URL')
    : null;

  let dashboardPath = '/siska/dashboard';
  try {
    dashboardPath = resolveDashboardPath(process.env.MYSUKA_DASHBOARD_URL);
  } catch (error) {
    validationErrors.push(
      error instanceof ApiError && error.internalReason
        ? error.internalReason
        : 'MYSUKA_DASHBOARD_URL tidak valid.',
    );
  }

  if (!clientId) {
    validationErrors.push('MYSUKA_CLIENT_ID kosong.');
  }

  const idleTimeoutSeconds = parseBoundedInt(
    process.env.SSO_IDLE_TIMEOUT_SEC,
    SSO_LIMITS.DEFAULT_IDLE_TIMEOUT_SECONDS,
    60,
  );
  const idleWarningSeconds = Math.min(
    idleTimeoutSeconds - 1,
    parseBoundedInt(
      process.env.SSO_IDLE_WARNING_SEC,
      SSO_LIMITS.DEFAULT_IDLE_WARNING_SECONDS,
      10,
    ),
  );
  const absoluteLifetimeSeconds = parseBoundedInt(
    process.env.SSO_ABSOLUTE_LIFETIME_SEC,
    SSO_LIMITS.DEFAULT_ABSOLUTE_LIFETIME_SECONDS,
    300,
  );
  const centralCheckIntervalSeconds = parseBoundedInt(
    process.env.SSO_CENTRAL_CHECK_INTERVAL_SEC,
    SSO_LIMITS.DEFAULT_CENTRAL_CHECK_INTERVAL_SECONDS,
    60,
    300,
  );
  const activitySyncThrottleSeconds = parseBoundedInt(
    process.env.SSO_ACTIVITY_SYNC_THROTTLE_SEC,
    SSO_LIMITS.DEFAULT_ACTIVITY_SYNC_THROTTLE_SECONDS,
    15,
    120,
  );
  const jwksCacheTtlSeconds = parseBoundedInt(
    process.env.SSO_JWKS_CACHE_TTL_SEC,
    SSO_LIMITS.DEFAULT_JWKS_CACHE_TTL_SECONDS,
    30,
    3600,
  );
  const httpTimeoutMs = parseBoundedInt(
    process.env.SSO_IDP_TIMEOUT_MS,
    SSO_LIMITS.DEFAULT_IDP_HTTP_TIMEOUT_MS,
    2000,
    30000,
  );

  const enabled = Boolean(clientSecret) && validationErrors.length === 0;

  return {
    config: {
      enabled,
      issuer,
      clientId,
      clientSecret,
      callbackUrl,
      jwksUrl,
      dashboardPath,
      portalDashboardUrl,
      launchUrl,
      exchangeUrl,
      sessionStatusUrl,
      sessionActivityUrl,
      idleTimeoutSeconds,
      idleWarningSeconds,
      absoluteLifetimeSeconds,
      centralCheckIntervalSeconds,
      activitySyncThrottleSeconds,
      jwksCacheTtlSeconds,
      httpTimeoutMs,
      rollout: resolveSsoRolloutFlags(),
    },
    validationErrors,
  };
}

// Resolusi Konfigurasi SSO (Aman untuk Pemeriksaan Kesiapan)
export function resolveMysukaSsoConfig(): MysukaSsoConfig {
  return buildConfigAndErrors().config;
}

// Resolusi Wajib Konfigurasi SSO (Fail-Fast pada Alur SSO)
export function requireMysukaSsoConfig(): RequiredMysukaSsoConfig {
  const { config, validationErrors } = buildConfigAndErrors();

  if (validationErrors.length > 0) {
    throw ApiError.internal(
      validationErrors.join(' '),
      'Konfigurasi My-SUKA SSO pada server tidak valid.',
    );
  }

  if (!config.clientSecret) {
    throw ApiError.internal(
      'MYSUKA_CLIENT_SECRET belum dikonfigurasi pada environment server.',
      'Layanan My-SUKA SSO belum dikonfigurasi pada server.',
    );
  }

  return config as RequiredMysukaSsoConfig;
}
