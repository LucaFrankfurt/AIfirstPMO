/**
 * Which tasks a view shows, in which order, and how many there are.
 *
 * Apart from `views.tsx`, which draws them, because three things ask: the list
 * on a screen, the number on its tab, and the tile on the dashboard that opens
 * it. They have to be the same number — and that is only worth saying where
 * somebody can test it, which the drawing is not.
 */
import { byDueDate, byUntouched, isDoneGroup, PRIORITIES, viewFilter, workList, type Filters, type Task, type WorkList } from '@kolibri/shared';
import { byOrder } from '../../kernel/sync/mutations';
import { byId, list } from '../../kernel/sync/store';
import { viewLookup } from './lookup';
import type { ViewConfig } from './task-parts';

const PRIORITY_RANK = Object.fromEntries(PRIORITIES.map((priority, at) => [priority, at]));

const SORTERS: Record<ViewConfig['orderBy'], (a: Task, b: Task) => number> = {
  manual: byOrder,
  priority: (a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority],
  due_date: (a, b) => (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999'),
  created_at: (a, b) => b.created_at - a.created_at,
  updated_at: (a, b) => b.updated_at - a.updated_at,
  quiet: byUntouched,
  title: (a, b) => a.title.localeCompare(b.title),
};

/** How many live tasks the filters dropped from a list `visibleTasks` returned — read by the empty state. */
const HIDDEN = new WeakMap<Task[], number>();
export const hiddenBehind = (tasks: Task[]): number => HIDDEN.get(tasks) ?? 0;

const finished = (task: Task): boolean => isDoneGroup(byId('state', task.state_id)?.group_key);

/**
 * The tasks a view shows, out of the ones a screen starts with.
 *
 * Every clause — the structured ones, the text and the custom fields — is read
 * by the one function that knows what a view means, because the server asks it
 * too: a shared link and a calendar feed have to hold these rows and no others.
 */
export function visibleTasks(tasks: Task[], view: Pick<ViewConfig, 'filters' | 'showDone' | 'orderBy'>): Task[] {
  const inView = viewFilter(view.filters, viewLookup());
  const shown = tasks.filter((task) => !task.archived && (view.showDone || !finished(task)) && inView(task));
  const sorted = shown.sort(SORTERS[view.orderBy] ?? byOrder);
  HIDDEN.set(sorted, tasks.filter((task) => !task.archived).length - sorted.length);
  return sorted;
}

/**
 * The pile *All work* starts from: every task of every project somebody can
 * open. The projects they cannot open are not on this device to begin with.
 *
 * Without the archived ones. A project that has been put away took its open
 * tasks with it, and a list to clean up from that shows them for ever is one
 * nobody gets to the end of. The server leaves the same ones out.
 */
export function workOf(workspaceId: string, projectId?: string | null): Task[] {
  return list('task', (task) => task.workspace_id === workspaceId && !task.archived
    && (projectId ? task.project_id === projectId : !byId('project', task.project_id)?.archived));
}

/** The columns a ready list looks at — all of them, so the filter it makes can be written down by name. */
const columns = (workspaceId: string) => list('state', (state) => state.workspace_id === workspaceId);

export const filtersOf = (one: WorkList, workspaceId: string) => workList(one, columns(workspaceId));

/** One ready list, in the order a tile shows it and an assistant is answered. */
export function workListTasks(one: WorkList, workspaceId: string, projectId?: string | null): Task[] {
  return visibleTasks(workOf(workspaceId, projectId), { filters: filtersOf(one, workspaceId), showDone: false, orderBy: 'quiet' })
    .sort(one === 'overdue' ? byDueDate : byUntouched);
}

/** Open work this person asked for that somebody else has — the filter behind "Waiting on others". */
export const waitingOnOthers = (me: string) => ({ created_by: [me], not: { assignee: [me, ''] } });

/**
 * Whether `filters` still ask everything `question` does.
 *
 * What was added since narrows it and does not make it another list, so a tab
 * stays lit while somebody looks at one person's half of it.
 */
export function asks(filters: Filters, question: Filters): boolean {
  return Object.entries(question).every(([key, wanted]) => {
    const held = filters[key as keyof Filters];
    if (!Array.isArray(wanted)) return held === wanted;
    return Array.isArray(held) && held.length === wanted.length && wanted.every((one) => (held as unknown[]).includes(one));
  });
}
