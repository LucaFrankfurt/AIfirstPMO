/**
 * Fewer rules, and rules that go on working.
 *
 * Two doors beside the ones in `rules.ts`: ten rules that say the same become
 * one, and the rules that name a column, a label or a template that is about
 * to be deleted are pointed at another.
 */
import type { RefKind } from '@kolibri/shared';
import { forbidden, readJson, type Ctx, type Router } from '../../../kernel/platform/http.ts';
import { hasRole, requireAuth, requireWorkspace, throughDoor, type Auth } from '../../../kernel/identity/auth.ts';
import { isWorkspaceAdmin, serialize } from '../../../kernel/write-path/repo.ts';
import { repoint } from '../repoint.ts';
import { replaceSame, sameRules, undoSame } from '../same.ts';

function writer(ctx: Ctx): Auth {
  const auth = requireAuth(ctx);
  if (!hasRole(requireWorkspace(ctx, ctx.params.ws, 'member'), 'member')) throw forbidden('Rules are for members of the workspace');
  if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
  return auth;
}

function admin(ctx: Ctx): Auth {
  const auth = writer(ctx);
  if (!isWorkspaceAdmin(ctx.params.ws, auth.userId)) throw forbidden('Only an administrator can replace rules of several projects');
  return auth;
}

const ids = (value: unknown): string[] => (Array.isArray(value) ? value.map(String).slice(0, 500) : []);

export function registerRuleTidyRoutes(router: Router): void {
  /** Rules several projects have word for word, each group with the one rule that would replace it. */
  router.get('/api/workspaces/:ws/rules/same', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    requireWorkspace(ctx, ctx.params.ws, 'member');
    return isWorkspaceAdmin(ctx.params.ws, auth.userId) ? sameRules(ctx.params.ws, auth.userId) : [];
  });

  /** Replace one such group. `rules` are the ones the preview named; refused when they no longer say the same. */
  router.post('/api/workspaces/:ws/rules/same', async (ctx: Ctx) => {
    const auth = admin(ctx);
    const body = await readJson<{ rules?: unknown }>(ctx);
    const { rule, replaced, templates } = throughDoor(auth, () => replaceSame(ctx.params.ws, auth.userId, ids(body.rules)));
    return { rule: serialize('automation', rule), replaced, templates };
  });

  /** The old ones back and the new one gone. `off` names the projects whose rule came back switched off, because something it needs has gone. */
  router.post('/api/workspaces/:ws/rules/same/undo', async (ctx: Ctx) => {
    const auth = admin(ctx);
    const body = await readJson<{ rule?: string; replaced?: unknown }>(ctx);
    return throughDoor(auth, () => undoSame(ctx.params.ws, auth.userId, String(body.rule ?? ''), ids(body.replaced)));
  });

  /**
   * Point the rules, buttons and views that name one column, label or
   * template at another. Asked by the dialog that is about to delete the first.
   *
   * Only the ones the person asking may change themselves; `left` names the
   * others. A rule for the whole workspace that finds the column by its name
   * in other projects is not about this one and is not touched.
   *
   * `back` names the ones that `from` and `to` the other way round would put
   * back exactly; `only` keeps that second call to them.
   */
  router.post('/api/workspaces/:ws/rules/replace', async (ctx: Ctx) => {
    const auth = writer(ctx);
    const body = await readJson<{ kind?: string; from?: string; to?: string; only?: unknown }>(ctx);
    return throughDoor(auth, () => repoint(ctx.params.ws, auth.userId, body.kind as RefKind, { from: body.from, to: body.to, only: body.only === undefined ? null : ids(body.only) }));
  });
}
