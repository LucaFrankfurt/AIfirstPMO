/**
 * One word for the same thing in several projects.
 *
 * A column, a label and usually a cycle belong to a project, so a screen that
 * shows several has "Todo" five times. They are told apart by an id nobody can
 * see, and meant as one thing by everybody who reads them: the query box has
 * always read `state = Todo` as every Todo there is, and a task that moves
 * finds its column by the name. So where work from several projects stands
 * together, rows that are called the same are one choice, and what it comes to
 * is looked up in the project each task is in.
 *
 * What a project does not have it does not get. A column is not made by
 * choosing it, and a task whose project has none by that name stays as it is —
 * which is said, before and after: see `fits`.
 */
import { coversProject, fold, STATE_GROUPS, type ID, type State, type StateGroup, type Task } from '@kolibri/shared';
import { byOrder } from '../../kernel/sync/mutations';
import { byId } from '../../kernel/sync/store';

const nameKey = (name: string | null | undefined): string => fold(name ?? '').trim();

/** Rows that are called the same, as one. The first one's looks stand for all of them. */
export interface Namesakes<T> {
  id: ID;
  name: string;
  first: T;
  ids: ID[];
}

export function namesakes<T extends { id: ID; name: string }>(rows: T[]): Namesakes<T>[] {
  const found = new Map<string, Namesakes<T>>();
  for (const row of rows) {
    const known = found.get(nameKey(row.name));
    if (known) known.ids.push(row.id);
    else found.set(nameKey(row.name), { id: row.id, name: row.name, first: row, ids: [row.id] });
  }
  return [...found.values()];
}

export interface Choice<T> extends Namesakes<T> {
  /** What it comes to for this task: the row of its own project, or nothing. */
  of: (task: Task) => T | undefined;
  /** How many of the tasks have it. */
  fits: number;
}

/**
 * What several tasks can all be given, by name.
 *
 * `covers` says whether a row can be used in a project. Where a project has two
 * by one name, a label of its own and the whole workspace's, its own is meant —
 * the way a move decides it.
 *
 * Tasks of one project get its rows as they are, two of the same name included:
 * there they are two columns somebody made on purpose.
 */
export function choicesFor<T extends { id: ID; name: string; project_id?: ID | null }>(
  tasks: Task[], rows: T[], covers: (row: T, projectId: ID) => boolean,
): Choice<T>[] {
  const projects = [...new Set(tasks.map((task) => task.project_id))];
  const usable = rows.filter((row) => projects.some((id) => covers(row, id)));
  const groups = projects.length > 1
    ? namesakes(usable)
    : usable.map((row) => ({ id: row.id, name: row.name, first: row, ids: [row.id] }));
  const byRow = new Map(usable.map((row) => [row.id, row]));
  return groups.map((group) => {
    const mine = (id: ID) => group.ids.map((one) => byRow.get(one)!).filter((row) => covers(row, id));
    const at = new Map(projects.map((id) => [id, mine(id).find((row) => row.project_id) ?? mine(id)[0]]));
    const of = (task: Task) => at.get(task.project_id);
    return { ...group, of, fits: tasks.filter((task) => of(task)).length };
  });
}

const GROUP_RANK = Object.fromEntries(STATE_GROUPS.map((group, at) => [group, at])) as Record<StateGroup, number>;

/**
 * The columns of several projects, in the order one board has them.
 *
 * Their own keys cannot say it: each project's begin wherever that project's
 * did, so five boards sorted by them put a "Done" in front of a "Todo". What
 * the projects agree on is what a column counts as; inside that, how far along
 * its own board it stands.
 */
export function columnsOf(states: State[]): State[] {
  if (new Set(states.map((state) => state.project_id)).size < 2) return states;
  const place = new Map<ID, number>();
  const counted = new Map<ID, number>();
  for (const state of [...states].sort(byOrder)) {
    const at = counted.get(state.project_id) ?? 0;
    place.set(state.id, at);
    counted.set(state.project_id, at + 1);
  }
  return [...states].sort((a, b) => GROUP_RANK[a.group_key] - GROUP_RANK[b.group_key]
    || place.get(a.id)! - place.get(b.id)! || a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
}

/**
 * The rows a set of tasks is sorted under, as headings.
 *
 * Only what the projects on screen have — a cross-project list handed every
 * label in the workspace is a board with a column for each — and one heading
 * per word where there are several projects. A screen of one project hands in
 * that project's rows and gets them back, the empty ones included.
 */
export function headings<T extends { id: ID; name: string; project_id?: ID | null }>(tasks: Task[], rows: T[]): Namesakes<T>[] {
  const alone = (row: T) => ({ id: row.id, name: row.name, first: row, ids: [row.id] });
  if (new Set(rows.map((row) => row.project_id).filter(Boolean)).size < 2) return rows.map(alone);
  const here = new Set(tasks.map((task) => task.project_id));
  const used = rows.filter((row) => !row.project_id || here.has(row.project_id));
  return here.size > 1 ? namesakes(used) : used.map(alone);
}

/** What a heading means for one task: the row by that name its own project can use, or nothing. */
export function rowFor(kind: 'state' | 'label' | 'cycle', ids: ID[], task: Task): ID | undefined {
  return ids.find((id) => {
    if (kind === 'cycle') {
      const cycle = byId('cycle', id);
      return !!cycle && coversProject(cycle, task.project_id);
    }
    const row = byId(kind, id);
    return !!row && (!row.project_id || row.project_id === task.project_id);
  });
}
