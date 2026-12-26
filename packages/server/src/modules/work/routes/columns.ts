/**
 * Deleting a column in one request, and taking that back.
 *
 * A route, because it takes two areas to do it: which cards are in it is this
 * module's, and what a rule says about a column is `automation`'s, which leans
 * on this module and may not be leant on back.
 */
import { all, get, type Row } from '../../../kernel/platform/db/index.ts';
import { forbidden, notFound, readJson, type Ctx, type Router } from '../../../kernel/platform/http.ts';
import { requireAuth, requireWorkspace } from '../../../kernel/identity/auth.ts';
import { serverClock } from '../../../kernel/write-path/bootstrap.ts';
import { canSeeProject, writeEntity } from '../../../kernel/write-path/repo.ts';
import { repoint } from '../../automation/repoint.ts';
import { removeColumn, undoRemoval, type ColumnRefs } from '../columns.ts';

const refsIn = (workspaceId: string, userId: string): ColumnRefs => ({
  repoint: (from, to, only) => repoint(workspaceId, userId, 'state', { from, to, only }),
  running: () => all<Row>(
    `SELECT id FROM automations WHERE workspace_id = ? AND enabled = 1 AND deleted_at IS NULL`, workspaceId,
  ).map((row) => String(row.id)),
  resume: (ids) => {
    for (const id of ids) {
      if (!get(`SELECT 1 FROM automations WHERE id = ? AND deleted_at IS NULL AND enabled = 0 AND paused_reason LIKE 'gone:state:%'`, id)) continue;
      writeEntity('automation', id, { enabled: 1, paused_reason: null }, {
        workspaceId, actorId: userId, hlc: serverClock.now(), system: true,
      });
    }
  },
});

/** The column, for somebody who may change the project it is in. One that is deleted as well, for the way back. */
function columnFor(ctx: Ctx): { state: Row; userId: string } {
  const auth = requireAuth(ctx);
  const state = get<Row>(`SELECT * FROM states WHERE id = ?`, ctx.params.id);
  if (!state || !canSeeProject(auth.userId, String(state.project_id))) throw notFound('There is no such column');
  requireWorkspace(ctx, String(state.workspace_id), 'member');
  if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
  return { state, userId: auth.userId };
}

export function registerColumnRoutes(router: Router): void {
  /**
   * Delete a column: its tasks go to `tasks_to`, the rules, buttons and views
   * that name it use `rules_to` from then on, and without that the rules are
   * switched off. All of it or nothing, and no rule, message or outgoing call
   * for the tasks. `left` names the rules that are somebody else's to change.
   */
  router.post('/api/states/:id/remove', async (ctx: Ctx) => {
    const { state, userId } = columnFor(ctx);
    if (state.deleted_at) throw notFound('That column is gone already');
    const body = await readJson<{ tasks_to?: string | null; rules_to?: string | null }>(ctx);
    return removeColumn(state, userId, {
      to: body.tasks_to ? String(body.tasks_to) : null, rulesTo: body.rules_to ? String(body.rules_to) : null,
    }, refsIn(String(state.workspace_id), userId));
  });

  /** Take it back within a day: the column, the tasks still where it put them, and the rules. */
  router.post('/api/states/:id/remove/:removal/undo', (ctx: Ctx) => {
    const { state, userId } = columnFor(ctx);
    return undoRemoval(state, userId, ctx.params.removal, refsIn(String(state.workspace_id), userId));
  });
}
