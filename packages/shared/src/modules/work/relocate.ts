/**
 * Moving a task from one project to another.
 *
 * Almost everything on a task that is not text belongs to the project it is
 * filed in. The columns are the project's, so are most labels, and a cycle or
 * a module covers the projects it covers and no others. Changing `project_id`
 * on its own therefore does not move a task — it produces one that sits in a
 * column its board does not have, wearing labels nothing can render.
 *
 * So the move is this: re-resolve everything scoped to the old project against
 * the new one, keep whatever the new one shares, drop what has no counterpart,
 * and say what was dropped (`leftBehind`).
 *
 * Written here rather than in either caller because there are two. The
 * interface performs the move itself so the board reacts before any round trip,
 * and the server applies the same rule to a move that arrives over REST, over
 * MCP, from an import or from an automation. Two copies of a rule like this
 * drift; one copy cannot.
 *
 * What is deliberately *not* touched:
 *
 * - **The identifier.** `WEB-3` stays `WEB-3` after it moves to the API
 *   project. It is the address somebody pasted into a commit message or a chat,
 *   and an address that stops pointing at what it pointed at is worse than one
 *   whose prefix no longer matches its folder.
 * - **`parent_id` and relations.** A task may already block a task in another
 *   project — the model has always allowed that, and it is useful. Moving a
 *   task is a filing decision, not a statement about what depends on it.
 *
 *   The *children* are a different question, and they do move: a sub-task is
 *   part of the work above it rather than a filing of its own, so the sub-tree
 *   follows. That is not this function's job — it answers for one task — but
 *   both callers walk the tree and call it per row. See `moveTasksToProject` in
 *   the client's mutations and `followParent` in the server's work rules.
 * - **Assignees.** People belong to the workspace, not to a project.
 * - **Time already logged.** An entry carries the project it was booked
 *   against, and that project is where the hours went. Rewriting them would
 *   move money between two budgets to tidy a board.
 *
 * Custom-field answers are not in that list any more. They used to stay on
 * the row, unread by a screen that only shows the current project's fields,
 * which looked exactly like losing them (KOL-15). They travel now — see
 * `carryAnswers` below, which answers for them the way this answers for the
 * column and the labels. Nothing is cleared on the way: an answer to a field
 * the destination asks under another name is copied, not moved, so it is
 * still there if the task is ever filed back.
 */
import { compareOrder } from '../../kernel/registry/order.ts';
import { coversProject, projectScope, type ProjectScope } from '../../kernel/registry/scope.ts';
import type { FieldKind, ID, StateGroup } from '../../kernel/registry/types.ts';

/** Everything on a task that is scoped to its project. */
export interface Scoped {
  state_id: ID | null;
  labels: ID[];
  cycle_id: ID | null;
  module_id: ID | null;
}

/** Something several projects can share: a cycle, a module. */
export type Shareable = { id: ID } & ProjectScope;

/** What one project offers. The rows, in any order: every choice between them is made below. */
export interface ProjectVocabulary {
  id: ID;
  states: { id: ID; name: string; group_key: StateGroup; sort_order: string }[];
  /** Its own, and the whole workspace's, whose `project_id` is null. */
  labels: { id: ID; name: string; project_id: ID | null }[];
  /** The workspace's cycles and modules. Which of them cover this project is asked here, not by the caller. */
  cycles: Shareable[];
  modules: Shareable[];
  /** The column the project says new work lands in, when it names one. */
  defaultStateId?: ID | null;
  /** The column the project says work moved in from another one lands in, when it names one. */
  arrivalStateId?: ID | null;
}

/**
 * Ties go by id. Two callers read the same rows in two different orders — a
 * `Map` in the browser, whatever SQLite returns on the server — and an equal
 * key must not be how one move comes to land in two columns.
 */
const byOrder = (a: { id: ID; sort_order: string }, b: { id: ID; sort_order: string }) =>
  compareOrder(a.sort_order, b.sort_order) || (a.id < b.id ? -1 : 1);

/** Names are matched the way a person would match them, not the way bytes do. */
const fold = (value: string): string => value.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

/**
 * The column the task lands in.
 *
 * By meaning, not by name: a task that was in progress stays in progress,
 * because the group is the fact two projects agree on even when they disagree
 * about what to call it. "In Arbeit" and "Doing" are the same column as far as
 * anybody reading the board is concerned, and dumping every moved task into
 * the first column instead would quietly undo whatever progress it had.
 *
 * With one exception, and it is inside the group: a column there *by the same
 * name* wins over the group's first. A group can hold several — "In Progress"
 * and "In Review" are both `started` — and taking the first of them turned
 * every moved review into work somebody had apparently picked up again, on a
 * board that had an "In Review" of its own. Two teams that wrote the same word
 * over a column mean the same column, the way two "regression" labels are one
 * word. The name never reaches across groups: a "Review" that means *done*
 * over there is not where unfinished work goes.
 *
 * A column that is already the destination's is a choice, not a leftover, and
 * stays: it is what a caller sends that worked the move out for itself.
 *
 * **A project may say where arrivals go**, and then that wins over both. Two
 * teams handing work back and forth want the column that means the same. A
 * project that takes accepted ideas does not: an idea that was "In review" as
 * an idea has not been started here, let alone reviewed. It holds whatever the
 * task was before, finished included, because an accepted idea is often the end
 * of the road on the board it comes from — and a rule with an exception nobody
 * is told about is one people stop trusting. The move says which column it was.
 *
 * It holds for the task that arrives and **not for the sub-tasks behind it**
 * (`follows`). They are parts of that work and not arrivals of their own: the
 * checklist's three finished lines are still finished, and sending them to
 * "Backlog" with their parent would have somebody do them again.
 */
function landingState(state: ID | null, from: ProjectVocabulary, to: ProjectVocabulary, follows: boolean): ID | null {
  const ordered = [...to.states].sort(byOrder);
  if (ordered.some((row) => row.id === state)) return state;
  // One that has been deleted since is not there to be found, and says nothing.
  if (!follows && ordered.some((row) => row.id === to.arrivalStateId)) return to.arrivalStateId!;
  const was = from.states.find((row) => row.id === state);
  const group = was ? ordered.filter((row) => row.group_key === was.group_key) : [];
  const landing = group.find((row) => fold(row.name) === fold(was!.name)) ?? group[0];
  if (landing) return landing.id;
  const named = to.defaultStateId && ordered.find((row) => row.id === to.defaultStateId);
  return named ? named.id : ordered[0]?.id ?? null;
}

/**
 * The label that says the same thing over there, or nothing.
 *
 * One of the whole workspace's is offered in every project, so it is simply
 * kept. Otherwise by the word: a label is a word a team uses, and two projects
 * that both have a "regression" mean the same one — the project's own before
 * the workspace's, where it has both. One with no counterpart is dropped
 * rather than created, because inventing labels in a project from a drag is a
 * bigger decision than the drag was.
 */
function landingLabel(id: ID, from: ProjectVocabulary, to: ProjectVocabulary): ID | undefined {
  if (to.labels.some((label) => label.id === id)) return id;
  const name = from.labels.find((label) => label.id === id)?.name;
  if (!name) return undefined;
  return to.labels
    .filter((label) => fold(label.name) === fold(name))
    .sort((a, b) => Number(!a.project_id) - Number(!b.project_id) || (a.id < b.id ? -1 : 1))[0]?.id;
}

/* ------------------------------------------------------------ custom fields */

/** What `carryAnswers` needs to know about a field. */
export interface CarriedField extends ProjectScope {
  id: ID;
  name: string;
  kind: FieldKind;
  options: string[];
  archived: number;
}

/** One answer a task holds. A row whose value was cleared is not an answer. */
export interface CarriedAnswer {
  field_id: ID;
  value: string | null;
}

/** The writes a move makes to custom fields, beyond re-filing the answer rows. */
export interface AnswerMove {
  /** Answers re-filed under the destination's own field of the same name and kind. */
  copies: { from: ID; to: ID; value: string }[];
  /** Fields the destination did not ask, and now does: the scope each is to store. */
  widened: { field: ID; scope: { project_id: ID | null; projects: ID[] } }[];
  /** Choices a destination field gains, so an answer it receives is one it offers. */
  options: { field: ID; options: string[] }[];
}

/**
 * What a task's custom-field answers need when it is filed somewhere else
 * (KOL-15).
 *
 * They used to stay behind: on the row, unread by a screen that shows only the
 * current project's fields. So "Impact: high" set in one project was gone the
 * moment the task moved, as far as anybody looking at it could tell. Now each
 * answer arrives, in the first of three ways that applies:
 *
 * 1. **The destination asks the same field.** A field can be asked in several
 *    projects; one that covers both needs nothing but the answer row re-filed,
 *    which the caller does for every row.
 * 2. **The destination has its own field by the same name and kind.** Two
 *    projects that each typed in an "Impact" before fields could be shared
 *    mean the same question, the way two "regression" labels mean one word.
 *    The answer is copied across, and a choice the other field does not offer
 *    is added to it rather than lost.
 * 3. **Otherwise the field comes along.** It is widened to cover the
 *    destination too, which asks every task there the question from now on.
 *    That is a bigger change than the move, and it is still the one asked for:
 *    an answer kept somewhere nobody can see is the bug, not the safe option.
 *
 * An archived field is left alone. Its answers are kept but not shown in the
 * project it belongs to either, and bringing it back to life in another
 * project by moving a task would be a surprise nobody asked for.
 *
 * Pure, and shared, for the reason `relocate` is: the interface applies it so
 * the task arrives complete without a round trip, and the server applies it
 * to a move that comes from REST, MCP or an automation. Every write it asks
 * for lands on an id both sides derive the same way, so the two converge.
 */
export function carryAnswers(
  answers: CarriedAnswer[], fields: CarriedField[], destination: ID,
): AnswerMove {
  const move: AnswerMove = { copies: [], widened: [], options: [] };
  const byId = new Map(fields.map((field) => [field.id, field]));
  const asked = fields.filter((field) => !field.archived && coversProject(field, destination));
  const grown = new Map<ID, string[]>();

  for (const answer of answers) {
    if (answer.value === null || answer.value === '') continue;
    const field = byId.get(answer.field_id);
    if (!field || field.archived || coversProject(field, destination)) continue;

    const twin = asked.find((other) => other.kind === field.kind && fold(other.name) === fold(field.name));
    if (twin) {
      move.copies.push({ from: field.id, to: twin.id, value: answer.value });
      if (twin.kind === 'select' || twin.kind === 'multi_select') {
        const offered = grown.get(twin.id) ?? [...twin.options];
        const wanted = twin.kind === 'select' ? [answer.value] : readChoices(answer.value);
        const missing = wanted.filter((choice) => !offered.includes(choice));
        if (missing.length) grown.set(twin.id, [...offered, ...missing]);
      }
      continue;
    }

    if (move.widened.some((entry) => entry.field === field.id)) continue;
    const covered = field.projects?.length ? field.projects : field.project_id ? [field.project_id] : [];
    move.widened.push({ field: field.id, scope: projectScope({ projects: [...covered, destination] }) });
  }

  for (const [field, options] of grown) move.options.push({ field, options });
  return move;
}

/** A several-of answer's choices, as `readFieldValue` would read them. */
function readChoices(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [raw];
  } catch {
    return [raw];
  }
}

/**
 * Where a column's tasks go when the column is deleted.
 *
 * The same preference `landingState` has, for the same reason: the closest
 * column of the same group first, so work that was in progress stays in
 * progress. Then the nearest neighbour on the board, the left one before the
 * right, because the column beside it is the one a person clearing it by hand
 * would have dragged the cards into.
 *
 * Only a default. Whoever deletes the column is shown it and may pick another,
 * because "Review" going away might mean "it is done" just as well as "it is
 * still in progress".
 */
export function successorState<S extends { id: ID; group_key: StateGroup; sort_order: string }>(
  gone: S, states: S[],
): S | undefined {
  const ordered = [...states].sort(byOrder);
  const at = ordered.findIndex((state) => state.id === gone.id);
  // Twice the distance, plus one on the right: left wins a tie.
  const distance = (index: number) => Math.abs(index - at) * 2 + (index > at ? 1 : 0);
  const differs = (state: S) => (state.group_key === gone.group_key ? 0 : 1);
  return ordered
    .map((state, index) => ({ state, index }))
    .filter(({ state }) => state.id !== gone.id)
    .sort((a, b) => differs(a.state) - differs(b.state) || distance(a.index) - distance(b.index))[0]?.state;
}

/**
 * What changes about a task when it is filed somewhere else.
 *
 * `project_id` is the caller's to set — this answers everything that has to
 * change *with* it, and it is the whole answer: neither caller adds a rule of
 * its own. One did. The interface used to take the cleared cycle this returned
 * at its word while the server went back and asked whether the cycle covered
 * the destination, so a task moved on a screen fell out of a sprint the same
 * task kept when a script moved it.
 *
 * A cycle or a module that covers the destination comes along, which is what
 * being shared is for. One that does not has no counterpart there and is
 * cleared rather than guessed at: a task quietly appearing in a sprint nobody
 * put it in is worse than one that arrives unplanned. `leftBehind` is how that
 * gets said out loud.
 *
 * `follows` says that this one goes where the task above it already is, and is
 * no arrival of its own — see `landingState`. Both callers answer it the same
 * way, by looking: its parent is in the destination by now.
 */
export function relocate(task: Scoped, from: ProjectVocabulary, to: ProjectVocabulary, follows = false): Scoped {
  const labels = (task.labels ?? []).map((id) => landingLabel(id, from, to)).filter((id): id is ID => !!id);
  const covering = (id: ID | null, rows: Shareable[]): ID | null =>
    (rows.some((row) => row.id === id && coversProject(row, to.id)) ? id : null);
  return {
    state_id: landingState(task.state_id, from, to, follows),
    labels: [...new Set(labels)],
    cycle_id: covering(task.cycle_id, to.cycles),
    module_id: covering(task.module_id, to.modules),
  };
}

/** What a task had that has no counterpart where it went, by the ids it had. */
export type LeftBehind = Omit<Scoped, 'state_id'>;

/**
 * What a move could not bring, so whoever made it can be told.
 *
 * A move that drops a label and says only "moved" is a loss found next month,
 * by somebody filtering for the label. The answers to custom fields are never
 * in here, because `carryAnswers` always finds them a place.
 */
export function leftBehind(task: Scoped, from: ProjectVocabulary, to: ProjectVocabulary): LeftBehind {
  const landed = relocate(task, from, to);
  return {
    // One nobody can name any more was not lost by this move.
    labels: (task.labels ?? []).filter((id) => !landingLabel(id, from, to) && from.labels.some((label) => label.id === id)),
    cycle_id: landed.cycle_id ? null : task.cycle_id,
    module_id: landed.module_id ? null : task.module_id,
  };
}
