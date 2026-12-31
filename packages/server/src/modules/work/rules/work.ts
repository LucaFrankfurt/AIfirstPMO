/**
 * The rules a task, a project and the things hung off them live by.
 *
 * `guardTransition` goes through the `guards` hook for the same reason chat's
 * three do: a column can name the roles allowed to receive work, which is a
 * permission check and is skipped for the server's own writes.
 */

import {
  COMMENT_RESOLUTIONS, ENTITIES, ENTITY_NAMES, LINK_COLUMNS, type EntityName, attachmentSubject, carryAnswers, escapeHtml,
  fieldValueId, findAnchor, isAttachmentSubject, isDoneGroup, missingFor, orderKey, passageOf, PRIORITIES, refuses, type ColumnNeed,
  type ProjectVocabulary, type State, type Task, relocate, soleLink, TASK_TITLE_MAX, touchedFields,
} from '@kolibri/shared';
import { all, get, nextSeq, type Row, run } from '../../../kernel/platform/db/index.ts';
import { badRequest, forbidden, HttpError } from '../../../kernel/platform/http.ts';
import { hasOpenSubtasks, isBlocked } from '../open.ts';
import { byHand, cameFrom, datesBefore } from '../../../kernel/write-path/takeback.ts';
import {
  canSeePage, canSeeProject, canSeeSubject, canSeeTask, type EntityRule, isWorkspaceAdmin, parseIds, settleAuthored,
  settleProjectScope, wouldLoop, writeEntity, type WriteOpts,
} from '../../../kernel/write-path/repo.ts';

const asId = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

const ROLE_RANK: Record<string, number> = { guest: 0, member: 1, admin: 2, owner: 3 };

/**
 * Who may move a task into a column.
 *
 * A state can name the workspace roles allowed to receive work — "only a lead
 * marks something done". Empty means anybody who can write, which is every
 * column until somebody says otherwise. Checked here rather than in the
 * interface, because the interface is not the only way in: REST, MCP and a
 * phone that was offline all come through this function.
 *
 * It does not apply to the server's own writes: an import or a recurrence
 * rolling a task forward is not a person moving a card. A rule is asked it all
 * the same, with the role its author had when it was saved — see `engine.ts` —
 * or writing one would be a way past every column's list.
 *
 * Nor to somebody putting back what they have just taken out: see `takeback.ts`.
 */
function guardTransition(stateId: string, existing: Row | undefined, opts: WriteOpts): void {
  if (cameFrom(existing, stateId, opts)) return;
  mayMoveInto(stateId, get<Row>(
    `SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND deleted_at IS NULL`,
    opts.workspaceId, opts.actorId,
  )?.role as string | undefined);
}

/** Refuses unless this role may move work into this column. */
export function mayMoveInto(stateId: string, role: string | null | undefined): void {
  const state = get<Row>(`SELECT name, allowed_roles FROM states WHERE id = ?`, stateId);
  if (!state) return;
  let allowed: string[] = [];
  try {
    const parsed = JSON.parse(String(state.allowed_roles ?? '[]'));
    if (Array.isArray(parsed)) allowed = parsed.map(String);
  } catch { /* a column with an unreadable rule is a column with no rule */ }
  if (!allowed.length) return;

  // A role that outranks every role named is allowed: naming "member" and
  // meaning "and not an owner" is not what anybody writes down.
  const bar = Math.min(...allowed.map((name) => ROLE_RANK[name] ?? 99));
  if (role && (allowed.includes(role) || (ROLE_RANK[role] ?? -1) >= bar)) return;

  // The parts beside the sentence: a rule that ran into this is read about in three languages.
  throw Object.assign(forbidden(`Only ${allowed.join(' or ')} may move work into “${state.name}”`), { details: { column: String(state.name), roles: allowed } });
}

/** The needs of a column in the words of an error, which are English like every other. */
const NEED_WORDS: Record<ColumnNeed, string> = {
  assignee: 'somebody on it', due_date: 'a due date', estimate: 'an estimate',
  subtasks: 'every sub-task finished', unblocked: 'nothing blocking it', reviewer: 'a reviewer',
};

/** What keeps this task out of this column, or nothing: the column asks for nothing, has it, or only says so. */
export function keptOut(stateId: string, task: Pick<Task, 'id' | 'assignees' | 'due_date' | 'estimate' | 'reviewer_id'>): ColumnNeed[] {
  const state = get<Row>(`SELECT needs, needs_mode FROM states WHERE id = ?`, stateId) as unknown as State | undefined;
  return refuses(state) ? missingFor(state, task, { blocked: isBlocked, openSubtasks: hasOpenSubtasks }) : [];
}

/** The column a task lands in when nobody names one. */
const startOf = (project: Row): string | undefined => (project.default_state_id as string | null)
  ?? get<Row>(`SELECT id FROM states WHERE project_id = ? AND deleted_at IS NULL ORDER BY sort_order LIMIT 1`, project.id)?.id;

/**
 * Refuses a task that lacks what the column it would come into asks for.
 *
 * Asked once the write has settled which column that is, because a task made
 * without naming one, and one moved to another project, get theirs on the way.
 * Of people, assistants and tokens alike: the board says so before it lets a
 * card go, and this is for every way in that is not the board.
 *
 * Not of an import, which files what was true somewhere else, nor of the
 * server's own writes. Nor of a sub-task that comes along when its parent
 * changes projects: it goes where the parent went, and leaving it behind would
 * split one job across two boards. Nor of a task that goes back to where the
 * same person took it out a moment ago: it was in there without. And a new task
 * may always be written down where new tasks start: what it lacks is what it is
 * there to be given.
 */
function guardNeeds(id: string, values: Record<string, unknown>, existing: Row | undefined, opts: WriteOpts): void {
  if (opts.system || opts.cause?.door === 'import') return;
  const stateId = values.state_id;
  if (typeof stateId !== 'string' || !stateId || stateId === existing?.state_id) return;
  const next = { ...existing, ...values, id } as Row;
  const project = existing ? undefined : get<Row>(`SELECT id, default_state_id FROM projects WHERE id = ?`, next.project_id);
  if (project && startOf(project) === stateId) return;
  if (existing && next.parent_id && next.project_id !== existing.project_id
    && get(`SELECT 1 FROM tasks WHERE id = ? AND project_id = ? AND deleted_at IS NULL`, next.parent_id, next.project_id)) return;
  const missing = keptOut(stateId, { ...next, assignees: parseIds(next.assignees) } as unknown as Task);
  if (!missing.length || cameFrom(existing, stateId, opts)) return;
  const name = get<Row>(`SELECT name FROM states WHERE id = ?`, stateId)?.name;
  throw Object.assign(
    new HttpError(409, `“${name}” asks for ${missing.map((need) => NEED_WORDS[need]).join(', ')} first`, 'column_needs'),
    { details: { needs: missing } },
  );
}

/** A task is filed only into a project its writer can see, on create and on a move, whichever door it came through. */
function guardProjectTarget(values: Record<string, unknown>, existing: Row | undefined, opts: WriteOpts): void {
  if (values.project_id === undefined || values.project_id === existing?.project_id) return;
  const project = get<Row>(`SELECT workspace_id FROM projects WHERE id = ?`, String(values.project_id));
  if (!project) throw badRequest('task.project_id must reference an existing project');
  // Another workspace's project is `guardReferences`' refusal to make.
  if (project.workspace_id === opts.workspaceId && !canSeeProject(opts.actorId, String(values.project_id))) {
    throw new HttpError(403, 'That project is private', 'project_closed');
  }
}

/**
 * Whoever is asked to look can open what they are asked about.
 *
 * A name from another workspace, of somebody who has left, or of a guest who
 * is not on this private project would be a review nobody is ever told about:
 * the notice, the list and the task itself are all kept from them. Asked of
 * the change and not of the field, so a task whose reviewer has since left can
 * still be edited by a client that sends it back whole.
 *
 * Out of a device's queue it is no reason to lose the rest: the project was
 * closed to them while somebody wrote two hours of notes and put their name on
 * it. Then the name is left out, as `leaveOut` does with what the writer cannot
 * see, unless it was all the change was about.
 */
const outsideReviewer = (values: Record<string, unknown>, existing: Row | undefined): boolean => !!values.reviewer_id
  && values.reviewer_id !== existing?.reviewer_id && !canSeeProject(String(values.reviewer_id), String(values.project_id ?? existing?.project_id ?? ''));

function guardReviewer(values: Record<string, unknown>, existing: Row | undefined, opts: WriteOpts): void {
  if (!outsideReviewer(values, existing)) return;
  const beside = !existing || Object.keys(values).some((field) => field !== 'reviewer_id' && values[field] !== existing[field]);
  if (opts.queued && beside) return;
  throw new HttpError(400, 'Only somebody who can open this project can be asked to review a task in it', 'reviewer_outside');
}

/** `YYYY-MM-DD`, and a day the calendar has: every date comparison in the app is a string comparison. */
function isDay(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(value);
}

const TASK_IDS = ['state_id', 'parent_id', 'cycle_id', 'module_id', 'reviewer_id'] as const;

/** The columns boards, sums and sorts read, refused rather than stored when nothing can read them. */
export function guardTaskFields(values: Record<string, unknown>): void {
  const refuse = (field: string, what: string): never => { throw badRequest(`task.${field} must be ${what}`); };
  const given = (field: string): boolean => values[field] !== undefined && values[field] !== null;
  if (values.title !== undefined && (typeof values.title !== 'string' || values.title.length > TASK_TITLE_MAX)) {
    refuse('title', `text of at most ${TASK_TITLE_MAX} characters`);
  }
  if (values.priority !== undefined && !(PRIORITIES as readonly unknown[]).includes(values.priority)) {
    refuse('priority', `one of ${PRIORITIES.join(', ')}`);
  }
  if (given('estimate') && !(typeof values.estimate === 'number' && Number.isFinite(values.estimate))) {
    refuse('estimate', 'a number or null');
  }
  for (const field of ['start_date', 'due_date']) if (given(field) && !isDay(values[field])) refuse(field, 'a YYYY-MM-DD date or null');
  // A boolean has been stored as 1 or 0 by the time a rule sees it.
  if (values.archived !== undefined && values.archived !== 0 && values.archived !== 1) refuse('archived', 'true or false');
  // So has an object, as its JSON text: no id starts with a brace or a bracket.
  for (const field of TASK_IDS) {
    if (given(field) && (typeof values[field] !== 'string' || !values[field] || /^[[{]/.test(String(values[field])))) {
      refuse(field, 'an id or null');
    }
  }
}

/**
 * When it came to its column, and when somebody last touched it.
 *
 * Stamped here, after a move between projects has settled which column that
 * is: the write's own patch often does not say, so a stamp on the patch was
 * missing for a task created with no column and for every move an assistant
 * made — and "in review for three days" began counting from the day an idea
 * was written down.
 *
 * A write that says what the task says already touches nothing, and one that
 * takes a slip back puts the dates back with it: see `takeback.ts`.
 */
function stampTask(values: Record<string, unknown>, existing: Row | undefined, forced: Record<string, unknown>, opts: WriteOpts): void {
  const now = Date.now();
  const stamp = (field: 'state_since' | 'touched_at', at = now) => { values[field] = at; forced[field] = at; };
  const moved = !existing || (values.state_id !== undefined && values.state_id !== existing.state_id);
  const touched = !existing || (byHand(opts) && touchedFields(existing, values).length > 0);
  const { since, touched: before } = existing ? datesBefore(existing, values, opts) : {};
  if (moved) stamp('state_since', since);
  if (touched || before) stamp('touched_at', before);
}

function applyTaskInvariants(values: Record<string, unknown>, existing: Row | undefined, forced: Record<string, unknown>, opts: WriteOpts): void {
  // Asked once more, now that the column is settled. A task filed without
  // naming one gets the project's default, and one moved to another project gets
  // the column that means the same there: neither was in the write the guard
  // read, and the app, which names the column itself, was refused both.
  if (!opts.system && values.state_id && values.state_id !== existing?.state_id) guardTransition(String(values.state_id), existing, opts);
  stampTask(values, existing, forced, opts);
  const stateId = (values.state_id ?? existing?.state_id) as string | undefined;
  if (values.state_id !== undefined && stateId) {
    const state = get<{ group_key: string }>(`SELECT group_key FROM states WHERE id = ?`, stateId);
    const done = isDoneGroup(state?.group_key);
    const wasDone = existing?.completed_at != null;
    if (done && !wasDone) {
      // An undo that finishes a task again says when it had been finished:
      // forty tasks put back into Done today were not all finished today, and
      // the cycle's numbers would count them as if they were.
      const said = existing ? Number(values.completed_at) : 0;
      if (!(said > 0 && said <= Date.now())) {
        values.completed_at = Date.now();
        forced.completed_at = values.completed_at;
      }
    } else if (!done && wasDone) {
      values.completed_at = null;
      forced.completed_at = null;
    }
  }
}
/**
 * What a project offers, read out of SQLite.
 *
 * The mirror image of the interface's own reader — the rule that consumes this
 * is one shared function, so the two cannot drift apart about what "the same
 * column in another project" means.
 */
export function vocabularyOf(projectId: string): ProjectVocabulary {
  const project = get<Row>(`SELECT workspace_id, default_state_id, arrival_state_id FROM projects WHERE id = ?`, projectId);
  const shared = (table: 'cycles' | 'modules') => all<Row>(
    `SELECT id, project_id, projects FROM ${table} WHERE workspace_id = ? AND deleted_at IS NULL`, project?.workspace_id ?? null,
  ).map((row) => ({ id: String(row.id), project_id: asId(row.project_id), projects: parseIds(row.projects) }));
  return {
    id: projectId,
    states: all<Row>(
      `SELECT id, name, group_key, sort_order FROM states WHERE project_id = ? AND deleted_at IS NULL`, projectId,
    ).map((row) => ({
      id: String(row.id), name: String(row.name ?? ''), group_key: row.group_key as never, sort_order: String(row.sort_order ?? ''),
    })),
    labels: all<Row>(
      `SELECT id, name, project_id FROM labels
        WHERE workspace_id = ? AND (project_id = ? OR project_id IS NULL) AND deleted_at IS NULL`,
      project?.workspace_id ?? null, projectId,
    ).map((row) => ({ id: String(row.id), name: String(row.name ?? ''), project_id: asId(row.project_id) })),
    cycles: shared('cycles'),
    modules: shared('modules'),
    defaultStateId: asId(project?.default_state_id),
    arrivalStateId: asId(project?.arrival_state_id),
  };
}
/**
 * A field that is gone takes its answers with it.
 *
 * Tombstones rather than a `DELETE`, because every other device has those rows
 * too and only a tombstone tells them. Written through the same path, so they
 * get a sequence number and reach the clients on the next pull.
 */
function tombstoneValuesOf(field: Row, opts: WriteOpts): void {
  const values = all<Row>(`SELECT id FROM field_values WHERE field_id = ? AND deleted_at IS NULL`, field.id);
  for (const value of values) {
    writeEntity('fieldValue', String(value.id), {}, { ...opts, op: 'delete', system: true, silent: true });
  }
}



/**
 * What a project contains, read from the registry rather than listed here.
 *
 * Every entity with a `project_id` belongs to the project that column names —
 * that is what the column means — so the cascade is derived rather than
 * enumerated, and an entity added later is carried without anybody
 * remembering to come back. The alternative was a list of twenty-five names
 * that would be twenty-four the first time somebody added one.
 *
 * `activity` is an exception, and it is a real one: the log is the record
 * that the thing existed and who did what to it. A deletion that erased its
 * own history would be the one kind of deletion nobody could audit. It is not
 * a collection either — the registry already keeps it out of REST for the same
 * reason.
 *
 * `projectMember` is the other. The list says who may open a private project,
 * and in the trash that is who may put it back. Deleted with it, the project
 * was nobody's: gone from the trash of whoever had just deleted it, and refused
 * to them when they undid it. The list goes when the project is emptied out;
 * see `emptyTrash`.
 */
const CONTAINED = ENTITY_NAMES.filter(
  (name) => name !== 'activity' && name !== 'projectMember' && (ENTITIES[name].fields as readonly string[]).includes('project_id'),
);

/**
 * A deleted project takes its contents with it, and a restored one brings them
 * back.
 *
 * Nothing cascaded before, and the result was not a display problem. A task's
 * `project_id` is `NOT NULL`, so a task whose project is gone is structurally
 * an orphan: it stayed live in every list, in every report and on every synced
 * device, while `list_projects` and every project-scoped call refused the
 * project it named. `DOOM-1` sat in somebody's own work with no `DOOM` to open.
 *
 * The worse half was invisible. `purgeable()` collects rows with a
 * `deleted_at`, and those tasks had none — so emptying the trash removed the
 * project and left its contents behind **permanently**, unreachable and
 * un-purgeable, in every workspace where a project had ever been deleted.
 *
 * Tombstones rather than a `DELETE`, for the reason `docs/sync.md` gives and
 * `tombstoneValuesOf` above follows: every other device holds these rows and
 * only a tombstone tells it otherwise. `silent` keeps the live stream to one
 * nudge instead of one per row; the webhooks are deliberately *not* silenced,
 * because there is no `project.deleted` event a receiver could infer the rest
 * from, and a mirror that never hears about five hundred deleted tasks is a
 * mirror holding five hundred tasks that no longer exist.
 *
 * **Restoring takes back exactly what this deletion took.** Anything already
 * in the trash before the project went stays there, which is what
 * `deleted_at >= ` the project's own timestamp says: the cascade stamps its
 * rows in the same transaction, so they are at or after it, and a row somebody
 * deleted last week is before it. The one case it reads wrong is a row deleted
 * in the same millisecond as the project, which comes back with it — a
 * bounded, harmless mistake next to keeping a list of what was taken.
 *
 * One deletion, one date, all the way down (`goneAt`). What connects two tasks
 * goes with the first of them and can only come back with the last, and stayed
 * in the trash where that one had gone a millisecond later than it.
 *
 * A project below this one that whoever deletes it cannot open stays. See `inSight`.
 */
function cascadeProject(project: Row, restoring: boolean, opts: WriteOpts): void {
  const write = (entity: EntityName, id: string) =>
    writeEntity(entity, id, {}, { ...opts, system: true, silent: true, ...(restoring ? {} : { op: 'delete' as const, goneAt: Number(project.deleted_at) }) });

  for (const entity of CONTAINED) {
    const rows = restoring
      ? all<Row>(
        `SELECT id FROM ${ENTITIES[entity].table} WHERE project_id = ? AND deleted_at >= ?`,
        project.id, Number(project.deleted_at ?? 0),
      )
      : all<Row>(
        `SELECT id FROM ${ENTITIES[entity].table} WHERE project_id = ? AND deleted_at IS NULL`, project.id,
      );
    for (const row of rows) write(entity, String(row.id));
  }

  /* A project nests, so a container takes its children — and each child's own
     effect takes it from there, which is why this recurses without saying so.
     The tree cannot loop: `wouldLoop` refuses a parent that would make one. */
  const children = restoring
    ? all<Row>(`SELECT id, deleted_at FROM projects WHERE parent_id = ? AND deleted_at >= ?`, project.id, Number(project.deleted_at ?? 0))
    : all<Row>(`SELECT id, deleted_at FROM projects WHERE parent_id = ? AND deleted_at IS NULL`, project.id);
  for (const child of children) if (goesAlong(child, child.id, project, opts)) write('project', String(child.id));
}

/**
 * Whether whoever is changing something can see this project, and what they do
 * to the thing above may be done to what is in there.
 *
 * Nobody deletes or moves work in a project they cannot open, by way of a task
 * above it that they can. They were not asked about it either: a device counts
 * the parts it knows of. A rule sees what everybody sees, because the person who
 * happened to set it off did not ask for any of this.
 */
const inSight = (projectId: unknown, opts: WriteOpts, asEverybody = opts.cause?.door === 'rule'): boolean => (asEverybody
  ? !!get(`SELECT 1 FROM projects WHERE id = ? AND visibility = 'public'`, projectId)
  : canSeeProject(opts.actorId, String(projectId)));

/**
 * Whether a part of something goes to the trash with it, or comes back.
 *
 * One that stays, stays as it is, under what is in the trash now: nothing is
 * written into a project by somebody outside it, and it has its place again when
 * the thing above it comes back. Until then the screens list it as a task of its
 * own. What went in one act has one date, so it comes back whoever puts it back;
 * by a later one it went on its own, or before a deletion had one.
 */
const goesAlong = (part: Row, projectId: unknown, whole: Row, opts: WriteOpts): boolean =>
  (!!part.deleted_at && part.deleted_at === whole.deleted_at) || inSight(projectId, opts);

const TASK_PARTS: [EntityName, string][] = [
  ['comment', 'task_id'], ['attachment', 'task_id'], ['fieldValue', 'task_id'],
  ['testBrief', 'task_id'], ['testRun', 'task_id'], ['codeRef', 'task_id'],
];

/** `cascadeProject` for a task: otherwise purging it leaves its parts live and unpurgeable. */
function cascadeTask(task: Row, restoring: boolean, opts: WriteOpts): void {
  const write = (entity: EntityName, id: unknown) =>
    writeEntity(entity, String(id), {}, { ...opts, system: true, silent: true, ...(restoring ? {} : { op: 'delete' as const, goneAt: Number(task.deleted_at) }) });
  const since = Number(task.deleted_at ?? 0);
  const pick = (table: string, where: string, ...params: unknown[]): Row[] => restoring
    ? all<Row>(`SELECT id FROM ${table} r WHERE (${where}) AND r.deleted_at >= ?`, ...params, since)
    : all<Row>(`SELECT id FROM ${table} r WHERE (${where}) AND r.deleted_at IS NULL`, ...params);

  for (const [entity, column] of TASK_PARTS) {
    for (const row of pick(ENTITIES[entity].table, `r.${column} = ?`, task.id)) write(entity, row.id);
  }
  // A relation only comes back once both of its ends are live again.
  const ends = restoring
    ? ` AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id IN (r.task_id, r.related_task_id) AND t.deleted_at IS NOT NULL)`
    : '';
  for (const row of pick('task_relations', `(r.task_id = ? OR r.related_task_id = ?)${ends}`, task.id, task.id)) write('relation', row.id);
  // Each sub-task's own effect carries on below it.
  for (const { id } of pick('tasks', 'r.parent_id = ?', task.id)) {
    const part = get<Row>(`SELECT id, project_id, deleted_at FROM tasks WHERE id = ?`, id)!;
    if (part.project_id === task.project_id || goesAlong(part, part.project_id, task, opts)) write('task', id);
  }
}

/**
 * Whether a task goes to a project because the task above it is there.
 *
 * Asked of the parent's row rather than handed down by `followParent`: by the
 * time that walk reaches a sub-task its parent has been written, and a sub-task
 * a device files after its parent looks exactly the same from here.
 */
export const followsParent = (parentId: unknown, destination: string): boolean => !!asId(parentId)
  && get<Row>(`SELECT project_id FROM tasks WHERE id = ? AND deleted_at IS NULL`, parentId)?.project_id === destination;

/**
 * A task that changed projects, and everything on it that belonged to the old
 * one.
 *
 * The interface performs the move itself so the board reacts without a round
 * trip; this is the same rule applied where the interface is not the caller —
 * a `PATCH {project_id}` over REST, an MCP call, an import, an automation,
 * any of which would otherwise leave the row in a column its new board does
 * not have and wearing labels nothing can render.
 *
 * `relocate` answers for the task as this write would leave it, and whatever
 * already belongs where it is going comes back from it unchanged. So a client
 * that did the work is left alone, a caller that named a column of the
 * destination has it, and only what is actually wrong comes back `forced`.
 */
function settleProjectMove(
  values: Record<string, unknown>, existing: Row, forced: Record<string, unknown>,
): void {
  const destination = String(values.project_id);

  /**
   * A container holds projects, not tasks — so nothing may be moved into one.
   *
   * The rule itself is old: a project with tasks in it is refused the flag, a
   * few lines further down. The hole was the other direction. Nothing stopped
   * a `PATCH {project_id: <a container>}`, and the interface's own guard is in
   * `moveTasksToProject`, which REST, MCP, an import and an automation all go
   * around. A container renders a list of projects and no board at all, so the
   * task arrived somewhere with no screen that shows it.
   *
   * Refused the way the flag is, through `forced` rather than a throw: this
   * write may be one row of a batch from a device that has been away.
   */
  if (Number(get<Row>(`SELECT is_container FROM projects WHERE id = ?`, destination)?.is_container ?? 0) === 1) {
    values.project_id = existing.project_id;
    forced.project_id = values.project_id;
    return;
  }

  const from = vocabularyOf(String(existing.project_id));
  const to = vocabularyOf(destination);
  const effective = (field: string): unknown => (values[field] !== undefined ? values[field] : existing[field]);
  // A column of neither project says nothing about how far the task is; the one it sits in does.
  const named = asId(values.state_id);
  const known = [...from.states, ...to.states].some((state) => state.id === named);
  const task = {
    state_id: known ? named : asId(existing.state_id),
    labels: parseIds(effective('labels')),
    cycle_id: asId(effective('cycle_id')),
    module_id: asId(effective('module_id')),
  };
  const landing = relocate(task, from, to, followsParent(effective('parent_id'), destination));
  const settle = (field: string, value: unknown) => { values[field] = value; forced[field] = value; };

  if (landing.state_id !== asId(effective('state_id'))) settle('state_id', landing.state_id);
  if (landing.labels.join() !== task.labels.join()) settle('labels', JSON.stringify(landing.labels));
  if (landing.cycle_id !== task.cycle_id) settle('cycle_id', landing.cycle_id);
  if (landing.module_id !== task.module_id) settle('module_id', landing.module_id);
  // Not on the project it went to: asked about something they cannot open.
  const reviewer = asId(effective('reviewer_id'));
  if (reviewer && !canSeeProject(reviewer, destination)) settle('reviewer_id', null);
}

/**
 * Whether a sub-task may be taken along.
 *
 * One from where the parent was, always. One from somewhere else only where it
 * is in sight of whoever is moving.
 */
const mayDrag = (child: Row, from: string, opts: WriteOpts): boolean =>
  child.project_id === from || inSight(child.project_id, opts, opts.cause?.door === 'rule' || !!opts.system);

/**
 * The sub-tasks of a task that moved, which go where their parent went.
 *
 * A sub-task is not filed on its own: it is part of the piece of work above
 * it, and the only screen that lists it beside its siblings is that parent's.
 * Leaving the children behind splits one job across two boards — each child
 * still in the old project, each breadcrumb pointing at a parent that is no
 * longer there, and each child's state, labels and cycle still the old
 * project's while the parent's are the new one's.
 *
 * The whole sub-tree rather than the floor below, walked here rather than left
 * to each child's own effect to continue. A child that is *already* in the
 * destination needs no write, and no write means no effect — so recursing that
 * way would stop at it and leave its own children behind, which is the one
 * shape the client would have moved. `seen` is what makes a tree that arrived
 * looped from two offline devices terminate rather than spin; `descendants` in
 * `@kolibri/shared` is the same walk over a list, and the client calls that.
 *
 * Except a part that was kept in another, private project: somebody put it
 * there, and whoever moves the parent may not even know that it exists. It
 * stays, still under its parent, and nobody is shown it by this. `mayDrag`.
 *
 * Not `system`, because this *is* a change somebody made and each child's own
 * history should say so. `silent` for the reason the project cascade is: the
 * parent's own write publishes last, and one nudge is enough for a client to
 * pull the lot.
 */
function followParent(task: Row, from: string, opts: WriteOpts): void {
  const destination = String(task.project_id);
  // One task was moved, and that is the news. Its parts coming along is what
  // moving it means: ten sub-tasks are not ten arrivals to a rule or an inbox.
  const cause = { door: 'cascade' as const, ref: String(task.id), name: String(task.identifier ?? '') };
  const seen = new Set<string>([String(task.id)]);
  const queue = [String(task.id)];

  while (queue.length) {
    for (const child of all<Row>(`SELECT id, project_id FROM tasks WHERE parent_id = ? AND deleted_at IS NULL`, queue.shift())) {
      const id = String(child.id);
      if (seen.has(id)) continue;
      seen.add(id);
      queue.push(id);
      if (String(child.project_id) === destination || !mayDrag(child, from, opts)) continue;
      writeEntity('task', id, { project_id: destination }, { ...opts, op: 'upsert', silent: true, cause });
    }
  }
}

/**
 * A moved task's custom-field answers, which go where it went (KOL-15).
 *
 * The rule is `carryAnswers` in `@kolibri/shared`; the interface applies it
 * itself in `moveTasksToProject`, and this is the same rule for a move that did
 * not come from a screen. Run as an effect, after the task's row has its new
 * project, and once per row of a sub-tree, since `followParent` writes each
 * child and each child's write comes back through here.
 *
 * Every answer row is re-filed under the new project, which is what the pull
 * filter and the push guard read: left on the old one, an answer the new
 * project's screen shows would never reach anybody who sees only that project,
 * and they could not change it either. A client that already did all of this
 * leaves nothing to write — the fields cover the destination by then, and the
 * rows already name it.
 *
 * `silent` for the reason `followParent` is: the task's own write publishes,
 * and one nudge is enough for a client to pull the lot.
 */
function carryFieldAnswers(task: Row, opts: WriteOpts): void {
  const destination = String(task.project_id);
  const rows = all<Row>(
    `SELECT id, field_id, value, project_id FROM field_values WHERE task_id = ? AND deleted_at IS NULL`, task.id,
  );
  if (!rows.length) return;
  const fields = all<Row>(
    `SELECT id, name, kind, options, project_id, projects, archived FROM custom_fields
      WHERE workspace_id = ? AND deleted_at IS NULL`,
    task.workspace_id,
  ).map((row) => ({
    id: String(row.id),
    name: String(row.name ?? ''),
    kind: row.kind as never,
    options: parseIds(row.options),
    project_id: asId(row.project_id),
    projects: parseIds(row.projects),
    archived: Number(row.archived ?? 0),
  }));
  const move = carryAnswers(
    rows.map((row) => ({ field_id: String(row.field_id), value: (row.value as string | null) ?? null })),
    fields, destination,
  );
  const write = (entity: EntityName, id: string, values: Record<string, unknown>) =>
    writeEntity(entity, id, values, { ...opts, op: 'upsert', silent: true });

  for (const { field, scope } of move.widened) write('field', field, scope);
  for (const { field, options } of move.options) write('field', field, { options });
  for (const row of rows) {
    if (String(row.project_id) !== destination) write('fieldValue', String(row.id), { project_id: destination });
  }
  for (const copy of move.copies) {
    write('fieldValue', fieldValueId(String(task.id), copy.to), {
      project_id: destination, task_id: task.id, field_id: copy.to, value: copy.value,
    });
  }
}

/**
 * Whether this person may change this comment.
 *
 * Written the day comments became editable, and the hole it closes predates
 * that: `body` was an ordinary synced field with no rule on it at all, so
 * `PATCH /api/comments/<id>` from any member who could see the task rewrote
 * a colleague's words under that colleague's name — and `DELETE` removed them.
 * Nothing in the interface offered it, which is exactly why it survived: the
 * screen only ever showed the pencil to the author, and the screen is not the
 * only way in. The matching rule for a message has been in `chat.ts` since
 * messages were editable, and this is deliberately the same shape.
 *
 * Three cases, because a comment has one a message does not:
 *
 * - **Your own.** Anything. That is what editing is.
 * - **Somebody else's.** A reaction and nothing else — your own name in a list
 *   beside their words is not a change to them. Anything alongside it is an
 *   edit, including the `deleted_at` a delete arrives as.
 * - **A guest's**, left through a public share link, with no account behind it.
 *   Nobody may rewrite it: there is no author to be, and putting words in an
 *   outsider's mouth under the name they typed is worse than either of the
 *   above. It still has to be removable — a share link is a door to strangers —
 *   so an admin or owner may delete it, and only delete it.
 */
function guardCommentWrite(values: Record<string, unknown>, existing: Row | undefined, opts: WriteOpts): void {
  if (!existing) {
    // Said about something the writer can see, or not said. A new comment was
    // waved through, so a member could leave one on a colleague's private page
    // — or pin one to a board on their private canvas — by naming its id.
    if (values.task_id && values.task_id !== opts.pressedOn && !canSeeTask(opts.actorId, String(values.task_id))) throw new HttpError(403, 'That task is not yours to see', 'out_of_reach');
    if (!values.task_id && values.page_id && !canSeePage(opts.actorId, String(values.page_id))) {
      throw new HttpError(403, 'That page is private', 'out_of_reach');
    }
    return;
  }
  // What a reader may do to somebody else's comment: react to it, and settle
  // it — resolve a thread, accept or reject a suggestion. Neither changes a
  // word of what they said, and settling is the reason a suggestion exists.
  const reactingOnly = Object.keys(values).every((field) => field === 'reactions' || field === 'resolution');
  const seen = existing.task_id
    ? canSeeTask(opts.actorId, String(existing.task_id))
    : canSeePage(opts.actorId, String(existing.page_id));

  if (existing.author_id) {
    if (existing.author_id === opts.actorId) return;
    if (!reactingOnly) throw forbidden('Only the author can change a comment');
    // The carve-out is checked rather than assumed: the row reached this
    // person's device through the pull filter or it did not, and a write
    // arriving for one that did not is not a reaction.
    if (!seen) throw forbidden('That comment is not yours to see');
    return;
  }

  const deletingOnly = Object.keys(values).every((field) => field === 'deleted_at');
  if (!seen) throw forbidden('That comment is not yours to see');
  if (reactingOnly) return;
  if (!deletingOnly) throw forbidden('A note left from outside cannot be rewritten');
  if (!isWorkspaceAdmin(String(existing.workspace_id), opts.actorId)) {
    throw forbidden('Only an admin can remove a note left from outside');
  }
}

/**
 * A comment is written once and then it is somebody's words.
 *
 * Which columns an edit may not touch, and nothing else: the stamping of
 * `edited_at`, the parsing of a fixed JSON column on the way back to the
 * client, and the reconciling of the reactions map are `settleAuthored` in the
 * kernel, shared with the one other entity that is somebody's words. Its
 * docblock says what the two copies cost.
 *
 * `anchor` is in the list on purpose: moving it would silently reattach
 * somebody else's remark to a sentence they never read.
 */
const COMMENT_FIXED = ['task_id', 'page_id', 'parent_id', 'author_id', 'guest_name', 'anchor'] as const;

/** A JSON column as it arrives at a rule: an object, a string holding one, or nothing. */
function jsonOf(raw: unknown): Record<string, unknown> | null {
  if (!raw) return null;
  if (typeof raw === 'object') return raw as Record<string, unknown>;
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * How a comment is settled, and by whom.
 *
 * `resolution` is one of three words or nothing; anything else is an open
 * comment rather than a refusal, because it arrives from devices three versions
 * old as easily as from this one. Accepting or rejecting is only a thing a
 * suggestion can be — an ordinary comment told it was accepted is resolved.
 *
 * Who and when are stamped here, never taken from the client, for the reason
 * `edited_at` is: "Ada accepted this" is a claim about this server's records.
 *
 * And a suggestion needs a passage. One whose anchor names none — a pin on a
 * canvas with no quote, a comment on the whole page — has nothing to replace,
 * so it is stored as the ordinary comment it then is.
 */
function settleResolution(
  values: Record<string, unknown>, existing: Row | undefined, forced: Record<string, unknown>, opts: WriteOpts,
): void {
  const settle = (field: string, value: unknown): void => {
    values[field] = value;
    forced[field] = value;
  };
  if (!existing && values.suggestion !== undefined && values.suggestion !== null) {
    if (!passageOf(jsonOf(values.anchor) as never)) settle('suggestion', null);
    else if (typeof values.suggestion !== 'string') settle('suggestion', String(values.suggestion));
  }
  if (values.resolution === undefined) return;
  // An import or a copy carries a comment's status as it was; it is history
  // being moved, not a decision being made now.
  if (opts.system) return;
  // A comment does not arrive already settled: settling is a decision about
  // one that exists, and "accepted" on arrival would be a suggestion marked
  // done that changed nothing.
  if (!existing) {
    if (values.resolution !== null) settle('resolution', null);
    return;
  }
  const isSuggestion = (values.suggestion ?? existing?.suggestion) !== null && (values.suggestion ?? existing?.suggestion) !== undefined;
  let resolution = (COMMENT_RESOLUTIONS as readonly unknown[]).includes(values.resolution) ? String(values.resolution) : null;
  if (!isSuggestion && (resolution === 'accepted' || resolution === 'rejected')) resolution = 'resolved';
  // Accepted is final: the text has been written, and reopening the thread
  // would offer to write it a second time.
  if (existing?.resolution === 'accepted' && resolution !== 'accepted') resolution = 'accepted';
  if (resolution !== values.resolution) settle('resolution', resolution);
  if (resolution === (existing?.resolution ?? null)) return;
  settle('resolved_by', resolution ? opts.actorId : null);
  settle('resolved_at', resolution ? Date.now() : null);
}

/**
 * Write an accepted suggestion into what it was made on.
 *
 * On the server, against the text as it stands at this moment, found again by
 * its quote — not against the copy the person accepting it was looking at,
 * which may be minutes old on a device that was offline. The write is a
 * content-only write, so the CRDT is moved to match by `crdt.edit`, which is
 * a diff: everything else anybody typed meanwhile stays.
 *
 * A passage that is no longer there refuses the acceptance, and the comment
 * stays open: a suggestion silently applied to the wrong sentence, or marked
 * accepted while changing nothing, is worse than being told it went stale.
 *
 * On an HTML page and on a board the replacement is text, so it is escaped:
 * somebody suggesting "use <b> here" means the words, not a tag.
 */
function applySuggestion(row: Row, opts: WriteOpts): void {
  const anchor = jsonOf(row.anchor);
  const passage = passageOf(anchor as never);
  if (!passage || row.suggestion === null || row.suggestion === undefined) return;
  const board = typeof anchor?.board === 'string' ? anchor.board : null;
  const target = board
    ? get<Row>(`SELECT id, content, deleted_at FROM artboards WHERE id = ? AND page_id = ?`, board, String(row.page_id ?? ''))
    : get<Row>(`SELECT id, content, format, deleted_at FROM pages WHERE id = ?`, String(row.page_id ?? ''));
  if (!target || target.deleted_at) throw badRequest('What this suggestion was made on is gone');
  const text = String(target.content ?? '');
  const found = findAnchor(text, passage);
  if (!found) throw badRequest('The passage this suggestion is about has changed since, so it cannot be applied');
  const replacement = String(row.suggestion);
  const written = board || target.format === 'html' ? escapeHtml(replacement) : replacement;
  writeEntity(board ? 'artboard' : 'page', String(target.id), {
    content: `${text.slice(0, found.start)}${written}${text.slice(found.end)}`,
  }, { ...opts, op: undefined });
}


/**
 * You cannot hang a file on something you cannot open.
 *
 * `storeFile` is not the only way an attachment row appears. A client may
 * `POST /api/workspaces/:ws/attachments` with any body the registry accepts,
 * and a phone that was offline pushes the same row through sync — so the upload
 * route checking the subject would leave two doors that do not. This is the
 * third door and the one they all go through.
 *
 * What it buys is not the bytes: those are `canSeeFile`'s business and are
 * content-addressed anyway. It is that a member cannot *file* something into a
 * project they are not on, where the people who are on it will read it as
 * theirs — and cannot move an existing attachment out of a task they may see
 * into one they may not, which is the half a create-only check would miss.
 *
 * An unnamed subject is allowed and is the loose case: `storeFile` writes an
 * avatar and a pasted image with no link at all. An unknown `subject_kind` is
 * refused by name rather than ignored, because a row this build cannot resolve
 * is invisible to every reader — it would be written, mirrored to nobody, and
 * shown nowhere, which looks exactly like the upload having failed.
 *
 * Skipped for `opts.system`, like every other guard: an import, a restore or a
 * project copy is the server moving its own rows and has already decided.
 */
function guardAttachmentWrite(
  values: Record<string, unknown>, existing: Row | undefined, opts: WriteOpts,
): void {
  if (values.subject_kind !== undefined && values.subject_kind !== null && !isAttachmentSubject(values.subject_kind)) {
    throw badRequest(`${String(values.subject_kind)} is not something a file can be attached to`);
  }
  // The row as it will be, not as it arrived: a patch that names no link at all
  // leaves the existing one standing, and that is the subject to ask about.
  const subject = attachmentSubject({ ...existing, ...values });
  if (!subject) return;
  /*
   * In this workspace, and then visible in it.
   *
   * Two questions, because the second does not imply the first: a private
   * project refuses a stranger, but a product belongs to its whole workspace,
   * so `canSeeSubject` alone would let somebody who is in two workspaces file a
   * row in one against a row in the other. Nothing would *see* that row — the
   * pull scopes the subject to the workspace too — which is the reason to
   * refuse it rather than to shrug: a row no reader can resolve looks exactly
   * like the upload having failed.
   */
  const row = get<Row>(`SELECT workspace_id FROM ${ENTITIES[subject.kind].table} WHERE id = ?`, subject.id);
  if (!row || row.workspace_id !== opts.workspaceId) {
    throw badRequest(`There is no ${subject.kind} ${subject.id} in this workspace`);
  }
  if (!canSeeSubject(opts.actorId, subject.kind, subject.id)) {
    throw forbidden(`That ${subject.kind} is not yours`);
  }
}

export const workRules = {
  entities: ['task', 'project', 'comment', 'attachment', 'view', 'field'],
  defaults(entity, id, values, opts, setForced) {
    if (entity === 'task') {
      const project = get<Row>(`SELECT * FROM projects WHERE id = ?`, values.project_id);
      if (!project) throw badRequest('task.project_id must reference an existing project');
      if (project.workspace_id !== opts.workspaceId) throw badRequest('project belongs to another workspace');
      if (values.number === undefined || values.identifier === undefined) {
        let number = Number(project.next_number ?? 1);
        // A key can be reused after a rename or a delete, and the old tasks keep their identifiers.
        while (get<Row>(
          `SELECT 1 AS found FROM tasks WHERE workspace_id = ? AND identifier = ?`, project.workspace_id, `${project.key}-${number}`,
        )) number++;
        run(`UPDATE projects SET next_number = ? WHERE id = ?`, number + 1, project.id);
        setForced('number', number);
        setForced('identifier', `${project.key}-${number}`);
      }
      if (!values.state_id) {
        const fallback = startOf(project);
        if (fallback) setForced('state_id', fallback);
      }
      if (!values.created_by) setForced('created_by', opts.actorId);
      if (!values.sort_order) {
        // After the last card in its column, rather than one constant every server-made task shares.
        const last = get<Row>(
          `SELECT sort_order FROM tasks WHERE project_id = ? AND state_id IS ? AND deleted_at IS NULL
            ORDER BY sort_order DESC LIMIT 1`,
          project.id, values.state_id ?? null,
        );
        setForced('sort_order', orderKey((last?.sort_order as string | undefined) ?? null, null));
      }
      if (!values.subscribers) values.subscribers = JSON.stringify([opts.actorId]);
    }
    if (entity === 'comment' && !values.author_id) setForced('author_id', opts.actorId);
    if (entity === 'attachment' && !values.uploaded_by) setForced('uploaded_by', opts.actorId);
    if (entity === 'view' && !values.owner_id) setForced('owner_id', opts.actorId);
    if (entity === 'project') {
      if (!values.key) setForced('key', `P${id.slice(0, 4).toUpperCase()}`);
      if (!values.name) setForced('name', 'Untitled project');
    }
  },
  guards(entity, id, values, existing, opts) {
    if (entity === 'task') {
      guardTaskFields(values);
      guardProjectTarget(values, existing, opts);
      guardReviewer(values, existing, opts);
    }
    // Not of a write that names the column it is in: nothing is moved.
    if (entity === 'task' && values.state_id !== undefined && values.state_id !== existing?.state_id) guardTransition(String(values.state_id), existing, opts);
    if (entity === 'comment') guardCommentWrite(values, existing, opts);
    if (entity === 'attachment') guardAttachmentWrite(values, existing, opts);
  },
  invariants(entity, id, values, existing, forced, opts) {
    /**
     * Exactly one of the five link columns, every time.
     *
     * Two legal spellings of one attachment would mean the task's own Files
     * section misses it, the project export's three `EXISTS` miss it, and
     * `storeFile`'s de-duplication writes a second row for the same bytes. So
     * `soleLink` reduces whatever arrived to the single link
     * `attachmentSubject` reads — see `registry/attachments.ts`, which is the
     * only code that knows which kinds have a column of their own.
     *
     * Asked of the row **as it will be** and not of the write alone: a `PATCH`
     * that names only `subject_id` means "the same kind, a different id", and
     * reading the write on its own would see no kind and clear the link
     * altogether.
     *
     * Through `forced`, so a device that sent another spelling is told what was
     * written rather than going on believing its own copy.
     */
    if (entity === 'attachment' && LINK_COLUMNS.some((column) => values[column] !== undefined)) {
      const sole = soleLink({ ...existing, ...values });
      if (sole) {
        Object.assign(values, sole);
        Object.assign(forced, sole);
      }
    }
    /**
     * A sub-task cannot sit under itself, directly or at any remove.
     *
     * Nothing could build one until the parent became a field a person can set:
     * sub-tasks were only ever created *under* something. Now that it can be
     * chosen, `A → B → A` is two clicks away, and a tree that loops is not a tree
     * — the breadcrumb above the title walks it, and so does anything that ever
     * rolls a child up into its parent.
     *
     * Refused the way a project loop is: the old value comes back through
     * `forced` rather than thrown, because this write may be one row of a batch
     * from a device that has been away.
     */
    if (entity === 'task' && values.parent_id !== undefined && existing) {
      const wanted = values.parent_id as string | null;
      if (wanted === existing.id || wouldLoop('tasks', String(existing.id), wanted)) {
        values.parent_id = existing.parent_id ?? null;
        forced.parent_id = values.parent_id;
      }
    }
    /**
     * A task that changed projects. `settleProjectMove` is the whole of it —
     * extracted because this hook is long enough already, and because the rule
     * has a refusal in front of it now.
     */
    if (entity === 'task' && existing && typeof values.project_id === 'string'
        && values.project_id !== existing.project_id) {
      settleProjectMove(values, existing, forced);
    }
    if (entity === 'task' && opts.queued && outsideReviewer(values, existing)) {
      values.reviewer_id = existing?.reviewer_id ?? null;
      forced.reviewer_id = values.reviewer_id;
    }
    if (entity === 'task') guardNeeds(id, values, existing, opts);
    // A project cannot sit under itself, directly or at any remove. Two devices
    // can each make a legal move that is a loop together, so this is checked on
    // write rather than trusted to the interface.
    if (entity === 'project' && values.parent_id !== undefined && existing) {
      if (wouldLoop('projects', String(existing.id), values.parent_id as string | null)) {
        values.parent_id = existing.parent_id ?? null;
        forced.parent_id = values.parent_id;
      }
    }
    /**
     * A container holds projects, not tasks — so one with tasks in it cannot
     * become a container.
     *
     * Refused rather than obeyed, because the alternative is a screen with no
     * board on it and work behind it that nobody can reach. `forced` is how the
     * client is told: the value it sent comes back changed, and the interface
     * says why. Turning a container back into an ordinary project is always
     * allowed — there is nothing to hide.
     */
    if (entity === 'project' && Number(values.is_container ?? 0) === 1 && existing) {
      const open = get<Row>(
        `SELECT 1 AS found FROM tasks WHERE project_id = ? AND deleted_at IS NULL LIMIT 1`,
        existing.id,
      );
      if (open) {
        values.is_container = existing.is_container ?? 0;
        forced.is_container = values.is_container;
      }
    }
    /**
     * One key, one project.
     *
     * A key is the prefix of every identifier a project mints, so two projects
     * holding `WEB` make `WEB-42` name two tasks — and the client resolving a
     * pasted identifier takes whichever it finds first. It became reachable when
     * the settings screen learned to change a key that until then could only be
     * chosen once.
     *
     * Refused the way a container is: the old value comes back through `forced`
     * rather than thrown, because this write may be one row in a sync push from a
     * device that has been offline, and one bad key should not take the batch
     * down with it. The screen checks as you type and says which project has it,
     * so the bounce is the backstop rather than the explanation.
     *
     * Upper-cased on the way in whatever was typed: `web` and `WEB` are one
     * prefix, and storing both would be storing the collision.
     */
    if (entity === 'project' && typeof values.key === 'string') {
      const wanted = values.key.trim().toUpperCase();
      // `existing` on an update, the incoming row on a create — this runs on both.
      const workspace = (existing?.workspace_id ?? values.workspace_id) as string | undefined;
      const taken = wanted && workspace ? get<Row>(
        `SELECT name FROM projects
          WHERE workspace_id = ? AND id != ? AND deleted_at IS NULL AND UPPER(key) = ?`,
        workspace, id, wanted,
      ) : undefined;
      const settled = !wanted || taken ? (existing?.key as string | undefined) ?? values.key : wanted;
      if (settled !== values.key) {
        values.key = settled;
        forced.key = settled;
      }
    }
    // A field is scoped the way a cycle is (KOL-15), and stored the one way.
    if (entity === 'field') settleProjectScope(values, forced);
    if (entity === 'task') applyTaskInvariants(values, existing, forced, opts);
    if (entity === 'comment' && existing) settleAuthored('comment', values, existing, forced, opts, COMMENT_FIXED);
    if (entity === 'comment') settleResolution(values, existing, forced, opts);
  },
  effects(entity, row, before, changed, opts) {
    // Writing on a task is touching it. Straight to the row: the comment's own
    // write is the news, and this must not look like a second one.
    if (entity === 'comment' && !before && row.task_id && !opts.system) {
      run(`UPDATE tasks SET touched_at = ?, seq = ? WHERE id = ?`, Date.now(), nextSeq(), row.task_id);
    }
    if (entity === 'field' && row.deleted_at && !before?.deleted_at) tombstoneValuesOf(row, opts);
    // A sub-task is filed where its parent is filed. The transition, not the
    // state, for the same reason the project cascade below reads `before`.
    if (entity === 'task' && before && !row.deleted_at && row.project_id !== before.project_id) {
      followParent(row, String(before?.project_id ?? row.project_id), opts);
      carryFieldAnswers(row, opts);
    }
    if (entity === 'task' && before) {
      if (row.deleted_at && !before.deleted_at) cascadeTask(row, false, opts);
      else if (!row.deleted_at && before.deleted_at) cascadeTask(before, true, opts);
    }
    // The transition, not the state: an edit to an already-deleted project
    // must not cascade a second time, and `before` is the only thing that
    // knows which way this write went.
    if (entity === 'project' && before) {
      if (row.deleted_at && !before.deleted_at) cascadeProject(row, false, opts);
      else if (!row.deleted_at && before.deleted_at) cascadeProject(before, true, opts);
    }
    // The transition again: accepting is what writes the text, once.
    // Only a person accepting an existing suggestion writes it in. An import
    // carrying one that was accepted long ago must not apply it again — its
    // passage is gone by then, and the refusal would fail the whole import.
    if (entity === 'comment' && before && !opts.system && row.resolution === 'accepted' && before.resolution !== 'accepted') {
      applySuggestion(row, opts);
    }
  },
} satisfies EntityRule;
