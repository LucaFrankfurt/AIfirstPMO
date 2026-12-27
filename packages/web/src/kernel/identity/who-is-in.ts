/**
 * Who can open a project, as far as this device knows.
 *
 * Everybody in the workspace, or in a private project the people on its list —
 * `canSeeProject` on the server, which is the half that refuses. Asked by every
 * list that offers people for something in a project. It was written out in
 * five of them and missing from as many others, and those offered colleagues who
 * were never told and could not have opened what they were given.
 *
 * Apart from the hook in `project-people.tsx`, so that a test can read it.
 */
import type { ID, User } from '@kolibri/shared';
import { byId, list } from '../sync/store';

/** The ones among these projects that are not open to the whole workspace. */
export const closedOf = (projectIds: Iterable<ID>): ID[] =>
  [...new Set(projectIds)].filter((id) => byId('project', id)?.visibility === 'private');

/** Who is on the list of a private project. An open one has a list too, and it says nothing. */
export const peopleOf = (projectId: ID): Set<ID> =>
  new Set(list('projectMember', (row) => row.project_id === projectId).map((row) => row.user_id));

/** Those of these people who cannot open a project. */
export function outsideOf(people: ID[], projectId: ID): ID[] {
  if (!closedOf([projectId]).length) return [];
  const inside = peopleOf(projectId);
  return people.filter((id) => !inside.has(id));
}

/** Those of these people who can open every one of the projects. */
export function peopleIn(people: User[], projectIds: Iterable<ID>): User[] {
  const lists = closedOf(projectIds).map(peopleOf);
  return lists.length ? people.filter((person) => lists.every((inside) => inside.has(person.id))) : people;
}
