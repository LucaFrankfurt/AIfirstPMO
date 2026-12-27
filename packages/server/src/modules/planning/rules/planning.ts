/**
 * Dates that move other dates, and what a cycle or a milestone covers.
 *
 * A task's dates changing, or a `blocks` link gaining a wait, moves everything
 * downstream of it. The interface already does this itself so a Gantt works
 * offline; this is the same rule where the interface is not the caller — a
 * `PATCH` over REST, an MCP call, an import, an automation.
 *
 * The scope of a cycle and a milestone is the other half, and it is here for
 * the same reason: those two are the entities whose scope somebody actually
 * edits, and until the interface could edit it, only MCP normalised it on the
 * way in. See `settleProjectScope`.
 *
 * And who may say who a column lets in, with who may say who leads the project
 * — `guardColumnRoles` and `guardLead`. The rule a column *carries* is enforced
 * where a task is moved, in the work rules; these two are about changing it.
 */

import { heldBy, mayNameLead, maySetColumnRoles, needsOf, NEEDS_MODES, refuses, reschedule, type State } from '@kolibri/shared';
import { all, get, type Row } from '../../../kernel/platform/db/index.ts';
import { forbidden, HttpError, notFound } from '../../../kernel/platform/http.ts';
import { todayFor } from '../../../kernel/i18n/i18n.ts';
import {
  type Cause, canSeeTask, type EntityRule, isWorkspaceAdmin, recordLine, settleProjectScope, writeEntity, type WriteOpts,
} from '../../../kernel/write-path/repo.ts';
import { tellMoved } from '../../notifications/task-news.ts';

let cascading = false;

/**
 * Move everything that waits on a task whose dates just changed.
 *
 * Written as the system, and handed to nobody: a rule that fired for every bar
 * a drag pushed along would fire forty times for one decision, and so would a
 * webhook. It used to be written in silence altogether, on the reasoning that
 * the schedule is not a person editing — which is why nobody could say how a
 * deadline had come to be sixteen days later. So a move leaves one line in the
 * task's trail, naming the blocker that caused it, and tells the people on it
 * once.
 *
 * Neither for a write that is itself bookkeeping. A copied project and a
 * restored one lay out dates that were settled long ago.
 */
function cascadeSchedule(row: Row, opts: WriteOpts): void {
  // A cascade writes tasks, which would cascade again. One level is all that is
  // wanted: `reschedule` already walks the whole chain in one pass.
  if (cascading) return;

  const projectId = String(row.project_id ?? '');
  if (!projectId) return;

  const links = all<Row>(
    `SELECT r.task_id, r.related_task_id, r.lag FROM task_relations r
      JOIN tasks t ON t.id = r.task_id
     WHERE r.kind = 'blocks' AND r.deleted_at IS NULL AND t.workspace_id = ?`,
    opts.workspaceId,
  );
  if (!links.length) return;

  // Only the tasks the graph actually mentions, plus the one that moved. A
  // workspace's whole dated backlog would be read on every date anybody types.
  const involved = new Set<string>([String(row.id)]);
  for (const link of links) {
    involved.add(String(link.task_id));
    involved.add(String(link.related_task_id));
  }
  const ids = [...involved];
  const tasks = all<Row>(
    `SELECT id, identifier, project_id, start_date, due_date FROM tasks
      WHERE id IN (${ids.map(() => '?').join(', ')}) AND deleted_at IS NULL AND archived = 0
        AND (start_date IS NOT NULL OR due_date IS NOT NULL)`,
    ...ids,
  );
  const projectOf = new Map(tasks.map((task) => [String(task.id), String(task.project_id ?? '')]));
  const calendars = new Map<string, number[] | null>();
  const workingDays = (taskId: string): number[] | null => {
    const project = projectOf.get(taskId) ?? '';
    if (!calendars.has(project)) {
      const raw = get<Row>(`SELECT working_days FROM projects WHERE id = ?`, project)?.working_days;
      let days: number[] | null = null;
      try {
        const parsed = JSON.parse(String(raw ?? 'null'));
        if (Array.isArray(parsed)) days = parsed.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
      } catch { /* a project with an unreadable calendar works every day */ }
      calendars.set(project, days);
    }
    return calendars.get(project) ?? null;
  };

  const dated = tasks.map((task) => ({
    id: String(task.id),
    start_date: (task.start_date as string) ?? null,
    due_date: (task.due_date as string) ?? null,
  }));
  const waits = links.map((link) => ({
    from: String(link.task_id),
    to: String(link.related_task_id),
    lag: Number(link.lag ?? 0),
  }));
  const moves = reschedule([String(row.id)], dated, waits, { workingDays });
  if (!moves.length) return;

  // Where everything stands afterwards, which is what decides whose fault it is.
  const landed = new Map(moves.map((move) => [move.id, move]));
  const settled = dated.map((task) => landed.get(task.id) ?? task);
  const before = new Map(tasks.map((task) => [String(task.id), task]));
  const said = !opts.system || !!opts.announce;

  cascading = true;
  try {
    for (const move of moves) {
      const was = before.get(move.id)!;
      const blocker = before.get(heldBy(move.id, settled, waits, { workingDays }) ?? String(row.id));
      const cause: Cause = { door: 'cascade', ref: blocker?.id ?? null, name: blocker?.identifier ?? null };
      // `announce` off by name: the write that set this off may carry it, and
      // passed along it would hand every pushed task to the rules after all.
      const { row: moved } = writeEntity('task', move.id, { start_date: move.start_date, due_date: move.due_date }, {
        ...opts, op: 'upsert', system: true, announce: false, silent: true, cause,
      });
      if (!said) continue;
      // One line for one move. The due date is the one people promised.
      const field = was.due_date !== moved.due_date ? 'due_date' : 'start_date';
      recordLine('task', moved, 'updated', field, was[field], moved[field], { ...opts, cause });
      if (blocker) tellMoved(moved, field, blocker, opts);
    }
  } finally {
    cascading = false;
  }
}

/** The roles a column names, read as `guardTransition` reads them: anything unreadable is no rule. */
function rolesOf(raw: unknown): Set<string> {
  try {
    const parsed: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return new Set(Array.isArray(parsed) ? parsed.map(String) : []);
  } catch {
    return new Set();
  }
}

/**
 * Who may change which roles a column takes work from.
 *
 * Asked about the *change*, not about the field being in the patch: a client
 * that sends a column back whole, with the roles it already had, is changing
 * nothing. Moving a column that names roles into another project counts as one,
 * and is asked of both projects — the column leaves one lead's say for
 * another's, and the second must not be able to settle it alone.
 */
function guardColumnRoles(values: Record<string, unknown>, existing: Row | undefined, opts: WriteOpts): void {
  const before = rolesOf(existing?.allowed_roles);
  const after = values.allowed_roles === undefined ? before : rolesOf(values.allowed_roles);
  const from = existing ? String(existing.project_id) : null;
  const to = values.project_id === undefined ? from : String(values.project_id);
  const same = before.size === after.size && [...before].every((role) => after.has(role));
  if (same && (from === to || !after.size)) return;

  const admin = isWorkspaceAdmin(opts.workspaceId, opts.actorId);
  for (const projectId of new Set([from, to])) {
    if (projectId === null) continue;
    const lead = get<Row>(`SELECT lead_id FROM projects WHERE id = ?`, projectId)?.lead_id as string | null | undefined;
    if (maySetColumnRoles(lead, opts.actorId, admin)) continue;
    // Codes of their own, here and below, so a device that made the change
    // offline can say it in the reader's language (`refusalText`).
    throw new HttpError(403, 'Only the project’s lead or a workspace admin can say who may move work into a column', 'column_roles_forbidden');
  }
}

/**
 * What a column asks of a task is said by the same two as who may bring one:
 * a rule everybody can switch off stops nobody.
 */
function guardColumnNeeds(values: Record<string, unknown>, existing: Row | undefined, opts: WriteOpts): void {
  const asked = (row: Record<string, unknown> | undefined): string =>
    JSON.stringify([needsOf(row as unknown as State | undefined), refuses(row as unknown as State | undefined)]);
  const [before, after] = [asked(existing), asked({ ...existing, ...values })];
  const from = existing ? String(existing.project_id) : null;
  const to = values.project_id === undefined ? from : String(values.project_id);
  // Changing the way it is asked while nothing is asked changes nothing.
  const nothing = !needsOf(existing as unknown as State | undefined).length && !needsOf({ ...existing, ...values } as unknown as State).length;
  if (nothing || (before === after && from === to)) return;
  const admin = isWorkspaceAdmin(opts.workspaceId, opts.actorId);
  for (const projectId of new Set([from, to])) {
    if (projectId === null) continue;
    const lead = get<Row>(`SELECT lead_id FROM projects WHERE id = ?`, projectId)?.lead_id as string | null | undefined;
    if (maySetColumnRoles(lead, opts.actorId, admin)) continue;
    throw new HttpError(403, 'Only the project’s lead or a workspace admin can say what a task needs before it comes into a column', 'column_needs_forbidden');
  }
}

/** Who may change who leads a project — see `mayNameLead`. A new project has no lead to protect. */
function guardLead(values: Record<string, unknown>, existing: Row | undefined, opts: WriteOpts): void {
  if (!existing || values.lead_id === undefined) return;
  const lead = String(existing.lead_id ?? '');
  if (String(values.lead_id ?? '') === lead) return;
  const can = !!get(
    `SELECT 1 FROM workspace_members m JOIN users u ON u.id = m.user_id
      WHERE m.workspace_id = ? AND m.user_id = ? AND m.role <> 'guest' AND m.deleted_at IS NULL AND u.deleted_at IS NULL`, opts.workspaceId, lead,
  );
  if (mayNameLead(lead, opts.actorId, isWorkspaceAdmin(opts.workspaceId, opts.actorId), can)) return;
  throw new HttpError(403, 'Only the project’s lead or a workspace admin can hand the project to somebody else', 'project_lead_forbidden');
}

/**
 * A link is both its tasks', so whoever changes one can open both.
 *
 * Making one is asked in `guardReferences`. This is for the one that is there:
 * somebody who sees it from their own end could otherwise turn "relates to"
 * into "blocks", or put thirty days on it, and move the dates of a task they
 * cannot open. Taking it away frees that task and touches nothing on it, so
 * that is anybody's who sees the link, and so is putting it back as it was.
 */
function guardLink(values: Record<string, unknown>, existing: Row | undefined, opts: WriteOpts): void {
  if (!existing || !['kind', 'lag', 'task_id', 'related_task_id'].some((field) => values[field] !== undefined && values[field] !== existing[field])) return;
  if ([existing.task_id, existing.related_task_id].every((id) => canSeeTask(opts.actorId, String(id)))) return;
  throw notFound('There is no such task');
}

export const planningRules = {
  entities: ['task', 'relation', 'timeEntry', 'cycle', 'module', 'state', 'project'],
  defaults(entity, id, values, opts, setForced) {
    if (entity === 'timeEntry') {
      // Whoever books it, except where the server writes down what others
      // booked: a file read in, whose hours are not the reader's.
      if (!opts.system || !values.user_id) setForced('user_id', opts.actorId);
      if (!values.spent_on) setForced('spent_on', todayFor(opts.actorId));
    }
  },
  guards(entity, id, values, existing, opts) {
    if (entity === 'state') {
      guardColumnRoles(values, existing, opts);
      guardColumnNeeds(values, existing, opts);
    }
    if (entity === 'project') guardLead(values, existing, opts);
    if (entity === 'relation') guardLink(values, existing, opts);
    if (entity !== 'timeEntry' || !existing) return;
    if (existing.user_id !== opts.actorId && !isWorkspaceAdmin(String(existing.workspace_id), opts.actorId)) {
      throw forbidden('That time was logged by somebody else');
    }
    // Filed under whoever logged it, as `defaults` above does on create.
    if (values.user_id !== undefined && (values.user_id ?? null) !== (existing.user_id ?? null)) {
      throw forbidden('Logged time cannot be moved to somebody else');
    }
  },
  /**
   * What a cycle or a milestone covers, stored one way.
   *
   * On a create as well as an edit, because an import and a seeded workspace
   * come through the same door. Nothing here moves work: a task whose project
   * the cycle no longer covers keeps its `cycle_id`, which is the rule
   * `update_cycle` over MCP states and reports on, and the one the interface
   * now shows before the save rather than after. Dropping a project out of a
   * cycle is a filing decision about the cycle; taking somebody's task out of
   * a sprint is a different decision, and not one to make as a side effect.
   */
  invariants(entity, id, values, existing, forced) {
    if (entity === 'cycle' || entity === 'module') settleProjectScope(values, forced);
    // An hour with no project is anybody's to read, note and all. One on a task is its project's, whether a program says so or not.
    const task = values.task_id ?? existing?.task_id;
    if (entity === 'timeEntry' && task && !(values.project_id === undefined ? existing?.project_id : values.project_id)) {
      values.project_id = get<Row>(`SELECT project_id FROM tasks WHERE id = ?`, task)?.project_id ?? null;
      forced.project_id = values.project_id;
    }
    // Stored as what it is read as: known names only, and one of the two ways of asking.
    if (entity === 'state' && values.needs !== undefined) {
      const needs = JSON.stringify(needsOf(values as unknown as State));
      if (needs !== values.needs) { values.needs = needs; forced.needs = JSON.parse(needs); }
    }
    if (entity === 'state' && values.needs_mode !== undefined && !(NEEDS_MODES as readonly unknown[]).includes(values.needs_mode)) {
      values.needs_mode = 'warn';
      forced.needs_mode = 'warn';
    }
  },
  effects(entity, row, before, changed, opts) {
    if (entity === 'task' && (changed.start_date !== undefined || changed.due_date !== undefined)) {
      cascadeSchedule(row, opts);
    }
    // A new `blocks` link, or a wait somebody put on one, is a change to the
    // plan as much as a date is — and the blocker is where the cascade starts.
    if (entity === 'relation' && row.kind === 'blocks' && !row.deleted_at
      && (changed.lag !== undefined || changed.related_task_id !== undefined || changed.kind !== undefined)) {
      const blocker = get<Row>(`SELECT id, project_id FROM tasks WHERE id = ?`, row.task_id);
      if (blocker) cascadeSchedule(blocker, opts);
    }
  },
} satisfies EntityRule;
