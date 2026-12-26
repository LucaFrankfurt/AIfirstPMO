/**
 * The bar of actions for a selection.
 *
 * Separate from `selection.tsx` so the checkbox can be used by the row
 * components this file imports, without the two ending up in a cycle.
 */
import { useMemo } from 'react';
import type { Task } from '@kolibri/shared';
import { PRIORITIES, coversProject, labelApplies } from '@kolibri/shared';
import { priorityKey, useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { remove, restore } from '../../kernel/sync/mutations';
import { useChangeTasks } from './use-gate';
import { byId, list, useQuery } from '../../kernel/sync/store';
import { useMembers, useSession } from '../../kernel/identity/session';
import type { Selection } from '../../kernel/design-system/selection';
import { askable } from './review';
import { useLabels, useRefile, useStates } from './task-parts';
import { TaskExtras } from './task-extras';
import { Button } from '../../kernel/design-system/ui/button';
import { Avatar } from '../../kernel/design-system/ui/avatar';
import { Icon } from '../../kernel/design-system/ui/icon';
import { MenuButton, type MenuEntry, type MenuItem } from '../../kernel/design-system/ui/menu-button';
import { PriorityBars, StateDot } from '../../kernel/design-system/ui/marks';
import { useConfirm } from '../../kernel/design-system/ui/sheet';
import { useToast } from '../../kernel/design-system/ui/toast';

/**
 * The bar that appears once something is selected. Fixed to the bottom, above
 * the mobile tab bar, because that is where a thumb already is.
 */
export function SelectionBar({ selection, tasks }: { selection: Selection; tasks: Task[] }) {
  const t = useT();
  const toast = useToast();
  const { confirm, dialog } = useConfirm();
  const members = useMembers();
  const { workspaceId } = useSession();
  const refile = useRefile();
  const change = useChangeTasks();

  const selected = useMemo(() => tasks.filter((task) => selection.has(task.id)), [tasks, selection]);
  // One project, or several? Everything project-scoped hangs off this answer.
  const projectIds = new Set(selected.map((task) => task.project_id));
  const soleProject = projectIds.size === 1 ? [...projectIds][0] : undefined;

  const states = useStates(soleProject);
  // What a task may be given: not a label kept for the wiki (`labelApplies`).
  // What can be taken off is whatever the selection carries, whatever its
  // scope — a label switched to pages-only is still on the tasks it was on.
  const everyLabel = useLabels(soleProject);
  const labels = everyLabel.filter((label) => labelApplies(label, 'task'));
  const carried = everyLabel.filter((label) => selected.some((task) => (task.labels ?? []).includes(label.id)));
  const cycles = useQuery(
    () => (soleProject ? list('cycle', (cycle) => coversProject(cycle, soleProject)) : []),
    [soleProject],
  );
  /*
   * Where the selection could go — and the one menu here that does *not* need
   * the rows to share a project. State, labels and a cycle are a project's own
   * vocabulary and mean nothing across two; "file all of this over there" is
   * the same instruction whatever the rows start out as, and a mixed selection
   * is exactly when somebody is tidying up.
   *
   * The project they are all already in is left out, the way the picker on one
   * task leaves out its own. Across two there is no such project to leave out,
   * and then every one of them is a real destination for something here.
   */
  const targets = useQuery(
    () => list('project', (project) => project.workspace_id === workspaceId
      && !project.archived && !project.is_container && project.id !== soleProject)
      .sort((a, b) => a.name.localeCompare(b.name)),
    [workspaceId, soleProject],
  );

  // Whoever can open all of it: one person, however many projects.
  const inProjects = [...projectIds].sort().join();
  const reviewers = useQuery(() => askable(members, inProjects ? inProjects.split(',') : []), [members, inProjects]);

  if (!selected.length) return null;

  /**
   * One change to all of them, one line that says so, one way back.
   *
   * Only deleting and archiving could be taken back, on the reasoning that
   * those are the two that lose something. A bar over forty rows loses more by
   * a slip than either: one wrong tap and forty tasks have an owner, a column
   * or a cycle nobody chose, with what they had before written down nowhere.
   * `updateTasks` writes it down.
   */
  const applyToAll = (
    patch: Record<string, unknown> | ((task: Task) => Record<string, unknown>),
    message: TranslationKey = 'select.applied',
    names: Record<string, string> = {},
  ) => {
    // Nothing is said when they were all that already, and there is nothing to
    // undo. What a column would not have stays where it is.
    change(selected, patch, (count) => t(message, { ...names, count }));
    selection.clear();
  };

  const count = selected.length;

  /*
   * What the whole selection already holds, marked the way a single task's
   * picker marks it — and only when *every* row holds it, the same rule the
   * page bulk bar keeps: a mark that meant "some of them" would be one
   * nobody could act on, and five tasks in three states have no current state.
   */
  const all = (holds: (task: Task) => boolean): boolean => selected.every(holds);

  const stateItems: MenuItem[] = states.map((state) => ({
    id: state.id,
    label: state.name,
    icon: <StateDot group={state.group_key} color={state.color} />,
    selected: all((task) => task.state_id === state.id),
    onSelect: () => applyToAll({ state_id: state.id }),
  }));

  const priorityItems: MenuItem[] = PRIORITIES.map((priority) => ({
    id: priority,
    label: t(priorityKey(priority)),
    icon: <PriorityBars priority={priority} />,
    selected: all((task) => task.priority === priority),
    onSelect: () => applyToAll({ priority }),
  }));

  /*
   * Adding and replacing, as two drawers with the harmless one first.
   *
   * There was one list, and choosing from it replaced whoever was on the tasks.
   * That is the right word for handing work over and the wrong one for joining
   * it, and the menu never said which it meant: somebody adding a reviewer to
   * ten tasks took ten people off them.
   */
  const peopleItems = (
    way: string, holds: (task: Task, id: string) => boolean, after: (task: Task, id: string) => string[],
  ): MenuItem[] => members.map((member) => ({
    // Told apart, because a search lays both drawers out in one list.
    id: `${way}-${member.id}`,
    label: member.name,
    icon: <Avatar user={member} size={18} />,
    selected: all((task) => holds(task, member.id)),
    onSelect: () => applyToAll((task) => ({ assignees: after(task, member.id) })),
  }));
  const assigneeItems: MenuEntry[] = [
    {
      id: 'add',
      label: t('select.addAssignee'),
      icon: <Icon name="plus" size={14} />,
      search: members.length > 8,
      items: peopleItems(
        'add',
        (task, id) => (task.assignees ?? []).includes(id),
        (task, id) => [...new Set([...(task.assignees ?? []), id])],
      ),
    },
    {
      id: 'replace',
      label: t('select.replaceAssignees'),
      icon: <Icon name="users" size={14} />,
      search: members.length > 8,
      items: peopleItems(
        'replace',
        (task, id) => task.assignees?.length === 1 && task.assignees[0] === id,
        (_task, id) => [id],
      ),
    },
    {
      id: 'none', section: t('select.clearSection'), label: t('select.unassign'),
      selected: all((task) => !(task.assignees ?? []).length),
      onSelect: () => applyToAll({ assignees: [] }),
    },
  ];

  /*
   * Two drawers, because this menu listed every label *twice* — once to add and
   * once to take away. A workspace with sixty-four of them opened a menu of a
   * hundred and twenty-eight rows, where the second half was the first half
   * again and the only thing saying so was a heading that had scrolled past.
   */
  const labelItems: MenuEntry[] = [
    {
      id: 'add',
      label: t('select.addLabelSection'),
      icon: <Icon name="plus" size={14} />,
      search: labels.length > 8,
      items: labels.map((label) => ({
        id: label.id,
        label: label.name,
        onSelect: () => applyToAll((task) => ({ labels: [...new Set([...(task.labels ?? []), label.id])] })),
      })),
    },
    {
      id: 'remove',
      label: t('select.removeLabelSection'),
      icon: <Icon name="close" size={14} />,
      search: carried.length > 8,
      items: carried.map((label) => ({
        id: `remove-${label.id}`,
        label: label.name,
        onSelect: () => applyToAll((task) => ({ labels: (task.labels ?? []).filter((id) => id !== label.id) })),
      })),
    },
  ];

  const cycleItems: MenuItem[] = [
    ...cycles.map((cycle) => ({
      id: cycle.id,
      label: cycle.name,
      selected: all((task) => task.cycle_id === cycle.id),
      onSelect: () => applyToAll({ cycle_id: cycle.id }),
    })),
    {
      id: 'none', section: t('select.clearSection'), label: t('select.noCycle'),
      selected: all((task) => !task.cycle_id),
      onSelect: () => applyToAll({ cycle_id: null }),
    },
  ];

  return (
    <>
      <div className="selection-bar" role="region" aria-label={t('select.barLabel')}>
        <span className="count">{t('select.count', { count })}</span>

        <TaskExtras tasks={selected} show={2} />

        {/* Each is named out loud as well as in words: on a phone the words are
            hidden and a row of icons is what is left, which a screen reader
            read as "button, button, button". */}
        {soleProject ? (
          <>
            <MenuButton variant="secondary" size="sm" label={t('task.state')} items={stateItems} search={states.length > 8}>
              <StateDot /> <span className="hide-sm">{t('task.state')}</span>
            </MenuButton>
            <MenuButton variant="secondary" size="sm" label={t('task.labels')} items={labelItems} search={labels.length > 8}>
              <Icon name="tag" size={14} /> <span className="hide-sm">{t('task.labels')}</span>
            </MenuButton>
            {cycles.length > 0 && (
              <MenuButton variant="secondary" size="sm" label={t('task.cycle')} items={cycleItems}>
                <Icon name="cycle" size={14} /> <span className="hide-sm">{t('task.cycle')}</span>
              </MenuButton>
            )}
          </>
        ) : (
          // Saying why is better than an action that silently does nothing.
          <span className="text-muted hide-sm text-label">{t('select.mixedProjects')}</span>
        )}

        <MenuButton variant="secondary" size="sm" label={t('task.priority')} items={priorityItems}>
          <Icon name="bolt" size={14} /> <span className="hide-sm">{t('task.priority')}</span>
        </MenuButton>
        <MenuButton variant="secondary" size="sm" label={t('task.assignees')} items={assigneeItems} search={members.length > 8}>
          <Icon name="users" size={14} /> <span className="hide-sm">{t('task.assignees')}</span>
        </MenuButton>
        {targets.length > 0 && (
          <MenuButton
            variant="secondary" size="sm"
            search={targets.length > 8}
            title={t('select.moveToProject')}
            items={targets.map((project) => ({
              id: project.id,
              label: project.name,
              onSelect: () => { refile(selected.map((task) => task.id), project.id); selection.clear(); },
            }))}
          >
            <Icon name="folder" size={14} /> <span className="hide-sm">{t('task.project')}</span>
          </MenuButton>
        )}

        <MenuButton
          variant="ghost" size="iconSm"
          title={t('common.more')}
          label={t('common.moreActions')}
          items={[
            {
              id: 'ask-review',
              label: t('task.askReview'),
              icon: <Icon name="eye" size={14} />,
              search: reviewers.length > 8,
              items: [
                ...reviewers.map((member) => ({
                  id: `review-${member.id}`,
                  label: member.name,
                  icon: <Avatar user={member} size={18} />,
                  selected: all((task) => task.reviewer_id === member.id),
                  onSelect: () => applyToAll({ reviewer_id: member.id }, 'select.asked', { name: member.name }),
                })),
                {
                  id: 'review-none', section: t('select.clearSection'), label: t('common.nobody'),
                  selected: all((task) => !task.reviewer_id),
                  onSelect: () => applyToAll({ reviewer_id: null }),
                },
              ],
            },
            {
              id: 'archive',
              label: t('action.archive'),
              icon: <Icon name="archive" size={14} />,
              onSelect: () => applyToAll({ archived: 1 }, 'select.archived'),
            },
            {
              id: 'unarchive',
              label: t('action.unarchive'),
              onSelect: () => applyToAll({ archived: 0 }),
            },
            {
              id: 'delete',
              label: t('action.delete'),
              danger: true,
              icon: <Icon name="trash" size={14} />,
              onSelect: async () => {
                if (!(await confirm(t('select.deleteConfirm', { count })))) return;
                const ids = selected.map((task) => task.id);
                for (const id of ids) remove('task', id);
                toast(t('select.deleted', { count }), {
                  label: t('action.undo'),
                  run: () => { for (const id of ids) restore('task', id); },
                });
                selection.clear();
              },
            },
          ]}
        >
          <Icon name="dots" size={15} />
        </MenuButton>

        <Button variant="ghost" size="sm" onClick={selection.clear}>{t('select.clear')}</Button>
      </div>
      {dialog}
    </>
  );
}

/** The tasks a selection refers to, for a caller that only has ids. */
export const selectedTasks = (selection: Selection): Task[] =>
  [...selection.ids].map((id) => byId('task', id)).filter(Boolean) as Task[];
