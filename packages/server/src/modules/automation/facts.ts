/**
 * What a rule needs to know about a task that the task does not carry.
 *
 * The shared code decides; this reads. Kept in one place because three things
 * ask it — the engine as a task changes, the clock as it looks for tasks that
 * have waited, and "Try it" — and a preview that reads the world differently
 * from the run is worse than none.
 */
import {
  fieldValueId, HORIZON_DAYS, addDays, relocate, sameName, widen,
  type FieldKind, type Filters, type NameOf, type PlanContext, type Recipient, type RefKind, type Scoped, type StateGroup, type Task, type ViewLookup,
} from '@kolibri/shared';
import { all, get, type Row } from '../../kernel/platform/db/index.ts';
import { todayFor } from '../../kernel/i18n/i18n.ts';
import { canSeeProject, parseIds, serialize } from '../../kernel/write-path/repo.ts';
import { vocabularyOf } from '../work/rules/work.ts';
import { resolveRecipients } from './recipients.ts';

export const taskOf = (row: Row): Task => serialize('task', row) as unknown as Task;

/** Whether an unfinished task stands in this one's way. `blocked_by` rows are the same sentence the other way round. */
const BLOCKED = `SELECT 1 FROM task_relations r
    JOIN tasks b ON b.id = CASE r.kind WHEN 'blocks' THEN r.task_id ELSE r.related_task_id END
    LEFT JOIN states s ON s.id = b.state_id
   WHERE r.deleted_at IS NULL AND b.deleted_at IS NULL AND b.archived = 0
     AND ((r.kind = 'blocks' AND r.related_task_id = ?1) OR (r.kind = 'blocked_by' AND r.task_id = ?1))
     AND (s.group_key IS NULL OR s.group_key NOT IN ('completed', 'cancelled')) LIMIT 1`;

export const isBlocked = (taskId: string): boolean => !!get(BLOCKED, taskId);

export const hasOpenSubtasks = (taskId: string): boolean => !!get(
  `SELECT 1 FROM tasks t LEFT JOIN states s ON s.id = t.state_id
    WHERE t.parent_id = ? AND t.deleted_at IS NULL AND t.archived = 0
      AND (s.group_key IS NULL OR s.group_key NOT IN ('completed', 'cancelled')) LIMIT 1`,
  taskId,
);

/** The filters' questions, answered out of the database for whoever's day this is. */
export function lookup(whose: string, now = Date.now()): ViewLookup {
  const day = todayFor(whose, now);
  const groups = new Map<string, StateGroup | undefined>();
  return {
    day,
    horizon: addDays(day, HORIZON_DAYS),
    now,
    groupOf: (stateId) => {
      if (!groups.has(stateId)) groups.set(stateId, get<Row>(`SELECT group_key FROM states WHERE id = ?`, stateId)?.group_key as StateGroup | undefined);
      return groups.get(stateId);
    },
    kindOf: (fieldId) => get<Row>(`SELECT kind FROM custom_fields WHERE id = ? AND deleted_at IS NULL`, fieldId)?.kind as FieldKind | undefined,
    answerTo: (taskId, fieldId) => get<Row>(
      `SELECT value FROM field_values WHERE id = ? AND deleted_at IS NULL`, fieldValueId(taskId, fieldId),
    )?.value as string | undefined,
    blocked: isBlocked,
    openSubtasks: hasOpenSubtasks,
  };
}

/* ---------------------------------------------------------- names for ids */

/** What an id was called: its row's name, or the name the rule remembers it by. */
function nameOf(table: 'states' | 'labels', id: string, names: Record<string, string> | undefined): string | undefined {
  return names?.[id] ?? (get<Row>(`SELECT name FROM ${table} WHERE id = ?`, id)?.name as string | undefined);
}

/**
 * The column an id means in this project: itself where it belongs there,
 * otherwise the one called the same.
 *
 * Called what it was when the rule was saved, before what it is called now. A
 * rule for every project is its author's, and whoever renames one column of
 * one project would otherwise have rewritten it for all the others.
 */
export function columnIn(projectId: string, stateId: string, names?: Record<string, string>): string | null {
  const own = get<Row>(`SELECT id FROM states WHERE id = ? AND project_id = ? AND deleted_at IS NULL`, stateId, projectId);
  if (own) return String(own.id);
  const name = nameOf('states', stateId, names);
  const twin = name && all<Row>(`SELECT id, name FROM states WHERE project_id = ? AND deleted_at IS NULL ORDER BY sort_order`, projectId)
    .find((row) => sameName(String(row.name), name));
  return twin ? String(twin.id) : null;
}

/** The labels a project's tasks can wear: its own, and the whole workspace's. */
const labelsOf = (projectId: string): Row[] => all<Row>(
  `SELECT l.id, l.name, l.project_id FROM labels l JOIN projects p ON p.id = ?1
    WHERE l.workspace_id = p.workspace_id AND l.deleted_at IS NULL
      AND (l.project_id = ?1 OR (l.project_id IS NULL AND COALESCE(l.applies_to, 'all') <> 'pages'))
    ORDER BY l.project_id IS NULL, l.name`,
  projectId,
);

export function labelIn(projectId: string, labelId: string, names?: Record<string, string>): string | null {
  const known = labelsOf(projectId);
  if (known.some((row) => row.id === labelId)) return labelId;
  const name = nameOf('labels', labelId, names);
  const twin = name && known.find((row) => sameName(String(row.name), name));
  return twin ? String(twin.id) : null;
}

/** A workspace rule's conditions, with the ids that mean the same in this project. */
export const spellFor = (projectId: string, filters: Filters, names?: Record<string, string>): Filters => widen(filters, (kind, id) => {
  const here = kind === 'state' ? columnIn(projectId, id, names) : labelIn(projectId, id, names);
  return here ? [here] : [];
});

/** A task's calendar is its first assignee's, else its creator's, else the server's. */
export const dayOfTask = (task: Row, at = Date.now()): string =>
  todayFor(parseIds(task.assignees)[0] ?? (task.created_by as string | null), at);

/* ------------------------------------------------------------ for the plan */

export interface PlanFacts {
  actorId: string;
  /** Whether whoever set it off is left out of who gets work. */
  excludeActor: boolean;
  answers?: Record<string, string>;
  names?: Record<string, string>;
  mayMove: boolean;
  /** Whether work may be filed here on the authority this runs under. */
  mayFile: (projectId: string) => boolean;
  now?: number;
}

export function planContext(facts: PlanFacts): PlanContext {
  return {
    today: todayFor(facts.actorId, facts.now),
    mayMove: facts.mayMove,
    people: (who: Recipient[], task) => resolveRecipients(who, {
      workspaceId: task.workspace_id,
      task: { ...task, assignees: JSON.stringify(task.assignees ?? []) } as Row,
      project: get<Row>(`SELECT * FROM projects WHERE id = ?`, task.project_id),
      actorId: facts.actorId,
      excludeActor: facts.excludeActor,
      targetProjectId: task.project_id,
      answers: facts.answers,
    }),
    column: (project, state) => columnIn(project, state, facts.names),
    label: (project, label) => labelIn(project, label, facts.names),
    labelNamed: (project, word) => (labelsOf(project).find((row) => sameName(String(row.name), word))?.id as string | undefined) ?? null,
    landing: () => null,
  };
}

/** `planContext` for one task: what it wears once it is filed elsewhere depends on what it wears now. */
export function planContextFor(row: Row, facts: PlanFacts): PlanContext {
  const context = planContext(facts);
  // "In three days" from the day it is for whoever has the task, where a clock
  // asked and nobody is there to have a day of their own.
  if (!facts.actorId) context.today = dayOfTask(row, facts.now);
  context.landing = (project): Scoped | null => {
    const target = get<Row>(`SELECT id, is_container FROM projects WHERE id = ? AND workspace_id = ? AND archived = 0 AND deleted_at IS NULL`, project, row.workspace_id);
    if (!target || Number(target.is_container ?? 0) || !facts.mayFile(project)) return null;
    const task = taskOf(row);
    return relocate(
      { state_id: task.state_id, labels: task.labels, cycle_id: task.cycle_id, module_id: task.module_id },
      vocabularyOf(task.project_id), vocabularyOf(project),
    );
  };
  return context;
}

/** Whether everybody in the workspace may open this project. */
export const isOpen = (projectId: unknown): boolean =>
  !!get(`SELECT 1 FROM projects WHERE id = ? AND visibility = 'public'`, projectId);

/* ------------------------------------------------------- what an id points at */

export const TABLES: Record<RefKind, string> = {
  state: 'states', label: 'labels', project: 'projects', cycle: 'cycles', module: 'modules', user: 'users',
  team: 'teams', template: 'templates', webhook: 'webhooks', field: 'custom_fields',
};

/**
 * What an id points at, for somebody who may be asking about work that is not
 * theirs to see, or for nobody in particular. Undefined for a row of another workspace and for one in a
 * project they cannot open — both are "never heard of it".
 */
export function lookFor(workspaceId: string, userId: string | null): (kind: RefKind, id: string) => { gone?: boolean; project?: string | null; hidden?: boolean } | undefined {
  return (kind, id) => {
    if (kind === 'user') {
      const member = get<Row>(`SELECT deleted_at FROM workspace_members WHERE workspace_id = ? AND user_id = ? ORDER BY deleted_at IS NOT NULL LIMIT 1`, workspaceId, id);
      return member ? { gone: member.deleted_at != null } : undefined;
    }
    const row = get<Row>(`SELECT * FROM ${TABLES[kind]} WHERE id = ? AND workspace_id = ?`, id, workspaceId);
    if (!row) return undefined;
    const project = kind === 'project' ? String(row.id) : (row.project_id as string | null) ?? null;
    if (project && userId !== null && !canSeeProject(userId, project)) return undefined;
    return { gone: row.deleted_at != null || (kind === 'template' && !!row.archived), project, hidden: !!project && !isOpen(project) };
  };
}


/**
 * What an id is called, for one reader: a sentence about a rule is read by
 * people who may not open everything it names. Nothing for what is gone or not
 * theirs, unless the rule remembers what the column or label was called.
 */
export function namesFor(workspaceId: string, userId: string, remembered?: Record<string, string>): NameOf {
  const look = lookFor(workspaceId, userId);
  return (kind, id) => {
    const found = look(kind, id);
    const name = found && !found.gone ? get<Row>(`SELECT name FROM ${TABLES[kind]} WHERE id = ?`, id)?.name : undefined;
    return name ? String(name) : remembered?.[id];
  };
}
