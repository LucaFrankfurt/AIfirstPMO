/**
 * What a filter asks about that the task itself does not carry, answered from
 * the mirror.
 *
 * One place, because three ask it: the list on a screen, a rule deciding
 * whether its button belongs on a task, and the counts on the tiles. The
 * server has its own reading of the same questions in `automation/facts.ts`;
 * the answers have to be the same, and `viewFilter` is what both hand them to.
 */
import { addDays, fieldValueId, isDoneGroup, waitOf, type Task, type ViewLookup } from '@kolibri/shared';
import { HORIZON_DAYS, today } from '../../kernel/design-system/format';
import { now } from '../../kernel/sync/clock';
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

/** The sets are worked out when first asked: most filters never do. */
export function viewLookup(): ViewLookup {
  const day = today();
  let blocked: Set<string> | null = null;
  let parents: Set<string> | null = null;
  return {
    day,
    horizon: addDays(day, HORIZON_DAYS),
    now: now(),
    groupOf: (stateId) => byId('state', stateId)?.group_key,
    kindOf: (fieldId) => byId('field', fieldId)?.kind,
    answerTo: (taskId, fieldId) => byId('fieldValue', fieldValueId(taskId, fieldId))?.value,
    blocked: (taskId) => (blocked ??= blockedTasks()).has(taskId),
    openSubtasks: (taskId) => (parents ??= parentsOfOpen()).has(taskId),
  };
}
