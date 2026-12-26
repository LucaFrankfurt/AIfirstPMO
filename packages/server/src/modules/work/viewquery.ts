/**
 * The tasks a saved view holds, resolved on the server.
 *
 * For the readers who are not looking at the app: a public link and a calendar
 * feed. Both show the result to somebody outside the workspace, so the failure
 * that matters here is showing *more* than the view does — and that decides how
 * this file is built.
 *
 * **The SQL narrows; the shared rule decides.** What is in a view is
 * `viewFilter` in `@kolibri/shared`, the function the task list on the screen
 * runs. Every row the query returns is put through it, in the shape a client
 * holds the row in. The clauses below exist to keep the pile small and may only
 * ever leave out what the rule would leave out: a clause that is missing here
 * costs time, and one that is wrong here can hide a task but never add one.
 * `viewquery.test.ts` runs both over a few hundred generated filters, which is
 * what notices the second kind.
 *
 * Written out in SQL as a whole, this was a second copy of the filter language,
 * and the copies disagreed about whatever had been taught to only one of them.
 *
 * What this does not copy is what a *screen* starts from before it filters. A
 * project's list leaves sub-tasks under their parents, and *My work* begins with
 * the reader's own tasks; neither is written in the view, so neither is known
 * here, and a view read outside the app has both in it.
 *
 * **Every view is read by somebody.** `reader` is required, and it answers two
 * questions the filters cannot: which projects may be looked into, and whose
 * day "overdue" is counted from. It is a field here rather than a filter at
 * each caller because a caller can forget a filter.
 */
import {
  addDays, HORIZON_DAYS, viewFilter, type FieldKind, type Filters, type StateGroup, type Task,
} from '@kolibri/shared';
import { todayFor } from '../../kernel/i18n/i18n.ts';
import { all, each, get, type Row } from '../../kernel/platform/db/index.ts';
import { canSeeProject, serialize } from '../../kernel/write-path/repo.ts';

export interface ViewQuery {
  /** Everything is scoped to one workspace, always. */
  workspaceId: string;
  /**
   * Whose eyes this is read with: the holder of a calendar token, the maker of
   * a public link. Only projects they may open today are looked into, and
   * "today" is their day — see `todayFor`.
   */
  reader: string;
  /** Narrow to one project, or leave out for every project the reader may open. */
  projectId?: string | null;
  filters?: Filters;
  /** Whether finished work is in it. */
  includeDone?: boolean;
  /** Only tasks that have a due date — what a calendar wants. */
  withDueDate?: boolean;
  /** Only tasks this person is on. */
  assignedTo?: string;
  /** How many rows to hand back, counted after everything above has been asked. */
  limit?: number;
  orderBy?: 'sort_order' | 'due_date';
}

/** The clauses worth asking the database first: one value on the row, one column. */
const COLUMNS = {
  state: 'state_id', cycle: 'cycle_id', module: 'module_id',
  project: 'project_id', priority: 'priority', created_by: 'created_by', reviewer: 'reviewer_id',
} as const;

const LISTS = ['state', 'group', 'priority', 'assignee', 'reviewer', 'label', 'cycle', 'module', 'project'] as const;

/** One clause as a list of answers; a bare string is one answer, and anything else is nothing asked. */
const answersOf = (raw: unknown): string[] | undefined => {
  if (Array.isArray(raw)) return raw.map(String);
  return typeof raw === 'string' && raw ? [raw] : undefined;
};

const clausesOf = (raw: unknown, keys: readonly string[]): Record<string, string[]> => {
  const out: Record<string, string[]> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const key of keys) {
    const answers = answersOf((raw as Record<string, unknown>)[key]);
    if (answers?.length) out[key] = answers;
  }
  return out;
};

/**
 * A view's `filters` column, which is JSON somebody wrote and may be anything.
 *
 * Read into the shape the shared rule is written for rather than handed over as
 * it is: that rule calls `.includes` on what it is given, and a view holding a
 * number where a list belongs should be a view with one clause fewer, not a
 * link that answers every visitor with an error.
 */
export const readFilters = (raw: unknown): Filters => {
  let parsed: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(String(raw ?? '{}'));
    if (!value || typeof value !== 'object') return {};
    parsed = value as Record<string, unknown>;
  } catch {
    return {};
  }
  const field = parsed.field && typeof parsed.field === 'object' ? parsed.field : {};
  return {
    ...clausesOf(parsed, [...LISTS, 'created_by']),
    not: clausesOf(parsed.not, LISTS),
    field: clausesOf(field, Object.keys(field)),
    ...(typeof parsed.text === 'string' ? { text: parsed.text } : {}),
    ...(typeof parsed.due === 'string' ? { due: parsed.due as Filters['due'] } : {}),
  };
};

/**
 * What a view asks about that a task does not carry: the stored answers to the
 * custom fields it names, and what kind of field each one is.
 */
function fieldLookup(workspaceId: string, filters: Filters) {
  const asked = Object.entries(filters.field ?? {}).filter(([, wanted]) => wanted.length).map(([id]) => id);
  const answers = new Map<string, string | null>();
  if (asked.length) {
    for (const row of all<Row>(
      `SELECT task_id, field_id, value FROM field_values
        WHERE workspace_id = ? AND deleted_at IS NULL AND field_id IN (SELECT value FROM json_each(?))`,
      workspaceId, JSON.stringify(asked),
    )) answers.set(`${row.task_id}.${row.field_id}`, row.value as string | null);
  }
  return {
    kindOf: (fieldId: string) => get<Row>(
      `SELECT kind FROM custom_fields WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`, fieldId, workspaceId,
    )?.kind as FieldKind | undefined,
    answerTo: (taskId: string, fieldId: string) => answers.get(`${taskId}.${fieldId}`),
  };
}

/**
 * The tasks a view resolves to, with their state's name and group alongside.
 *
 * Never crosses a workspace: `workspace_id` is in the `WHERE` whether or not a
 * project narrows it further, so a filter naming a project id from somewhere
 * else returns nothing rather than somebody else's board.
 */
export function tasksMatching(query: ViewQuery): Row[] {
  const { workspaceId, reader, filters = {} } = query;

  // Settled before any task is read, so that a task in a project the reader may
  // not open neither reaches the result nor uses up a place in the limit.
  const projects = (query.projectId
    ? [query.projectId]
    : all<Row>(`SELECT id FROM projects WHERE workspace_id = ?`, workspaceId).map((row) => String(row.id))
  ).filter((id) => canSeeProject(reader, id));
  if (!projects.length) return [];

  // Lists go in as one JSON parameter: the statement stays the same however
  // many answers a view holds, and no view can hold too many to be asked.
  const anyOf = '(SELECT value FROM json_each(?))';
  const where = ['t.deleted_at IS NULL', 't.archived = 0', 't.workspace_id = ?', `t.project_id IN ${anyOf}`];
  const params: unknown[] = [workspaceId, JSON.stringify(projects)];

  if (!query.includeDone) where.push(`(s.group_key IS NULL OR s.group_key NOT IN ('completed', 'cancelled'))`);
  if (query.withDueDate) where.push(`t.due_date IS NOT NULL AND t.due_date != ''`);
  if (query.assignedTo) {
    // `assignees` is a JSON array of ids. `json_each` is how SQLite asks
    // whether one is in it without a `LIKE` that would match a prefix.
    where.push(`EXISTS (SELECT 1 FROM json_each(t.assignees) WHERE json_each.value = ?)`);
    params.push(query.assignedTo);
  }

  for (const [key, column] of Object.entries(COLUMNS) as [keyof typeof COLUMNS, string][]) {
    const wanted = filters[key];
    if (!wanted?.length) continue;
    // `''` is the empty answer — no cycle, no module — and a null column has to
    // give it here too, or "without a cycle" finds nothing at all.
    where.push(`COALESCE(t.${column}, '') IN ${anyOf}`);
    params.push(JSON.stringify(wanted));
  }
  if (filters.group?.length) {
    where.push(`s.group_key IN ${anyOf}`);
    params.push(JSON.stringify(filters.group));
  }

  const day = todayFor(reader);
  const groups = new Map<string, StateGroup | undefined>();
  const inView = viewFilter(filters, {
    groupOf: (stateId) => groups.get(stateId),
    day,
    horizon: addDays(day, HORIZON_DAYS),
    ...fieldLookup(workspaceId, filters),
  });

  const limit = Math.min(Math.max(1, query.limit ?? 500), 2000);
  const out: Row[] = [];
  // Counted here and not by a `LIMIT`, which would count rows the rule has yet
  // to turn down: a view whose first five hundred candidates are not in it
  // would come back empty. The joined state is a live one — a task left in a
  // deleted column has no group on any device, so it has none here.
  for (const row of each<Row>(
    `SELECT t.*, s.name AS state_name, s.group_key, p.name AS project_name, p.key AS project_key
       FROM tasks t
       LEFT JOIN states s ON s.id = t.state_id AND s.deleted_at IS NULL
       LEFT JOIN projects p ON p.id = t.project_id
      WHERE ${where.join(' AND ')}
      ORDER BY ${query.orderBy === 'due_date' ? 't.due_date, t.sort_order' : 't.sort_order'}`,
    ...params,
  )) {
    groups.set(String(row.state_id), (row.group_key as StateGroup | null) ?? undefined);
    if (!inView(serialize('task', row) as unknown as Task)) continue;
    out.push(row);
    if (out.length === limit) break;
  }
  return out;
}
