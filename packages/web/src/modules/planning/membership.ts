/**
 * Putting people into a private project and taking them out, on this device.
 *
 * Ordinary edits through the queue, so somebody can be invited on a train. What
 * the server would do or refuse is done and asked here first: it puts whoever
 * closes a project into it, and it lets nobody leave who is the last one there.
 *
 * Apart from the component, so that a test can read it.
 */
import { isDoneGroup, whyStays, type ID, type Member, type Task } from '@kolibri/shared';
import { peopleOf } from '../../kernel/identity/who-is-in';
import { create, remove, update } from '../../kernel/sync/mutations';
import { byId, list, together } from '../../kernel/sync/store';

export function invite(projectId: ID, userId: ID): void {
  if (!peopleOf(projectId).has(userId)) create('projectMember', { project_id: projectId, user_id: userId, role: 'member' });
}

/** Every row there is of them: two devices may each have written one, until the server has said which stays. */
export function takeOut(projectId: ID, userId: ID): void {
  const rows = list('projectMember', (row) => row.project_id === projectId && row.user_id === userId);
  together(() => { for (const row of rows) remove('projectMember', row.id); });
}

/** Whoever is on the project's list and still in its workspace. */
const presentIn = (projectId: ID): Member[] => {
  const inside = peopleOf(projectId);
  const workspace = byId('project', projectId)?.workspace_id;
  return list('member', (row) => row.workspace_id === workspace && inside.has(row.user_id));
};

/** Why somebody cannot be taken out, by the rule the server refuses with. */
export const stays = (projectId: ID, userId: ID): 'last' | 'lead' | null =>
  whyStays(presentIn(projectId).map((row) => ({ id: row.user_id, role: row.role })), byId('project', projectId)?.lead_id, userId);

const openTasks = (projectId: ID): Task[] =>
  list('task', (task) => task.project_id === projectId && !task.archived && !isDoneGroup(byId('state', task.state_id)?.group_key));

/** How many open tasks still have this name on them: they keep it, and somebody has to hand them on. */
export const openTasksOf = (projectId: ID, userId: ID): number =>
  openTasks(projectId).filter((task) => (task.assignees ?? []).includes(userId)).length;

/** And how many name them as the one to look at it. They keep it too, and nobody who can open them is asked. */
export const openReviewsOf = (projectId: ID, userId: ID): number =>
  openTasks(projectId).filter((task) => task.reviewer_id === userId).length;

/**
 * Who can still open a project once it is closed, and who is in the middle of something in it and cannot.
 *
 * An open project has a list of people too, and nobody looks at it: whoever
 * made the project is on it, and hardly anybody else. So the one who closes it
 * and the one who leads it count as well, whatever the list says.
 */
export function ifClosed(projectId: ID, me: ID): { inside: ID[]; losing: ID[] } {
  const project = byId('project', projectId);
  const present = new Set(list('member', (row) => row.workspace_id === project?.workspace_id).map((row) => row.user_id));
  const inside = [...new Set([me, project?.lead_id ?? me, ...peopleOf(projectId)])].filter((id) => present.has(id));
  const busy = new Set(openTasks(projectId).flatMap((task) => [...(task.assignees ?? []), ...(task.reviewer_id ? [task.reviewer_id] : [])]));
  return { inside, losing: [...busy].filter((id) => present.has(id) && !inside.includes(id)) };
}

/** The people first and the door after them, so that nobody is outside for as long as a sync takes. */
export function close(projectId: ID, me: ID): void {
  const { inside } = ifClosed(projectId, me);
  together(() => {
    for (const id of inside) invite(projectId, id);
    update('project', projectId, { visibility: 'private' });
  });
}
