/**
 * SISKA — Strongly-Typed Authenticated API Client (`apiClient`)
 * Sumber otoritas:
 * - docs/04-API-SPEC.yaml
 * - docs/05-BACKEND-ARCHITECTURE.md §4 & §8
 * - docs/07-FRONTEND-ARCHITECTURE.md §5 & §6 ("Each request includes bearer token; server derives identity from token... never store auth tokens in localStorage")
 */

import { auth } from '@/lib/firebase/client';
import { emitNotificationsChanged } from '@/lib/notification-events';
import { withBasePath } from '@/lib/base-path';
import {
  isProtectedPrivateRoute,
  stripBasePath,
} from '@/lib/middleware-routing';
import { clearPrivateSsoClientStorage } from '@/lib/sso-storage-cleanup';
import type {
  AiChatResponse,
  ApiErrorBody,
  ApiErrorCode,
  ApiErrorFieldMap,
  BroadcastNotificationResult,
  CreateEvidenceResult,
  KnowledgeReindexResult,
  PaginatedAuditEventsResult,
  PaginatedConversationsResult,
  PaginatedEducationResult,
  PaginatedKnowledgeDocumentsResult,
  PaginatedMessagesResult,
  PaginatedNotificationsResult,
  PaginatedResponse,
  PaginatedReportsResult,
  ReportsSummaryResult,
  SerializedAiRagDocument,
  SerializedConversation,
  SerializedEducationItem,
  SerializedKnowledgeDocument,
  SerializedMessage,
  SerializedNotificationItem,
  SerializedReport,
  SerializedReportDetail,
  SerializedUserProfile,
  SessionActivityResponse,
  SessionInfoResponse,
  SignedDownloadUrlResult,
  UnreadNotificationCountResult,
} from '@/types/api';
import type {
  AuthSource,
  ConversationStatus,
  EvidenceContentType,
  ReportStatus,
  UserRole,
} from '@/types/domain';

export class SiskaApiClientError extends Error {
  public readonly status: number;
  public readonly code: ApiErrorCode | string;
  public readonly requestId: string;
  public readonly fields: ApiErrorFieldMap | null;
  public readonly retryAfterSeconds: number | null;
  public readonly reason: string | null;
  public readonly sessionStatus: string | null;

  constructor(params: {
    status: number;
    code: ApiErrorCode | string;
    message: string;
    requestId: string;
    fields?: ApiErrorFieldMap | null;
    retryAfterSeconds?: number | null;
    reason?: string | null;
    sessionStatus?: string | null;
  }) {
    super(params.message);
    this.name = 'SiskaApiClientError';
    this.status = params.status;
    this.code = params.code;
    this.requestId = params.requestId;
    this.fields = params.fields ?? null;
    this.retryAfterSeconds = params.retryAfterSeconds ?? null;
    this.reason = params.reason ?? null;
    this.sessionStatus = params.sessionStatus ?? null;
  }
}

let activeSessionUid: string | null = null;
let activeSessionAuthSource: AuthSource | null = null;
let unauthorizedRedirectPending = false;

export function setActiveApiSessionContext(
  uid: string | null,
  authSource: AuthSource | null,
): void {
  activeSessionUid = uid;
  activeSessionAuthSource = authSource;
  if (uid) {
    unauthorizedRedirectPending = false;
  }
}

export function getActiveApiSessionContext(): {
  uid: string | null;
  authSource: AuthSource | null;
} {
  return {
    uid: activeSessionUid,
    authSource: activeSessionAuthSource,
  };
}

function isAuthEntryPathname(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  return (
    normalized === '/login' ||
    normalized === '/siska/login' ||
    normalized.startsWith('/login/') ||
    normalized.startsWith('/siska/login/') ||
    normalized === '/register' ||
    normalized === '/siska/register' ||
    normalized.startsWith('/register/') ||
    normalized.startsWith('/siska/register/') ||
    normalized === '/sso-callback' ||
    normalized === '/siska/sso-callback'
  );
}

export function triggerSessionRevokedCleanup(
  reason: string | null,
  options?: { uid?: string | null; redirectIfPrivate?: boolean },
): void {
  if (typeof window === 'undefined') {
    return;
  }

  const uid =
    options?.uid ?? activeSessionUid ?? auth?.currentUser?.uid ?? null;
  window.dispatchEvent(new Event('siska:before-logout'));
  clearPrivateSsoClientStorage(uid);
  activeSessionUid = null;
  activeSessionAuthSource = null;

  const normalizedReason = reason || 'session_expired';
  window.dispatchEvent(
    new CustomEvent('siska:session-revoked', {
      detail: { reason: normalizedReason },
    }),
  );

  const currentPath = window.location?.pathname ?? '';
  const shouldRedirect = options?.redirectIfPrivate
    ? isProtectedPrivateRoute(stripBasePath(currentPath))
    : !isAuthEntryPathname(currentPath);

  if (shouldRedirect && !unauthorizedRedirectPending) {
    unauthorizedRedirectPending = true;
    const redirectTarget = withBasePath(
      `/login?sso_error=${encodeURIComponent(normalizedReason)}`,
    );
    window.location?.assign?.(redirectTarget);
  }
}

function handleUnauthorizedSession(reason: string | null): void {
  triggerSessionRevokedCleanup(reason, { redirectIfPrivate: false });
}

/**
 * Mengambil Firebase ID Token dari sesi pengguna aktif di memori Firebase Auth SDK.
 * Tidak pernah membaca atau menyimpan token di `localStorage` / `sessionStorage` (docs/07-FRONTEND-ARCHITECTURE.md §6).
 */
async function getActiveBearerToken(forceRefresh = false): Promise<string> {
  if (!auth) {
    throw new SiskaApiClientError({
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Layanan autentikasi belum siap. Silakan muat ulang halaman.',
      requestId: 'client_auth_unavailable',
    });
  }

  // Firebase memulihkan sesi persisten secara asynchronous saat aplikasi dibuka.
  // Jangan membaca currentUser sebelum proses pemulihan awal ini selesai.
  await auth.authStateReady();

  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new SiskaApiClientError({
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Sesi login tidak ditemukan. Silakan masuk terlebih dahulu.',
      requestId: 'client_unauthenticated',
    });
  }
  return currentUser.getIdToken(forceRefresh);
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  formData?: FormData;
  searchParams?: Record<string, string | number | null | undefined>;
  authMode?: 'cookie' | 'bearer' | 'public';
  forceRefreshToken?: boolean;
  suppressUnauthorizedRedirect?: boolean;
  countsAsUserActivity?: boolean;
  background?: boolean;
  signal?: AbortSignal;
}

export function buildApiUrl(path: string, origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000'): URL {
  const rawPath = (path ?? '').trim();
  const normalizedBase = withBasePath('/api/v1');

  if (!rawPath || rawPath === '/') {
    return new URL(normalizedBase, origin);
  }

  const candidate = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  const apiCandidate = candidate === '/api/v1' || candidate.startsWith('/api/v1/')
    ? candidate
    : `${'/api/v1'}${candidate}`;

  return new URL(withBasePath(apiCandidate), origin);
}

async function apiRequest<TResponse>(
  path: string,
  options: RequestOptions = {},
): Promise<TResponse> {
  const authMode = options.authMode ?? 'cookie';
  const url = buildApiUrl(path);

  if (options.searchParams) {
    for (const [key, val] of Object.entries(options.searchParams)) {
      if (val !== undefined && val !== null && String(val).length > 0) {
        url.searchParams.set(key, String(val));
      }
    }
  }

  const headers: Record<string, string> = {
    'X-Requested-With': 'XMLHttpRequest',
  };
  if (options.background) {
    headers['X-Siska-Background'] = '1';
  }

  if (authMode === 'bearer') {
    const token = await getActiveBearerToken(options.forceRefreshToken);
    headers.Authorization = `Bearer ${token}`;
  }

  let requestBody: BodyInit | undefined;
  if (options.formData) {
    requestBody = options.formData;
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    requestBody = JSON.stringify(options.body);
  }

  const response = await fetch(url.toString(), {
    method: options.method ?? 'GET',
    credentials: 'include',
    headers,
    body: requestBody,
    cache: 'no-store',
    signal: options.signal,
  });

  if (response.status === 204) {
    if (
      typeof window !== 'undefined' &&
      options.countsAsUserActivity !== false &&
      !options.background &&
      authMode !== 'public'
    ) {
      window.dispatchEvent(new Event('siska:activity-extended'));
    }
    return undefined as TResponse;
  }

  const requestIdHeader = response.headers.get('x-request-id') ?? 'unknown';
  const retryAfterHeader = response.headers.get('retry-after');
  const retryAfterSeconds = retryAfterHeader ? Number(retryAfterHeader) : null;
  const sessionStatusHeader =
    response.headers.get('x-siska-session-status') ?? null;

  let jsonPayload: unknown = null;
  try {
    jsonPayload = await response.json();
  } catch {
    jsonPayload = null;
  }

  if (!response.ok) {
    const errBody = (jsonPayload ?? {}) as Partial<ApiErrorBody>;
    const resolvedReason = errBody.reason ?? sessionStatusHeader ?? null;
    if (
      response.status === 401 &&
      !options.suppressUnauthorizedRedirect &&
      authMode !== 'public'
    ) {
      handleUnauthorizedSession(resolvedReason);
    }
    throw new SiskaApiClientError({
      status: response.status,
      code: errBody.code ?? 'INTERNAL_ERROR',
      message:
        errBody.message ??
        'Permintaan belum dapat diproses saat ini. Silakan coba kembali.',
      requestId: errBody.requestId ?? requestIdHeader,
      fields: errBody.fields ?? null,
      retryAfterSeconds: Number.isFinite(retryAfterSeconds)
        ? retryAfterSeconds
        : null,
      reason: resolvedReason,
      sessionStatus: sessionStatusHeader,
    });
  }

  if (
    typeof window !== 'undefined' &&
    options.countsAsUserActivity !== false &&
    !options.background &&
    authMode !== 'public'
  ) {
    window.dispatchEvent(new Event('siska:activity-extended'));
  }

  return jsonPayload as TResponse;
}

// ── 0. Server Session & SSO Client Auth API (/api/v1/auth/*) ────────────────

export async function fetchAuthSession(options?: {
  silent?: boolean;
  signal?: AbortSignal;
}): Promise<SessionInfoResponse> {
  return apiRequest<SessionInfoResponse>('/auth/session', {
    method: 'GET',
    authMode: 'public',
    countsAsUserActivity: false,
    suppressUnauthorizedRedirect: true,
    searchParams: options?.silent ? { silent: '1' } : undefined,
    signal: options?.signal,
  });
}

export async function createLocalAuthSession(): Promise<SessionInfoResponse> {
  return apiRequest<SessionInfoResponse>('/auth/local/session', {
    method: 'POST',
    authMode: 'bearer',
    countsAsUserActivity: false,
    suppressUnauthorizedRedirect: true,
  });
}

export async function logoutLocalSession(): Promise<{ loggedOut: boolean }> {
  return apiRequest<{ loggedOut: boolean }>('/auth/local/logout', {
    method: 'POST',
    authMode: 'cookie',
    countsAsUserActivity: false,
    suppressUnauthorizedRedirect: true,
  });
}

export async function requestFirebaseBridgeToken(): Promise<{
  customToken: string;
  uid: string;
  role: UserRole;
  authSource: AuthSource;
  expiresAt: string;
}> {
  return apiRequest('/auth/firebase-bridge', {
    method: 'POST',
    authMode: 'cookie',
    countsAsUserActivity: false,
  });
}

export async function reportMeaningfulActivity(): Promise<SessionActivityResponse> {
  return apiRequest<SessionActivityResponse>('/auth/activity', {
    method: 'POST',
    authMode: 'cookie',
    body: {},
    countsAsUserActivity: true,
  });
}

// ── 1. Profile API (/api/v1/profile) ───────────────────────────────────────

export async function fetchMyProfile(): Promise<SerializedUserProfile> {
  return apiRequest<SerializedUserProfile>('/profile', { method: 'GET' });
}

export async function updateMyProfileName(
  displayName: string,
): Promise<SerializedUserProfile> {
  return apiRequest<SerializedUserProfile>('/profile', {
    method: 'PATCH',
    body: { displayName },
  });
}

export async function updateMyProfileWithAvatar(params: {
  displayName: string;
  avatarFile?: File | null;
}): Promise<SerializedUserProfile> {
  if (!params.avatarFile) {
    return updateMyProfileName(params.displayName);
  }
  const formData = new FormData();
  formData.append('displayName', params.displayName);
  formData.append('avatar', params.avatarFile);
  return apiRequest<SerializedUserProfile>('/profile', {
    method: 'PATCH',
    formData,
  });
}

/**
 * Inisialisasi satu kali profil `reporter` pada saat registrasi akun baru,
 * diikuti penyegaran ID token agar Custom Claim `{ role: 'reporter' }` langsung aktif.
 */
export async function provisionInitialReporterProfile(
  displayName: string,
): Promise<SerializedUserProfile> {
  const profile = await apiRequest<SerializedUserProfile>('/profile', {
    method: 'POST',
    authMode: 'bearer',
    body: { displayName },
  });
  await auth?.currentUser?.getIdToken(true).catch(() => undefined);
  return profile;
}

export async function saveMyChatAlias(
  chatAlias: string,
): Promise<SerializedUserProfile> {
  return apiRequest<SerializedUserProfile>('/profile/alias', {
    method: 'PATCH',
    body: { action: 'set', chatAlias },
  });
}

export async function skipChatAliasOnboarding(): Promise<SerializedUserProfile> {
  return apiRequest<SerializedUserProfile>('/profile/alias', {
    method: 'PATCH',
    body: { action: 'skip' },
  });
}

// ── 2. Reports API (/api/v1/reports) ───────────────────────────────────────

export async function fetchReportsPage(params?: {
  cursor?: string | null;
  limit?: number;
  status?: ReportStatus | null;
}): Promise<PaginatedReportsResult> {
  return apiRequest<PaginatedReportsResult>('/reports', {
    method: 'GET',
    searchParams: {
      cursor: params?.cursor ?? undefined,
      limit: params?.limit ?? undefined,
      status: params?.status ?? undefined,
    },
  });
}

export async function fetchReportsSummary(): Promise<ReportsSummaryResult> {
  return apiRequest<ReportsSummaryResult>('/reports/summary', {
    method: 'GET',
  });
}

export async function fetchReportDetail(
  reportId: string,
): Promise<SerializedReportDetail> {
  return apiRequest<SerializedReportDetail>(
    `/reports/${encodeURIComponent(reportId)}`,
    { method: 'GET' },
  );
}

export async function submitNewReport(payload: {
  category: string;
  incidentAt?: string | null;
  location?: string | null;
  description: string;
}): Promise<SerializedReport> {
  return apiRequest<SerializedReport>('/reports', {
    method: 'POST',
    body: {
      category: payload.category,
      incidentAt: payload.incidentAt ?? null,
      location: payload.location ?? null,
      description: payload.description,
    },
  });
}

export async function transitionReportStatusByAdmin(
  reportId: string,
  payload: { status: ReportStatus; note?: string | null },
): Promise<SerializedReport> {
  return apiRequest<SerializedReport>(
    `/reports/${encodeURIComponent(reportId)}`,
    {
      method: 'PATCH',
      body: {
        status: payload.status,
        ...(payload.note !== undefined ? { note: payload.note } : {}),
      },
    },
  );
}

// ── 3. Evidence API (/api/v1/reports/{id}/evidence) ────────────────────────

export async function uploadEvidenceMultipart(
  reportId: string,
  file: File,
): Promise<CreateEvidenceResult> {
  const formData = new FormData();
  formData.append('file', file);
  return apiRequest<CreateEvidenceResult>(
    `/reports/${encodeURIComponent(reportId)}/evidence`,
    {
      method: 'POST',
      formData,
    },
  );
}

export async function initiateEvidenceUpload(
  reportId: string,
  meta: {
    fileName: string;
    contentType: EvidenceContentType;
    sizeBytes: number;
    sha256?: string;
  },
): Promise<CreateEvidenceResult> {
  return apiRequest<CreateEvidenceResult>(
    `/reports/${encodeURIComponent(reportId)}/evidence`,
    {
      method: 'POST',
      body: meta,
    },
  );
}

export async function finalizeEvidenceUpload(
  reportId: string,
  meta: {
    evidenceId: string;
    fileName: string;
    contentType: EvidenceContentType;
    sizeBytes: number;
    sha256?: string;
  },
): Promise<CreateEvidenceResult> {
  return apiRequest<CreateEvidenceResult>(
    `/reports/${encodeURIComponent(reportId)}/evidence`,
    {
      method: 'POST',
      body: meta,
    },
  );
}

export async function fetchEvidenceSignedDownloadUrl(
  reportId: string,
  evidenceId: string,
): Promise<SignedDownloadUrlResult> {
  return apiRequest<SignedDownloadUrlResult>(
    `/reports/${encodeURIComponent(reportId)}/evidence/${encodeURIComponent(evidenceId)}/download`,
    { method: 'GET' },
  );
}

// ── 4. Conversations & Messages API (/api/v1/conversations) ────────────────

export async function fetchConversations(options?: {
  background?: boolean;
}): Promise<PaginatedConversationsResult> {
  return apiRequest<PaginatedConversationsResult>('/conversations', {
    method: 'GET',
    background: options?.background,
  });
}

export async function openConversation(
  reportId?: string | null,
): Promise<SerializedConversation> {
  return apiRequest<SerializedConversation>('/conversations', {
    method: 'POST',
    body: reportId ? { reportId } : {},
  });
}

export async function updateConversationStatusByAdmin(
  conversationId: string,
  patch: { assignedAdminId?: string | null; status?: ConversationStatus },
): Promise<SerializedConversation> {
  return apiRequest<SerializedConversation>(
    `/conversations/${encodeURIComponent(conversationId)}`,
    {
      method: 'PATCH',
      body: patch,
    },
  );
}

export async function deleteConversationByAdmin(
  conversationId: string,
): Promise<{ deleted: boolean; id: string }> {
  return apiRequest<{ deleted: boolean; id: string }>(
    `/conversations/${encodeURIComponent(conversationId)}`,
    {
      method: 'DELETE',
    },
  );
}

export async function markConversationAsRead(
  conversationId: string,
  options?: { background?: boolean },
): Promise<{ conversationId: string; readAt: string; previousReadAt: string | null }> {
  const result = await apiRequest<{ conversationId: string; readAt: string; previousReadAt: string | null }>(
    `/conversations/${encodeURIComponent(conversationId)}/read`,
    { method: 'POST', background: options?.background },
  );
  emitNotificationsChanged();
  return result;
}

export async function fetchConversationMessages(
  conversationId: string,
  params?: { cursor?: string | null; limit?: number; background?: boolean },
): Promise<PaginatedMessagesResult> {
  return apiRequest<PaginatedMessagesResult>(
    `/conversations/${encodeURIComponent(conversationId)}/messages`,
    {
      method: 'GET',
      background: params?.background,
      searchParams: {
        cursor: params?.cursor ?? undefined,
        limit: params?.limit ?? undefined,
      },
    },
  );
}

export async function postConversationMessage(
  conversationId: string,
  body: string,
  attachmentFile?: File | null,
): Promise<SerializedMessage> {
  if (attachmentFile) {
    const formData = new FormData();
    formData.append('body', body);
    formData.append('file', attachmentFile);
    return apiRequest<SerializedMessage>(
      `/conversations/${encodeURIComponent(conversationId)}/messages`,
      {
        method: 'POST',
        formData,
      },
    );
  }
  return apiRequest<SerializedMessage>(
    `/conversations/${encodeURIComponent(conversationId)}/messages`,
    {
      method: 'POST',
      body: { body },
    },
  );
}

export async function fetchMessageAttachmentSignedUrl(
  conversationId: string,
  messageId: string,
): Promise<SignedDownloadUrlResult> {
  return apiRequest<SignedDownloadUrlResult>(
    `/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/attachment`,
    { method: 'GET' },
  );
}

// ── 5. SISKA AI Chat API (/api/v1/ai/chat) ─────────────────────────────────

export async function askSiskaAiQuestion(
  message: string,
  conversationId?: string,
  signal?: AbortSignal,
): Promise<AiChatResponse> {
  return apiRequest<AiChatResponse>('/ai/chat', {
    method: 'POST',
    body: {
      message,
      ...(conversationId ? { conversationId } : {}),
    },
    signal,
  });
}

// ── 6. Admin Knowledge Base & Audit API (/api/v1/admin/*) ──────────────────

export async function fetchAiRagDocumentsByAdmin(): Promise<
  PaginatedResponse<SerializedAiRagDocument>
> {
  return apiRequest<PaginatedResponse<SerializedAiRagDocument>>(
    '/admin/ai-documents',
    { method: 'GET' },
  );
}

export async function addAiRagDocumentByAdmin(input: {
  file: string;
  cite: string;
  content: string;
}): Promise<SerializedAiRagDocument> {
  return apiRequest<SerializedAiRagDocument>('/admin/ai-documents', {
    method: 'POST',
    body: input,
  });
}

export async function uploadAiRagPdfByAdmin(
  file: File,
  title?: string,
): Promise<SerializedAiRagDocument> {
  const formData = new FormData();
  formData.append('file', file);
  if (title) formData.append('title', title);
  return apiRequest<SerializedAiRagDocument>('/admin/ai-documents', {
    method: 'POST',
    formData,
  });
}

export async function deleteAiRagDocumentByAdmin(file: string): Promise<void> {
  return apiRequest<void>('/admin/ai-documents', {
    method: 'DELETE',
    body: { file },
  });
}

export async function resetAiRagDocumentsByAdmin(): Promise<{
  restoredBaseDocs: number;
  removedAddedDocs: number;
}> {
  return apiRequest<{ restoredBaseDocs: number; removedAddedDocs: number }>(
    '/admin/ai-documents',
    { method: 'DELETE', body: { reset: true } },
  );
}

export async function fetchKnowledgeDocumentsByAdmin(): Promise<PaginatedKnowledgeDocumentsResult> {
  return apiRequest<PaginatedKnowledgeDocumentsResult>(
    '/admin/knowledge-documents',
    { method: 'GET' },
  );
}

export async function uploadKnowledgePdfByAdmin(
  file: File,
  title?: string,
): Promise<SerializedKnowledgeDocument> {
  const formData = new FormData();
  formData.append('file', file);
  if (title && title.trim().length > 0) {
    formData.append('title', title.trim());
  }
  return apiRequest<SerializedKnowledgeDocument>(
    '/admin/knowledge-documents',
    {
      method: 'POST',
      formData,
    },
  );
}

export async function deleteKnowledgeDocumentByAdmin(
  documentId: string,
): Promise<void> {
  return apiRequest<void>(
    `/admin/knowledge-documents/${encodeURIComponent(documentId)}`,
    { method: 'DELETE' },
  );
}

export async function triggerKnowledgeReindexByAdmin(): Promise<KnowledgeReindexResult> {
  return apiRequest<KnowledgeReindexResult>('/admin/knowledge-documents/reindex', {
    method: 'POST',
  });
}

export async function fetchAuditEventsByAdmin(params?: {
  cursor?: string | null;
  limit?: number;
}): Promise<PaginatedAuditEventsResult> {
  return apiRequest<PaginatedAuditEventsResult>('/admin/audit-events', {
    method: 'GET',
    searchParams: {
      cursor: params?.cursor ?? undefined,
      limit: params?.limit ?? undefined,
    },
  });
}

// ── 7. Readiness & Health Check (/api/v1/health) ───────────────────────────

export interface BackendHealthStatus {
  status: 'ok';
  service: string;
  apiVersion: string;
  aiEngineMode: 'remote_ai_service_rag' | 'local_firestore_rag';
  timestamp: string;
}

export async function fetchBackendHealth(): Promise<BackendHealthStatus> {
  const url =
    typeof window !== 'undefined'
      ? new URL(withBasePath('/api/v1/health'), window.location.origin).toString()
      : new URL(withBasePath('/api/v1/health'), 'http://localhost:3000').toString();
  const response = await fetch(url, { method: 'GET', cache: 'no-store' });
  const json = (await response.json()) as BackendHealthStatus;
  return json;
}

// ── 8. Public Education Materials & Admin Content Management ───────────────

export async function fetchEducationList(params?: {
  category?: 'all' | 'guide' | 'general';
  tag?: string;
  search?: string;
  cursor?: string;
  limit?: number;
}): Promise<PaginatedEducationResult> {
  const q = new URLSearchParams();
  if (params?.category) q.set('category', params.category);
  if (params?.tag) q.set('tag', params.tag);
  if (params?.search) q.set('search', params.search);
  if (params?.cursor) q.set('cursor', params.cursor);
  if (params?.limit) q.set('limit', String(params.limit));

  const qs = q.toString();
  return apiRequest<PaginatedEducationResult>(
    `/api/v1/education${qs ? `?${qs}` : ''}`,
    {
      method: 'GET',
      authMode: 'public',
      countsAsUserActivity: false,
    },
  );
}

export async function fetchEducationDetail(
  idOrSlug: string,
): Promise<SerializedEducationItem> {
  return apiRequest<SerializedEducationItem>(
    `/api/v1/education/${encodeURIComponent(idOrSlug)}`,
    {
      method: 'GET',
      authMode: 'public',
      countsAsUserActivity: false,
    },
  );
}

export async function createEducationByAdmin(input: {
  title: string;
  slug?: string | null;
  tag: string;
  category: 'general' | 'guide';
  icon: 'heart' | 'alert' | 'users' | 'shield';
  excerpt: string;
  content: string;
  readingTimeMinutes?: number;
  isPublished?: boolean;
  sortOrder?: number;
}): Promise<SerializedEducationItem> {
  return apiRequest<SerializedEducationItem>('/api/v1/admin/education', {
    method: 'POST',
    body: input,
  });
}

export async function updateEducationByAdmin(
  id: string,
  input: {
    title?: string;
    slug?: string | null;
    tag?: string;
    category?: 'general' | 'guide';
    icon?: 'heart' | 'alert' | 'users' | 'shield';
    excerpt?: string;
    content?: string;
    readingTimeMinutes?: number;
    isPublished?: boolean;
    sortOrder?: number;
  },
): Promise<SerializedEducationItem> {
  return apiRequest<SerializedEducationItem>(
    `/api/v1/admin/education/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: input,
    },
  );
}

export async function deleteEducationByAdmin(
  id: string,
): Promise<{ id: string; deleted: boolean }> {
  return apiRequest<{ id: string; deleted: boolean }>(
    `/api/v1/admin/education/${encodeURIComponent(id)}`,
    {
      method: 'DELETE',
    },
  );
}

// ── 9. In-App Notifications & Admin Broadcast ──────────────────────────────

export async function fetchNotifications(params?: {
  unreadOnly?: boolean;
  cursor?: string;
  limit?: number;
  background?: boolean;
}): Promise<PaginatedNotificationsResult> {
  const q = new URLSearchParams();
  if (params?.unreadOnly) q.set('unreadOnly', 'true');
  if (params?.cursor) q.set('cursor', params.cursor);
  if (params?.limit) q.set('limit', String(params.limit));

  const qs = q.toString();
  return apiRequest<PaginatedNotificationsResult>(
    `/api/v1/notifications${qs ? `?${qs}` : ''}`,
    {
      method: 'GET',
      background: params?.background,
    },
  );
}

export async function fetchUnreadNotificationCount(): Promise<UnreadNotificationCountResult> {
  return apiRequest<UnreadNotificationCountResult>(
    '/api/v1/notifications/unread-count',
    {
      method: 'GET',
      countsAsUserActivity: false,
    },
  );
}

export async function markNotificationAsRead(
  id: string,
): Promise<SerializedNotificationItem> {
  const result = await apiRequest<SerializedNotificationItem>(
    `/api/v1/notifications/${encodeURIComponent(id)}/read`,
    {
      method: 'PATCH',
    },
  );
  emitNotificationsChanged();
  return result;
}

export async function markAllNotificationsAsRead(): Promise<{
  markedCount: number;
}> {
  const result = await apiRequest<{ markedCount: number }>('/api/v1/notifications/read-all', {
    method: 'PATCH',
  });
  emitNotificationsChanged();
  return result;
}

/**
 * Tandai notifikasi sebuah target (laporan/edukasi) sebagai dibaca ketika pengguna
 * benar-benar membukanya. Gagal secara senyap: badge hanya penanda, bukan fungsi inti.
 */
export async function markNotificationsReadByTarget(
  targetType: 'report' | 'education',
  targetId: string,
): Promise<{ markedCount: number }> {
  const result = await apiRequest<{ markedCount: number }>(
    '/api/v1/notifications/read-by-target',
    { method: 'PATCH', body: { targetType, targetId } },
  );
  if (result.markedCount > 0) emitNotificationsChanged();
  return result;
}

export async function broadcastNotificationByAdmin(input: {
  title: string;
  body: string;
  targetType?: 'report' | 'conversation' | 'education' | 'none';
  targetId?: string | null;
  targetRole?: 'reporter' | 'all';
}): Promise<BroadcastNotificationResult> {
  return apiRequest<BroadcastNotificationResult>(
    '/api/v1/admin/notifications/broadcast',
    {
      method: 'POST',
      body: input,
    },
  );
}

/**
 * Objek SDK terstruktur (`siskaApi`) untuk memudahkan eksplorasi endpoint
 * melalui autocomplete oleh Tim Frontend dan Tim AI.
 */
export const siskaApi = {
  auth: {
    getSession: fetchAuthSession,
    createLocalSession: createLocalAuthSession,
    logoutLocal: logoutLocalSession,
    requestFirebaseBridge: requestFirebaseBridgeToken,
    reportActivity: reportMeaningfulActivity,
  },
  health: {
    check: fetchBackendHealth,
  },
  profile: {
    get: fetchMyProfile,
    updateName: updateMyProfileName,
    updateWithAvatar: updateMyProfileWithAvatar,
    provisionReporter: provisionInitialReporterProfile,
    saveChatAlias: saveMyChatAlias,
    skipChatAliasOnboarding,
  },
  reports: {
    list: fetchReportsPage,
    summary: fetchReportsSummary,
    detail: fetchReportDetail,
    create: submitNewReport,
    updateStatus: transitionReportStatusByAdmin,
  },
  evidence: {
    uploadMultipart: uploadEvidenceMultipart,
    initiateJsonUpload: initiateEvidenceUpload,
    finalizeJsonUpload: finalizeEvidenceUpload,
    getSignedDownloadUrl: fetchEvidenceSignedDownloadUrl,
  },
  conversations: {
    list: fetchConversations,
    open: openConversation,
    updateByAdmin: updateConversationStatusByAdmin,
    listMessages: fetchConversationMessages,
    sendMessage: postConversationMessage,
    getAttachmentSignedUrl: fetchMessageAttachmentSignedUrl,
  },
  education: {
    list: fetchEducationList,
    detail: fetchEducationDetail,
    create: createEducationByAdmin,
    update: updateEducationByAdmin,
    delete: deleteEducationByAdmin,
  },
  notifications: {
    list: fetchNotifications,
    unreadCount: fetchUnreadNotificationCount,
    markRead: markNotificationAsRead,
    markAllRead: markAllNotificationsAsRead,
    markReadByTarget: markNotificationsReadByTarget,
    broadcast: broadcastNotificationByAdmin,
  },
  ai: {
    ask: askSiskaAiQuestion,
  },
  admin: {
    listAiRagDocuments: fetchAiRagDocumentsByAdmin,
    addAiRagDocument: addAiRagDocumentByAdmin,
    uploadAiRagPdf: uploadAiRagPdfByAdmin,
    deleteAiRagDocument: deleteAiRagDocumentByAdmin,
    listKnowledgeDocuments: fetchKnowledgeDocumentsByAdmin,
    uploadKnowledgePdf: uploadKnowledgePdfByAdmin,
    deleteKnowledgeDocument: deleteKnowledgeDocumentByAdmin,
    reindexKnowledgeBase: triggerKnowledgeReindexByAdmin,
    listAuditEvents: fetchAuditEventsByAdmin,
  },
} as const;
