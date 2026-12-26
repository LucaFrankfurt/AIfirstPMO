/** What is not finished, and what waits for it, worked out from the mirror. */
import { isDoneGroup, waitOf, type Task } from '@kolibri/shared';
import { byId, list } from '../../kernel/sync/store';

const open = (task: Task | undefined): boolean =>
  !!task && !task.archived && !isDoneGroup(byId('state', task.state_id)?.group_key);

/** Every task something unfinished stands in front of. */
export function blockedTasks(): Set<string> {
  const blocked = new Set<string>();
  for (const relation of list('relation')) {
    const wait = waitOf(relation);
    if (wait && open(byId('task', wait.blocker))) blocked.add(wait.waiting);
  }
  return blocked;
}

/** Every task with a part that is not finished. */
export function parentsOfOpen(): Set<string> {
  const parents = new Set<string>();
  for (const task of list('task', (row) => !!row.parent_id)) if (open(task)) parents.add(String(task.parent_id));
  return parents;
}
