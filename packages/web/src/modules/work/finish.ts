/**
 * Finishing a task from the notification about it, and taking that back.
 *
 * The inbox had one button, "Done", with a tick on it. It marked the
 * notification read. Under "API-5 is due tomorrow" that is a different promise
 * from the one it reads as — in German it was the name of the finished column,
 * to the letter — so people pressed it and believed the task closed, and the
 * one reminder there is went with it. The button says what it does now, and
 * this is the action it was mistaken for.
 *
 * A `.ts` file on its own so a test can drive it over the local mirror.
 */
import { isDoneGroup, mayEnter, type Notification, type State, type Task } from '@kolibri/shared';
import { byOrder, markNotificationRead, update } from '../../kernel/sync/mutations';
import { byId, list } from '../../kernel/sync/store';

/** The notifications about work somebody still has to do. */
const TO_BE_DONE = new Set(['assigned', 'due_soon', 'overdue']);

/**
 * The column finishing this would move its task to, or nothing when there is
 * nothing to offer: a line of a page rather than a task, a task already over, or
 * a project whose finished columns this person may not move work into.
 *
 * The first finished column of the project, in the board's order. Not a dropped
 * one — "finish" is not "give up on", and both count as no longer open.
 */
export function finishedColumnFor(notification: Notification, role: string | undefined): State | undefined {
  if (!TO_BE_DONE.has(notification.kind) || !role || role === 'guest') return undefined;
  const task = byId('task', notification.task_id);
  if (!task || task.archived || isDoneGroup(byId('state', task.state_id)?.group_key)) return undefined;
  return list('state', (state) => state.project_id === task.project_id
    && state.group_key === 'completed' && mayEnter(state.allowed_roles, role)).sort(byOrder)[0];
}

/** Moves the task and puts the notification away. Returns the undo, which brings both back. */
export function finishFrom(notification: Notification, task: Task, column: State): () => void {
  const from = task.state_id;
  update('task', task.id, { state_id: column.id });
  markNotificationRead(notification.id);
  return () => {
    // Only while it is still where this put it: a task moved on since then is
    // somebody's decision and not part of the slip being taken back.
    if (byId('task', task.id)?.state_id === column.id) update('task', task.id, { state_id: from });
    markNotificationRead(notification.id, false);
  };
}
