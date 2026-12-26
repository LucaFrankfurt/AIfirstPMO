/** What is not finished, and what waits for it, worked out from the mirror. */
import { isDoneGroup, waitOf, type Task } from '@kolibri/shared';
import { byId, list } from '../../kernel/sync/store';

/** Tasks that count as finished although they do not stand there yet: what is about to finish them asks. */
type Finishing = ReadonlySet<string>;

const open = (task: Task | undefined, finishing?: Finishing): boolean =>
  !!task && !task.archived && !finishing?.has(task.id) && !isDoneGroup(byId('state', task.state_id)?.group_key);

/** Every task something unfinished stands in front of. */
export function blockedTasks(finishing?: Finishing): Set<string> {
  const blocked = new Set<string>();
  for (const relation of list('relation')) {
    const wait = waitOf(relation);
    if (wait && open(byId('task', wait.blocker), finishing)) blocked.add(wait.waiting);
  }
  return blocked;
}

/** Every task with a part that is not finished. */
export function parentsOfOpen(finishing?: Finishing): Set<string> {
  const parents = new Set<string>();
  for (const task of list('task', (row) => !!row.parent_id)) if (open(task, finishing)) parents.add(String(task.parent_id));
  return parents;
}
