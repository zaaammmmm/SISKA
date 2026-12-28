import { withAuthenticatedRoute } from '@/server/authz/route-handler';
import { jsonSuccess } from '@/server/errors/api-error';
import {
  RATE_LIMIT_POLICIES,
  enforceRateLimit,
} from '@/server/rate-limit/limiter';
import {
  linkSsoReconciliationAccount,
  validateLinkSsoReconciliationInput,
} from '@/server/services/sso-identity.service';
import { parseJsonObject, validateResourceId } from '@/server/validators/common';

interface ReconciliationLinkParams {
  id: string;
}

// POST /api/v1/admin/sso/reconciliation/[id]/link
export const POST = withAuthenticatedRoute<ReconciliationLinkParams>(
  async ({ request, requestId, caller, params }) => {
    await enforceRateLimit(caller.uid, RATE_LIMIT_POLICIES.ADMIN_MUTATION);
    const reconciliationId = validateResourceId(params.id, 'reconciliationId');
    const rawBody = await parseJsonObject(request);
    const input = validateLinkSsoReconciliationInput(rawBody);
    const updated = await linkSsoReconciliationAccount(
      caller,
      reconciliationId,
      input,
      requestId,
    );
    return jsonSuccess(updated, requestId, 200);
  },
  { adminOnly: true, sensitiveOperation: true },
);
