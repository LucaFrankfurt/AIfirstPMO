/**
 * The dashboard a workspace gives everybody who has not arranged their own.
 *
 * Read by every member — it is what their dashboard shows until they choose —
 * and chosen by whoever runs the workspace, which is the rank that may decide
 * what a whole team sees first. A person's own arrangement is a `dashboard`
 * row and goes through the entity routes like any other; this is only the
 * default, which is a setting of the workspace rather than anybody's row.
 */
import { requireWorkspace, requireWrite } from '../auth.ts';
import { badRequest, readJson, type Router } from '../../platform/http.ts';
import { dashboardDefaultOf, setDashboardDefault } from '../dashboard.ts';

export function registerDashboardRoutes(router: Router): void {
  router.get('/api/workspaces/:id/dashboard-default', (ctx) => {
    requireWorkspace(ctx, ctx.params.id);
    return dashboardDefaultOf(ctx.params.id);
  });

  router.put('/api/workspaces/:id/dashboard-default', async (ctx) => {
    requireWrite(ctx);
    requireWorkspace(ctx, ctx.params.id, 'admin');
    const body = await readJson<{ tiles?: unknown; options?: unknown; decided_at?: unknown }>(ctx);
    if (body.tiles !== null && !Array.isArray(body.tiles)) {
      throw badRequest('tiles must be a list of tile ids, or null to give everybody the standard tiles again');
    }
    // `decided_at` is when a device decided it, which is later than now only
    // on a wrong clock; without one, the decision is this request.
    return setDashboardDefault(ctx.params.id, { tiles: body.tiles, options: body.options, at: body.decided_at, by: ctx.auth!.userId });
  });
}
