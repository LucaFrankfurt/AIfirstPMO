/**
 * Who has to stay in a private project.
 *
 * Nobody outside such a project can open it, an administrator included, and
 * nobody outside can let themselves in. So the last person in it who may invite
 * others cannot go: the project and everything in it would be out of
 * everybody's reach. And whoever leads it is in it, because a lead who cannot
 * open the project is told of nothing and can hand it to nobody.
 *
 * Asked by the screen before it offers the way out, and by the server when the
 * change arrives: two people may each have taken the other out on a train.
 */
import type { ID, WorkspaceRole } from '../../kernel/registry/types.ts';

export interface PersonIn { id: ID; role: WorkspaceRole }

/**
 * Why this person cannot be taken out, or null when they can.
 *
 * `people` are the ones in the project who are still in the workspace. Somebody
 * who has left it opens nothing any more, so they hold nothing either: they can
 * always be taken out, and they do not count as somebody who is left.
 */
export function whyStays(people: readonly PersonIn[], leadId: ID | null | undefined, id: ID): 'last' | 'lead' | null {
  if (!people.some((person) => person.id === id)) return null;
  if (!people.some((person) => person.id !== id && person.role !== 'guest')) return 'last';
  return leadId === id ? 'lead' : null;
}
