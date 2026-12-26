/**
 * Copying a project.
 *
 * This is what "project template" means here: any project can be the template,
 * because a project that has been used for six months is a better description
 * of how a team works than a form somebody filled in once.
 *
 * The whole thing is one transaction on the server rather than a hundred writes
 * from a client. Copying is not an offline-first operation — half a project is
 * worse than none — and the identifiers, the ordering and the cross-references
 * between the copied rows all have to agree.
 */
import {
  coversProject, ENTITIES, labelApplies, nameKey, remapFilters,
  type EntityName, type Filters, type Label, type RefKind, type Remap,
} from '@kolibri/shared';
import { all, get, tx, type Row } from '../../kernel/platform/db/index.ts';
import { badRequest, notFound } from '../../kernel/platform/http.ts';
import { uid } from '../../kernel/platform/ids.ts';
import { createProject, serverClock } from '../../kernel/write-path/bootstrap.ts';
import { coversProjectSql, pageIsVisible, parseIds, writeEntity } from '../../kernel/write-path/repo.ts';

export interface CopyOptions {
  name: string;
  key?: string;
  /** Sit the copy under a parent. */
  parentId?: string | null;
  teamId?: string | null;
  /** What to bring across beyond the structure. */
  include?: {
    /** Members of the source project. The person copying is always a lead. */
    members?: boolean;
    /** Rules, buttons and templates, and where the rules' messages go. */
    automations?: boolean;
    /** Saved views: the ones everybody here shares, and the copier's own. */
    views?: boolean;
    /** Pages, keeping the tree they were in. */
    pages?: boolean;
    /** Tasks, without their history: no comments, no time, no attachments. */
    tasks?: boolean;
    /** Tasks that are finished or cancelled. Only read when tasks are copied. */
    doneTasks?: boolean;
  };
}

/**
 * How the rules come along, handed in by the route: they are `automation`'s,
 * which leans on this module and so cannot be asked by it.
 */
export type CarryRules = (rows: Row[], into: {
  workspaceId: string; userId: string; projectId: string; remap: Remap;
}) => { count: number; off: { rule: string; kind: string; name: string }[] };

export interface CopyReport {
  project: Row;
  counts: Record<string, number>;
  /** Rules that arrived switched off, and what each one misses here. */
  off: { rule: string; kind: string; name: string }[];
}

/**
 * What is copied, in the order it has to happen for the references to resolve —
 * with the column each table is actually ordered by, since a label has no
 * position of its own.
 */
const STRUCTURE: [EntityName, string, string][] = [
  ['state', 'states', 'sort_order'],
  ['label', 'labels', 'created_at'],
  ['field', 'custom_fields', 'sort_order'],
];

export function copyProject(
  workspaceId: string,
  actorId: string,
  sourceId: string,
  options: CopyOptions,
  carryRules?: CarryRules,
): CopyReport {
  const source = get<Row>(`SELECT * FROM projects WHERE id = ? AND deleted_at IS NULL`, sourceId);
  if (!source || source.workspace_id !== workspaceId) throw notFound('Project not found');
  if (!options.name?.trim()) throw badRequest('The copy needs a name');

  const include = options.include ?? {};

  return tx(() => {
    const hlc = () => serverClock.now();
    const opts = () => ({ workspaceId, actorId, hlc: hlc(), system: true });
    const counts: Record<string, number> = {};
    const bump = (what: string) => { counts[what] = (counts[what] ?? 0) + 1; };

    // `withDefaults: false` — the states, types and labels come from the source,
    // and a copy that arrived with an extra set of English defaults on top would
    // be worse than useless.
    const project = createProject(workspaceId, actorId, {
      name: options.name.trim(),
      key: options.key,
      description: source.description ?? undefined,
      icon: source.icon ?? undefined,
      color: source.color ?? undefined,
      visibility: source.visibility as 'public' | 'private',
      teamId: options.teamId !== undefined ? options.teamId : source.team_id,
      withDefaults: false,
    });
    const projectId = String(project.id);
    if (options.parentId !== undefined) {
      writeEntity('project', projectId, { parent_id: options.parentId }, opts());
    }

    /** Old id → new id, for every row copied so far. */
    const map = new Map<string, string>();
    const mapped = (id: unknown): string | null => (id ? map.get(String(id)) ?? null : null);

    /**
     * What an id means in the copy: the row made from it, or itself where it
     * belongs to more than the project being copied — a label of the whole
     * workspace, a colleague, another project a rule files into. Null for what
     * was the source's own and stayed there.
     */
    const remap: Remap = (kind: RefKind, id) => {
      const known = map.get(id);
      if (known) return known;
      if (kind === 'project') return id === sourceId ? projectId : id;
      if (kind === 'user' || kind === 'team') return id;
      const row = get<Row>(`SELECT * FROM ${ENTITIES[kind].table} WHERE id = ?`, id);
      if (!row || row.project_id === sourceId) return null;
      const scope = { project_id: (row.project_id as string | null) ?? null, projects: parseIds(row.projects) };
      return (kind === 'cycle' || kind === 'module') && !coversProject(scope, projectId) ? null : id;
    };
    const labelsOf = (raw: unknown): string[] => [...new Set(parseIds(raw).flatMap((id) => remap('label', id) ?? []))];

    // The word the whole workspace has for it is the word here too.
    const shared = new Map(all<Row>(`SELECT * FROM labels WHERE workspace_id = ? AND project_id IS NULL AND deleted_at IS NULL`, workspaceId)
      .filter((label) => labelApplies(label as unknown as Label, 'task')).map((label) => [nameKey(String(label.name)), String(label.id)]));

    for (const [entity, table, order] of STRUCTURE) {
      for (const row of all<Row>(`SELECT * FROM ${table} WHERE project_id = ? AND deleted_at IS NULL ORDER BY ${order}`, sourceId)) {
        const already = entity === 'label' ? shared.get(nameKey(String(row.name))) : undefined;
        if (already) {
          map.set(String(row.id), already);
          continue;
        }
        const id = uid();
        map.set(String(row.id), id);
        const { id: _id, created_at: _c, updated_at: _u, seq: _s, clocks: _k, deleted_at: _d, ...rest } = row;
        writeEntity(entity, id, { ...rest, project_id: projectId, workspace_id: workspaceId }, opts());
        bump(table);
      }
    }

    // A field shared with the source is asked in the copy too — widened to
    // cover it rather than duplicated, since one field asked in both is what
    // sharing it meant (KOL-15). One every project asks needs no write. Either
    // way it maps to itself, so the answers below find it.
    for (const row of all<Row>(
      `SELECT * FROM custom_fields f
        WHERE f.workspace_id = ? AND f.project_id IS NULL AND ${coversProjectSql('f')} AND f.deleted_at IS NULL`,
      workspaceId, sourceId, sourceId,
    )) {
      map.set(String(row.id), String(row.id));
      const listed = parseIds(row.projects);
      if (listed.length) writeEntity('field', String(row.id), { projects: [...listed, projectId] }, opts());
    }

    // Both travelled as an id into the old project's list: the column new work
    // starts in, and the one work moved in from elsewhere does.
    if (source.default_state_id || source.arrival_state_id) {
      writeEntity('project', projectId, {
        default_state_id: mapped(source.default_state_id), arrival_state_id: mapped(source.arrival_state_id),
      }, opts());
    }

    if (include.members) {
      for (const row of all<Row>(`SELECT * FROM project_members WHERE project_id = ? AND deleted_at IS NULL`, sourceId)) {
        if (row.user_id === actorId) continue; // already a lead on the copy
        writeEntity('projectMember', uid(), {
          workspace_id: workspaceId, project_id: projectId, user_id: row.user_id, role: row.role,
        }, opts());
        bump('project_members');
      }
    }

    if (include.automations) {
      for (const row of all<Row>(`SELECT * FROM templates WHERE project_id = ? AND deleted_at IS NULL ORDER BY sort_order`, sourceId)) {
        const id = uid();
        map.set(String(row.id), id);
        const { id: _i, created_at: _c, updated_at: _u, seq: _s, clocks: _k, deleted_at: _d, ...rest } = row;
        writeEntity('template', id, {
          ...rest,
          project_id: projectId,
          workspace_id: workspaceId,
          // A template that files into a *different* project keeps pointing
          // there on purpose; one that filed into this project follows the copy.
          target_project_id: row.target_project_id === sourceId ? projectId : row.target_project_id,
          labels: labelsOf(row.labels),
          created_by: actorId,
        }, opts());
        bump('templates');
      }
      // What the source let in, the copy of it does: it is private to the same
      // question, and it is asked by somebody who is inside.
      writeEntity('project', projectId, { rule_channels: source.rule_channels ?? null, rules_let_in: source.rules_let_in ?? '[]' }, opts());
    }

    if (include.pages) {
      // Parents before children, so a child's new parent id already exists.
      // The ones whoever copies can read: the copies are theirs, and a page somebody
      // keeps to themselves would be open to them by that.
      const pages = all<Row>(`SELECT * FROM pages WHERE project_id = ? AND deleted_at IS NULL ORDER BY sort_order, created_at, id`, sourceId)
        .filter((page) => pageIsVisible(actorId, page));
      for (const row of inTreeOrder(pages)) {
        const id = uid();
        map.set(String(row.id), id);
        const { id: _i, created_at: _c, updated_at: _u, seq: _s, clocks: _k, deleted_at: _d, ...rest } = row;
        const parent = mapped(row.parent_id);
        const { sort_order: order, ...kept } = rest;
        writeEntity('page', id, {
          ...kept,
          project_id: projectId,
          workspace_id: workspaceId,
          parent_id: parent,
          labels: labelsOf(row.labels),
          // Under a copied parent the source's key still orders it among its
          // copied siblings. At the top level it would share its key with the
          // original beside it — the tie `comparePages` breaks and `untie`
          // exists to undo — so there the write path gives it a fresh one.
          ...(parent ? { sort_order: order } : {}),
          // Named once every copy exists, below; and no claim about a version
          // of another page.
          superseded_by: null,
          settled_version_id: null,
          settled_drift: 0,
          created_by: actorId,
        }, opts());
        bump('pages');
      }
      // A successor in the same project is its copy; one outside it is the
      // original, which is still what replaced the page.
      for (const row of pages) {
        if (!row.superseded_by) continue;
        // With the rung the original stands on, so the write path does not
        // move the copy to the superseded rung on its behalf: a page replaced
        // and still on Final is copied on Final, its stamp intact.
        writeEntity('page', mapped(row.id)!, {
          superseded_by: mapped(row.superseded_by) ?? row.superseded_by,
          status_id: row.status_id ?? null,
        }, opts());
      }
      // A canvas copied without its boards would arrive as an empty page that
      // says it is a canvas. Comments stay behind, as they do for every page.
      const pageIds = pages.map((page) => String(page.id));
      const boards = pageIds.length
        ? all<Row>(`SELECT * FROM artboards WHERE page_id IN (${pageIds.map(() => '?').join(', ')}) AND deleted_at IS NULL`, ...pageIds)
        : [];
      for (const row of boards) {
        const { id: _i, created_at: _c, updated_at: _u, seq: _s, clocks: _k, deleted_at: _d, ...rest } = row;
        writeEntity('artboard', uid(), {
          ...rest,
          workspace_id: workspaceId,
          page_id: mapped(row.page_id),
          created_by: actorId,
        }, opts());
        bump('artboards');
      }
    }

    if (include.tasks) {
      const finished = new Set(
        all<Row>(`SELECT id FROM states WHERE project_id = ? AND group_key IN ('completed', 'cancelled')`, sourceId)
          .map((state) => String(state.id)),
      );
      const tasks = all<Row>(
        `SELECT * FROM tasks WHERE project_id = ? AND deleted_at IS NULL AND archived = 0 ORDER BY sort_order`,
        sourceId,
      ).filter((task) => include.doneTasks || !finished.has(String(task.state_id)));

      for (const row of inTreeOrder(tasks)) {
        const id = uid();
        map.set(String(row.id), id);
        const {
          id: _i, created_at: _c, updated_at: _u, seq: _s, clocks: _k, deleted_at: _d,
          number: _n, identifier: _ident, completed_at: _done, ...rest
        } = row;
        writeEntity('task', id, {
          ...rest,
          project_id: projectId,
          workspace_id: workspaceId,
          state_id: mapped(row.state_id),
          parent_id: mapped(row.parent_id),
          labels: labelsOf(row.labels),
          // A copy starts unscheduled: cycles and modules belong to the project
          // that ran them, and dragging last quarter's sprint along is noise.
          cycle_id: null,
          module_id: null,
          created_by: actorId,
        }, opts());
        bump('tasks');
      }

      // Relations, once both ends exist.
      for (const row of all<Row>(
        `SELECT r.* FROM task_relations r JOIN tasks t ON t.id = r.task_id
          WHERE t.project_id = ? AND r.deleted_at IS NULL`, sourceId,
      )) {
        const from = mapped(row.task_id);
        const to = mapped(row.related_task_id);
        if (!from || !to) continue; // one end was not copied
        writeEntity('relation', uid(), {
          workspace_id: workspaceId, task_id: from, related_task_id: to, kind: row.kind,
        }, opts());
        bump('relations');
      }

      // And the answers to the copied fields, for the copied tasks.
      for (const row of all<Row>(`SELECT * FROM field_values WHERE project_id = ? AND deleted_at IS NULL`, sourceId)) {
        const task = mapped(row.task_id);
        const field = mapped(row.field_id);
        if (!task || !field) continue;
        writeEntity('fieldValue', `${task}.${field}`, {
          workspace_id: workspaceId, project_id: projectId, task_id: task, field_id: field, value: row.value,
        }, opts());
        bump('field_values');
      }
    }

    if (include.views) {
      for (const row of all<Row>(
        `SELECT * FROM views WHERE project_id = ? AND deleted_at IS NULL AND (shared = 1 OR owner_id = ?) ORDER BY sort_order, created_at`, sourceId, actorId,
      )) {
        const id = uid();
        map.set(String(row.id), id);
        const { id: _i, created_at: _c, updated_at: _u, seq: _s, clocks: _k, deleted_at: _d, ...rest } = row;
        writeEntity('view', id, {
          ...rest, project_id: projectId, workspace_id: workspaceId, owner_id: actorId,
          // What stayed behind keeps its id and finds nothing: without it a
          // view of last quarter's cycle would be a view of everything.
          filters: remapFilters(filtersOf(row.filters), remap).value,
        }, opts());
        bump('views');
      }
      if (mapped(source.default_view_id)) writeEntity('project', projectId, { default_view_id: mapped(source.default_view_id) }, opts());
    }

    // Last, once everything a rule can name has its counterpart, and once the
    // copied tasks are there to be taken as old work.
    let off: CopyReport['off'] = [];
    if (include.automations) {
      if (!carryRules) throw new Error('A copy with its rules has to be told how to carry them');
      const carried = carryRules(
        all<Row>(`SELECT * FROM automations WHERE project_id = ? AND deleted_at IS NULL ORDER BY sort_order, created_at`, sourceId),
        { workspaceId, userId: actorId, projectId, remap },
      );
      if (carried.count) counts.automations = carried.count;
      ({ off } = carried);
    }

    return { project: get<Row>(`SELECT * FROM projects WHERE id = ?`, projectId)!, counts, off };
  });
}

function filtersOf(raw: unknown): Filters {
  try { return JSON.parse(String(raw ?? '{}')) ?? {}; } catch { return {}; }
}

/** Rows sorted so that every parent comes before its children. */
function inTreeOrder(rows: Row[]): Row[] {
  const byParent = new Map<string | null, Row[]>();
  const known = new Set(rows.map((row) => String(row.id)));
  for (const row of rows) {
    // A parent that is not in the set (archived, or in another project) is not a
    // parent here — the row is a root of this copy rather than an orphan.
    const parent = row.parent_id && known.has(String(row.parent_id)) ? String(row.parent_id) : null;
    if (!byParent.has(parent)) byParent.set(parent, []);
    byParent.get(parent)!.push(row);
  }
  const out: Row[] = [];
  const walk = (parent: string | null): void => {
    for (const row of byParent.get(parent) ?? []) {
      out.push(row);
      walk(String(row.id));
    }
  };
  walk(null);
  return out;
}
