import { withAuthenticatedRoute } from '@/server/authz/route-handler';
import { ApiError, jsonSuccess } from '@/server/errors/api-error';
import { listSsoReconciliations } from '@/server/services/sso-identity.service';
import { validatePaginationParams } from '@/server/validators/common';
import {
  SSO_RECONCILIATION_STATUSES,
  type SsoReconciliationStatus,
} from '@/types/domain';

// GET /api/v1/admin/sso/reconciliation
export const GET = withAuthenticatedRoute(
  async ({ request, requestId, caller }) => {
    const { searchParams } = new URL(request.url);
    const pagination = validatePaginationParams(searchParams, 20, 50);

    const rawStatus = searchParams.get('status')?.trim();
    let status: SsoReconciliationStatus | 'all' = 'pending';
    if (rawStatus) {
      if (
        rawStatus !== 'all' &&
        !(SSO_RECONCILIATION_STATUSES as readonly string[]).includes(rawStatus)
      ) {
        const msg = "Parameter 'status' rekonsiliasi tidak valid.";
        throw ApiError.validation(msg, { status: msg });
      }
      status = rawStatus as SsoReconciliationStatus | 'all';
    }

    const result = await listSsoReconciliations(caller, {
      ...pagination,
      status,
    });
    return jsonSuccess(result, requestId, 200);
  },
  { adminOnly: true, sensitiveOperation: true },
);
