/**
 * The people a list may offer for something in a project, and the way to more.
 *
 * In a private project those are the ones who are in it. Whoever is missing is
 * not hidden without a word: the last row invites somebody, for everybody who
 * may, and opens the people of the project over whatever is on the screen. A
 * task half written behind it stays as it is.
 */
import type { ComponentProps } from 'react';
import type { ID, User } from '@kolibri/shared';
import { Select } from '../design-system/ui/field';
import { Icon } from '../design-system/ui/icon';
import type { MenuItem } from '../design-system/ui/menu-button';
import { useToast } from '../design-system/ui/toast';
import { useI18n, useT } from '../i18n/i18n';
import { byId, useQuery } from '../sync/store';
import { useCanWrite, useMembers, usePeople } from './session';
import { closedOf, outsideOf, peopleIn } from './who-is-in';

/** Asks the shell for the people of a project, which hosts them the way it hosts a new task. */
export const PEOPLE_EVENT = 'kolibri:people';
const openPeople = (projectId: ID): void => { window.dispatchEvent(new CustomEvent(PEOPLE_EVENT, { detail: projectId })); };

export interface ProjectPeople {
  /** Whoever can open every one of the projects. */
  people: User[];
  /** The last row, or none: in an open project, for a guest, and where it would not be clear which project is meant. */
  invite: MenuItem[];
}

export function useProjectPeople(projects: ID | null | undefined | Iterable<ID>): ProjectPeople {
  const t = useT();
  const members = useMembers();
  const canWrite = useCanWrite();
  // A string is one project, and joined so that a list built on every render is the same question.
  const ids = projects == null ? '' : typeof projects === 'string' ? projects : [...projects].sort().join();
  const people = useQuery(() => peopleIn(members, ids ? ids.split(',') : []), [members, ids]);
  const closed = useQuery(() => closedOf(ids ? ids.split(',') : []).join(), [ids]);
  return {
    people,
    invite: canWrite && closed && !closed.includes(',') ? [{
      id: 'invite', label: t('people.inviteRow'), always: true,
      // As wide as the faces above it, so that the words stand in one line.
      icon: <span className="inline-flex w-5 flex-none justify-center"><Icon name="plus" size={14} /></span>, onSelect: () => openPeople(closed),
    }] : [],
  };
}

/**
 * Says that somebody cannot be given work in a project, where a list could not
 * leave them out: a lane that holds the tasks of several projects takes any card
 * that is dropped on it, and a template may go to another project than the one
 * its task was written in. The way to invite them is on the message.
 */
export function useTurnedAway(): (who: ID | ID[], projectId: ID) => boolean {
  const { t, locale } = useI18n();
  const toast = useToast();
  const known = usePeople();
  const canWrite = useCanWrite();
  return (who, projectId) => {
    const names = outsideOf([who].flat(), projectId).map((id) => known.get(id)?.name ?? t('common.someone'));
    if (!names.length) return false;
    toast(
      t('people.cannotHave', { count: names.length, names: new Intl.ListFormat(locale, { type: 'conjunction' }).format(names), project: byId('project', projectId)?.name ?? '' }),
      canWrite ? { label: t('people.invite'), run: () => openPeople(projectId) } : undefined,
    );
    return true;
  };
}

/** No id looks like this, so the row that invites is told from the people above it. */
const INVITE = ':invite';

/**
 * One person for something in a project, in a form.
 *
 * Somebody who is chosen and has since left the project stays in the list and is
 * called that. A select that did not know them would stand on "nobody", which is
 * not what is stored.
 */
export function PersonSelect({ projectId, value, nobody, onChange, ...rest }: Omit<ComponentProps<typeof Select>, 'value' | 'onChange' | 'children'> & {
  projectId: ID | null | undefined; value: ID | null | undefined; nobody: string; onChange: (id: ID | null) => void;
}) {
  const t = useT();
  const known = usePeople();
  const { people, invite } = useProjectPeople(projectId);
  const outside = value && !people.some((person) => person.id === value) ? known.get(value) : undefined;
  return (
    <Select
      {...rest} value={value ?? ''}
      onChange={(event) => { if (event.target.value === INVITE) invite[0]?.onSelect?.(); else onChange(event.target.value || null); }}
    >
      <option value="">{nobody}</option>
      {people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
      {outside && <option value={outside.id}>{`${outside.name} (${t('people.notIn')})`}</option>}
      {invite.map((row) => <option key={row.id} value={INVITE}>{t('people.inviteRow')}</option>)}
    </Select>
  );
}
