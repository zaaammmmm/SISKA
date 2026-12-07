import { withAuthenticatedRoute } from '@/server/authz/route-handler';
import { jsonSuccess } from '@/server/errors/api-error';
import {
  RATE_LIMIT_POLICIES,
  enforceRateLimit,
} from '@/server/rate-limit/limiter';
import { updateMyChatAlias } from '@/server/services/profile.service';
import {
  parseJsonObject,
  validateUpdateProfileAliasInput,
} from '@/server/validators';

// PATCH /api/v1/profile/alias
export const PATCH = withAuthenticatedRoute(
  async ({ request, requestId, caller }) => {
    await enforceRateLimit(caller.uid, RATE_LIMIT_POLICIES.PROFILE_ALIAS);
    const rawBody = await parseJsonObject(request);
    const input = validateUpdateProfileAliasInput(rawBody);
    const updated = await updateMyChatAlias(caller, input, requestId);
    return jsonSuccess(updated, requestId, 200);
  },
  { roles: ['reporter', 'admin'], countsAsUserActivity: true },
);
