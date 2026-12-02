// Layanan Validasi Status Sesi Pusat & Sinkronisasi Aktivitas Idle My-SUKA (T5.2 & T5.3)

import { firestoreCollections, toIsoStringOrNull } from '@/lib/firebase/firestore';
import { ApiError } from '@/server/errors/api-error';
import { recordAuditEvent } from '@/server/services/audit.service';
import {
  resolveMysukaSsoConfig,
  type MysukaSsoConfig,
} from '@/server/sso/config';
import { revokeSiskaSessionByHash } from '@/server/sso/session.service';
import type { SiskaSessionDocument } from '@/types/domain';

if (typeof window !== 'undefined') {
  throw new Error(
    '[SISKA Security Violation] src/server/sso/central-session.service.ts tidak boleh diimpor di sisi browser/client.',
  );
}

const REVOKED_CENTRAL_STATUSES = new Set([
  'revoked',
  'expired',
  'inactive',
  'logged_out',
  'terminated',
]);

export interface CentralSessionCheckResult {
  checked: boolean;
  active: boolean;
  status: 'active' | 'skipped_interval' | 'skipped_local' | 'unconfigured';
}

export interface CentralActivitySyncResult {
  synced: boolean;
  status:
    | 'synced'
    | 'throttled'
    | 'skipped_local'
    | 'unconfigured'
    | 'failed_nonfatal';
}

function parseTimestampMs(value: unknown): number {
  const iso = toIsoStringOrNull(value);
  if (!iso) {
    return Number.NaN;
  }
  return new Date(iso).getTime();
}

export function parseCentralActiveStatus(
  httpStatus: number,
  body: Record<string, unknown>,
): 'active' | 'revoked' | 'unavailable' {
  if (httpStatus === 401 || httpStatus === 403 || httpStatus === 404) {
    return 'revoked';
  }
  if (httpStatus < 200 || httpStatus >= 300) {
    return 'unavailable';
  }

  if (body.active === false || body.valid === false) {
    return 'revoked';
  }

  if (
    typeof body.status === 'string' &&
    REVOKED_CENTRAL_STATUSES.has(body.status.trim().toLowerCase())
  ) {
    return 'revoked';
  }

  if (
    body.active === true ||
    body.valid === true ||
    (typeof body.status === 'string' &&
      body.status.trim().toLowerCase() === 'active')
  ) {
    return 'active';
  }

  return 'unavailable';
}

async function postCentralSsoEndpoint(params: {
  url: string;
  payload: Record<string, unknown>;
  timeoutMs: number;
  requestId: string;
  fetchFn?: typeof fetch;
}): Promise<
  | { networkError: true }
  | {
      networkError: false;
      status: number;
      ok: boolean;
      body: Record<string, unknown>;
    }
> {
  const fetchImpl = params.fetchFn ?? globalThis.fetch;
  let response: Response;
  try {
    response = await fetchImpl(params.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Request-Id': params.requestId,
      },
      body: JSON.stringify(params.payload),
      cache: 'no-store',
      signal: AbortSignal.timeout(params.timeoutMs),
    });
  } catch {
    return { networkError: true };
  }

  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = await response.json();
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    body = {};
  }

  return {
    networkError: false,
    status: response.status,
    ok: response.ok,
    body,
  };
}

async function revokeLocallyDueToCentralStatus(
  sessionHash: string,
  uid: string,
  reason: string,
  requestId: string,
  now: Date,
): Promise<never> {
  await revokeSiskaSessionByHash(sessionHash, reason, {
    revokeFirebaseTokens: true,
    now,
  });

  await recordAuditEvent({
    actorUid: uid,
    action: 'sso.session_revoked_central',
    targetType: 'sso_session',
    targetId: sessionHash,
    requestId,
    occurredAt: now,
  }).catch(() => undefined);

  throw ApiError.unauthenticated(
    'Sesi My-SUKA Anda telah berakhir atau dicabut dari portal pusat. Silakan masuk kembali.',
    {
      reason: 'session_revoked',
      headers: { 'X-Siska-Session-Status': 'session_revoked' },
    },
  );
}

// Validasi Status Sesi Pusat My-SUKA (Interval 1-5 Menit & Operasi Sensitif)
export async function ensureCentralSessionActive(input: {
  sessionHash: string;
  session: SiskaSessionDocument;
  sensitiveOperation?: boolean;
  forceCheck?: boolean;
  requestId: string;
  now?: Date;
  config?: MysukaSsoConfig;
  fetchFn?: typeof fetch;
}): Promise<CentralSessionCheckResult> {
  if (input.session.authSource !== 'mysuka' || !input.session.mysukaUserId) {
    return { checked: false, active: true, status: 'skipped_local' };
  }

  const cfg = input.config ?? resolveMysukaSsoConfig();
  const now = input.now ?? new Date();

  if (!cfg.sessionStatusUrl) {
    return { checked: false, active: true, status: 'unconfigured' };
  }

  const lastCheckMs = parseTimestampMs(input.session.lastCentralCheckAt);
  const intervalMs = cfg.centralCheckIntervalSeconds * 1000;
  const intervalDue =
    !Number.isFinite(lastCheckMs) || now.getTime() - lastCheckMs >= intervalMs;

  if (!input.forceCheck && !input.sensitiveOperation && !intervalDue) {
    return { checked: false, active: true, status: 'skipped_interval' };
  }

  if (!cfg.clientSecret) {
    throw ApiError.internal(
      'MYSUKA_CLIENT_SECRET missing for central session validation.',
      'Konfigurasi validasi sesi SSO pada server tidak lengkap.',
    );
  }

  const response = await postCentralSsoEndpoint({
    url: cfg.sessionStatusUrl,
    payload: {
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      sub: input.session.mysukaUserId,
      ...(input.session.mysukaSid ? { sid: input.session.mysukaSid } : {}),
    },
    timeoutMs: cfg.httpTimeoutMs,
    requestId: input.requestId,
    fetchFn: input.fetchFn,
  });

  if (response.networkError) {
    throw ApiError.unauthenticated(
      'Status sesi pusat My-SUKA tidak dapat diverifikasi saat ini. Silakan coba kembali.',
      {
        reason: 'central_check_unavailable',
        headers: { 'X-Siska-Session-Status': 'central_check_unavailable' },
      },
    );
  }

  const verdict = parseCentralActiveStatus(response.status, response.body);
  if (verdict === 'unavailable') {
    throw ApiError.unauthenticated(
      'Status sesi pusat My-SUKA tidak dapat diverifikasi saat ini. Silakan coba kembali.',
      {
        reason: 'central_check_unavailable',
        headers: { 'X-Siska-Session-Status': 'central_check_unavailable' },
      },
    );
  }

  if (verdict === 'revoked') {
    await revokeLocallyDueToCentralStatus(
      input.sessionHash,
      input.session.uid,
      'central_session_revoked',
      input.requestId,
      now,
    );
  }

  await firestoreCollections
    .siskaSessions()
    .doc(input.sessionHash)
    .update({ lastCentralCheckAt: now });

  return {
    checked: true,
    active: true,
    status: 'active',
  };
}

// Sinkronisasi Aktivitas Manusia ke Pusat My-SUKA (Server-to-Server, Throttled)
export async function syncCentralSessionActivity(input: {
  sessionHash: string;
  session: SiskaSessionDocument;
  forceSync?: boolean;
  requestId: string;
  now?: Date;
  config?: MysukaSsoConfig;
  fetchFn?: typeof fetch;
}): Promise<CentralActivitySyncResult> {
  if (input.session.authSource !== 'mysuka' || !input.session.mysukaUserId) {
    return { synced: false, status: 'skipped_local' };
  }

  const cfg = input.config ?? resolveMysukaSsoConfig();
  const now = input.now ?? new Date();

  if (!cfg.sessionActivityUrl || !cfg.clientSecret) {
    return { synced: false, status: 'unconfigured' };
  }

  const lastSyncMs = parseTimestampMs(input.session.centralActivitySyncedAt);
  const throttleMs = cfg.activitySyncThrottleSeconds * 1000;
  if (
    !input.forceSync &&
    Number.isFinite(lastSyncMs) &&
    now.getTime() - lastSyncMs < throttleMs
  ) {
    return { synced: false, status: 'throttled' };
  }

  const response = await postCentralSsoEndpoint({
    url: cfg.sessionActivityUrl,
    payload: {
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      sub: input.session.mysukaUserId,
      ...(input.session.mysukaSid ? { sid: input.session.mysukaSid } : {}),
      occurred_at: now.toISOString(),
      source: 'siska',
    },
    timeoutMs: cfg.httpTimeoutMs,
    requestId: input.requestId,
    fetchFn: input.fetchFn,
  });

  if (response.networkError) {
    return { synced: false, status: 'failed_nonfatal' };
  }

  const statusVerdict = parseCentralActiveStatus(
    response.status,
    response.body,
  );
  if (statusVerdict === 'revoked') {
    await revokeLocallyDueToCentralStatus(
      input.sessionHash,
      input.session.uid,
      'central_session_revoked',
      input.requestId,
      now,
    );
  }

  if (!response.ok) {
    return { synced: false, status: 'failed_nonfatal' };
  }

  await firestoreCollections
    .siskaSessions()
    .doc(input.sessionHash)
    .update({
      centralActivitySyncedAt: now,
      lastCentralCheckAt: now,
    });

  return {
    synced: true,
    status: 'synced',
  };
}
