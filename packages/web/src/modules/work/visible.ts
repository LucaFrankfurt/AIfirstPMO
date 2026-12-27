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

/**
 * What stands in a project's own list and on its board: everything that hangs
 * under nothing. A sub-task is on the task it belongs to. One whose task is not
 * here hangs under nothing either: it was brought back from the trash on its
 * own, or its task is in a project this person cannot open. The search found
 * it, and the project it is in did not show it.
 */
export const topTasks = (projectId: string): Task[] =>
  list('task', (task) => task.project_id === projectId && !byId('task', task.parent_id));

/** What a list does not show, by what kept it out. */
export interface Hidden {
  /** The filters. Taking them away brings these back. */
  filtered: number;
  /** Being finished, on a list that leaves finished work out. The filters ask for these. */
  finished: number;
}

/**
 * What a list `visibleTasks` returned left out — read by the empty state, and
 * worked out only when it asks: nobody else does, and it means putting the
 * whole question to every finished task as well.
 */
const HIDDEN = new WeakMap<Task[], () => Hidden>();
export const hiddenBehind = (tasks: Task[]): Hidden => HIDDEN.get(tasks)?.() ?? { filtered: 0, finished: 0 };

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
  HIDDEN.set(sorted, () => {
    const live = tasks.filter((task) => !task.archived);
    const over = view.showDone ? [] : live.filter(finished);
    return { filtered: live.length - over.length - sorted.length, finished: over.filter(inView).length };
  });
  return sorted;
}

/**
 * The pile *All work* starts from: every task of every project somebody can
 * open. The projects they cannot open are not on this device to begin with.
 *
 * Without the archived ones. A project that has been put away took its open
 * tasks with it, and a list to clean up from that shows them for ever is one
 * nobody gets to the end of. Unless somebody `named` it: a filter or a tile that
 * asks for exactly that project is answered. The server draws the same line.
 */
export function workOf(workspaceId: string, named: readonly string[] = []): Task[] {
  return list('task', (task) => task.workspace_id === workspaceId && !task.archived
    && (named.includes(task.project_id) || !byId('project', task.project_id)?.archived));
}

/** One ready list, in the order a tile shows it and an assistant is answered; of one project, the filter *All work* opens with for it. */
export function workListTasks(one: WorkList, workspaceId: string, projectId?: string | null): Task[] {
  const project = projectId ? [projectId] : undefined;
  return visibleTasks(workOf(workspaceId, project), { filters: { ...workList(one), ...(project && { project }) }, showDone: false, orderBy: 'quiet' })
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
