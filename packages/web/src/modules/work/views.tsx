import { Fragment, useMemo, useState } from 'react';
import type { Field, Filters, Layout, StateGroup, Task } from '@kolibri/shared';
import {
  FIELD_ANSWERED, FIELD_EMPTY, coversProject, emptyValue, fieldChoices, fieldMatches, fieldValueId, labelApplies,
  countFilters, formatFieldValue, isDoneGroup, isGroupable, matchesTerms, orderKey,
  parseTerms, passesFilters, PRIORITIES, readFieldValue,
} from '@kolibri/shared';
import { byId, list, useQuery } from '../../kernel/sync/store';
import { byOrder, create, update } from '../../kernel/sync/mutations';
import { currentLocale, priorityKey, useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { HORIZON_DAYS, shiftDay, shortDate, today } from '../../kernel/design-system/format';
import { idFrom, isDrag, startDrag, STATE_DRAG, TASK_DRAG } from '../../kernel/design-system/drag';
import { useCanWrite, useMemberMap, useMembers } from '../../kernel/identity/session';
import {
  DueDate, fieldGroupId, groupedField, groupTasks, LabelChips, listOrder, TaskCard, TaskRow,
  useCycles, useDeleteTask, useLabels, useModules, useStates,
  type BaseGroupBy, type Implied, type ViewConfig,
} from './task-parts';
import { setFieldValue, useFields } from './fields';
import { Avatar, AvatarStack } from '../../kernel/design-system/ui/avatar';
import { Empty } from '../../kernel/design-system/ui/empty';
import { Icon } from '../../kernel/design-system/ui/icon';
import { MenuButton, isMenuGroup, type MenuEntry, type MenuGroup } from '../../kernel/design-system/ui/menu-button';
import { PriorityBars, StateDot } from '../../kernel/design-system/ui/marks';
import { QueryBox } from './query-box';
import { SavedViews } from './saved-views';
import { SelectBox, type Selection } from '../../kernel/design-system/selection';
import { Button } from '../../kernel/design-system/ui/button';
import { Input } from '../../kernel/design-system/ui/field';
import { cn } from '../../kernel/design-system/cn';
import { navCount } from '../../kernel/design-system/ui/nav';
import { Popover, PopoverContent, PopoverTrigger } from '../../kernel/design-system/ui/popover';
import { GanttView } from '../planning/gantt';
import { useDeleteState } from '../planning/delete-state';
import { CARD_FACTS, toggleCardFact, useCardFacts, type CardFact } from './card-facts';
import { Segmented, SegmentedItem } from '../../kernel/design-system/ui/segmented';
import { DataTable, Td, Th, Tr, rowOpen, tableCell } from '../../kernel/design-system/ui/data-table';

/** The layouts with a button of their own. */
const LAID_OUT: Layout[] = ['list', 'board'];

const PRIORITY_RANK = Object.fromEntries(PRIORITIES.map((p, i) => [p, i]));

const LAYOUT_KEY: Record<string, TranslationKey> = {
  list: 'view.list', board: 'view.board', calendar: 'view.calendar', table: 'view.table', gantt: 'view.gantt',
};

/** Every layout `LAYOUTS` declares is built. */
const BUILT_LAYOUTS: Layout[] = ['list', 'board', 'table', 'calendar', 'gantt'];

const GROUP_BY_KEY: Record<BaseGroupBy, TranslationKey> = {
  due: 'view.groupDue',
  state: 'view.groupState', priority: 'view.groupPriority', assignee: 'view.groupAssignee',
  label: 'view.groupLabel', cycle: 'view.groupCycle', project: 'view.groupProject', none: 'view.noGrouping',
};

const ORDER_BY_KEY: Record<ViewConfig['orderBy'], TranslationKey> = {
  manual: 'view.orderManual', priority: 'view.orderPriority', due_date: 'view.orderDueDate',
  created_at: 'view.orderUpdatedAt', updated_at: 'view.orderUpdatedAt', title: 'view.orderTitle',
};

const CARD_FACT_KEY: Record<CardFact, TranslationKey> = { cycle: 'task.cycle', module: 'task.module', estimate: 'task.estimate' };

const ORDERS: ViewConfig['orderBy'][] = ['manual', 'priority', 'due_date', 'updated_at', 'title'];

const WEEKDAY_KEYS: TranslationKey[] = [
  'view.weekdayMon', 'view.weekdayTue', 'view.weekdayWed',
  'view.weekdayThu', 'view.weekdayFri', 'view.weekdaySat', 'view.weekdaySun',
];

/** How many live tasks the filters dropped from a list `useVisibleTasks` returned — read by the empty state. */
const HIDDEN = new WeakMap<Task[], number>();

/** Apply filters + sorting. Runs against the local cache, so it is instant. */
export function useVisibleTasks(tasks: Task[], view: ViewConfig): Task[] {
  return useMemo(() => {
    const { filters } = view;
    const day = today();
    // The same seven days *My work* puts a figure on, borrowed rather than
    // repeated: the tile is a way into this list, and a count that disagreed
    // with the rows it opened would be worse than no tile at all.
    const horizon = shiftDay(day, HORIZON_DAYS);
    // The clock and the state table, read once for the whole pass and handed
    // to the shared predicate. `groupOf` goes through `byId` as it always did;
    // what moved down is the arithmetic, not the lookup.
    const at = { groupOf: (id: string) => byId('state', id)?.group_key as StateGroup | undefined, day, horizon };
    // Answers are read once for the whole pass rather than per task: a project
    // with a few hundred tasks and half a dozen fields is a few thousand rows,
    // and this runs on every keystroke in the search box.
    const fieldFilters = Object.entries(filters.field ?? {}).filter(([, wanted]) => wanted?.length);
    // Read once for the whole pass, like the field answers above: `parseTerms`
    // is cheap and this is not the place to find out how cheap, with a few
    // hundred tasks under it and a keystroke behind each one.
    const terms = parseTerms(filters.text ?? '');
    const answers = fieldFilters.length
      ? new Map(list('fieldValue').map((row) => [`${row.task_id}.${row.field_id}`, row.value]))
      : new Map<string, string | null>();
    const filtered = tasks.filter((task) => {
      if (task.archived) return false;
      const state = byId('state', task.state_id);
      if (!view.showDone && isDoneGroup(state?.group_key)) return false;
      // Every structured clause, read by the one function that knows what a
      // `Filters` means. It used to be written out here, and the search screen
      // read three of its keys by hand — so "the same filter" meant two things
      // depending on which box you had typed it into.
      if (!passesFilters(task, filters, at)) return false;
      // The same grammar the search box reads, rather than one `includes` over
      // a lower-cased line. That is not a refinement: `prufen` did not find
      // `prüfen`, `des rev` did not find `Design review`, and `FEE 1` did not
      // find `FEE-1`, because every word had to be adjacent, in order and spelt
      // exactly. `"eine wortfolge"` and `-nicht` work here now because they
      // work there — one grammar, and this is a reader of it.
      //
      // One thing reads differently than it does on the search screen, and
      // should: there, a query of nothing but exclusions is not a search and
      // answers nothing. Here it is a filter over a list that already exists,
      // so `-entwurf` means the same as ticking a box would — the rows without
      // it — and leaving that to fall through as "no filter" would be wrong.
      if (terms.length && !matchesTerms(`${task.identifier} ${task.title} ${task.description ?? ''}`, terms)) return false;
      if (fieldFilters.length) {
        for (const [fieldId, wanted] of fieldFilters) {
          const field = byId('field', fieldId);
          // A filter on a field that has since been deleted is ignored rather
          // than obeyed: it would silently hide everything.
          if (!field) continue;
          if (!fieldMatches(field.kind, answers.get(`${task.id}.${fieldId}`), wanted)) return false;
        }
      }
      return true;
    });

    const sorters: Record<string, (a: Task, b: Task) => number> = {
      manual: byOrder,
      priority: (a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority],
      due_date: (a, b) => (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999'),
      created_at: (a, b) => b.created_at - a.created_at,
      updated_at: (a, b) => b.updated_at - a.updated_at,
      title: (a, b) => a.title.localeCompare(b.title),
    };
    const sorted = [...filtered].sort(sorters[view.orderBy] ?? byOrder);
    HIDDEN.set(sorted, tasks.filter((task) => !task.archived).length - filtered.length);
    return sorted;
  }, [tasks, view]);
}

/** Nothing to show: either there is nothing, or the filters hid it — never the one dressed as the other (UX-12). */
function NoTasks({ tasks, view, onChange }: { tasks: Task[]; view: ViewConfig; onChange?: (next: ViewConfig) => void }) {
  const t = useT();
  const hidden = HIDDEN.get(tasks) ?? 0;
  if (!hidden) return <Empty icon="list" title={t('view.emptyTitle')} hint={t('view.emptyHint')} guide="views" />;
  return (
    <Empty
      icon="search"
      title={t('view.hiddenByFilters', { count: hidden })}
      action={onChange && (
        <Button size="sm" onClick={() => onChange({ ...view, filters: {}, showDone: true })}>{t('view.clearFilters')}</Button>
      )}
    />
  );
}

/* --------------------------------------------------------------- controls */

/**
 * One menu section per custom field.
 *
 * A field with a list of options offers them. A field without one — a note, a
 * number, a date — offers the only two questions worth asking of it: is there
 * an answer, and is there not. That is what somebody actually wants from
 * "steps to reproduce": which bugs are missing them.
 */
function fieldFilterGroup(
  field: Field,
  view: ViewConfig,
  t: ReturnType<typeof useT>,
  members: { id: string; name: string }[],
  toggle: (fieldId: string, value: string) => void,
): MenuGroup {
  const chosen = view.filters.field?.[field.id] ?? [];
  const choices: { value: string; label: string }[] = field.kind === 'person'
    ? members.map((member) => ({ value: member.id, label: member.name }))
    : field.kind === 'checkbox'
      ? [{ value: 'true', label: t('field.yes') }]
      : fieldChoices(field).map((option) => ({ value: option, label: option }));

  const tail = field.kind === 'checkbox'
    ? [{ value: FIELD_EMPTY, label: t('field.no') }]
    : [
      ...(choices.length ? [] : [{ value: FIELD_ANSWERED, label: t('field.answered') }]),
      { value: FIELD_EMPTY, label: t('field.noAnswer') },
    ];

  const rows = [...choices, ...tail];
  return {
    id: `field-${field.id}`,
    label: field.name,
    hint: chosen.length ? String(chosen.length) : undefined,
    search: rows.length > 8,
    items: rows.map(({ value, label }) => ({
      id: `field-${field.id}-${value || 'empty'}`,
      label,
      selected: chosen.includes(value),
      onSelect: () => toggle(field.id, value),
      keepOpen: true,
    })),
  };
}

/**
 * The tools a task list is worked with, as one row standing directly above it.
 *
 * They used to live in the page header — one row 52px tall that scrolls
 * sideways when its contents do not fit, shared with the page's title, its
 * main action and the sync status. Measured at 1024px in German, the project
 * header was 284px wider than its room: the title had shrunk to its 72px floor
 * and read "Websit", "Gespeicherte Ansichten" was cut off, and the sync status
 * had scrolled out of sight. At 1280px it still overflowed by 28px. Every
 * control was there and the screen had no name.
 *
 * So the header keeps what belongs to the page, and what belongs to the list
 * stands where the list is. Here a row may wrap, which the header could never
 * do: a second line of tools pushes the list down instead of drawing over the
 * tab strip.
 */
export function ViewControls({
  view, onChange, projectId, saveable, className,
}: {
  view: ViewConfig;
  onChange: (next: ViewConfig) => void;
  projectId?: string;
  /** Where the row sits on its screen: padding, mostly. */
  className?: string;
  /**
   * Offer saved views. Off for a cycle or a module: those screens already show
   * one slice of the project, and a view saved there would be a filter set that
   * has nothing to do with the cycle it was saved from.
   */
  saveable?: boolean;
}) {
  const t = useT();
  const states = useStates(projectId);
  /*
   * The labels worth filtering tasks by: those a task may be given, and any a
   * task already carries — a label switched to pages-only after it was put on
   * tasks is still on them, and still worth finding them by. Not every label,
   * which would offer the wiki's topics in a task filter.
   */
  const everyLabel = useLabels(projectId);
  const carried = useQuery(
    () => new Set(list('task', (task) => !projectId || task.project_id === projectId).flatMap((task) => task.labels ?? [])),
    [projectId],
  );
  const labels = useMemo(
    () => everyLabel.filter((label) => labelApplies(label, 'task') || carried.has(label.id)),
    [everyLabel, carried],
  );
  const cycles = useCycles(projectId);
  const modules = useModules(projectId);
  const members = useMembers();
  const fields = useFields(projectId);

  const toggle = <K extends keyof Filters>(key: K, value: string) => {
    const current = (view.filters[key] as string[] | undefined) ?? [];
    const next = current.includes(value) ? current.filter((v) => v !== value) : [...current, value];
    onChange({ ...view, filters: { ...view.filters, [key]: next.length ? next : undefined } });
  };

  const toggleField = (fieldId: string, value: string) => {
    const current = view.filters.field?.[fieldId] ?? [];
    const next = current.includes(value) ? current.filter((v) => v !== value) : [...current, value];
    const field = { ...view.filters.field };
    if (next.length) field[fieldId] = next;
    else delete field[fieldId];
    onChange({
      ...view,
      filters: { ...view.filters, field: Object.keys(field).length ? field : undefined },
    });
  };

  /**
   * One drawer per question, rather than six lists poured into one menu.
   *
   * This was 49 rows with 983px of it below the fold — the longest menu in the
   * app, and it already *had* a search box, which is what settled the argument:
   * the length was never about search. Six answerable questions became six
   * rows, each opening onto its own list.
   *
   * `count` on the row is what the drawer saves you opening it for. A filter
   * nobody can see is a list that looks wrong for no reason, and the badge on
   * the button only ever said how many questions were answered, never which.
   */
  const chosen = (key: keyof Filters): string | undefined => {
    const on = (view.filters[key] as string[] | undefined)?.length ?? 0;
    return on ? String(on) : undefined;
  };

  const filterItems: MenuEntry[] = [
    {
      id: 'f-state',
      label: t('view.groupState'),
      hint: chosen('state'),
      search: states.length > 8,
      items: states.map((state) => ({
        id: `state-${state.id}`,
        label: state.name,
        selected: view.filters.state?.includes(state.id),
        icon: <StateDot group={state.group_key} color={state.color} />,
        onSelect: () => toggle('state', state.id),
        keepOpen: true,
      })),
    },
    {
      id: 'f-priority',
      label: t('view.groupPriority'),
      hint: chosen('priority'),
      items: PRIORITIES.map((priority) => ({
        id: `priority-${priority}`,
        label: t(priorityKey(priority)),
        selected: view.filters.priority?.includes(priority),
        onSelect: () => toggle('priority', priority),
        keepOpen: true,
      })),
    },
    {
      id: 'f-assignee',
      label: t('view.groupAssignee'),
      hint: chosen('assignee'),
      search: members.length > 8,
      items: [
        ...members.map((member) => ({
          id: `assignee-${member.id}`,
          label: member.name,
          selected: view.filters.assignee?.includes(member.id),
          onSelect: () => toggle('assignee', member.id),
          keepOpen: true,
        })),
        // The empty answer, last — where grouping by assignee puts it and
        // where a field's "no answer" stands. `assignee = none` in the box
        // above is the same filter, written down.
        {
          id: 'assignee-none',
          label: t('task.unassigned'),
          selected: view.filters.assignee?.includes(''),
          onSelect: () => toggle('assignee', ''),
          keepOpen: true,
        },
      ],
    },
    {
      id: 'f-label',
      label: t('view.groupLabel'),
      hint: chosen('label'),
      search: labels.length > 8,
      items: labels.map((label) => ({
        id: `label-${label.id}`,
        label: label.name,
        selected: view.filters.label?.includes(label.id),
        onSelect: () => toggle('label', label.id),
        keepOpen: true,
      })),
    },
    {
      id: 'f-cycle',
      label: t('task.cycle'),
      hint: chosen('cycle'),
      search: cycles.length > 8,
      items: cycles.map((cycle) => ({
        id: `cycle-${cycle.id}`,
        label: cycle.name,
        selected: view.filters.cycle?.includes(cycle.id),
        onSelect: () => toggle('cycle', cycle.id),
        keepOpen: true,
      })),
    },
    {
      id: 'f-module',
      label: t('task.module'),
      hint: chosen('module'),
      search: modules.length > 8,
      items: modules.map((module) => ({
        id: `module-${module.id}`,
        label: module.name,
        selected: view.filters.module?.includes(module.id),
        onSelect: () => toggle('module', module.id),
        keepOpen: true,
      })),
    },
    // One drawer per custom field, for the same reason: a project with six
    // fields used to add six more lists to the bottom of this one.
    ...fields.map((field) => fieldFilterGroup(field, view, t, members, toggleField)),
    { id: 'clear', section: t('view.reset'), label: t('view.clearFilters'), onSelect: () => onChange({ ...view, filters: {} }) },
    // A drawer with nothing in it is a row that opens onto an apology: a
    // workspace with no cycles should not be offered a cycle filter.
  ].filter((entry) => !isMenuGroup(entry) || entry.items.length > 0);

  const activeFilters = countFilters(view.filters);
  const cardFacts = useCardFacts();

  const groupings: { id: ViewConfig['groupBy']; label: string }[] = [
    ...(['state', 'due', 'priority', 'assignee', 'label', 'cycle', 'project', 'none'] as BaseGroupBy[])
      .map((id) => ({ id, label: t(GROUP_BY_KEY[id]) })),
    // Only the fields whose answers come from a short list: grouping by a
    // free-text field is one heading per task.
    ...fields.filter((field) => isGroupable(field.kind)).map((field) => ({ id: fieldGroupId(field.id), label: field.name })),
  ];

  return (
    // `list-tools` carries no style. It is the name the walkthrough finds the
    // query field by, which it used to find as "the input in the header".
    <div className={cn('list-tools flex flex-wrap items-center gap-1.5', className)}>
      <MenuButton
        variant="ghost" size="sm" title={t('view.filter')}
        search
        // Hung from the edge that stays put: the count after the first tick
        // widens the button, and a menu hung from the edge that moves went with
        // it and shut the drawer the tick was made in.
        align="start"
        items={filterItems}
      >
        <Icon name="filter" size={14} />
        {/* The field beside it says the word; this is for whoever cannot see that. */}
        <span className="sr-only">{t('view.filter')}</span>{activeFilters ? ` ${activeFilters}` : ''}
      </MenuButton>

      <QueryBox
        filters={view.filters}
        projectId={projectId}
        onChange={(filters) => onChange({ ...view, filters })}
      />
      {/* The two layouts everybody uses, as words, and whichever other one is
          on. It was five drawings in a row that somebody had to hover to tell a
          table from a timeline; those three are named in the menu beside this. */}
      <Segmented className="words ms-auto">
        {[...LAID_OUT, ...(LAID_OUT.includes(view.layout) ? [] : [view.layout])].map((layout) => (
          <SegmentedItem
            key={layout}
            pressed={view.layout === layout}
            onClick={() => onChange({ ...view, layout })}
            title={t(LAYOUT_KEY[layout])}
          >
            {t(LAYOUT_KEY[layout])}
          </SegmentedItem>
        ))}
      </Segmented>

      <MenuButton
        variant="ghost" size="sm"
        align="end"
        title={t('view.display')}
        items={[
          // One row each, saying what is on. With every choice on the first
          // level this was nineteen rows, and the last of them stood below a
          // laptop's screen.
          {
            id: 'group', label: t('view.groupBy'),
            hint: groupings.find((one) => one.id === view.groupBy)?.label,
            items: groupings.map((one) => ({
              id: `group-${one.id}`, label: one.label, selected: view.groupBy === one.id,
              onSelect: () => onChange({ ...view, groupBy: one.id }),
            })),
          },
          {
            id: 'order', label: t('view.orderBy'),
            hint: t(ORDER_BY_KEY[view.orderBy]),
            items: ORDERS.map((orderBy) => ({
              id: `order-${orderBy}`, label: t(ORDER_BY_KEY[orderBy]), selected: view.orderBy === orderBy,
              onSelect: () => onChange({ ...view, orderBy }),
            })),
          },
          ...(view.layout === 'board' ? [{
            id: 'card', label: t('view.onCards'),
            hint: cardFacts.length ? String(cardFacts.length) : undefined,
            items: CARD_FACTS.map((fact) => ({
              id: `card-${fact}`, label: t(CARD_FACT_KEY[fact]), selected: cardFacts.includes(fact), keepOpen: true,
              onSelect: () => toggleCardFact(fact),
            })),
          }] : []),
          {
            id: 'done',
            label: view.showDone ? t('view.hideCompleted') : t('view.showCompleted'),
            onSelect: () => onChange({ ...view, showDone: !view.showDone }),
          },
          ...BUILT_LAYOUTS.map((layout) => ({
            id: `layout-${layout}`,
            section: t('view.layout'),
            label: t(LAYOUT_KEY[layout]),
            icon: <Icon name={layout} size={14} />,
            selected: view.layout === layout,
            onSelect: () => onChange({ ...view, layout }),
          })),
        ]}
      >
        <Icon name="sliders" size={14} />
        <span className="hide-sm">{t('view.display')}</span>
      </MenuButton>
      {saveable && <SavedViews view={view} onChange={onChange} projectId={projectId} />}
    </div>
  );
}

/* ------------------------------------------------------------------- list */

export function ListView({
  tasks, view, onOpen, showProject, selection, onChange,
}: {
  tasks: Task[]; view: ViewConfig; onOpen: (task: Task) => void; showProject?: boolean; selection?: Selection;
  onChange?: (next: ViewConfig) => void;
}) {
  const t = useT();
  const states = useStates(undefined);
  const labels = useLabels(undefined);
  const members = useMembers();
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const groups = useMemo(
    () => listOrder(groupTasks(tasks, view.groupBy, { states, members, labels, t })),
    [tasks, view.groupBy, states, members, labels, t],
  );

  // Shift-click needs the order the eye sees, not the order the array is in.
  const order = useMemo(() => groups.flatMap((group) => group.tasks.map((task) => task.id)), [groups]);

  if (!tasks.length) return <NoTasks tasks={tasks} view={view} onChange={onChange} />;

  return (
    <div>
      {groups.map((group) => {
        const ids = group.tasks.map((task) => task.id);
        const allSelected = !!selection && ids.every((id) => selection.has(id));
        return (
          <section key={group.id}>
            <div className="task-group">
              {selection && (
                <span
                  className={`select-box${selection.count === 0 ? ' idle' : ''}`}
                  onClick={() => selection.setMany(ids, !allSelected)}
                >
                  <input type="checkbox" checked={allSelected} aria-label={t('select.selectGroup')} onChange={() => {}} />
                </span>
              )}
              {/* The row's vertical padding lives on this button rather than on
                  the row, so the whole 35px band is tappable. With `padding: 0`
                  it looked like a row and answered to 19px of it, which on a
                  phone reads as a button that sometimes works. */}
              <button
                className="flex-1 min-w-0 flex items-center gap-2"
                aria-expanded={!collapsed[group.id]}
                style={{ border: 'none', background: 'none', cursor: 'pointer', gap: 7, padding: '14px 0 8px', font: 'inherit', color: 'inherit' }}
                onClick={() => setCollapsed((current) => ({ ...current, [group.id]: !current[group.id] }))}
              >
                <span>{group.title}</span>
                <span className="count">{group.tasks.length}</span>
                <Icon name={collapsed[group.id] ? 'chevronRight' : 'chevronDown'} size={13} className={`twist${collapsed[group.id] ? ' folded' : ''}`} />
              </button>
            </div>
            {!collapsed[group.id] && group.tasks.map((task) => (
              <TaskRow key={task.id} task={task} onOpen={onOpen} showProject={showProject} selection={selection} order={order} />
            ))}
          </section>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ board */

export function BoardView({
  tasks, view, onOpen, projectId, implied,
}: {
  tasks: Task[]; view: ViewConfig; onOpen: (task: Task) => void; projectId?: string; implied?: Implied;
}) {
  const t = useT();
  const states = useStates(projectId);
  const labels = useLabels(projectId);
  const members = useMembers();
  // Called for the subscription, not the value: a board redraws when a custom
  // field changes, and the cards read the field rows themselves.
  useFields(projectId);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overColumn, setOverColumn] = useState<string | null>(null);
  /** Where in the column the card would land — the gap the line is drawn in. */
  const [overIndex, setOverIndex] = useState<number | null>(null);
  /** A column drag in flight: the column under the pointer, and which edge. */
  const [columnDrop, setColumnDrop] = useState<{ id: string; before: boolean } | null>(null);

  const canWrite = useCanWrite();
  /** One confirmation for the whole board, rather than one waiting in every card. */
  const removal = useDeleteTask();
  /** `null` while the button is a button; a string while it is a field. */
  const [draftColumn, setDraftColumn] = useState<string | null>(null);
  /** The column whose name is being typed over, and what has been typed. */
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const deleteState = useDeleteState();

  const groups = useMemo(
    () => groupTasks(tasks, view.groupBy === 'none' ? 'state' : view.groupBy, { states, members, labels, t }),
    [tasks, view.groupBy, states, members, labels, t],
  );

  // Only on a project's own board, only when the columns are the states, and
  // only for somebody who may write. A board across several projects has no one
  // project to add a column to — nor an order of its own to change, which is
  // why the same test gates reordering.
  const grouping = view.groupBy === 'none' ? 'state' : view.groupBy;
  const ownColumns = canWrite && !!projectId && grouping === 'state';

  /** Dropping on a column both reorders and rewrites the grouped-by field. */
  /**
   * Drop a card into a column, at a position.
   *
   * `at` is the index it should land on among the column's other cards. A drop
   * used to append to the end regardless of where the card was released, which
   * is fine for a triage board and wrong for any board people order by hand.
   */
  const drop = (groupId: string, dropped?: Task, at?: number) => {
    const task = dropped ?? (dragId ? byId('task', dragId) : undefined);
    setDragId(null);
    setOverColumn(null);
    setOverIndex(null);
    if (!task) return;
    const column = groups.find((group) => group.id === groupId);
    const others = (column?.tasks ?? []).filter((other) => other.id !== task.id);
    const index = at === undefined ? others.length : Math.max(0, Math.min(at, others.length));
    const patch: Record<string, unknown> = {
      sort_order: orderKey(others[index - 1]?.sort_order ?? null, others[index]?.sort_order ?? null),
    };
    if (view.groupBy === 'state' || view.groupBy === 'none') patch.state_id = groupId;
    if (view.groupBy === 'priority') patch.priority = groupId;
    // The three columns that name a day set it. "Late", "After that" and
    // "Finished" are where a date or a state puts a card, not answers to give.
    if (view.groupBy === 'due' && ['today', 'tomorrow', 'none'].includes(groupId)) {
      patch.due_date = groupId === 'none' ? null : shiftDay(today(), groupId === 'today' ? 0 : 1);
    }
    if (view.groupBy === 'cycle') patch.cycle_id = groupId === 'none' ? null : groupId;
    if (view.groupBy === 'assignee') patch.assignees = groupId === 'none' ? [] : [groupId];
    if (view.groupBy === 'label') {
      // Adding rather than replacing, for the reason a rule adds one: a task can
      // carry several labels, and a drag that quietly stripped the rest would be
      // a destructive gesture that looks like a tidy-up. The "no label" column
      // is the one place that clears them, because that is what it says.
      patch.labels = groupId === 'none' ? [] : [...new Set([...(task.labels ?? []), groupId])];
    }
    update('task', task.id, patch);

    const field = byId('field', groupedField(view.groupBy) ?? undefined);
    if (field) {
      const current = readFieldValue(field.kind, byId('fieldValue', fieldValueId(task.id, field.id))?.value);
      // Same rule as labels: a several-of field gains the column it was dropped
      // on and keeps what it had, so the card stays in the columns it belongs
      // to rather than losing them to a drag.
      const next = groupId === 'none'
        ? emptyValue(field.kind)
        : field.kind === 'multi_select'
          ? [...new Set([...(current as string[]), groupId])]
          : field.kind === 'checkbox' ? true : groupId;
      setFieldValue(task, field, next);
    }
  };

  /** An empty name is a slip, not a rename: the column keeps the one it had. */
  const commitRename = () => {
    if (!renaming) return;
    const name = renaming.name.trim();
    const state = byId('state', renaming.id);
    setRenaming(null);
    if (state && name && name !== state.name) update('state', state.id, { name });
  };

  /**
   * Reordering the columns is reordering the states: the same fractional keys
   * the cards use, applied one level up. The order is the project's, not the
   * viewer's — the settings page and every other member see the change too.
   */
  const moveColumn = (stateId: string, targetId: string, before: boolean) => {
    setColumnDrop(null);
    if (!ownColumns || stateId === targetId) return;
    const rest = states.filter((state) => state.id !== stateId);
    let at = rest.findIndex((state) => state.id === targetId);
    if (at < 0) return;
    if (!before) at += 1;
    update('state', stateId, {
      sort_order: orderKey(rest[at - 1]?.sort_order ?? null, rest[at]?.sort_order ?? null),
    });
  };

  return (
    <div className="board">
      {groups.map((group, columnAt) => (
        <div
          key={group.id}
          className={`board-column${overColumn === group.id ? ' drop-target' : ''}${
            columnDrop?.id === group.id ? (columnDrop.before ? ' col-drop-before' : ' col-drop-after') : ''}`}
          onDragOver={(event) => {
            event.preventDefault();
            if (isDrag(event, STATE_DRAG)) {
              // A column drag. The question is which side of this column, not
              // which gap between its cards.
              const box = event.currentTarget.getBoundingClientRect();
              setColumnDrop({ id: group.id, before: event.clientX < box.left + box.width / 2 });
              return;
            }
            setOverColumn(group.id);
            // Which gap the pointer is nearest: measure the cards rather than
            // guess, so the line is where the card will actually go.
            const cards = [...event.currentTarget.querySelectorAll('.task-card')] as HTMLElement[];
            const visible = cards.filter((card) => !card.classList.contains('dragging'));
            let index = visible.length;
            for (let position = 0; position < visible.length; position++) {
              const box = visible[position].getBoundingClientRect();
              if (event.clientY < box.top + box.height / 2) {
                index = position;
                break;
              }
            }
            setOverIndex(index);
          }}
          onDragLeave={() => {
            setOverColumn((current) => (current === group.id ? null : current));
            setColumnDrop((current) => (current?.id === group.id ? null : current));
          }}
          onDrop={(event) => {
            event.preventDefault();
            if (isDrag(event, STATE_DRAG)) {
              // Read the side off the drop itself rather than trusting the
              // last dragover, which another column may have overwritten.
              const box = event.currentTarget.getBoundingClientRect();
              moveColumn(idFrom(event, STATE_DRAG), group.id, event.clientX < box.left + box.width / 2);
              return;
            }
            drop(group.id, undefined, overIndex ?? undefined);
          }}
        >
          {/* The header is the column's handle. Dragging a card and dragging a
              column are told apart by the drag's type — see `lib/drag.ts`. */}
          <header
            // Not while its name is a field: dragging across the text to select
            // it would pick the whole column up instead.
            draggable={ownColumns && renaming?.id !== group.id}
            onDragStart={ownColumns ? (event) => startDrag(event, STATE_DRAG, group.id) : undefined}
            onDragEnd={() => setColumnDrop(null)}
          >
            {renaming?.id === group.id ? (
              // In place, like adding a column: the name is where it is read,
              // so that is where it is changed. Enter or leaving the field
              // keeps it; Escape puts the old name back.
              <Input
                autoFocus
                inputSize="sm"
                className="flex-1 min-w-0"
                aria-label={t('board.columnName')}
                value={renaming.name}
                onChange={(event) => setRenaming({ id: group.id, name: event.target.value })}
                onBlur={commitRename}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') { event.preventDefault(); commitRename(); }
                  if (event.key === 'Escape') setRenaming(null);
                }}
              />
            ) : (
              <span className="flex-1 min-w-0 truncate">{group.title}</span>
            )}
            {(() => {
              // A limit is a number the team agreed, so it is shown as a
              // fraction and marked when it is broken — never enforced by
              // refusing a drop, which only teaches people to work elsewhere.
              const limit = view.groupBy === 'state' ? byId('state', group.id)?.wip_limit ?? 0 : 0;
              if (!limit) return <span className="text-muted">{group.tasks.length}</span>;
              const over = group.tasks.length > limit;
              return (
                <span className={over ? 'wip over' : 'wip'} title={t('state.wipHint', { limit })}>
                  {group.tasks.length}/{limit}
                </span>
              );
            })()}
            {/* The column's own commands. Moving is the same move the drag
                makes, for every device that cannot drag. Renaming and deleting
                were only in Project → Settings, a page nobody looking at a
                column thinks to open — the menu offered "left" and "right" and
                nothing else, which read as "a column cannot be changed" (KOL-14). */}
            {ownColumns && (
              <MenuButton
                variant="ghost" size="iconSm"
                title={t('board.columnMenu')}
                items={[
                  {
                    id: 'rename',
                    label: t('board.renameColumn'),
                    icon: <Icon name="pencil" size={13} />,
                    onSelect: () => setRenaming({ id: group.id, name: group.title }),
                  },
                  ...(columnAt > 0 ? [{
                    id: 'left',
                    label: t('board.moveColumnLeft'),
                    icon: <Icon name="chevronLeft" size={13} />,
                    onSelect: () => moveColumn(group.id, groups[columnAt - 1].id, true),
                  }] : []),
                  ...(columnAt < groups.length - 1 ? [{
                    id: 'right',
                    label: t('board.moveColumnRight'),
                    icon: <Icon name="chevronRight" size={13} />,
                    onSelect: () => moveColumn(group.id, groups[columnAt + 1].id, false),
                  }] : []),
                  // A project keeps one column, so the last one has no delete.
                  ...(groups.length > 1 ? [{
                    id: 'delete',
                    label: t('board.deleteColumn'),
                    icon: <Icon name="trash" size={13} />,
                    danger: true,
                    onSelect: () => {
                      const state = byId('state', group.id);
                      if (state) void deleteState.ask(state);
                    },
                  }] : []),
                ]}
              >
                <Icon name="dots" size={13} />
              </MenuButton>
            )}
          </header>
          <div className="items">
            {group.tasks.map((task, position) => (
              <Fragment key={task.id}>
                {overColumn === group.id && overIndex === position && dragId !== task.id && <div className="drop-line" />}
              <TaskCard
                task={task}
                onOpen={onOpen}
                implied={implied}
                dragging={dragId === task.id}
                moveTargets={groups.map((target) => ({
                  id: target.id,
                  title: target.title,
                  onSelect: () => drop(target.id, task),
                }))}
                onDelete={canWrite ? () => void removal.ask(task) : undefined}
                onDragStart={(event) => {
                  setDragId(task.id);
                  // Typed, so the sidebar can tell a card from a project and
                  // decide whether it will take it — see `lib/drag.ts`.
                  startDrag(event, TASK_DRAG, task.id);
                }}
                // Every drag ends here, including the ones this board never
                // hears about: dropped on a project in the sidebar, refused by
                // one, released over nothing, cancelled with Escape. Clearing
                // this only in `drop` left the card sitting at 45% opacity
                // until the board was rebuilt — a task that reads as disabled
                // because of a gesture that ended somewhere else.
                onDragEnd={() => { setDragId(null); setOverColumn(null); setOverIndex(null); }}
              />
              </Fragment>
            ))}
            {overColumn === group.id && overIndex !== null && overIndex >= group.tasks.length && <div className="drop-line" />}
            {!group.tasks.length && <span className="text-muted text-label" style={{ padding: '6px 2px' }}>{t('common.empty')}</span>}
          </div>
        </div>
      ))}

      {/*
        A column can only be added when the board *is* the columns — grouped by
        state. Grouped by assignee, "add a column" would mean adding a person,
        and by priority it would mean inventing a sixth priority; neither is a
        thing this button can honestly do.

        It was already possible in Project → Settings, at the foot of a long
        page. Every other tool puts it at the right-hand end of the board, which
        is where people look and where the shape of the board makes it obvious
        what is about to happen.
      */}
      {ownColumns && (
        <div className="board-column board-add">
          {draftColumn === null ? (
            <>
              <button type="button" onClick={() => setDraftColumn('')}>
                <Icon name="plus" size={14} /> {t('project.addColumn')}
              </button>
              <span className="text-muted text-label">{t('project.addColumnHint')}</span>
            </>
          ) : (
            // In place rather than a dialog. Adding three columns in a row is
            // the normal case the first time somebody sets a board up, and a
            // dialog that has to be dismissed between each one makes the third
            // feel like an argument.
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const name = draftColumn.trim();
                if (!name) { setDraftColumn(null); return; }
                create('state', {
                  project_id: projectId,
                  name,
                  group_key: 'unstarted',
                  color: '#64748b',
                  sort_order: orderKey(states[states.length - 1]?.sort_order ?? null, null),
                });
                setDraftColumn('');
              }}
            >
              <Input
                autoFocus
                aria-label={t('project.addColumn')}
                placeholder={t('project.newColumnPrompt')}
                value={draftColumn}
                onChange={(event) => setDraftColumn(event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Escape') setDraftColumn(null); }}
              />
              {/* Enter submits, and so does this. A form whose only way out is
                  the Enter key is one nobody finds on a phone — and the source
                  check in `forms.test.ts` says so before a person has to. */}
              <div className="flex items-center gap-1.5">
                <Button type="submit" size="sm" variant="primary" disabled={!draftColumn.trim()}>
                  {t('action.add')}
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setDraftColumn(null)}>
                  {t('action.cancel')}
                </Button>
              </div>
              <span className="text-muted text-label">{t('project.addColumnHint')}</span>
            </form>
          )}
        </div>
      )}
      {removal.dialog}
      {deleteState.dialog}
    </div>
  );
}

/* --------------------------------------------------------------- calendar */

export function CalendarView({ tasks, onOpen }: { tasks: Task[]; onOpen: (task: Task) => void }) {
  const t = useT();
  const [month, setMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [openDay, setOpenDay] = useState<string | null>(null);

  const days = useMemo(() => {
    const first = new Date(month);
    const offset = (first.getDay() + 6) % 7; // weeks start on Monday
    const start = new Date(first);
    start.setDate(first.getDate() - offset);
    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(start);
      date.setDate(start.getDate() + index);
      return date;
    });
  }, [month]);

  const byDate = useMemo(() => {
    const map = new Map<string, Task[]>();
    for (const task of tasks) {
      if (!task.due_date) continue;
      const bucket = map.get(task.due_date) ?? [];
      bucket.push(task);
      map.set(task.due_date, bucket);
    }
    return map;
  }, [tasks]);

  const iso = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const shift = (delta: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + delta, 1));

  return (
    <div style={{ padding: 12 }}>
      <div className="flex items-center gap-2 mb-2.5">
        <Button variant="ghost" size="icon" onClick={() => shift(-1)} aria-label={t('view.previousMonth')}><Icon name="chevronLeft" /></Button>
        <strong>{month.toLocaleDateString(currentLocale(), { month: 'long', year: 'numeric' })}</strong>
        <Button variant="ghost" size="icon" onClick={() => shift(1)} aria-label={t('view.nextMonth')}><Icon name="chevronRight" /></Button>
        <span className="flex-1 min-w-0" />
        <Button size="sm" onClick={() => setMonth(new Date(new Date().getFullYear(), new Date().getMonth(), 1))}>{t('common.today')}</Button>
      </div>
      <div className="calendar">
        {WEEKDAY_KEYS.map((weekday) => (
          <div className="weekday" key={weekday}>{t(weekday)}</div>
        ))}
        {days.map((date) => {
          const key = iso(date);
          const items = byDate.get(key) ?? [];
          return (
            <div
              key={key}
              className={`day${date.getMonth() !== month.getMonth() ? ' other' : ''}${key === today() ? ' today' : ''}`}
            >
              <span className="num">{date.getDate()}</span>
              {items.slice(0, 4).map((task) => (
                <button type="button" key={task.id} className="pill" onClick={() => onOpen(task)} title={task.title}>
                  {task.title}
                </button>
              ))}
              {/* The rest of a full day, in a list rather than out of reach (UX-12). */}
              {items.length > 4 && (
                <Popover open={openDay === key} onOpenChange={(open) => setOpenDay(open ? key : null)}>
                  <PopoverTrigger asChild>
                    <button
                      type="button" className="text-muted text-caption text-start hover:text-fg"
                      aria-label={t('view.moreOnDay', { count: items.length - 4, date: shortDate(key) })}
                    >
                      +{items.length - 4}
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="flex max-h-72 w-60 flex-col gap-0.5 overflow-y-auto">
                    {items.map((task) => (
                      <button
                        type="button" key={task.id} title={task.title}
                        className="truncate rounded-sm px-2 py-1 text-start text-label hover:bg-hover"
                        onClick={() => { setOpenDay(null); onOpen(task); }}
                      >
                        {task.title}
                      </button>
                    ))}
                  </PopoverContent>
                </Popover>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}


/* ------------------------------------------------------------------ table */

/** Columns, in the order they are shown. Narrow ones drop out on a phone. */
/** A column a project invented: truncated rather than allowed to set the width. */
const custom = 'max-w-55 overflow-hidden text-ellipsis';

const COLUMNS = [
  { id: 'identifier', label: 'table.id' as const, orderBy: null, narrow: true },
  { id: 'title', label: 'table.title' as const, orderBy: 'title' as const, narrow: false },
  { id: 'state', label: 'table.state' as const, orderBy: null, narrow: false },
  { id: 'assignees', label: 'table.assignees' as const, orderBy: null, narrow: false },
  { id: 'priority', label: 'table.priority' as const, orderBy: 'priority' as const, narrow: false },
  { id: 'due_date', label: 'table.due' as const, orderBy: 'due_date' as const, narrow: false },
  { id: 'estimate', label: 'table.estimate' as const, orderBy: null, narrow: true },
  { id: 'labels', label: 'table.labels' as const, orderBy: null, narrow: true },
  // Who and when, side by side at the end. Not sortable, the way the other
  // two people columns are not: sorting by a name means sorting by the
  // member list's idea of it, and `orderBy` is a saved view's field —
  // a new value there has to round-trip through every stored view.
  { id: 'created_by', label: 'table.createdBy' as const, orderBy: null, narrow: true },
  { id: 'updated_at', label: 'table.updated' as const, orderBy: 'updated_at' as const, narrow: true },
];

/**
 * One row per task and nothing else — the layout for comparing rather than
 * reading. Grouping still applies: a group becomes a header row rather than a
 * separate table, so the columns stay aligned down the whole page.
 */
export function TableView({
  tasks, view, onOpen, onChange, selection,
}: {
  tasks: Task[];
  view: ViewConfig;
  onOpen: (task: Task) => void;
  /** Clicking a sortable header changes the view, exactly as the menu does. */
  onChange?: (next: ViewConfig) => void;
  selection?: Selection;
}) {
  const t = useT();
  const states = useStates(undefined);
  const labels = useLabels(undefined);
  const members = useMembers();
  const memberMap = useMemberMap();
  const nameMap = useMemo(() => new Map([...memberMap].map(([id, user]) => [id, user.name])), [memberMap]);
  // A custom column is offered when every project on screen asks the field —
  // one project's list, or a mixed one whose projects share it (KOL-15). A
  // field only some of the rows are asked would be a column of blanks that
  // reads as "nobody answered" when the truth is "nobody was asked".
  const projectKey = [...new Set(tasks.map((task) => task.project_id))].sort().join(' ');
  const extra = useQuery(
    () => {
      const projects = projectKey ? projectKey.split(' ') : [];
      return projects.length
        ? list('field', (f) => !f.archived && !!f.show_in_table && projects.every((one) => coversProject(f, one)))
          .sort((a, b) => (a.sort_order < b.sort_order ? -1 : 1))
        : [];
    },
    [projectKey],
  );
  const extraKey = extra.map((field) => field.id).join(' ');
  const values = useQuery(() => {
    const map = new Map<string, string | null>();
    const wanted = new Set(extraKey ? extraKey.split(' ') : []);
    for (const row of list('fieldValue', (v) => wanted.has(v.field_id))) {
      map.set(`${row.task_id}.${row.field_id}`, row.value);
    }
    return map;
  }, [extraKey]);

  const groups = useMemo(
    () => listOrder(groupTasks(tasks, view.groupBy, { states, members, labels, t })),
    [tasks, view.groupBy, states, members, labels, t],
  );
  const order = useMemo(() => groups.flatMap((group) => group.tasks.map((task) => task.id)), [groups]);
  const allSelected = !!selection && order.length > 0 && order.every((id) => selection.has(id));

  if (!tasks.length) return <NoTasks tasks={tasks} view={view} onChange={onChange} />;

  return (
    <div className="table-wrap">
      <DataTable>
        <thead>
          <tr>
            {selection && (
              <Th className="w-7.5">
                <input
                  type="checkbox"
                  checked={allSelected}
                  aria-label={t('select.selectGroup')}
                  onChange={() => selection.setMany(order, !allSelected)}
                />
              </Th>
            )}
            {[...COLUMNS, ...extra.map((field) => ({ id: field.id, label: null, orderBy: null, narrow: true, field }))].map((column: any) => (
              // The built-in columns name themselves (`state`, `due_date`…) so
              // a column can be addressed; a project's own field is truncated
              // rather than allowed to set the width.
              <Th key={column.id} optional={column.narrow} className={column.field ? custom : column.id}>
                {column.field ? column.field.name : null}
                {column.orderBy && onChange ? (
                  <button
                    className="inline-flex cursor-pointer items-center gap-0.75 aria-pressed:text-fg"
                    aria-pressed={view.orderBy === column.orderBy}
                    onClick={() => onChange({ ...view, orderBy: column.orderBy! })}
                  >
                    {t(column.label)}
                    {view.orderBy === column.orderBy && <Icon name="chevronDown" size={11} />}
                  </button>
                ) : column.label ? t(column.label) : null}
              </Th>
            ))}
          </tr>
        </thead>
        {groups.map((group) => (
          <tbody key={group.id}>
            {/* A group's heading, inside the body it heads: the table's rhythm
                without a column heading's stickiness, and not a row you can
                open, so not a `Tr`. */}
            {view.groupBy !== 'none' && (
              <tr className="border-b border-line">
                <th colSpan={COLUMNS.length + extra.length + (selection ? 1 : 0)} className={cn(tableCell(), 'pt-3.5 text-label')}>
                  <span className="inline-flex items-center gap-1.5">
                    <span>{group.title}</span>
                    <span className={navCount}>{group.tasks.length}</span>
                  </span>
                </th>
              </tr>
            )}
            {group.tasks.map((task) => {
              const state = byId('state', task.state_id);
              const done = isDoneGroup(state?.group_key);
              const people = (task.assignees ?? []).map((id) => memberMap.get(id)).filter(Boolean) as any[];
              const author = memberMap.get(String(task.created_by ?? ''));
              return (
                <Tr key={task.id} selected={selection?.has(task.id)} onClick={() => onOpen(task)}>
                  {selection && (
                    <Td className="w-7.5" onClick={(event) => event.stopPropagation()}>
                      <SelectBox id={task.id} order={order} selection={selection} label={t('select.selectRow')} />
                    </Td>
                  )}
                  <Td optional className="identifier font-mono text-caption text-muted">{task.identifier}</Td>
                  {/* Struck through when it is done, and the button carries the
                      line on: see `rowOpen`. */}
                  <Td lead className={cn('title', done && 'text-muted line-through')}>
                    <button type="button" className={rowOpen}>{task.title}</button>
                  </Td>
                  <Td className="state">
                    <StateDot group={state?.group_key} color={state?.color} /> {state?.name ?? ''}
                  </Td>
                  <Td className="assignees"><AvatarStack users={people} size={20} /></Td>
                  <Td className="priority">
                    {task.priority !== 'none' && <><PriorityBars priority={task.priority} /> {t(priorityKey(task.priority))}</>}
                  </Td>
                  <Td className="due_date">{task.due_date ? <DueDate due={task.due_date} group={state?.group_key} /> : ''}</Td>
                  <Td optional className="estimate">{task.estimate ?? ''}</Td>
                  <Td optional className="labels"><LabelChips ids={task.labels ?? []} projectId={task.project_id} /></Td>
                  {/* An avatar rather than a name: the table already says
                      "person" that way in the assignees column, and the name is
                      on the hover and spelled out in the detail. Empty rather
                      than a "?" bubble where the creator has left the
                      workspace — a row of question marks is not information. */}
                  <Td optional className="created_by">{author ? <Avatar user={author} size={20} /> : null}</Td>
                  <Td optional className="updated_at">{shortDate(task.updated_at)}</Td>
                  {extra.map((field) => (
                    <Td optional className={custom} key={field.id}>
                      {formatFieldValue(field.kind, values.get(`${task.id}.${field.id}`), nameMap)}
                    </Td>
                  ))}
                </Tr>
              );
            })}
          </tbody>
        ))}
      </DataTable>
    </div>
  );
}

/* -------------------------------------------------------------- dispatcher */


export function TaskViews(props: {
  tasks: Task[];
  view: ViewConfig;
  onOpen: (task: Task) => void;
  projectId?: string;
  /** What this screen has already said — see `Implied` in `task-parts`. */
  implied?: Implied;
  showProject?: boolean;
  onChange?: (next: ViewConfig) => void;
  selection?: Selection;
}) {
  // The board and the calendar have no room for a checkbox column and no row
  // to put one in; selecting there is a different gesture, not a smaller one.
  if (props.view.layout === 'board') return <BoardView {...props} />;
  if (props.view.layout === 'calendar') return <CalendarView tasks={props.tasks} onOpen={props.onOpen} />;
  if (props.view.layout === 'table') return <TableView {...props} />;
  if (props.view.layout === 'gantt') {
    return <GanttView tasks={props.tasks} onOpen={props.onOpen} projectId={props.projectId} />;
  }
  return <ListView {...props} />;
}

