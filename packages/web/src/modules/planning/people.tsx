/**
 * Who is in a private project: the list, the way in and the way out.
 *
 * "Only invited members" was a choice in the settings long before anybody could
 * be invited. The list stands under the two settings it belongs to, who may see
 * the project and who leads it, and the same list opens over any screen from the
 * last row of a menu that offers people.
 */
import { useNavigate } from 'react-router-dom';
import type { ID } from '@kolibri/shared';
import { Avatar } from '../../kernel/design-system/ui/avatar';
import { Button } from '../../kernel/design-system/ui/button';
import { Icon } from '../../kernel/design-system/ui/icon';
import { MenuButton } from '../../kernel/design-system/ui/menu-button';
import { Sheet, useConfirm } from '../../kernel/design-system/ui/sheet';
import { useToast } from '../../kernel/design-system/ui/toast';
import { roleKey, useI18n, useT } from '../../kernel/i18n/i18n';
import { useCanWrite, useMe, useMembers, usePeople } from '../../kernel/identity/session';
import { peopleOf } from '../../kernel/identity/who-is-in';
import { list, useQuery, useRow } from '../../kernel/sync/store';
import { close, ifClosed, invite, openTasksOf, stays, takeOut } from './membership';

/** Asks before a project is closed, saying who will still be in it, and closes it. */
export function useClose(projectId: ID) {
  const { t, locale } = useI18n();
  const me = useMe();
  const known = usePeople();
  const project = useRow('project', projectId);
  const { confirm, dialog } = useConfirm();
  const named = (ids: ID[]) => new Intl.ListFormat(locale, { type: 'conjunction' })
    .format(ids.map((id) => (id === me ? `${known.get(id)?.name ?? ''} (${t('people.you')})` : known.get(id)?.name ?? t('common.someone'))));
  const ask = async (): Promise<void> => {
    const { inside, losing } = ifClosed(projectId, me);
    const message = [
      t('people.closeNames', { names: named(inside) }),
      losing.length ? t('people.closeLosing', { count: losing.length, names: named(losing) }) : '',
    ].filter(Boolean).join(' ');
    if (await confirm(message, t('people.close'), t('people.closeTitle', { project: project?.name ?? '' }))) close(projectId, me);
  };
  return { ask, dialog };
}

export function ProjectPeople({ projectId, onLeft }: { projectId: ID; onLeft?: () => void }) {
  const t = useT();
  const me = useMe();
  const navigate = useNavigate();
  const toast = useToast();
  const canWrite = useCanWrite();
  const members = useMembers();
  const known = usePeople();
  const project = useRow('project', projectId);
  const { confirm, dialog } = useConfirm();
  const inside = useQuery(() => peopleOf(projectId), [projectId]);
  const roles = useQuery(() => new Map(list('member', (row) => row.workspace_id === project?.workspace_id).map((row) => [row.user_id, row.role])), [project?.workspace_id]);
  // Read again with every change to the rows it asks about, or a button would stay grey after somebody was invited.
  const held = useQuery(() => new Map([...inside].map((id) => [id, stays(projectId, id)])), [projectId, inside]);
  if (!project) return null;
  if (project.visibility !== 'private') return <p className="m-0 text-body text-soft">{t('people.everybody')}</p>;

  const missing = members.filter((member) => !inside.has(member.id));
  const nameOf = (id: ID): string => known.get(id)?.name ?? t('people.somebodyGone');
  const people = [...inside].sort((a, b) => Number(!roles.has(a)) - Number(!roles.has(b)) || nameOf(a).localeCompare(nameOf(b)));

  const leave = async (id: ID): Promise<void> => {
    const own = id === me;
    const open = openTasksOf(projectId, id);
    const message = own ? t('people.leaveBody', { project: project.name }) : [
      t('people.takeOutBody', { name: nameOf(id), project: project.name }), open ? t('people.openTasks', { count: open, name: nameOf(id) }) : '',
    ].filter(Boolean).join(' ');
    const title = own ? t('people.leaveName', { project: project.name }) : t('people.takeOutName', { name: nameOf(id) });
    if (!(await confirm(message, own ? t('people.leave') : t('people.takeOut'), title))) return;
    takeOut(projectId, id);
    // Nothing on this screen is theirs any more.
    if (own) { onLeft?.(); navigate('/'); }
  };

  return (
    <div>
      <p className="mb-2 mt-0 text-label text-muted">{t('people.only')}</p>
      {/* Before the list: it is what somebody comes for, and the first thing the keyboard is on in the sheet, where the other is "Leave". */}
      {canWrite && (
        <MenuButton
          className="mb-2" variant="secondary" size="sm" search
          empty={missing.length ? undefined : t('people.allIn')}
          items={missing.map((member) => ({
            id: member.id, label: member.name, hint: roles.get(member.id) === 'guest' ? t(roleKey('guest')) : undefined,
            icon: <Avatar user={member} size={20} />,
            // Five people are one visit to the list. Whoever was chosen is gone from it, and stands in the one behind.
            keepOpen: true,
            onSelect: () => { invite(projectId, member.id); toast(t('people.invited', { name: member.name })); },
          }))}
        >
          <Icon name="plus" size={14} /> {t('people.invite')}
        </MenuButton>
      )}
      <ul className="m-0 list-none divide-y divide-line rounded border border-line bg-raised p-0" aria-label={t('people.title')}>
        {people.map((id) => {
          const why = held.get(id);
          const role = roles.get(id);
          return (
            <li key={id} className="flex min-h-11 items-center gap-2.5 px-3 py-1.5">
              <Avatar user={known.get(id)} size={24} />
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className="truncate text-body">{nameOf(id)}{id === me ? ` (${t('people.you')})` : ''}</span>
                  {project.lead_id === id && <span className="flex-none text-label text-muted">{t('project.lead')}</span>}
                  {role === 'guest' && <span className="flex-none text-label text-muted">{t(roleKey('guest'))}</span>}
                </span>
                {!role && <span className="block text-label text-muted">{t('people.gone')}</span>}
                {canWrite && why && <span className="block text-label text-muted">{t(why === 'last' ? 'people.whyLast' : 'people.whyLead')}</span>}
              </span>
              {canWrite && !why && (
                <Button variant="ghost" size="sm" className="flex-none" onClick={() => void leave(id)}>
                  {id === me ? t('people.leave') : t('people.takeOut')}
                  {id !== me && <span className="sr-only">{nameOf(id)}</span>}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {dialog}
    </div>
  );
}

/** The same list over whatever is on the screen, for somebody who did not find a name there. */
export function PeopleSheet({ projectId, onClose }: { projectId: ID; onClose: () => void }) {
  const t = useT();
  const project = useRow('project', projectId);
  if (!project) return null;
  return (
    <Sheet title={t('people.sheet', { project: project.name })} onClose={onClose}>
      <ProjectPeople projectId={projectId} onLeft={onClose} />
    </Sheet>
  );
}
