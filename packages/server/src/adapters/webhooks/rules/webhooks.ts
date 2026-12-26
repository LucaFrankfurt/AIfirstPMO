/** A hook sends workspace events to an address somebody typed, so it is an administrator's to set up — and to read. */

import { badRequest, forbidden } from '../../../kernel/platform/http.ts';
import { isShortened } from '../../../kernel/write-path/addresses.ts';
import { isWorkspaceAdmin, type EntityRule } from '../../../kernel/write-path/repo.ts';
import { keepKeyAtHome } from '../key.ts';
import { resendHooks } from '../resend.ts';

const runsWorkspace = (role: unknown): boolean => role === 'owner' || role === 'admin';

export const webhookRules = {
  entities: ['webhook', 'member'],

  guards(entity, id, values, existing, opts) {
    if (entity !== 'webhook') return;
    if (!isWorkspaceAdmin(String(existing?.workspace_id ?? opts.workspaceId), opts.actorId)) {
      throw forbidden('Webhooks are set up by an administrator of the workspace');
    }
    // What everybody else is shown in place of the address. A device whose
    // owner was made an admin a moment ago may still hold it.
    if (values.url !== undefined && isShortened(values.url)) {
      throw badRequest('That is the shortened address — paste the whole one');
    }
  },

  /**
   * Somebody became an admin, or stopped being one: what they are sent of an
   * address changed, and the hook did not. A pull carries rows whose `seq` has
   * moved, so without this a new admin edits a form holding a shortened
   * address, and a former one keeps the whole of it.
   *
   * The role alone, whether or not the membership is alive: somebody taken out
   * as an admin and let back in as a member still has the device they had.
   */
  effects(entity, row, before) {
    if (entity === 'webhook' && before) keepKeyAtHome(row, before);
    if (entity !== 'member' || !before || runsWorkspace(before.role) === runsWorkspace(row.role)) return;
    resendHooks(String(row.workspace_id));
  },
} satisfies EntityRule;
