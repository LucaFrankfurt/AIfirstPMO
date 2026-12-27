/**
 * What a `Filters` *means*, against one task.
 *
 * `query.ts` beside this turns text into a `Filters`; this turns a `Filters`
 * into an answer about a row. They were written years apart and in different
 * rings, which is how the two screens that both claim to filter work came to
 * disagree: the task list read every key of `Filters`, and the search screen
 * read three of them by hand — a person, a label, a project — because that was
 * all its own box could produce. Making the two boxes speak one language is
 * only half a promise if the two screens then mean different things by it.
 *
 * Deliberately **not** here: the free text, and the custom fields. A caller
 * that wants a *whole* saved view answered asks `viewFilter` in
 * `modules/work/view-filter.ts`, which is this and those two together; this
 * function alone answers part of a stored view, and never says which part.
 *
 * - **The text** is `parseTerms` either way, but what an exclusion *on its own*
 *   means is not the same question on the two screens, and the comment at each
 *   call site says which it is answering. Folding that in would have forced one
 *   of them to be wrong quietly.
 * - **A custom field** is a work concept (`fieldMatches` lives in that
 *   capability), and the query language has no syntax for one — `query.help`
 *   says so and `hasUnprintable` carries them across untouched. Typed text can
 *   therefore never produce `filters.field`, so only the menus can, and only
 *   the screen with the menus has to answer for it.
 */
import type { Filters, StateGroup, Task } from '../registry/types.ts';

/**
 * How many days ahead "the coming week" looks: `due = week`, and the figure
 * *My work* puts on the same question.
 *
 * Here rather than beside the screen that shows it, because the server resolves
 * the same views — for a public link and a calendar — and two sevens are two
 * numbers somebody will change one of.
 */
export const HORIZON_DAYS = 7;

/** What the filters ask about that a task does not carry itself. */
export interface FilterLookup {
  /** The group a state belongs to — what `is: open` and `group` ask. */
  groupOf: (stateId: string) => StateGroup | undefined;
  /** Today, as the reader's own clock sees it. */
  day: string;
  /** The last day of `due = week`: `day` plus `HORIZON_DAYS`. */
  horizon: string;
  /** This moment, for what is counted in elapsed days. Left out, it is now. */
  now?: number;
  /**
   * What only the neighbours of a task can answer. A caller that cannot look
   * leaves them out, and then the filters that ask match nothing: "I do not
   * know" is not "no".
   */
  blocked?: (taskId: string) => boolean;
  /** Whether a column is the one work stands in to be looked at. Its name says so and nothing else does — see `isReviewColumn`. */
  inReview?: (stateId: string) => boolean;
  openSubtasks?: (taskId: string) => boolean;
}

const DAY = 86_400_000;

/** How many whole days ago, or -1 for a moment nobody recorded. */
export const daysSince = (at: number | null | undefined, now = Date.now()): number =>
  (at ? Math.floor((now - at) / DAY) : -1);

/**
 * Whether a field that holds a list answers any of `wanted`.
 *
 * `''` is the empty answer — nobody on it, no label — and asks whether the
 * list is empty. `query.ts` has written it for `assignee = none` since the
 * language was written, and nothing here read it: an empty list never holds
 * `''`, so "nobody" filtered every task away and `!= none` filtered none. The
 * single-valued fields never had the problem, because `cycle_id ?? ''` *is*
 * the empty answer; a list has to be asked.
 */
const holdsAny = (values: string[] | undefined, wanted: string[]): boolean =>
  wanted.some((id) => (id === '' ? !(values ?? []).length : (values ?? []).includes(id)));

export function passesFilters(task: Task, filters: Filters, at: FilterLookup): boolean {
  const group = at.groupOf(task.state_id);

  if (filters.state?.length && !filters.state.includes(task.state_id)) return false;
  if (filters.group?.length && !filters.group.includes(group as StateGroup)) return false;
  if (filters.priority?.length && !filters.priority.includes(task.priority)) return false;
  if (filters.project?.length && !filters.project.includes(task.project_id)) return false;
  if (filters.cycle?.length && !filters.cycle.includes(task.cycle_id ?? '')) return false;
  if (filters.module?.length && !filters.module.includes(task.module_id ?? '')) return false;
  if (filters.assignee?.length && !holdsAny(task.assignees, filters.assignee)) return false;
  if (filters.label?.length && !holdsAny(task.labels, filters.label)) return false;
  // Who asked for it, which is not who is on it. `''` is a task nobody is on
  // record for: one a form or a webhook made.
  if (filters.created_by?.length && !filters.created_by.includes(task.created_by ?? '')) return false;
  if (filters.reviewer?.length && !filters.reviewer.includes(task.reviewer_id ?? '')) return false;

  // The same questions the other way round. Written out beside the positive
  // ones rather than derived from them: a loop over field names would be
  // shorter and would not survive the next field that needs a rule of its own,
  // the way `assignee` and `label` already do.
  const not = filters.not;
  if (not) {
    if (not.state?.includes(task.state_id)) return false;
    if (not.group?.includes(group as StateGroup)) return false;
    if (not.priority?.includes(task.priority)) return false;
    if (not.project?.includes(task.project_id)) return false;
    if (not.cycle?.includes(task.cycle_id ?? '')) return false;
    if (not.module?.includes(task.module_id ?? '')) return false;
    if (not.reviewer?.includes(task.reviewer_id ?? '')) return false;
    // A list: excluded when *any* of the task's values is named. "Not assigned
    // to Ada" means the ones Ada is not on, including the ones she shares.
    if (not.assignee && holdsAny(task.assignees, not.assignee)) return false;
    if (not.label && holdsAny(task.labels, not.label)) return false;
  }

  if (filters.due === 'overdue' && !(task.due_date && task.due_date < at.day)) return false;
  if (filters.due === 'today' && task.due_date !== at.day) return false;
  if (filters.due === 'none' && task.due_date) return false;
  // `due <= 7d` parsed to this bucket from the day the query language was
  // written and nothing ever acted on it: the filter was accepted, the chip
  // appeared, and every task stayed on screen. Overdue work is its own bucket
  // and stays out of this one — "the coming week" is what somebody asking for
  // it means, and a task from last month is not an answer to it.
  //
  // The horizon is passed in rather than counted here, because whose day it
  // starts from is the caller's to know: the reader's own clock in the app,
  // and on the server the clock of whoever the view is read as.
  if (filters.due === 'week' && !(task.due_date && task.due_date >= at.day && task.due_date <= at.horizon)) return false;

  if (filters.quiet && daysSince(task.touched_at ?? task.updated_at, at.now) < filters.quiet) return false;
  if (filters.waiting && daysSince(task.state_since, at.now) < filters.waiting) return false;
  if (filters.blocked !== undefined && at.blocked?.(task.id) !== filters.blocked) return false;
  if (filters.in_review !== undefined && at.inReview?.(task.state_id) !== filters.in_review) return false;
  if (filters.subtasks && at.openSubtasks?.(task.id) !== (filters.subtasks === 'open')) return false;

  return true;
}
