/**
 * The lists somebody cleans up from: nobody on it, stuck, blocked, waiting for
 * a review, late.
 *
 * Each is a `Filters` value and nothing more. That is what makes the number on
 * a dashboard tile, the rows on the screen it opens and what an assistant is
 * answered the same number: there is one question, written here, and the one
 * function that answers questions of that kind (`viewFilter`). A count worked
 * out beside the list it belongs to is right until one of the two is changed.
 *
 * What the filters leave to the caller is the pile they are asked of, which is
 * the same for all five: work that is open, in the projects somebody may look
 * into, without the projects that have been put away.
 */
import type { Filters, ID, StateGroup, Task } from '../../kernel/registry/types.ts';
import { byDueDate } from './due.ts';
import { isReviewColumn } from './review.ts';

export const WORK_LISTS = ['unassigned', 'stuck', 'blocked', 'review', 'overdue'] as const;
export type WorkList = (typeof WORK_LISTS)[number];

/** Work somebody has begun and nobody has touched for this many days is stuck. */
export const STUCK_DAYS = 14;

/**
 * What one of the lists asks.
 *
 * `states` is every column the reader has: which of them hold work that waits
 * for a review is read off their names, since nothing else says it.
 */
export function workList(list: WorkList, states: { id: ID; name: string; group_key?: StateGroup | null }[]): Filters {
  switch (list) {
    case 'unassigned': return { assignee: [''] };
    case 'stuck': return { group: ['started'], quiet: STUCK_DAYS };
    case 'blocked': return { blocked: true };
    case 'overdue': return { due: 'overdue' };
    case 'review': {
      const waiting = states.filter((state) => isReviewColumn({ name: state.name, group_key: state.group_key ?? null })).map((state) => state.id);
      // An empty list asks nothing, and nothing asked is every task there is.
      // The empty answer is the one no task gives: they all have a column.
      return { state: waiting.length ? waiting : [''] };
    }
  }
}

/** What a person last touched longest ago first: the end of a pile to start at. A row from before that was kept has only its last change. */
export const byUntouched = (a: Pick<Task, 'id' | 'touched_at' | 'updated_at'>, b: Pick<Task, 'id' | 'touched_at' | 'updated_at'>): number =>
  (a.touched_at ?? a.updated_at) - (b.touched_at ?? b.updated_at) || (a.id < b.id ? -1 : 1);

/** The order one of the lists is read in, on a tile and over MCP: late work by its date, everything else by how long it has lain there. */
export const workListOrder = (list: WorkList): (a: Task, b: Task) => number => (list === 'overdue' ? byDueDate : byUntouched);

export const isWorkList = (word: unknown): word is WorkList => (WORK_LISTS as readonly unknown[]).includes(word);
