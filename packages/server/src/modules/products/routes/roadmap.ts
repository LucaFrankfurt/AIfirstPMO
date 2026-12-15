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
 */
import { requireWorkspace, requireWrite } from '../../../kernel/identity/auth.ts';
import { badRequest, readJson, type Router } from '../../../kernel/platform/http.ts';
import { hideWhatIsDone, roadmapRuleOf, ruleDays, setRoadmapRule } from '../roadmap-rule.ts';

export function registerRoadmapRoutes(router: Router): void {
  router.get('/api/workspaces/:id/roadmap-rule', (ctx) => {
    requireWorkspace(ctx, ctx.params.id);
    return roadmapRuleOf(ctx.params.id);
  });

  router.patch('/api/workspaces/:id/roadmap-rule', async (ctx) => {
    requireWrite(ctx);
    requireWorkspace(ctx, ctx.params.id, 'admin');
    const body = await readJson<{ hide_available_after_days?: unknown }>(ctx);
    if (body.hide_available_after_days === undefined) throw badRequest('hide_available_after_days is required — a number of days, or null for never');
    const days = body.hide_available_after_days === null ? null : ruleDays(body.hide_available_after_days);
    if (body.hide_available_after_days !== null && days === null) {
      throw badRequest('hide_available_after_days must be a whole number of days from 1 to 3650, or null for never');
    }
    const rule = setRoadmapRule(ctx.params.id, { hide_available_after_days: days });
    return { ...rule, hidden_now: days ? hideWhatIsDone(Date.now(), ctx.params.id) : 0 };
  });
}
