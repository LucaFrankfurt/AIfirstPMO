/**
 * Fewer rules, and rules that go on working.
 *
 * Two doors beside the ones in `rules.ts`: ten rules that say the same become
 * one, and the rules that name a column, a label or a template that is about
 * to be deleted are pointed at another.
 */
import { bare, remapFilters, remapRule, sameName, type Filters, type RefKind, type RuleDefinition } from '@kolibri/shared';
import { all, get, type Row } from '../../../kernel/platform/db/index.ts';
import { badRequest, forbidden, HttpError, notFound, readJson, type Ctx, type Router } from '../../../kernel/platform/http.ts';
import { hasRole, requireAuth, requireWorkspace } from '../../../kernel/identity/auth.ts';
import { canSeeProject, isWorkspaceAdmin, serialize } from '../../../kernel/write-path/repo.ts';
import { TABLES } from '../facts.ts';
import { guardDefinition, mayEditRule } from '../rules/automation.ts';
import { replaceRefs, type RefChange } from '../save.ts';
import { replaceSame, sameRules, undoSame } from '../same.ts';

function writer(ctx: Ctx): string {
  const auth = requireAuth(ctx);
  if (!hasRole(requireWorkspace(ctx, ctx.params.ws, 'member'), 'member')) throw forbidden('Rules are for members of the workspace');
  if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
  return auth.userId;
}

function admin(ctx: Ctx): string {
  const userId = writer(ctx);
  if (!isWorkspaceAdmin(ctx.params.ws, userId)) throw forbidden('Only an administrator can replace rules of several projects');
  return userId;
}

function savable(workspaceId: string, row: Row, userId: string, definition: RuleDefinition): boolean {
  try {
    guardDefinition(workspaceId, (row.project_id as string | null) ?? null, userId, definition);
    return true;
  } catch (error) {
    if (error instanceof HttpError) return false;
    throw error;
  }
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
    const userId = admin(ctx);
    const body = await readJson<{ rules?: unknown }>(ctx);
    const { rule, replaced, templates } = replaceSame(ctx.params.ws, userId, ids(body.rules));
    return { rule: serialize('automation', rule), replaced, templates };
  });

  /** The old ones back and the new one gone. */
  router.post('/api/workspaces/:ws/rules/same/undo', async (ctx: Ctx) => {
    const userId = admin(ctx);
    const body = await readJson<{ rule?: string; replaced?: unknown }>(ctx);
    return { back: undoSame(ctx.params.ws, userId, String(body.rule ?? ''), ids(body.replaced)) };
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
    const userId = writer(ctx);
    const { ws } = ctx.params;
    const body = await readJson<{ kind?: string; from?: string; to?: string; only?: unknown }>(ctx);
    const kind = body.kind as RefKind;
    if (kind !== 'state' && kind !== 'label' && kind !== 'template') throw badRequest('`kind` is state, label or template');
    const read = (id: string | undefined): Row => {
      const row = get<Row>(`SELECT * FROM ${TABLES[kind]} WHERE id = ? AND workspace_id = ?`, String(id ?? ''), ws);
      if (!row || (row.project_id && !canSeeProject(userId, String(row.project_id)))) throw notFound(`There is no such ${kind}`);
      return row;
    };
    const from = read(body.from);
    const to = read(body.to);
    if (to.deleted_at || to.archived) throw badRequest(`That ${kind} is gone itself`);
    if (to.project_id && to.project_id !== from.project_id) throw badRequest(`That ${kind} belongs to another project`);

    const elsewhere = kind !== 'template' && all<Row>(
      `SELECT id, name FROM ${TABLES[kind]} WHERE workspace_id = ? AND deleted_at IS NULL AND id <> ?`, ws, from.id,
    ).some((row) => sameName(String(row.name), String(from.name)));
    const only = body.only === undefined ? null : new Set(ids(body.only));
    const left: string[] = [];
    const swap = (a: unknown, b: unknown) => (at: RefKind, id: string): string => (at === kind && id === a ? String(b) : id);
    const changes = replaceRefs(ws, swap(from.id, to.id), { actorId: userId, system: true }, {
      by: userId,
      only: (entity, row, after) => {
        if (only && !only.has(String(row.id))) return false;
        if (entity === 'automation') {
          // Named one by one, it is the way back: the first call decided it was about this column.
          if (!row.project_id && elsewhere && !only) return false;
          // Theirs from here on, so it is asked what one they had written would be.
          if (mayEditRule(row, userId) && savable(ws, row, userId, after as RuleDefinition)) return true;
          if (Number(row.enabled) && (!row.project_id || canSeeProject(userId, String(row.project_id)))) left.push(String(row.name));
          return false;
        }
        if (row.project_id) return canSeeProject(userId, String(row.project_id));
        return entity === 'view' ? row.owner_id === userId || !!Number(row.shared) : row.created_by === userId || isWorkspaceAdmin(ws, userId);
      },
    });
    // One that named both already cannot be told apart from one that named only the first.
    const backwards = swap(to.id, from.id);
    const reversible = ({ entity, before, after }: RefChange): boolean => {
      // What it says, without the names written down beside it: those are looked up for whatever it names.
      if (entity === 'automation') {
        return JSON.stringify(bare(remapRule(after as RuleDefinition, backwards).value)) === JSON.stringify(bare(before as RuleDefinition));
      }
      const again = entity === 'view' ? remapFilters(after as Filters, backwards).value
        : (after as string[]).map((id) => backwards('label', id));
      return JSON.stringify(again) === JSON.stringify(before);
    };
    return {
      changed: changes.filter((change) => change.entity === 'automation').length,
      back: changes.filter(reversible).map((change) => change.id),
      left,
    };
  });
}
