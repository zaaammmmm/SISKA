// Ekspor Modul Otorisasi

export {
  type AuthenticatedCaller,
  verifyBearerToken,
  verifyRequestAuth,
  tryVerifyBearerToken,
} from '@/server/authz/verify-token';

export {
  requireAuthorizedUser,
  requireAdmin,
  requireRole,
  resolveConversationReporterId,
  resolveConversationAdminId,
  assertCanReadReport,
  assertCanUploadEvidence,
  assertCanDownloadEvidence,
  assertCanAccessConversation,
} from '@/server/authz/permissions';

export {
  type RouteContext,
  type AuthenticatedRouteContext,
  type RawAuthRouteContext,
  type RouteAuthOptions,
  withAuthenticatedRoute,
  withVerifiedTokenRoute,
} from '@/server/authz/route-handler';
