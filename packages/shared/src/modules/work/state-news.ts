/**
 * Which change of column is news to somebody other than whoever made it.
 *
 * A team moves cards a dozen times a day, and a notice for each would be one
 * nobody reads. Three moves are different, because each ends or reverses
 * something somebody else is counting on: the work is **finished**, it was
 * **dropped**, or it was **sent back**. Everything else is a card moving on
 * the way it was always going to.
 *
 * Here rather than in the notifications module because "sent back" is a claim
 * about a project's columns and nothing about bells: whatever else wants to
 * ask it — a rule, a report — has to get the same answer.
 */
import { compareOrder } from '../../kernel/registry/order.ts';
import { STATE_GROUPS, isDoneGroup, type StateGroup } from '../../kernel/registry/types.ts';

/** As much of a column as the question needs. */
export interface Column {
  group_key: string | null | undefined;
  sort_order: string | null | undefined;
}

export type StateNews = 'finished' | 'dropped' | 'sent_back';

/**
 * Whether a move puts open work back a step.
 *
 * The columns of a project stand in one line: by group first — backlog, to do,
 * in progress, done — and by their own order inside a group, which is what
 * tells "In Review" from the "In Progress" before it. Back is towards the
 * start of that line, and the column it lands in is an open one.
 *
 * Out of *Done* counts: a finished task that is opened again came back, and
 * whoever finished it is the person to tell. Out of *Cancelled* does not —
 * dropped work stands outside the line, so picking it up again is neither
 * forwards nor back.
 */
export function isSentBack(from: Column | null | undefined, to: Column | null | undefined): boolean {
  if (!from || !to || isDoneGroup(to.group_key) || from.group_key === 'cancelled') return false;
  const was = STATE_GROUPS.indexOf(from.group_key as StateGroup);
  const is = STATE_GROUPS.indexOf(to.group_key as StateGroup);
  if (was < 0 || is < 0) return false;
  if (was !== is) return is < was;
  return compareOrder(String(to.sort_order ?? ''), String(from.sort_order ?? '')) < 0;
}

/** What a task's move from one column to another is news of, if anything. */
export function stateNews(from: Column | null | undefined, to: Column | null | undefined): StateNews | null {
  if (!from || !to) return null;
  // Entering the group, not the column: from "Done" to "Released" is one
  // finish, told once.
  if (to.group_key === 'completed') return from.group_key === 'completed' ? null : 'finished';
  if (to.group_key === 'cancelled') return from.group_key === 'cancelled' ? null : 'dropped';
  return isSentBack(from, to) ? 'sent_back' : null;
}
