/**
 * Labels of the same name, made one.
 *
 * A route, because it takes two areas to do it: which labels there are and
 * who wears them is this module's, and what a rule says about one is
 * `automation`'s, which leans on this module and may not be leant on back.
 */
import { readJson, badRequest, forbidden, type Ctx, type Router } from '../../../kernel/platform/http.ts';
import { hasRole, requireAuth, requireWorkspace } from '../../../kernel/identity/auth.ts';
import { namesRef, putRefsBack, replaceRefs } from '../../automation/save.ts';
import { labelGroups, lastMerge, mergeLabels, undoMerge, type LabelRefs } from '../labels.ts';

const refsIn = (workspaceId: string): LabelRefs => ({
  // The one label says what the ten said, so whoever let a rule in still does.
  replace: (to, opts) => replaceRefs(workspaceId, (kind, id) => (kind === 'label' ? to(id) : id), opts, { same: true }),
  putBack: (changes, label, own, opts) => {
    putRefsBack(workspaceId, changes, (row) => (kind, id) => (
      kind === 'label' && id === label ? own((row.project_id as string | null) ?? null) : id
    ), opts);
  },
  names: (label) => namesRef(workspaceId, 'label', label),
});

function writer(ctx: Ctx): string {
  const auth = requireAuth(ctx);
  if (!hasRole(requireWorkspace(ctx, ctx.params.ws, 'member'), 'member')) throw forbidden('Labels are for members of the workspace');
  if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
  return auth.userId;
}

const strings = (value: unknown): string[] | undefined => {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) throw badRequest('`names` and `ids` are lists of text');
  return value as string[];
};

export function registerLabelRoutes(router: Router): void {
  /**
   * Which labels share a name, or — with `dry_run: false` — one label for the
   * whole workspace instead of them. `names` or `ids` say which.
   *
   * Looking is the default, as with an import: a call that forgot to say so
   * should not have rewritten every task in the workspace.
   */
  router.post('/api/workspaces/:ws/labels/merge', async (ctx: Ctx) => {
    const userId = writer(ctx);
    const body = await readJson<{ names?: unknown; ids?: unknown; dry_run?: boolean }>(ctx);
    const { ws } = ctx.params;
    if (body.dry_run !== false) return { groups: labelGroups(ws, userId), last: lastMerge(ws, userId) };
    return mergeLabels(ws, userId, { names: strings(body.names), ids: strings(body.ids) }, refsIn(ws));
  });

  /** Take a merge back, for a month and by whoever made it or an administrator. */
  router.post('/api/workspaces/:ws/labels/merge/:id/undo', (ctx: Ctx) => {
    const userId = writer(ctx);
    return undoMerge(ctx.params.ws, userId, ctx.params.id, refsIn(ctx.params.ws));
  });
}
