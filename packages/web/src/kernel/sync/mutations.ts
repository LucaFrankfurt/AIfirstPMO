/**
 * The write API used by the UI. Every call updates the local cache first and
 * queues the change for the server — so the interface never waits on a network
 * round trip, online or off.
 */
import {
  carryAnswers, compareOrder, comparePages, descendants, fieldValueId, leftBehind, orderKey, relocate, touchedFields,
  type EntityName, type Field, type LeftBehind, type Page, type PageFormat, type Priority, type ProjectVocabulary,
  type Task,
} from '@kolibri/shared';
import { now } from './clock';
import { applyChanges, byId, list, patchLocal, tables, together } from './store';
import { currentWorkspace, enqueue, keepRow, retract } from './sync';

export function update(entity: EntityName, id: string, patch: Record<string, unknown>): void {
  write(entity, id, patch, entity === 'task' ? touched(id, patch) : {});
}

/** `beside` is what this device shows with the change and does not send, because the server decides it. */
function write(entity: EntityName, id: string, patch: Record<string, unknown>, beside: object = {}): void {
  enqueue(entity, id, patch, 'upsert', patchLocal(entity, id, { ...patch, ...beside }));
}

export function create(entity: EntityName, patch: Record<string, unknown>, id: string = crypto.randomUUID()): string {
  const full = { workspace_id: currentWorkspace(), created_at: now(), deleted_at: null, ...patch, id };
  return together(() => {
    write(entity, id, full, entity === 'task' ? { state_since: now(), touched_at: now() } : {});
    // Saying something about a task is touching it. Not a change of the row's own, so not a new date on it either.
    const about = entity === 'comment' ? byId('task', patch.task_id as string | null) : undefined;
    if (about) {
      const row = { ...about, touched_at: now() };
      applyChanges({ task: [row] });
      keepRow('task', { ...row });
    }
    return id;
  });
}

export function remove(entity: EntityName, id: string): void {
  enqueue(entity, id, {}, 'delete', patchLocal(entity, id, { deleted_at: now() }));
}

export function restore(entity: EntityName, id: string): void {
  enqueue(entity, id, { deleted_at: null }, 'upsert', patchLocal(entity, id, { deleted_at: null }));
}

/* -------------------------------------------------------------------- tasks */

/** The two dates about a task that the lists to clear up from are read by. The server keeps them. */
type Dates = Pick<Task, 'touched_at' | 'state_since'>;
const datesOf = (task: Task): Dates => ({ touched_at: task.touched_at ?? null, state_since: task.state_since ?? null });

/**
 * What a change does to those dates, until the server has said so itself.
 *
 * It says so with its answer, and on a train there is none: stuck work that
 * somebody had just gone through stayed on the list of stuck work, "untouched
 * for 20 days", until the evening.
 */
function touched(id: string, patch: Record<string, unknown>): Partial<Dates> {
  const fields = touchedFields(tables.task.get(id) ?? {}, patch);
  return {
    ...(fields.length ? { touched_at: now() } : {}),
    ...(fields.includes('state_id') ? { state_since: now() } : {}),
  };
}

export interface NewTask {
  project_id: string;
  title: string;
  description?: string;
  state_id?: string;
  priority?: Priority;
  assignees?: string[];
  labels?: string[];
  cycle_id?: string | null;
  module_id?: string | null;
  parent_id?: string | null;
  due_date?: string | null;
  estimate?: number | null;
  /** `weekly:2` and friends — see `scheduler.ts`. */
  recurrence?: string | null;
  /** The agenda point it came out of, when a meeting is where it was agreed. */
  agenda_item_id?: string | null;
}

export function createTask(input: NewTask, actorId: string): string {
  const stateId = input.state_id ?? defaultStateId(input.project_id);
  const first = list('task', (t) => t.project_id === input.project_id).sort(byOrder)[0];
  return create('task', {
    project_id: input.project_id,
    title: input.title.trim(),
    description: input.description ?? null,
    state_id: stateId,
    priority: input.priority ?? 'none',
    assignees: input.assignees ?? [],
    labels: input.labels ?? [],
    subscribers: [actorId],
    cycle_id: input.cycle_id ?? null,
    module_id: input.module_id ?? null,
    parent_id: input.parent_id ?? null,
    due_date: input.due_date ?? null,
    estimate: input.estimate ?? null,
    recurrence: input.recurrence ?? null,
    agenda_item_id: input.agenda_item_id ?? null,
    archived: 0,
    created_by: actorId,
    // Optimistic placeholder — the server hands back the real identifier.
    identifier: `${byId('project', input.project_id)?.key ?? '…'}-?`,
    sort_order: orderKey(null, first?.sort_order ?? null),
  });
}

export const byOrder = (a: { sort_order?: string }, b: { sort_order?: string }) =>
  compareOrder(a.sort_order ?? '', b.sort_order ?? '');

export function defaultStateId(projectId: string): string | undefined {
  const project = byId('project', projectId);
  if (project?.default_state_id && byId('state', project.default_state_id)) return project.default_state_id;
  return list('state', (s) => s.project_id === projectId).sort(byOrder)[0]?.id;
}

/** Drop a task between two neighbours, optionally into a different column. */
export function moveTask(task: Task, before: Task | undefined, after: Task | undefined, patch: Record<string, unknown> = {}): void {
  update('task', task.id, { ...patch, sort_order: orderKey(before?.sort_order ?? null, after?.sort_order ?? null) });
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** What a row holds now of the fields a patch would set. A list a device never received is an empty one. */
const heldOf = (row: object, patch: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(patch).map(([field, next]) =>
    [field, (row as Record<string, unknown>)[field] ?? (Array.isArray(next) ? [] : null)]));

/**
 * One change to several tasks, and the way back out of it.
 *
 * Forty tasks changed by one tap are forty previous values nobody wrote down,
 * so they are kept here, by whoever overwrites them. A task that already is
 * what it is asked to become is not written and not counted: "changed 3 tasks"
 * over two that were and one that was not is a number nobody can check.
 *
 * The undo is ordinary edits, so it works in a tunnel like the change did. It
 * puts back only what still holds the value written here — a field somebody has
 * set to something else since is a decision of theirs, and not this one's to
 * take back.
 */
export function updateTasks(
  tasks: Task[], patch: Record<string, unknown> | ((task: Task) => Record<string, unknown>),
): { count: number; undo: () => void } {
  const written: { id: string; set: Record<string, unknown>; was: Record<string, unknown>; finished: number | null; dates: Dates }[] = [];
  together(() => {
    for (const task of tasks) {
      const set = typeof patch === 'function' ? patch(task) : patch;
      const was = heldOf(task, set);
      if (same(was, set)) continue;
      written.push({ id: task.id, set, was, finished: task.completed_at ?? null, dates: datesOf(task) });
      update('task', task.id, set);
    }
  });
  return {
    count: written.length,
    undo: () => together(() => {
      for (const { id, set, was, finished, dates } of written) {
        const row = byId('task', id) as Record<string, unknown> | undefined;
        const back = Object.fromEntries(Object.entries(was).filter(([field]) => row && same(row[field], set[field])));
        const whole = Object.keys(back).length === Object.keys(was).length;
        // The server dates a task the moment it is finished, and this one was before.
        if ('state_id' in back && finished) back.completed_at = finished;
        // A slip that was taken back is nobody having touched it. The server sees the same in its own trail.
        if (Object.keys(back).length) write('task', id, back, whole ? dates : touched(id, back));
      }
    }),
  };
}

/**
 * What a project offers, read out of the local mirror.
 *
 * Assembled here rather than inside `relocate` so the rule itself stays a pure
 * function the server can run too — the same code, over rows read from two very
 * different places.
 */
export function vocabularyOf(projectId: string): ProjectVocabulary {
  return {
    id: projectId,
    states: list('state', (row) => row.project_id === projectId)
      .map((row) => ({ id: row.id, name: row.name ?? '', group_key: row.group_key, sort_order: row.sort_order })),
    labels: list('label', (row) => !row.project_id || row.project_id === projectId)
      .map((row) => ({ id: row.id, name: row.name, project_id: row.project_id ?? null })),
    cycles: list('cycle'),
    modules: list('module'),
    defaultStateId: byId('project', projectId)?.default_state_id ?? null,
    arrivalStateId: byId('project', projectId)?.arrival_state_id ?? null,
  };
}

/** Whether a task goes to a project because the task above it is there: no arrival of its own. See `landingState`. */
export const followsParent = (task: Task, projectId: string): boolean =>
  byId('task', task.parent_id)?.project_id === projectId;

/**
 * Everything about a task that a move decides, as one patch.
 *
 * And the day it was finished, where there is one, for a move that reopened
 * it. Left out rather than sent as null: a task finished a moment ago has a
 * date here only once the server has answered.
 */
const filingOf = (row: Task) => ({
  project_id: row.project_id,
  state_id: row.state_id ?? null,
  labels: row.labels ?? [],
  cycle_id: row.cycle_id ?? null,
  module_id: row.module_id ?? null,
  parent_id: row.parent_id ?? null,
  // The server takes the name off where that person cannot open the project it went to.
  ...(row.reviewer_id ? { reviewer_id: row.reviewer_id } : {}),
  ...(row.completed_at ? { completed_at: row.completed_at } : {}),
  sort_order: row.sort_order,
});

/**
 * These tasks and everything under them, at any depth: each once, and every
 * parent before its parts, whatever order they were ticked in.
 *
 * Out of every task in the mirror and not only one project's: a sub-tree may
 * span two, because a parent could be moved before this walk existed and
 * `parent_id` has never been required to stay in one place.
 */
export function withSubtasks(taskIds: string[]): string[] {
  const everything = list('task');
  const family = new Set<string>();
  for (const id of taskIds) {
    if (!byId('task', id)) continue;
    for (const one of descendants(id, everything)) {
      // One reached again from a task above it goes after that task.
      family.delete(one);
      family.add(one);
    }
  }
  return [...family];
}

/**
 * Tasks into the trash, with everything under them, and the way back.
 *
 * The server takes the sub-tasks along. They are written here as well, for the
 * reason a move does it: they leave the screen with their parent and not when
 * the answer comes, and what the server refuses is put back row by row.
 *
 * They come back in the reverse of the order they went. What connects two of
 * them went with the first and can only return with the last; see
 * `cascadeProject` on the server.
 */
export function removeTasks(taskIds: string[]): { ids: string[]; undo: () => void } {
  const ids = withSubtasks(taskIds);
  together(() => { for (const id of ids) remove('task', id); });
  return { ids, undo: () => together(() => { for (const id of [...ids].reverse()) restore('task', id); }) };
}

/** What a move did, for the sentence that says so. */
export interface Moved {
  /** Every task that changed project, the sub-tasks that followed included. Empty when there was nothing to do. */
  ids: string[];
  /** What could not come along, per task. */
  left: LeftBehind[];
  undo: () => void;
}

/**
 * File tasks under a different project, sub-tasks and all.
 *
 * Applied locally rather than left to the server, for the same reason a new
 * task is: the board has to lose the card and the destination has to gain it
 * the moment the pointer is released, online or not. The server applies the
 * same rule when the change arrives, so a client that is out of date about the
 * destination's columns cannot leave the row in one that does not exist.
 *
 * **The sub-tree moves, not the one card.** A sub-task is not filed on its
 * own — it is part of the work above it, and the only list that shows it
 * beside its siblings is that parent's. Leaving the children behind splits one
 * job across two boards, each child wearing the old project's columns and
 * labels and a breadcrumb pointing at a parent that is no longer there. The
 * server does the same thing for a move that does not come from here; see
 * `followParent` in the work rules.
 *
 * Several at once rather than a loop in the caller, because a selection is one
 * act: a parent and its child both ticked are one tree, and there is one thing
 * to undo.
 *
 * **The undo restores rather than moves back.** A second move would decide
 * everything again — the nearest column, the labels with a counterpart — and
 * arrive somewhere near where it began. So what each row held is kept, and
 * written. A row that has gone on to a third project since is left there.
 *
 * `also` is what else changes about a task on the way, for a caller that does
 * more than move it: one change to the task and one line to undo, rather than a
 * stop in the column a move alone would have chosen — which rules and people
 * would have been told about.
 */
export function moveTasksToProject(taskIds: string[], projectId: string, also?: (task: Task) => Partial<Task> | undefined): Moved {
  const nothing: Moved = { ids: [], left: [], undo: () => undefined };
  const destination = byId('project', projectId);
  if (!destination || destination.archived || destination.is_container) return nothing;

  const family = withSubtasks(taskIds.filter((id) => byId('task', id)?.project_id !== projectId));
  const moving = family
    .map((id) => byId('task', id))
    .filter((row): row is Task => !!row && row.project_id !== projectId);
  if (!moving.length) return nothing;

  const to = vocabularyOf(projectId);
  const vocabularies = new Map<string, ProjectVocabulary>();
  const from = (id: string): ProjectVocabulary => {
    let known = vocabularies.get(id);
    if (!known) vocabularies.set(id, known = vocabularyOf(id));
    return known;
  };

  // They arrive at the top of their new project rather than wherever their old
  // keys happen to fall: two projects' orderings are unrelated, and a task
  // landing in the middle of a list it has never been in is a task nobody sees
  // arrive. The keys below keep the family's own order rather than inverting it.
  const top = list('task', (row) => row.project_id === projectId).sort(byOrder)[0]?.sort_order ?? null;
  let previous: string | null = null;

  const more = new Map(moving.map((row) => [row.id, (taskIds.includes(row.id) && also?.(row)) || {}]));
  const before = new Map(moving.map((row) => [row.id, { ...heldOf(row, more.get(row.id)!), ...filingOf(row) }]));
  const dates = new Map(moving.map((row) => [row.id, datesOf(row)]));
  const carried = new Map<string, Carried>();
  const left: LeftBehind[] = [];
  together(() => {
    for (const row of moving) {
      previous = orderKey(previous, top);
      carried.set(row.id, carryFields(row, projectId));
      left.push(leftBehind(row, from(row.project_id), to));
      update('task', row.id, {
        // Its parent is before it in this list and has been written by now.
        ...relocate(row, from(row.project_id), to, followsParent(row, projectId)),
        ...more.get(row.id),
        project_id: projectId,
        sort_order: previous,
      });
    }
  });

  const undo = () => together(() => {
    const still = family.filter((id) => byId('task', id)?.project_id === projectId);
    /*
     * Parents first, and the ones that never moved as well, saying where they
     * are. The server takes a sub-tree along with its parent, so putting a
     * parent back drags everything below it; each row's own write then lands
     * after the drag and says where that row belongs.
     */
    for (const id of still) {
      const back = before.get(id) ?? filingOf(byId('task', id)!);
      write('task', id, back, dates.get(id) ?? touched(id, back));
    }
    // The answers after the tasks, because the server carries answers when a
    // task moves, and what stood in them is what has to be written last.
    for (const id of still) carried.get(id)?.answers();
    for (const id of still.reverse()) carried.get(id)?.fields();
  });
  return { ids: moving.map((row) => row.id), left, undo };
}

/** The two halves of taking a task's answers back. The fields go last: they ask who still needs them. */
interface Carried { answers: () => void; fields: () => void }

/**
 * The custom-field half of a move: the answers go with the task (KOL-15).
 *
 * `carryAnswers` decides; this writes. Every answer row is re-filed under the
 * destination whatever else happens, because the row's `project_id` is what
 * decides which devices are sent it — left on the old project, an answer the
 * destination shows would never reach the people who only see the destination.
 * Written before the task itself, so a device that pulls between the two sees
 * a field asked in a project before it sees a task there that answers it.
 *
 * Returns what takes it back. A field is only narrowed again while it is still
 * as this left it and nobody else there answers it by now — a second task
 * moved a moment later relies on the same widening and wrote none of its own.
 */
function carryFields(task: Task, projectId: string): Carried {
  const rows = list('fieldValue', (row) => row.task_id === task.id);
  if (!rows.length) return { answers: () => undefined, fields: () => undefined };
  const held = rows.map((row) => ({ id: row.id, was: { project_id: row.project_id, value: row.value } }));
  const move = carryAnswers(rows, list('field'), projectId);

  const changed: { id: string; set: Partial<Field>; was: Record<string, unknown> }[] = [];
  const change = (id: string, set: Partial<Field>) => {
    changed.push({ id, set, was: heldOf(byId('field', id)!, set) });
    update('field', id, set);
  };
  for (const { field, scope } of move.widened) change(field, scope);
  for (const { field, options } of move.options) change(field, { options });
  for (const row of rows) {
    if (row.project_id !== projectId) update('fieldValue', row.id, { project_id: projectId });
  }
  const made: string[] = [];
  for (const copy of move.copies) {
    const id = fieldValueId(task.id, copy.to);
    if (byId('fieldValue', id)) update('fieldValue', id, { project_id: projectId, value: copy.value });
    else made.push(create('fieldValue', { project_id: projectId, task_id: task.id, field_id: copy.to, value: copy.value }, id));
  }

  return {
    answers: () => {
      for (const { id, was } of held) update('fieldValue', id, was);
      for (const id of made) remove('fieldValue', id);
    },
    fields: () => {
      for (const { id, set, was } of [...changed].reverse()) {
        const field = byId('field', id);
        if (!field || !same(heldOf(field, set), set)) continue;
        const added = set.options?.filter((option) => !(was.options as string[]).includes(option));
        const needed = list('fieldValue', (row) => row.field_id === id && !!row.value).some((row) => (added
          // A several-of answer is stored as the JSON of its choices.
          ? added.some((option) => row.value === option || row.value!.includes(JSON.stringify(option)))
          : row.project_id === projectId));
        if (!needed) update('field', id, was);
      }
    },
  };
}

export function toggleAssignee(task: Task, userId: string): void {
  const assignees = task.assignees ?? [];
  update('task', task.id, {
    assignees: assignees.includes(userId) ? assignees.filter((id) => id !== userId) : [...assignees, userId],
  });
}

export function toggleLabel(task: Task, labelId: string): void {
  const labels = task.labels ?? [];
  update('task', task.id, {
    labels: labels.includes(labelId) ? labels.filter((id) => id !== labelId) : [...labels, labelId],
  });
}

/* -------------------------------------------------------------------- pages */

export function createPage(
  input: {
    title?: string; project_id?: string | null; parent_id?: string | null;
    content?: string; format?: PageFormat; icon?: string;
    /** Who may see it — the whole workspace unless said. A copy of something private says. */
    access?: Page['access'];
    /** What kind of document it is: a template's, or a series'. */
    type_id?: string | null;
    labels?: string[];
    /** A page whose sub-pages are dated entries — see `isSeries`. */
    series?: number;
    /** Written for people outside the workspace — see `isPublicKnowledge`. */
    public_knowledge?: number;
  },
  actorId: string,
): string {
  // `comparePages`, so the last sibling is the one the tree draws last even
  // where two keys are equal — see `organise.ts` in shared.
  const siblings = list('page', (p) => (p.parent_id ?? null) === (input.parent_id ?? null)).sort(comparePages);
  return create('page', {
    title: input.title ?? 'Untitled',
    icon: input.icon ?? '📄',
    content: input.content ?? '',
    format: input.format ?? 'markdown',
    project_id: input.project_id ?? null,
    parent_id: input.parent_id ?? null,
    access: input.access ?? 'workspace',
    archived: 0,
    created_by: actorId,
    sort_order: orderKey(siblings[siblings.length - 1]?.sort_order ?? null, null),
    ...(input.type_id ? { type_id: input.type_id } : {}),
    ...(input.labels?.length ? { labels: input.labels } : {}),
    ...(input.series ? { series: 1 } : {}),
    ...(input.public_knowledge ? { public_knowledge: 1 } : {}),
  });
}

/* ----------------------------------------------------------------- comments */

export function comment(
  target: { task_id?: string; page_id?: string },
  body: string,
  actorId: string,
  anchor: unknown = null,
  /** What the anchored passage should say instead, for a suggestion. */
  suggestion: string | null = null,
): string {
  return create('comment', {
    task_id: target.task_id ?? null,
    page_id: target.page_id ?? null,
    body,
    author_id: actorId,
    reactions: {},
    anchor,
    suggestion,
  });
}

/** Take back what an act of one's own has just said, together with that act. Where it is still in the queue, nobody ever hears of it. */
export function unsay(commentId: string): void {
  if (!retract('comment', commentId)) remove('comment', commentId);
}

/* ------------------------------------------------------------ notifications */

export function markNotificationRead(id: string, read = true): void {
  update('notification', id, { read_at: read ? now() : null });
}

export function markAllRead(userId: string): void {
  together(() => {
    for (const row of tables.notification.values()) {
      if (row.user_id === userId && !row.read_at && !row.deleted_at) markNotificationRead(row.id);
    }
  });
}
