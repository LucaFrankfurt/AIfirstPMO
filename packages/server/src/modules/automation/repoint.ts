/**
 * The rules, buttons and views that name one column, label or template, made
 * to name another: for whoever is about to delete the first.
 *
 * Apart from the route that offers it, because deleting a column does it in the
 * same breath as emptying the column — see `work/routes/columns.ts` — and
 * a route is nobody's to import.
 */
import { bare, remapFilters, remapRule, sameName, type Filters, type RefKind, type RuleDefinition } from '@kolibri/shared';
import { all, get, type Row } from '../../kernel/platform/db/index.ts';
import { badRequest, HttpError, notFound } from '../../kernel/platform/http.ts';
import { canSeeProject, isWorkspaceAdmin } from '../../kernel/write-path/repo.ts';
import { TABLES } from './facts.ts';
import { guardDefinition, mayEditRule } from './rules/automation.ts';
import { replaceRefs, type RefChange } from './save.ts';

export interface Repointed {
  /** How many rules and buttons say something else now. */
  changed: number;
  /** What the same call the other way round would put back exactly; `only` keeps that call to them. */
  back: string[];
  /** The names of those that are somebody else's to change, where this person may know them. */
  left: string[];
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

/**
 * Only the ones the person asking may change themselves; `left` names the
 * others. A rule for the whole workspace that finds the column by its name in
 * other projects is not about this one and is not touched.
 */
export function repoint(ws: string, userId: string, kind: RefKind, ids: { from: unknown; to: unknown; only?: string[] | null }): Repointed {
  if (kind !== 'state' && kind !== 'label' && kind !== 'template') throw badRequest('`kind` is state, label or template');
  const read = (id: unknown): Row => {
    const row = get<Row>(`SELECT * FROM ${TABLES[kind]} WHERE id = ? AND workspace_id = ?`, String(id ?? ''), ws);
    if (!row || (row.project_id && !canSeeProject(userId, String(row.project_id)))) throw notFound(`There is no such ${kind}`);
    return row;
  };
  const from = read(ids.from);
  const to = read(ids.to);
  if (to.deleted_at || to.archived) throw badRequest(`That ${kind} is gone itself`);
  if (to.project_id && to.project_id !== from.project_id) throw badRequest(`That ${kind} belongs to another project`);

  const elsewhere = kind !== 'template' && all<Row>(
    `SELECT id, name FROM ${TABLES[kind]} WHERE workspace_id = ? AND deleted_at IS NULL AND id <> ?`, ws, from.id,
  ).some((row) => sameName(String(row.name), String(from.name)));
  const only = ids.only ? new Set(ids.only) : null;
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
}
