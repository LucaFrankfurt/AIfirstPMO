/**
 * The roadmap's one setting over HTTP: how long "available" lasts before a
 * product counts as done and leaves the roadmap (`roadmap-rule.ts`).
 *
 * Its own two endpoints rather than a field on `PATCH /api/workspaces/:id`,
 * which is the kernel's and knows nothing about rungs. Every member may read
 * the rule — the roadmap screen says what it is doing, so nobody wonders where
 * a product went — and only somebody who runs the workspace may change it.
 *
 * Changing it applies it at once, and says how many it took off: a rule that
 * waited for the next hourly sweep would leave whoever set it looking at an
 * unchanged screen and wondering whether it saved.
 *
 * And the view the roadmap opens on for everybody, which is the same kind of
 * thing — a setting of the workspace's roadmap that an admin chooses.
 */
import { requireWorkspace, requireWrite } from '../../../kernel/identity/auth.ts';
import { badRequest, readJson, type Router } from '../../../kernel/platform/http.ts';
import { defaultRoadmapViewOf, hideWhatIsDone, roadmapRuleOf, ruleDays, setDefaultRoadmapView, setRoadmapRule } from '../roadmap-rule.ts';

export function registerRoadmapRoutes(router: Router): void {
  router.get('/api/workspaces/:id/roadmap-rule', (ctx) => {
    requireWorkspace(ctx, ctx.params.id);
    return roadmapRuleOf(ctx.params.id);
  });

  router.patch('/api/workspaces/:id/roadmap-rule', async (ctx) => {
    const auth = requireWrite(ctx);
    requireWorkspace(ctx, ctx.params.id, 'admin');
    // `decided_at` is for a change made offline and sent later: when it was
    // decided, so a rule somebody set in the meantime is not overwritten by a
    // decision that only arrived after it. See `setRoadmapRule`.
    const body = await readJson<{ hide_available_after_days?: unknown; decided_at?: unknown }>(ctx);
    if (body.hide_available_after_days === undefined) throw badRequest('hide_available_after_days is required — a number of days, or null for never');
    const days = body.hide_available_after_days === null ? null : ruleDays(body.hide_available_after_days);
    if (body.hide_available_after_days !== null && days === null) {
      throw badRequest('hide_available_after_days must be a whole number of days from 1 to 3650, or null for never');
    }
    const rule = setRoadmapRule(ctx.params.id, {
      days,
      at: typeof body.decided_at === 'number' ? body.decided_at : undefined,
      by: auth.userId,
    });
    return { ...rule, hidden_now: days ? hideWhatIsDone(Date.now(), ctx.params.id) : 0 };
  });

  /*
   * The saved view everybody opens the roadmap on until they choose another.
   * Read by every member, chosen by whoever runs the workspace, and only ever a
   * view shared with the team — see `defaultRoadmapViewOf`.
   */
  router.get('/api/workspaces/:id/roadmap-default', (ctx) => {
    requireWorkspace(ctx, ctx.params.id);
    return { view_id: defaultRoadmapViewOf(ctx.params.id) };
  });

  router.put('/api/workspaces/:id/roadmap-default', async (ctx) => {
    requireWrite(ctx);
    requireWorkspace(ctx, ctx.params.id, 'admin');
    const body = await readJson<{ view_id?: unknown }>(ctx);
    if (body.view_id !== null && typeof body.view_id !== 'string') throw badRequest('view_id must be a saved view id, or null for none');
    return { view_id: setDefaultRoadmapView(ctx.params.id, body.view_id) };
  });
}
