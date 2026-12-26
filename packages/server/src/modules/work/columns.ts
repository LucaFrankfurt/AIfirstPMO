/**
 * Deleting a column: its cards, the rules that name it and the column, at once.
 *
 * The app used to move the cards itself, one edit each, and delete the column
 * after them. Each of those edits is what somebody dragging the card would
 * make, and nothing told the two apart: forty people heard that their work had
 * been sent back, and a rule that had just been told to use the other column
 * instead saw forty tasks enter it and filed its check for each of them again.
 *
 * Nobody did anything to those cards. So they are written the way a merge of
 * labels writes: no rule, no message, no outgoing call, and they do not count
 * as changed or touched today. Their trail does say it, because where a task
 * stood on which day is what the trail is read for.
 *
 * What a *rule* says about a column is not this module's to read, so the route
 * hands in how that is done. See `routes/columns.ts`.
 */
import type { Task } from '@kolibri/shared';
import { all, get, run, tx, type Row } from '../../kernel/platform/db/index.ts';
import { badRequest, forbidden, HttpError, notFound } from '../../kernel/platform/http.ts';
import { uid } from '../../kernel/platform/ids.ts';
import { serverClock } from '../../kernel/write-path/bootstrap.ts';
import { currentCause, deleteEntity, isWorkspaceAdmin, parseIds, recordLine, writeEntity, type WriteOpts } from '../../kernel/write-path/repo.ts';
import { keptOut, mayMoveInto } from './rules/work.ts';

/** Everything that names a column and is not a task or the project, handed in by whoever may read it. */
export interface ColumnRefs {
  /** Have it name the other one from now on. Answers with what the same call the other way round puts back. */
  repoint: (from: string, to: string, only?: string[]) => { changed: number; back: string[]; left: string[] };
  /** The rules that are on, to see which of them the deletion switches off. */
  running: () => string[];
  /** On again, those of them that are still off for that reason and miss nothing else. */
  resume: (ids: string[]) => void;
}

interface Removal {
  state: string;
  to: string | null;
  /** Each card with what the move wrote over: since when it was in the column, and when it had been finished. */
  tasks: Record<string, [since: number | null, completed: number | null]>;
  /** Those in the trash, which come back with the column they were in, and where each has waited. */
  trashed: Record<string, string>;
  /** Which of the project's two columns this was. */
  named: string[];
  rules: { to: string; back: string[] } | null;
  paused: string[];
}

export interface Removed {
  id: string;
  tasks: number;
  /** How many rules and buttons use the other column now, and the names of those that are somebody else's to change. */
  rules: number;
  left: string[];
}

/** An undo is offered for seconds and used in minutes. The day is for the device that was in a tunnel. */
const DAY = 86_400_000;
const POINTERS = ['default_state_id', 'arrival_state_id'] as const;

const quiet = (state: Row, userId: string): WriteOpts => ({
  workspaceId: String(state.workspace_id), actorId: userId, hlc: serverClock.now(), system: true, silent: true, cause: { door: 'cascade' },
});

/** A card into another column without anybody having touched it. `dates` where they are known to be others than today's. */
function place(task: Row, stateId: string, opts: WriteOpts, [since, completed]: [number | null, number | null] | [] = []): void {
  const { row } = writeEntity('task', String(task.id), { state_id: stateId, ...(completed ? { completed_at: completed } : {}) }, opts);
  run(`UPDATE tasks SET updated_at = ?, state_since = ? WHERE id = ?`, task.updated_at, since ?? row.state_since, task.id);
  // Somebody's own line, through the door they came in by: they did move it, all of them at once.
  recordLine('task', row, 'updated', 'state_id', task.state_id, stateId, { ...opts, cause: currentCause() }, task);
}

/**
 * Where each card in the trash waits: with the others, if it could go there.
 *
 * It is on no board, so a column that asks for something cannot be a reason to
 * refuse the deletion over it, and nobody could give it what it lacks. But it
 * comes back with any edit, and is then in a column that would not have taken
 * it, or that is not this person's to fill. Such a one goes where new tasks
 * start, which takes a task whatever it lacks, or else to the first column that
 * would have it.
 */
function shelve(trashed: Row[], columns: Row[], start: unknown, role: string | undefined): Record<string, string> {
  if (!trashed.length) return {};
  const open = columns.filter((column) => { try { mayMoveInto(String(column.id), role); return true; } catch { return false; } });
  // Nowhere at all is a refusal, in the words of the one that was asked for.
  if (!open.length) mayMoveInto(String(columns[0].id), role);
  return Object.fromEntries(trashed.map((card) => {
    const shelf = open.find((column) => column.id === start || !keptOut(String(column.id), asked(card)).length) ?? open[0];
    return [String(card.id), String(shelf.id)];
  }));
}

const asked = (row: Row): Task => ({ ...row, assignees: parseIds(row.assignees) }) as unknown as Task;

/**
 * Delete it. `to` is where its cards go, and may be left out only where there
 * are none; `rulesTo` the column the rules use instead, and without one the
 * rules that need this one are switched off.
 */
export function removeColumn(
  state: Row, userId: string, { to, rulesTo }: { to: string | null; rulesTo: string | null }, refs: ColumnRefs,
): Removed {
  return tx(() => {
    const workspaceId = String(state.workspace_id);
    const others = all<Row>(`SELECT * FROM states WHERE project_id = ? AND deleted_at IS NULL AND id <> ? ORDER BY sort_order`, state.project_id, state.id);
    if (!others.length) throw badRequest('A project keeps at least one column');
    const target = others.find((row) => row.id === to);
    if (to && !target) throw badRequest('That column is not one of this project');
    const cards = all<Row>(`SELECT * FROM tasks WHERE state_id = ? AND deleted_at IS NULL`, state.id);
    const role = get<Row>(
      `SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND deleted_at IS NULL`, workspaceId, userId,
    )?.role as string | undefined;
    if (cards.length) {
      if (!target) throw badRequest(`Say where the ${cards.length} tasks of this column go: tasks_to`);
      // Asked of the person, and for every card or none: what one of them lacks
      // would otherwise get in with the others.
      mayMoveInto(String(target.id), role);
      const lacking = cards.filter((row) => keptOut(String(target.id), asked(row)).length);
      if (lacking.length) {
        throw new HttpError(409, `“${target.name}” asks for something ${lacking.length} of these tasks do not have yet`, 'column_needs');
      }
    }

    const id = String(state.id);
    const opts = () => quiet(state, userId);
    const running = refs.running();
    const pointed = rulesTo ? refs.repoint(id, rulesTo) : null;

    const removal: Removal = {
      state: id, to: target ? String(target.id) : null, tasks: {}, trashed: {}, named: [],
      rules: rulesTo && pointed ? { to: rulesTo, back: pointed.back } : null, paused: [],
    };
    for (const card of cards) {
      removal.tasks[String(card.id)] = [(card.state_since as number | null) ?? null, (card.completed_at as number | null) ?? null];
      place(card, String(target!.id), opts());
    }
    const project = get<Row>(`SELECT * FROM projects WHERE id = ?`, state.project_id)!;
    if (target) {
      const start = project.default_state_id === id ? target.id : project.default_state_id ?? others[0].id;
      removal.trashed = shelve(
        all<Row>(`SELECT * FROM tasks WHERE state_id = ? AND deleted_at IS NOT NULL`, id),
        [target, ...others.filter((row) => row.id === start), ...others], start, role,
      );
      // Straight to the row: the write path reads any write to a deleted one as bringing it back.
      for (const [card, shelf] of Object.entries(removal.trashed)) run(`UPDATE tasks SET state_id = ? WHERE id = ?`, shelf, card);
    }
    removal.named = POINTERS.filter((field) => project[field] === id);
    if (removal.named.length) {
      writeEntity('project', String(project.id), Object.fromEntries(removal.named.map((field) => [field, removal.to])), opts());
    }
    // As the person, so that whatever is asked of a deletion is asked, and heard by the rules that need the column.
    deleteEntity('state', id, { workspaceId, actorId: userId, hlc: serverClock.now() });
    const still = new Set(refs.running());
    removal.paused = running.filter((rule) => !still.has(rule));

    const [key, at] = [uid(), Date.now()];
    run(`DELETE FROM column_removals WHERE workspace_id = ? AND created_at < ?`, workspaceId, at - DAY);
    run(
      `INSERT INTO column_removals (id, workspace_id, actor_id, snapshot, created_at) VALUES (?, ?, ?, ?, ?)`,
      key, workspaceId, userId, JSON.stringify(removal), at,
    );
    return { id: key, tasks: cards.length, rules: pointed?.changed ?? 0, left: pointed?.left ?? [] };
  });
}

/**
 * The column back, with what the deletion took out of it.
 *
 * Only that: a card somebody has moved on since is a decision of theirs, and
 * so is a rule somebody has edited or switched on.
 */
export function undoRemoval(state: Row, userId: string, id: string, refs: ColumnRefs): { tasks: number } {
  return tx(() => {
    const workspaceId = String(state.workspace_id);
    const kept = get<Row>(
      `SELECT * FROM column_removals WHERE id = ? AND workspace_id = ? AND undone_at IS NULL AND created_at > ?`, id, workspaceId, Date.now() - DAY,
    );
    const removal = kept && JSON.parse(String(kept.snapshot)) as Removal;
    if (!kept || removal!.state !== state.id) throw notFound('There is no such deletion to take back');
    if (kept.actor_id !== userId && !isWorkspaceAdmin(workspaceId, userId)) {
      throw forbidden('Only whoever deleted the column or an administrator can take it back');
    }
    const { to, tasks, trashed, named, rules, paused } = removal!;
    const opts = () => quiet(state, userId);
    // First, and out loud: a rule may not name a column that is gone, and one nudge brings the rest.
    writeEntity('state', String(state.id), { name: state.name }, { ...opts(), silent: false });
    let back = 0;
    for (const [taskId, dates] of Object.entries(tasks)) {
      const card = get<Row>(`SELECT * FROM tasks WHERE id = ? AND state_id = ?`, taskId, to);
      if (!card) continue;
      if (card.deleted_at) run(`UPDATE tasks SET state_id = ? WHERE id = ?`, state.id, taskId);
      else place(card, String(state.id), opts(), dates);
      back++;
    }
    for (const [taskId, shelf] of Object.entries(trashed)) {
      const card = get<Row>(`SELECT * FROM tasks WHERE id = ? AND state_id = ?`, taskId, shelf);
      if (card?.deleted_at) run(`UPDATE tasks SET state_id = ? WHERE id = ?`, state.id, taskId);
      else if (card) place(card, String(state.id), opts());
    }
    const project = get<Row>(`SELECT * FROM projects WHERE id = ?`, state.project_id)!;
    const pointers = named.filter((field) => (project[field] ?? null) === to);
    if (pointers.length) writeEntity('project', String(project.id), Object.fromEntries(pointers.map((field) => [field, state.id])), opts());
    if (rules?.back.length) refs.repoint(rules.to, String(state.id), rules.back);
    refs.resume(paused);
    run(`UPDATE column_removals SET undone_at = ? WHERE id = ?`, Date.now(), id);
    return { tasks: back };
  });
}
