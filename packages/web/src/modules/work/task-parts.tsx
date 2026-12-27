import { Fragment, type ReactNode } from 'react';
import { useBlockedBy } from './blocked';
import { useCardFacts } from './card-facts';
import { useOpenReview } from './review';
import { columnsOf, headings } from './choices';
import { movedSentence } from './refile';
import {
  relocate,
  labelApplies,
  PRIORITIES, ancestry, coversProject, descendants, fieldKeys, isDoneGroup, mayEnter,
  type Cycle, type Filters, type Label, type Layout, type Module, type State, type Task,
} from '@kolibri/shared';
import { byId, list, listBy, useQuery } from '../../kernel/sync/store';
import { byOrder, followsParent, moveTasksToProject, remove, restore, toggleAssignee, toggleLabel, update, vocabularyOf } from '../../kernel/sync/mutations';
import { gate, gateSentence } from '../planning/needs';
import { useChangeTasks } from './use-gate';
import { dueClass, dueWord, shiftDay, shortDate, today } from '../../kernel/design-system/format';
import { useOpenedTask } from '../../kernel/design-system/navigation';
import { priorityKey, useI18n, useT, type Translate } from '../../kernel/i18n/i18n';
import { useProjectPeople } from '../../kernel/identity/project-people';
import { useCanWrite, useMemberMap, useMembers, useSession } from '../../kernel/identity/session';
import { EMPTY_SELECTION, SelectBox, useLongPressSelect, type Selection } from '../../kernel/design-system/selection';
import { cn } from '../../kernel/design-system/cn';
import { chipDot } from '../../kernel/design-system/ui/chip';
import { Avatar, AvatarStack } from '../../kernel/design-system/ui/avatar';
import { Icon } from '../../kernel/design-system/ui/icon';
import { MenuButton, type MenuItem } from '../../kernel/design-system/ui/menu-button';
import { PriorityBars, StateDot } from '../../kernel/design-system/ui/marks';
import { useConfirm } from '../../kernel/design-system/ui/sheet';
import { useToast } from '../../kernel/design-system/ui/toast';

/* ------------------------------------------------------------------ moving */

/**
 * Filing tasks under a different project, with the sentence that says so.
 *
 * One function for every way in, because they are the same act: dropping a
 * card on a project in the sidebar, choosing one from the card's own menu,
 * picking one in the sheet, and doing any of it to a whole selection. Only the
 * first of those is a drag, and it is the
 * one that reaches the fewest people — a phone has no HTML5 drag and a
 * keyboard has none at all, so a move that exists only for a mouse is a move
 * most of this app's screens cannot make. The board was also the only screen
 * that offered any of it: a task opened from a list, a table, a search, a
 * calendar or a pasted link had no way out of its project at all, which is
 * what `ProjectPicker` below is for.
 *
 * It says what happened out loud because the card leaves the board it was on:
 * a row vanishing with nothing said reads as a deletion. And it can be taken
 * back from the same line, whole — see `moveTasksToProject`. The two lists of
 * projects this hangs off are long and look alike, and what a wrong one cost
 * was a column, labels and a sprint to put back from memory.
 *
 * Answers with the tasks that moved, for a caller that has somewhere to go on
 * to.
 */
export function useRefile(): (taskIds: string[], projectId: string) => string[] {
  const { t, locale } = useI18n();
  const toast = useToast();
  return (taskIds, projectId) => {
    // The column each would land in there is asked as well. Of the ones that
    // were picked and not of their sub-tasks, which go where they go.
    const picked = taskIds.map((id) => byId('task', id)).filter((task): task is Task => !!task && task.project_id !== projectId);
    const asked = gate(picked, (task) => ({
      project_id: projectId, state_id: relocate(task, vocabularyOf(task.project_id), vocabularyOf(projectId), followsParent(task, projectId)).state_id,
    }));
    const moved = moveTasksToProject(asked.go.map((task) => task.id), projectId);
    const gated = gateSentence(asked, t, locale);
    // Nothing to say when nothing moved: picking the project a task is already
    // in is a no-op, not a failure.
    if (moved.ids.length) {
      const said = movedSentence(t, locale, taskIds, projectId, moved);
      toast(gated ? `${said.replace(/\.$/, '')}. ${gated}` : said, { label: t('action.undo'), run: moved.undo });
    } else if (gated) toast(gated);
    return moved.ids;
  };
}

/**
 * Deleting a task, with the sentence that says what happens to the rest.
 *
 * One function for the sheet's menu and the card's, for the reason `useRefile`
 * is one: they are the same act. The board had no way to delete at all — a
 * duplicate could only be cancelled, and then sat in every list, count and
 * search as work somebody decided not to do.
 *
 * The confirmation counts the sub-tasks because the one before it promised
 * they would be hidden, and nothing ever hid them: the server tombstones the
 * one row, and the children stay on the board with a parent that is gone.
 * They are not re-parented here either — `parent_id` still names the deleted
 * task, which is what puts them back under it when it is restored.
 *
 * The toast can take it back, because a menu row is one slip away from the row
 * beside it. Undo is a restore, the same write the trash makes.
 */
export function useDeleteTask(): { ask: (task: Task) => Promise<boolean>; dialog: ReactNode } {
  const t = useT();
  const toast = useToast();
  const { confirm, dialog } = useConfirm();
  const ask = async (task: Task) => {
    const children = list('task', (row) => row.parent_id === task.id).length;
    const message = children
      ? t('task.deleteConfirmSubtasks', { identifier: task.identifier, count: children })
      : t('task.deleteConfirm', { identifier: task.identifier });
    if (!(await confirm(message))) return false;
    remove('task', task.id);
    toast(t('task.deleted', { identifier: task.identifier }), {
      label: t('action.undo'),
      run: () => restore('task', task.id),
    });
    return true;
  };
  return { ask, dialog };
}

/** Where a task could go instead — every project that can hold one. */
export const useProjectTargets = (task: Task): { id: string; name: string }[] =>
  useQuery(
    () => list('project', (project) =>
      project.workspace_id === task.workspace_id
      && !project.archived && !project.is_container
      && project.id !== task.project_id)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((project) => ({ id: project.id, name: project.name })),
    [task.workspace_id, task.project_id],
  );

/* ----------------------------------------------------------------- lookups */

export const useStates = (projectId?: string | null): State[] =>
  useQuery(
    () => list('state', (s) => !projectId || s.project_id === projectId).sort(byOrder),
    [projectId],
  );

export const useLabels = (projectId?: string | null): Label[] =>
  useQuery(
    () => list('label', (l) => !l.project_id || !projectId || l.project_id === projectId).sort((a, b) => a.name.localeCompare(b.name)),
    [projectId],
  );

/**
 * The project's cycles, newest first — the order the cycles page itself uses,
 * because the one somebody wants to filter on is nearly always the one running
 * now or the one after it, and both are at that end.
 */
export const useCycles = (projectId?: string | null): Cycle[] =>
  useQuery(
    () => list('cycle', (c) => !projectId || coversProject(c, projectId))
      .sort((a, b) => (b.start_date ?? '').localeCompare(a.start_date ?? '') || a.name.localeCompare(b.name)),
    [projectId],
  );

export const useModules = (projectId?: string | null): Module[] =>
  useQuery(
    // Without a project, every module in the store; with one, the modules that
    // project works on — its own and the ones it shares.
    () => list('module', (m) => !projectId || coversProject(m, projectId)).sort(byOrder),
    [projectId],
  );

export const stateOf = (task: Task): State | undefined => byId('state', task.state_id);

/* ----------------------------------------------------------------- pickers */

export function StatePicker({ task, compact }: { task: Task; compact?: boolean }) {
  const t = useT();
  const states = useStates(task.project_id);
  const current = stateOf(task);
  const { role } = useSession();
  const change = useChangeTasks();
  // A column somebody may not move work into is not offered. The server refuses
  // it as well; this is so nobody has to find that out by being told no.
  const items: MenuItem[] = states.filter((state) => mayEnter(state.allowed_roles, role)).map((state) => ({
    id: state.id,
    label: state.name,
    // No heading per group: the drawing says it, and five headings over seven
    // rows — "Done" over "Done" — were most of the menu.
    icon: <StateDot group={state.group_key} color={state.color} />,
    selected: state.id === task.state_id,
    onSelect: () => change([task], { state_id: state.id }),
  }));
  return (
    <MenuButton items={items} variant="ghost" size={compact ? 'iconSm' : 'sm'} title={current?.name ?? t('task.state')}>
      <StateDot group={current?.group_key} color={current?.color} />
      {!compact && <span className="truncate">{current?.name ?? t('task.noState')}</span>}
    </MenuButton>
  );
}

export function PriorityPicker({ task, compact }: { task: Task; compact?: boolean }) {
  const t = useT();
  const items: MenuItem[] = PRIORITIES.map((priority) => ({
    id: priority,
    label: t(priorityKey(priority)),
    icon: <PriorityBars priority={priority} />,
    selected: priority === task.priority,
    onSelect: () => update('task', task.id, { priority }),
  }));
  return (
    <MenuButton items={items} variant="ghost" size={compact ? 'iconSm' : 'sm'} title={t(priorityKey(task.priority))}>
      <PriorityBars priority={task.priority} />
      {!compact && <span>{t(priorityKey(task.priority))}</span>}
    </MenuButton>
  );
}

export function AssigneePicker({ task, compact }: { task: Task; compact?: boolean }) {
  const t = useT();
  const members = useMembers();
  const { people: here, invite } = useProjectPeople(task.project_id);
  const assigned = new Set(task.assignees ?? []);
  // Whoever has the task and has since left the project stays in the list, or nobody could take them off it.
  const outside = members.filter((user) => assigned.has(user.id) && !here.includes(user));
  const items: MenuItem[] = [...[...here, ...outside].map((user) => ({
    id: user.id,
    label: user.name,
    hint: outside.includes(user) ? t('people.notIn') : undefined,
    selected: assigned.has(user.id),
    icon: <Avatar user={user} size={20} />,
    onSelect: () => toggleAssignee(task, user.id),
    // Two people on a task is one visit to the list, not two.
    keepOpen: true,
  })), ...invite];
  const people = (task.assignees ?? []).map((id) => members.find((m) => m.id === id)).filter(Boolean) as any[];
  return (
    <MenuButton items={items} search variant="ghost" size={compact ? 'iconSm' : 'sm'} title={t('task.assignees')}>
      {people.length ? <AvatarStack users={people} size={compact ? 18 : 20} /> : <Icon name="users" size={14} />}
      {!compact && <span className="truncate">{people.length ? people.map((p) => p.name).join(', ') : <span className="text-muted">{t('task.unassigned')}</span>}</span>}
    </MenuButton>
  );
}

export function LabelPicker({ task }: { task: Task }) {
  const t = useT();
  /*
   * The labels a task may be given — not one kept for the wiki (`labelApplies`)
   * — and whatever it already carries, so a label switched to pages-only after
   * it was put on a task can still be seen ticked here and taken off. The
   * chips and the board's grouping read `useLabels` unfiltered for that reason.
   */
  const all = useLabels(task.project_id);
  const labels = all.filter((label) => labelApplies(label, 'task') || (task.labels ?? []).includes(label.id));
  // Only the ones that still exist. A task keeps the id of a label that was
  // deleted out from under it — every other place that reads them resolves the
  // id and skips what is gone, and this counted the raw list instead. Delete a
  // label from the project settings and the button went on saying "1 Label"
  // over a menu with nothing ticked and a row of chips showing none.
  const applied = new Set(labels.filter((label) => (task.labels ?? []).includes(label.id)).map((label) => label.id));
  const items: MenuItem[] = labels.map((label) => ({
    id: label.id,
    label: label.name,
    selected: applied.has(label.id),
    icon: <span className={chipDot} style={{ background: label.color, width: 8, height: 8 }} />,
    onSelect: () => toggleLabel(task, label.id),
    keepOpen: true,
  }));
  return (
    <MenuButton items={items} search variant="ghost" size="sm" title={t('task.labels')} empty={t('task.noLabelsYet')}>
      {!applied.size && <Icon name="bolt" size={14} />}
      {/* Set: the labels themselves, not how many there are. */}
      {applied.size
        ? <span className="flex min-w-0 items-center gap-2"><LabelChips ids={[...applied]} projectId={task.project_id} /></span>
        : <span className="text-muted">{t('task.noLabels')}</span>}
    </MenuButton>
  );
}

/**
 * What this task sits under.
 *
 * A task sheet has always listed its sub-tasks and never said what it was a
 * sub-task *of* — the link ran one way, so from a child there was no way up
 * except remembering. This is the other half: the field, next to the ones it
 * belongs beside, and a breadcrumb above the title for getting there.
 *
 * Only tasks in the same project are offered. A parent in another project would
 * be legal in the model — relations already cross projects — but a sub-task
 * counted on one board and rolled up on another is a number nobody can check.
 *
 * The menu leaves out this task and everything under it, because those are the
 * choices that make a loop. The server refuses them too; this is so nobody has
 * to find that out by being told no.
 */
export function ParentPicker({ task }: { task: Task }) {
  const t = useT();
  const family = useQuery(
    () => list('task', (row) => row.project_id === task.project_id && !row.archived),
    [task.project_id],
  );
  const current = byId('task', task.parent_id);
  const forbidden = descendants(task.id, family);
  const candidates = family.filter((row) => !forbidden.has(row.id)).slice(0, 200);

  const items: MenuItem[] = [
    ...(task.parent_id
      ? [{ id: 'none', section: t('view.reset'), label: t('task.noParent'), onSelect: () => update('task', task.id, { parent_id: null }) }]
      : []),
    ...candidates.map((candidate) => ({
      id: candidate.id,
      label: `${candidate.identifier} ${candidate.title}`,
      selected: task.parent_id === candidate.id,
      onSelect: () => update('task', task.id, { parent_id: candidate.id }),
    })),
  ];

  return (
    <MenuButton items={items} variant="ghost" size="sm" search title={t('task.parent')} empty={t('task.noParentCandidates')}>
      <Icon name="hierarchy" size={14} />
      {current
        ? <span className="truncate">{current.identifier}</span>
        : <span className="text-muted">{t('task.noParent')}</span>}
    </MenuButton>
  );
}

/**
 * Which project this task is filed in, as a control rather than a caption.
 *
 * The sheet is the one screen every view can reach — a row in a list, a cell
 * in a table, a search hit, a day in the calendar, a link somebody pasted —
 * and for a long time it was the one screen that could not change this. Moving
 * work between projects meant finding it on a board first.
 *
 * It sits with the other pickers rather than in the overflow menu because it
 * is the same kind of answer they are: where this task belongs. The sheet's
 * title used to repeat the project name beside the identifier; it does not any
 * more, because this says it and this can be clicked.
 *
 * `useRefile` does the move, so the sheet, the card menu and the sidebar drop
 * cannot disagree about what one is.
 */
export function ProjectPicker({ task, onMove }: {
  task: Task;
  /** Makes the move itself, for a pane with something to do before and after it. */
  onMove?: (move: () => string[]) => void;
}) {
  const t = useT();
  const refile = useRefile();
  const projects = useProjectTargets(task);
  const current = useQuery(() => byId('project', task.project_id), [task.project_id]);

  const items: MenuItem[] = projects.map((project) => ({
    id: project.id,
    label: project.name,
    onSelect: () => {
      const move = () => refile([task.id], project.id);
      if (onMove) onMove(move);
      else move();
    },
  }));

  return (
    <MenuButton
      items={items}
      variant="ghost" size="sm"
      search={projects.length > 8}
      title={t('task.moveToProject')}
      empty={t('task.noProjectTargets')}
    >
      <Icon name="folder" size={14} />
      <span className="truncate">{current?.name ?? t('task.project')}</span>
    </MenuButton>
  );
}

/**
 * The way up, above the title.
 *
 * The whole chain rather than the immediate parent: a sub-task of a sub-task is
 * a thing people make, and "which of the three things above me am I looking at"
 * is the question a breadcrumb exists to answer.
 */
export function ParentTrail({ task, onOpen }: { task: Task; onOpen: (task: Task) => void }) {
  const family = useQuery(() => list('task', (row) => row.project_id === task.project_id), [task.project_id]);
  const above = useQuery(
    () => ancestry(task.id, family).slice(0, -1).map((id) => byId('task', id)).filter((row): row is Task => !!row),
    [task.id, family],
  );
  if (!above.length) return null;

  return (
    <nav className="parent-trail">
      {above.map((ancestor) => (
        <Fragment key={ancestor.id}>
          <button type="button" onClick={() => onOpen(ancestor)} title={ancestor.title}>
            {/* What `.parent-trail button .mono` said: the key stays whole and quiet while the names shrink. */}
            <span className="mono flex-none font-mono text-label text-muted">{ancestor.identifier}</span>
            <span className="truncate">{ancestor.title}</span>
          </button>
          <Icon name="chevronRight" size={12} aria-hidden />
        </Fragment>
      ))}
    </nav>
  );
}

export function CyclePicker({ task }: { task: Task }) {
  const t = useT();
  const cycles = useQuery(() => list('cycle', (c) => coversProject(c, task.project_id)), [task.project_id]);
  const current = byId('cycle', task.cycle_id);
  const items: MenuItem[] = [
    { id: 'none', label: t('task.noCycle'), selected: !task.cycle_id, onSelect: () => update('task', task.id, { cycle_id: null }) },
    ...cycles.map((cycle) => ({
      id: cycle.id,
      label: cycle.name,
      hint: cycle.end_date ? shortDate(cycle.end_date) : undefined,
      selected: cycle.id === task.cycle_id,
      onSelect: () => update('task', task.id, { cycle_id: cycle.id }),
    })),
  ];
  return (
    <MenuButton items={items} variant="ghost" size="sm" title={t('task.cycle')}>
      <Icon name="cycle" size={14} />
      {current
        ? <span className="truncate">{current.name}</span>
        : <span className="text-muted">{t('task.noCycle')}</span>}
    </MenuButton>
  );
}

export function ModulePicker({ task }: { task: Task }) {
  const t = useT();
  const modules = useQuery(() => list('module', (m) => coversProject(m, task.project_id)), [task.project_id]);
  const current = byId('module', task.module_id);
  const items: MenuItem[] = [
    { id: 'none', label: t('task.noModule'), selected: !task.module_id, onSelect: () => update('task', task.id, { module_id: null }) },
    ...modules.map((module) => ({
      id: module.id, label: module.name, selected: module.id === task.module_id,
      onSelect: () => update('task', task.id, { module_id: module.id }),
    })),
  ];
  return (
    <MenuButton items={items} variant="ghost" size="sm" title={t('task.module')}>
      <Icon name="target" size={14} />
      {current
        ? <span className="truncate">{current.name}</span>
        : <span className="text-muted">{t('task.noModule')}</span>}
    </MenuButton>
  );
}

/**
 * What the screen a card sits on has already said about it.
 *
 * A cycle's board holds one cycle's tasks and a module's board one module's, so
 * a chip naming it on every card is a column of the same word. The card is told
 * what is already known rather than working it out, because only the screen
 * knows what its own header says.
 */
export interface Implied {
  cycleId?: string;
  moduleId?: string;
}

/* -------------------------------------------------------------------- rows */

export function LabelChips({ ids, projectId }: { ids: string[]; projectId?: string }) {
  const labels = useLabels(projectId);
  if (!ids?.length) return null;
  return (
    <>
      {ids.map((id) => {
        const label = labels.find((l) => l.id === id);
        if (!label) return null;
        return (
          <span className="inline-flex min-w-0 items-center gap-1.5 text-label text-muted" key={id}>
            <span className={chipDot} style={{ background: label.color }} />
            <span className="truncate">{label.name}</span>
          </span>
        );
      })}
    </>
  );
}

/**
 * One task in a list.
 *
 * The state, the key, the title, and then — as words, in columns that line up —
 * where it belongs, when it is due and how much it matters. It was all of that
 * in grey boxes: on one project's list, 107 of the 112 boxes drawn could not
 * be pressed, and the title was the quietest thing in the row.
 *
 * The row is not itself a button. It holds one (the state) and sometimes a
 * checkbox, and a button inside a button is a thing a screen reader cannot
 * say; the title is the way in for a keyboard, and the rest of the row is a
 * larger target for a pointer.
 */
export function TaskRow({
  task, onOpen, showProject, showPeople = !showProject, note, selection, order, review,
}: {
  task: Task;
  onOpen: (task: Task) => void;
  showProject?: boolean;
  /** Not on a list of one's own work, where it is the reader's face forty times. */
  showPeople?: boolean;
  /** What this list is sorted or picked by, said on the row: who has it, how long it has lain there. */
  note?: string;
  selection?: Selection;
  /** The visible order, so a shift-click knows what "in between" means. */
  order?: string[];
  /** What a list of reviews says in place of whom the task waits for: the reader knows it is them. */
  review?: string;
}) {
  const t = useT();
  const state = stateOf(task);
  const members = useMemberMap();
  const canWrite = useCanWrite();
  const open = useOpenedTask();
  const project = byId('project', task.project_id);
  const done = isDoneGroup(state?.group_key);
  const people = (task.assignees ?? []).map((id) => members.get(id)).filter(Boolean) as any[];
  const subtasks = useQuery(() => listBy('task', 'parent_id', task.id), [task.id]);
  const blockedBy = useBlockedBy(task);
  const reviewer = members.get(useOpenReview(task) ?? '')?.name;
  const looking = review ?? (reviewer && t('task.reviewBy', { name: reviewer }));
  const picked = !!selection?.has(task.id);
  const { swallowClick, ...press } = useLongPressSelect(task.id, order ?? [task.id], selection ?? EMPTY_SELECTION);

  return (
    <div
      className={`task-row${done ? ' done' : ''}${picked ? ' selected' : ''}${open === task.id ? ' opened' : ''}`}
      data-task={task.id}
      {...(selection ? press : {})}
      onClick={() => {
        if (selection && swallowClick()) return;
        onOpen(task);
      }}
    >
      {selection && <SelectBox id={task.id} order={order ?? [task.id]} selection={selection} label={t('select.selectRow')} />}
      {canWrite ? (
        <span className="state" onClick={(event) => event.stopPropagation()}><StatePicker task={task} compact /></span>
      ) : (
        <span className="state" title={state?.name}><StateDot group={state?.group_key} color={state?.color} /></span>
      )}
      <button type="button" className="title">{task.title}</button>
      <span className="where">
        <span className="id">{task.identifier}</span>
        {showProject && project && <span className="project">{project.name}</span>}
        {/* Text, like every fact on a row, and beside where the task belongs
            rather than among the columns: most rows have none, and a gap that
            wide between a title and its date is a table with a hole in it. */}
        {blockedBy && <span className="blocked">{t('task.blockedBy', { tasks: blockedBy })}</span>}
        {looking && <span className="looking">{looking}</span>}
        {note && <span className="note">{note}</span>}
      </span>
      <span className="meta">
        <span className="labels"><LabelChips ids={task.labels ?? []} projectId={task.project_id} /></span>
        {!!subtasks.length && (
          <span className="inline-flex items-center gap-1 text-label text-muted" title={t('task.subtasks')}>
            <Icon name="subtasks" size={13} /> {subtasks.length}
          </span>
        )}
        {task.due_date ? <DueDate due={task.due_date} group={state?.group_key} /> : <span className="due" />}
        <PriorityBars priority={task.priority} />
        {/* A gap where nobody is, or every fact on that row stands one face further along than on the next. */}
        {showPeople && (people.length ? <AvatarStack users={people} size={22} /> : <span className="w-5.5" />)}
      </span>
    </div>
  );
}

/** A due date: in words where there are some, coloured and heavier when it is late or today. */
export function DueDate({ due, group }: { due: string; group?: string | null }) {
  const t = useT();
  const word = dueWord(due, group);
  const tone = dueClass(due, group);
  return (
    <span className={cn('due text-label text-soft', tone, tone && 'font-semibold')} title={word ? shortDate(due) : undefined}>
      {word ? t(word.key, { count: word.count ?? 0 }) : shortDate(due)}
    </span>
  );
}

/** A small fact with a drawing in front of it, on a card. */
const factLine = 'inline-flex min-w-0 max-w-full items-center gap-1 text-label text-muted';

export function TaskCard({
  task, onOpen, onDragStart, onDragEnd, dragging, moveTargets, onDelete, implied,
}: {
  task: Task;
  onOpen: (task: Task) => void;
  onDragStart?: (event: React.DragEvent) => void;
  /**
   * The end of the drag, however it ended.
   *
   * `dragend` fires on the element the drag started from every time — dropped
   * on a column, dropped somewhere that refused it, released over nothing, or
   * cancelled with Escape. It is the only one of those the board hears, which
   * is why the "being dragged" look has to be cleared here rather than in the
   * handler for a successful drop.
   */
  onDragEnd?: (event: React.DragEvent) => void;
  dragging?: boolean;
  /** Columns this card can be moved to — the touch alternative to dragging. */
  moveTargets?: { id: string; title: string; onSelect: () => void }[];
  /**
   * Asks, then deletes. Absent for somebody who may not write — the board
   * decides that, as it does for its columns — and the menu then has no row
   * for it, rather than a row the server will refuse.
   */
  onDelete?: () => void;
  /** What the screen around the card already says. See `Implied`. */
  implied?: Implied;
}) {
  const t = useT();
  const members = useMemberMap();
  const opened = useOpenedTask();
  const refile = useRefile();
  const projects = useProjectTargets(task);
  // Through `useQuery` rather than a bare `byId`: the card is the one place on
  // the board that says these names, so a rename has to reach it.
  const module = useQuery(() => byId('module', task.module_id), [task.module_id]);
  const cycle = useQuery(() => byId('cycle', task.cycle_id), [task.cycle_id]);
  // And the state, because a due date is only late while the work is still open.
  const state = useQuery(() => byId('state', task.state_id), [task.state_id]);
  // A cycle's own board is every task in that cycle, and a module's is every
  // task in that module. Repeating it on all forty cards is a column of the
  // same word, so the chip stands down when the header has already said it.
  const facts = useCardFacts();
  const showModule = facts.includes('module') && module && module.id !== implied?.moduleId;
  const showCycle = facts.includes('cycle') && cycle && cycle.id !== implied?.cycleId;
  const people = (task.assignees ?? []).map((id) => members.get(id)).filter(Boolean) as any[];
  const blockedBy = useBlockedBy(task);
  const reviewer = members.get(useOpenReview(task) ?? '')?.name;
  return (
    <article
      className={`task-card${dragging ? ' dragging' : ''}${opened === task.id ? ' opened' : ''}`}
      data-task={task.id}
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={() => onOpen(task)}
    >
      <div className="flex items-center gap-2 mb-1">
        <span className="mono font-mono text-label text-muted">{task.identifier}</span>
        <span className="flex-1 min-w-0" />
        {(moveTargets && moveTargets.length > 1) || projects.length || onDelete ? (
          <span onClick={(event) => event.stopPropagation()}>
            <MenuButton
              variant="ghost" size="iconSm"
              // Not "Move to" once a delete is in it: the title is the button's
              // only name, and nobody looks for a delete under a word for moving.
              title={onDelete ? t('common.moreActions') : t('task.moveTo')}
              items={[
                // The columns stay flat: this is the one a card's menu is
                // opened for many times a day, and a board has as many columns
                // as it has, which is a number somebody chose and can see.
                ...(moveTargets && moveTargets.length > 1 ? moveTargets.map((target) => ({
                  id: target.id,
                  section: t('task.moveTo'),
                  label: target.title,
                  onSelect: target.onSelect,
                })) : []),
                // The projects are a drawer: they grow with the workspace, and
                // changing project is the thing somebody does once — second
                // here for the same reason it was second before.
                ...(projects.length ? [{
                  id: 'refile',
                  label: t('task.moveToProject'),
                  icon: <Icon name="folder" size={14} />,
                  search: projects.length > 8,
                  items: projects.map((project) => ({
                    id: `project-${project.id}`,
                    label: project.name,
                    onSelect: () => refile([task.id], project.id),
                  })),
                }] : []),
                // Last, and red: the one row here that is not a move.
                ...(onDelete ? [{
                  id: 'delete',
                  label: t('task.delete'),
                  icon: <Icon name="trash" size={14} />,
                  danger: true,
                  onSelect: onDelete,
                }] : []),
              ]}
            >
              <Icon name="dots" size={13} />
            </MenuButton>
          </span>
        ) : null}
      </div>
      {/* The keyboard's way in; a click reaches the card. Not a <button>: Firefox starts no drag from one. */}
      <div
        className="title"
        role="button"
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          onOpen(task);
        }}
      >
        {task.title}
      </div>
      <div className="footer">
        {blockedBy && <span className="truncate text-label text-muted">{t('task.blockedBy', { tasks: blockedBy })}</span>}
        {reviewer && <span className="truncate text-label text-muted">{t('task.reviewBy', { name: reviewer })}</span>}
        <LabelChips ids={task.labels ?? []} projectId={task.project_id} />
        {showCycle && (
          <span className={factLine} title={t('task.cycle')}>
            <Icon name="cycle" size={13} />
            <span className="truncate">{cycle.name}</span>
          </span>
        )}
        {showModule && (
          <span className={factLine} title={t('task.module')}>
            <Icon name="target" size={13} />
            <span className="truncate">{module.name}</span>
          </span>
        )}
        {task.due_date && <DueDate due={task.due_date} group={state?.group_key} />}
        {facts.includes('estimate') && task.estimate != null && <span className="text-label text-muted" title={t('task.estimate')}>{task.estimate}p</span>}
        <span className="flex-1 min-w-0" />
        <PriorityBars priority={task.priority} />
        <AvatarStack users={people} size={22} />
      </div>
    </article>
  );
}

/* --------------------------------------------------------------- grouping */

/** The groupings every project has. */
export type BaseGroupBy = 'due' | 'state' | 'priority' | 'assignee' | 'label' | 'cycle' | 'project' | 'none';

/**
 * `field:<id>` groups by a custom field the project invented for itself. It is
 * a string rather than a second parameter so that a saved view stores one
 * value, and so that a grouping whose field was deleted simply finds nothing
 * instead of crashing the screen that reads it back.
 */
export type GroupBy = BaseGroupBy | `field:${string}`;

/**
 * What a list of tasks is currently showing.
 *
 * Here rather than in `views.tsx`, where it started, because `saved-views.tsx`
 * needs it too — and `views.tsx` renders the saved-view menu, so the two spent
 * a while importing each other. A type and its default are not a component;
 * both files already read `GroupBy` from this one. See `docs/modules.md`.
 */
export interface ViewConfig {
  layout: Layout;
  groupBy: GroupBy;
  orderBy: 'manual' | 'priority' | 'due_date' | 'created_at' | 'updated_at' | 'quiet' | 'title';
  filters: Filters;
  showDone: boolean;
}

export const DEFAULT_VIEW: ViewConfig = {
  layout: 'list',
  groupBy: 'state',
  orderBy: 'manual',
  filters: {},
  showDone: true,
};


export const fieldGroupId = (fieldId: string): GroupBy => `field:${fieldId}`;
export const groupedField = (groupBy: GroupBy): string | null =>
  groupBy.startsWith('field:') ? groupBy.slice(6) : null;

export interface Group {
  id: string;
  title: string;
  color?: string;
  group?: string;
  /** The rows this heading stands for, where one word names one in each of several projects. */
  ids?: string[];
  tasks: Task[];
}

/**
 * Group by one project's own field.
 *
 * The groups are the answers the field *offers*, in the order somebody wrote
 * them down, rather than the answers that happen to be in use: an empty column
 * for a choice nobody has made is the useful half of a board. A multi-select
 * puts its task in every group it names, which is the same thing labels do.
 */
function groupByField(
  tasks: Task[],
  fieldId: string,
  context: { members: { id: string; name: string }[]; t: Translate },
): Group[] {
  const { t } = context;
  const field = byId('field', fieldId);
  if (!field) return [{ id: 'all', title: t('view.allTasks'), tasks }];

  const answers = new Map<string, string[]>();
  for (const row of list('fieldValue', (value) => value.field_id === fieldId)) {
    answers.set(row.task_id, fieldKeys(field.kind, row.value));
  }
  const inGroup = (task: Task, key: string) => (answers.get(task.id) ?? []).includes(key);

  const choices: { id: string; title: string }[] = field.kind === 'person'
    ? context.members.map((member) => ({ id: member.id, title: member.name }))
    : field.kind === 'checkbox'
      ? [{ id: 'true', title: t('field.yes') }]
      : (field.options ?? []).map((option) => ({ id: option, title: option }));

  const groups: Group[] = choices.map((choice) => ({
    ...choice,
    tasks: tasks.filter((task) => inGroup(task, choice.id)),
  }));
  groups.push({
    id: 'none',
    // A checkbox that is not ticked is not "no answer", it is "no" — the row is
    // deleted rather than stored as false, but nobody thinks of it that way.
    title: field.kind === 'checkbox' ? t('field.no') : t('field.noAnswer'),
    tasks: tasks.filter((task) => !(answers.get(task.id) ?? []).length),
  });
  return groups;
}

/** Finished work, by the state it is in rather than by a flag of its own. */
const finished = (task: Task): boolean => isDoneGroup(byId('state', task.state_id)?.group_key);

/**
 * Group by when it is due: late, today, tomorrow, after that, no date.
 *
 * The order somebody works in, which is why it is how *My work* opens. Finished
 * tasks are one group at the end whatever their date says: "Late 4" over four
 * things that were done in time is a count nobody can act on.
 */
function groupByDue(tasks: Task[], t: Translate): Group[] {
  const day = today();
  const next = shiftDay(day, 1);
  const open = tasks.filter((task) => !finished(task));
  return [
    { id: 'late', title: t('due.groupLate'), tasks: open.filter((task) => task.due_date && task.due_date < day) },
    { id: 'today', title: t('due.today'), tasks: open.filter((task) => task.due_date === day) },
    { id: 'tomorrow', title: t('due.tomorrow'), tasks: open.filter((task) => task.due_date === next) },
    { id: 'later', title: t('due.groupLater'), tasks: open.filter((task) => task.due_date && task.due_date > next) },
    { id: 'none', title: t('due.groupNone'), tasks: open.filter((task) => !task.due_date) },
    { id: 'done', title: t('due.groupDone'), tasks: tasks.filter(finished) },
  ];
}

/** Where a state's group stands in a list: what is being done, before what could be. */
const LIST_RANK: Record<string, number> = { started: 0, unstarted: 1, backlog: 2, completed: 3, cancelled: 4 };

/**
 * The groups in the order a list reads them, without the empty ones.
 *
 * A board is a flow, left to right, and its columns are the project's own
 * order. A list is read from the top, and the top of that order is the backlog
 * — so the work somebody is actually in the middle of was the third heading
 * down. Only the state's groups move; every other grouping has an order that
 * means something.
 */
export const listOrder = (groups: Group[]): Group[] =>
  groups
    .filter((group) => group.tasks.length)
    .map((group, at) => ({ group, rank: (LIST_RANK[group.group ?? ''] ?? 0) * 1000 + at }))
    .sort((a, b) => a.rank - b.rank)
    .map((entry) => entry.group);

export function groupTasks(
  tasks: Task[],
  groupBy: GroupBy,
  context: { states: State[]; members: { id: string; name: string }[]; labels: Label[]; t: Translate },
): Group[] {
  const { t } = context;
  if (groupBy === 'none') return [{ id: 'all', title: t('view.allTasks'), tasks }];

  const fieldId = groupedField(groupBy);
  if (fieldId) return groupByField(tasks, fieldId, context);

  if (groupBy === 'state') {
    const groups: Group[] = headings(tasks, columnsOf(context.states)).map(({ id, name, first, ids }) => ({
      id,
      title: name,
      color: first.color,
      group: first.group_key,
      ids,
      tasks: tasks.filter((task) => ids.includes(task.state_id)),
    }));
    // A task whose column is gone was under no heading, and the list was one
    // shorter than the number above it.
    const known = new Set(groups.flatMap((group) => group.ids!));
    const lost = tasks.filter((task) => !known.has(task.state_id));
    return lost.length ? [...groups, { id: 'none', title: t('task.noState'), tasks: lost }] : groups;
  }

  if (groupBy === 'due') return groupByDue(tasks, t);

  if (groupBy === 'priority') {
    return PRIORITIES.map((priority) => ({
      id: priority,
      title: t(priorityKey(priority)),
      tasks: tasks.filter((task) => task.priority === priority),
    }));
  }

  if (groupBy === 'assignee') {
    const groups: Group[] = context.members.map((member) => ({
      id: member.id,
      title: member.name,
      tasks: tasks.filter((task) => (task.assignees ?? []).includes(member.id)),
    }));
    groups.push({ id: 'none', title: t('task.unassigned'), tasks: tasks.filter((task) => !(task.assignees ?? []).length) });
    return groups;
  }

  if (groupBy === 'label') {
    const groups: Group[] = headings(tasks, context.labels).map(({ id, name, first, ids }) => ({
      id,
      title: name,
      color: first.color,
      ids,
      tasks: tasks.filter((task) => (task.labels ?? []).some((one) => ids.includes(one))),
    }));
    groups.push({ id: 'none', title: t('view.noLabel'), tasks: tasks.filter((task) => !(task.labels ?? []).length) });
    return groups;
  }

  if (groupBy === 'cycle') {
    const cycles = list('cycle');
    const groups: Group[] = headings(tasks, cycles).map(({ id, name, ids }) => ({
      id,
      title: name,
      ids,
      tasks: tasks.filter((task) => !!task.cycle_id && ids.includes(task.cycle_id)),
    }));
    groups.push({ id: 'none', title: t('task.noCycle'), tasks: tasks.filter((task) => !task.cycle_id) });
    return groups;
  }

  const projects = list('project');
  return projects
    .map((project) => ({
      id: project.id,
      title: `${project.icon ?? ''} ${project.name}`.trim(),
      tasks: tasks.filter((task) => task.project_id === project.id),
    }))
    .filter((group) => group.tasks.length);
}
