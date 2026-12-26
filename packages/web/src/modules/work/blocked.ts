/**
 * What each task is waiting for, said on its row and its card.
 *
 * Only the task pane and the timeline knew. On a board and in every list, work
 * that could not move looked like work nobody had got round to.
 *
 * One pass over the links for the whole app, not one per row: `query` keeps an
 * answer by the selector it was asked with, and every caller here hands it the
 * same function. A list of two hundred rows reads the links once, and again
 * only when a link, a task or a column has changed.
 */
import { isDoneGroup, waitOf, type Task } from '@kolibri/shared';
import { byId, list, useQuery } from '../../kernel/sync/store';

/** The open blockers of every task that has one, by key, lowest number first. */
export function openBlockers(): Map<string, string[]> {
  const found = new Map<string, Set<string>>();
  for (const link of list('relation')) {
    const wait = waitOf(link);
    const blocker = wait && byId('task', wait.blocker);
    // No row for it: finished with and purged, or in a project this person is
    // not on, which is not theirs to be told about here.
    if (!wait || !blocker || isDoneGroup(byId('state', blocker.state_id)?.group_key)) continue;
    if (!found.has(wait.waiting)) found.set(wait.waiting, new Set());
    found.get(wait.waiting)!.add(blocker.identifier);
  }
  return new Map([...found].map(([id, keys]) =>
    [id, [...keys].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))]));
}

/** One by name and the rest as a number: three keys on a row were paid for by the title. */
export const shortened = (keys: string[]): string =>
  keys.length > 1 ? `${keys[0]} +${keys.length - 1}` : keys[0];

/** What this task waits for, or nothing — finished work waits for nobody. */
export function useBlockedBy(task: Task): string | null {
  const blockers = useQuery(openBlockers).get(task.id);
  return blockers && !isDoneGroup(byId('state', task.state_id)?.group_key) ? shortened(blockers) : null;
}
