/**
 * Saving a rule: one function for the screen, the API and the assistants.
 *
 * Not through the ordinary write path, for one reason. Everything there is
 * merged field by field, which is what lets two people edit one task on a
 * train. A rule is one thought, and half of one person's joined to half of
 * another's is a rule neither of them wrote. So a save says which version it
 * started from, and one that is no longer the version is refused with what the
 * rule says now.
 *
 * And the other half of a rule's life that is not a save: trying it out, and
 * finding that something it needs has gone.
 */
import {
  actionSpec, asksTheSame, bare, definitionOf, isMissing, orderKey, readShape, refsOf, remapFilters, remapRule, checkFilters, respell, wording,
  type EntityName, type Filters, type QueuedPress, type RefKind, type Remap, type RuleCondition, type RuleDefinition, type RuleMaker, type RuleProblem,
} from '@kolibri/shared';
import { all, get, run, tx, type Row } from '../../kernel/platform/db/index.ts';
import { badRequest, forbidden, HttpError, notFound } from '../../kernel/platform/http.ts';
import { uid } from '../../kernel/platform/ids.ts';
import { serverClock } from '../../kernel/write-path/bootstrap.ts';
import { canSeeProject, canSeeTask, onWrite, serialize, writeEntity, type Cause, type WriteOpts } from '../../kernel/write-path/repo.ts';
import { tryCall } from './calls.ts';
import { reasonOf, refused } from './carry.ts';
import { present, settle, settleWork } from './clock.ts';
import { definitionFor, fits, letIn, lookAfter, newChain, reaches, runRule, tellOwners, type LetIn, type Outcome } from './engine.ts';
import { carried, columnIn, isOpen, labelIn, lookFor, lookup, remember, sayingOf, spellFor, stillNamed, taskOf } from './facts.ts';
import { guardDefinition, mayEditRule, missingIn, onWordOf, roleOf } from './rules/automation.ts';

export interface RuleInput {
  /** For trying: the rule this is a draft of, whose tasks taken once are then remembered. */
  id?: string | null;
  name: string;
  project_id: string | null;
  definition: RuleDefinition;
  /** On or off from this save on; left out, as it was. */
  enabled?: boolean;
  /** The `saved_at` this was edited from; null for a rule saved before there was one. */
  base?: number | null;
  /** For a clock's trigger: also the tasks that match already. */
  include_present?: boolean;
}

/**
 * A definition as somebody else's JSON, read into one or refused, with what
 * the server writes beside it as it is today.
 *
 * The names that came with it are asked only about what is gone: a rule for
 * every project goes on by the name of a column that nothing else remembers.
 */
export function readDefinition(raw: unknown, projectId: string | null, known?: Record<string, string>): RuleDefinition {
  if (JSON.stringify(raw ?? null).length > 40_000) throw badRequest('That rule is too long');
  const { definition, wrong } = readShape(raw, true);
  if (!definition) throw badRequest(`This is not a rule: look at ${wrong}`);
  return remember(bare(definition), projectId, { ...known, ...definition.names });
}

/** What only the server's own callers say about a save. */
interface Kept {
  /** Its place in the list, for one that takes over another's or gets its own back. */
  place?: string;
  /** Why it may not run: it is kept as it is, switched off, and says so. */
  off?: string | null;
  /** It had been deleted: what has come up while it was away is old work to it. */
  back?: boolean;
}

export function saveRule(workspaceId: string, userId: string, id: string | null, input: RuleInput, cause?: Cause, kept: Kept = {}): Row {
  return tx(() => {
    const existing = id ? get<Row>(`SELECT * FROM automations WHERE id = ? AND workspace_id = ?`, id, workspaceId) : undefined;
    if (id && (!existing || existing.deleted_at)) throw notFound('Rule not found');
    if (existing && !mayEditRule(existing, userId)) {
      throw forbidden(existing.project_id ? 'That project is private' : 'A rule for the whole workspace is changed by whoever wrote it or an administrator');
    }
    if (existing && (input.base ?? null) !== ((existing.saved_at as number | null) ?? null)) {
      throw Object.assign(new HttpError(409, 'Somebody changed this rule in the meantime', 'rule_changed'), {
        details: { rule: serialize('automation', existing) },
      });
    }
    const projectId = input.project_id || null;
    // What it had written down was for the readers of the project it was in.
    const known = existing && (!existing.project_id || existing.project_id === projectId) ? definitionFor(existing)?.names : undefined;
    const definition = readDefinition(input.definition, projectId, known);
    if (!kept.off) guardDefinition(workspaceId, projectId, userId, definition);

    // What an assistant writes waits for a person to read it. Decided here and
    // not in the assistants' tools, so no door of theirs can forget; and kept
    // as the reason it is off, which every device already has in its list.
    const drafted = cause?.door === 'assistant';
    const enabled = drafted || kept.off ? 0 : input.enabled === undefined ? existing?.enabled ?? 1 : input.enabled ? 1 : 0;
    const waits = !drafted ? null : existing && existing.paused_reason !== 'drafted' ? 'redrafted' : 'drafted';

    const last = get<Row>(`SELECT sort_order FROM automations WHERE workspace_id = ? AND deleted_at IS NULL ORDER BY sort_order DESC LIMIT 1`, workspaceId);
    const { row } = writeEntity('automation', id ?? uid(), {
      workspace_id: workspaceId,
      project_id: projectId,
      name: String(input.name ?? '').trim().slice(0, 120) || 'Rule',
      enabled,
      definition,
      // A kind older engines and older apps do not know, and so leave alone.
      trigger_kind: 'definition',
      saved_by: userId,
      saved_at: Math.max(Date.now(), Number(existing?.saved_at ?? 0) + 1),
      paused_reason: kept.off ?? waits,
      ...(existing ? {} : { created_by: userId, sort_order: orderKey((last?.sort_order as string | undefined) ?? null, null) }),
      ...(kept.place ? { sort_order: kept.place } : {}),
    }, { workspaceId, actorId: userId, hlc: serverClock.now(), system: true, ...(cause ? { cause } : {}) });
    onWordOf(String(row.id), workspaceId, userId);
    if (existing && !projectId) keepLetIn(existing, Number(row.saved_at), definition, false);
    // One that is on and goes on asking what it asked is still looking for what
    // has come up since the last round: another word in its message is no reason
    // to pass over that.
    const before = existing && Number(existing.enabled) && !kept.back && ((existing.project_id as string | null) ?? null) === projectId ? definitionFor(existing) : null;
    if (Number(row.enabled) && !input.include_present && !(before && asksTheSame(before, definition))) settle(row, definition.when);
    lookAfter(String(row.id), { quiet: true });
    return get<Row>(`SELECT * FROM automations WHERE id = ?`, row.id)!;
  });
}

/* --------------------------------------------------------------- trying it */

export interface Tried {
  /** Each condition, and whether this task meets it; one list per alternative. */
  checks: { filter: RuleCondition; ok: boolean }[][];
  outcome: Outcome | null;
  /** For a clock's trigger: how many tasks match today, and the first few. */
  present: { count: number; tasks: { id: string; identifier: string; title: string }[] } | null;
  /** For a call: what each entry of the one handed in would come to. */
  calls?: ReturnType<typeof tryCall>;
  /** The task is in a private project, where this does nothing until somebody in it has let the rule in. */
  asks?: boolean;
}

class Back extends Error {}

/**
 * Run a rule for real, and take all of it back.
 *
 * The engine itself, not a description of it, in a transaction that is always
 * rolled back — so what is shown is what would happen, and nothing that waits
 * for a commit ever leaves: no message, no call, no live nudge.
 */
export function tryRule(workspaceId: string, userId: string, input: RuleInput, taskId: string | null, answers?: Record<string, string>, body?: unknown): Tried {
  // Tried under its own name where it has one and whoever tries it could save
  // it: "only once for each task" is a promise about what the rule has done,
  // and an alert that has its task already is not filed a second time.
  const found = input.id ? get<Row>(`SELECT * FROM automations WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`, input.id, workspaceId) : undefined;
  const saved = found && mayEditRule(found, userId) ? found : undefined;
  // As it would be stored, down to where its templates go: a preview that left
  // that out said "files nothing" about a rule that files. But one that says
  // what the saved one says is that one, and has been read by nobody since: a
  // rule that has stopped is not shown at work.
  const draft = readDefinition(input.definition, input.project_id || null);
  const stored = saved && ((saved.project_id as string | null) ?? null) === (input.project_id || null) ? definitionFor(saved) : null;
  const definition = stored && wording(stored) === wording(draft) ? stored : draft;
  guardDefinition(workspaceId, input.project_id || null, userId, definition);
  const row: Row = {
    id: `try:${uid()}`, workspace_id: workspaceId, project_id: input.project_id || null, name: input.name || 'Rule',
    saved_by: userId, saved_at: null, saved_role: roleOf(workspaceId, userId), enabled: 1, seq: 0,
    definition: JSON.stringify(definition),
  };
  const own: Row = saved ? { ...row, id: saved.id } : row;
  const { when } = definition;
  if (when.on === 'call' && body !== undefined) {
    const hook = get<Row>(`SELECT * FROM webhooks WHERE id = ? AND workspace_id = ?`, when.hook, workspaceId);
    const calls = hook ? takenBack(() => tryCall({ row: own, definition }, hook, body)
      .map((answer) => (answer.task && !canSeeTask(userId, answer.task) ? { ...answer, title: null } : answer))) : [];
    return { checks: [], outcome: null, present: null, calls };
  }
  const clock = when.on === 'due' || when.on === 'waiting' || when.on === 'quiet';
  const due = clock ? present(row, when).filter(({ task }) => canSeeTask(userId, String(task.id))) : null;
  // What it has dealt with before it was switched off or changed, it does not take again.
  const open = clock && saved ? present(own, when).filter(({ task }) => canSeeTask(userId, String(task.id))) : due;
  const already = open && {
    count: open.length,
    tasks: open.slice(0, 5).map(({ task }) => ({ id: String(task.id), identifier: String(task.identifier), title: String(task.title) })),
  };
  if (!taskId) return { checks: [], outcome: null, present: already };

  const task = get<Row>(`SELECT * FROM tasks WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`, taskId, workspaceId);
  if (!task || !canSeeTask(userId, taskId)) throw notFound('Task not found');
  const at = lookup(userId);
  // Tried as if whoever tries it had made the change: that is what they see on the screen beside it.
  const checks = definition.if.map((filters) => checkFilters(
    taskOf(task), row.project_id ? filters : spellFor(String(task.project_id), filters), at, clock ? undefined : 'person',
  ).map(({ filter, ok }) => ({ filter, ok })));

  // A private project lets a version of a rule in, and this one is not a version
  // yet. Tried as if it had been, and said beside the answer.
  const asks = !row.project_id && !isOpen(task.project_id);
  const outcome = takenBack(() => {
    if (asks) run(`UPDATE projects SET rules_let_in = ? WHERE id = ?`, JSON.stringify([{ rule: own.id, saved_at: null }]), task.project_id);
    const days = due?.find((entry) => entry.task.id === taskId)?.days;
    return runRule({ row: own, definition }, { on: when.on, subject: task, ...(clock ? { days: days ?? 0 } : {}) }, {
      actorId: clock ? '' : userId, chain: newChain(), by: 'person', button: when.on === 'button', answers, trying: true,
    });
  });
  return { checks, outcome, present: already, ...(asks ? { asks: true } : {}) };
}

/** What `fn` answers, with everything it did undone. */
function takenBack<T>(fn: () => T): T {
  let answer: { value: T } | undefined;
  try {
    tx(() => {
      answer = { value: fn() };
      throw new Back();
    });
  } catch (error) {
    if (!(error instanceof Back)) throw error;
  }
  return answer!.value;
}

/* ---------------------------------------------------------------- pressing */

/**
 * A button, pressed on some tasks.
 *
 * As the person who pressed it, with their rights and every guard in force —
 * a rule decides for itself, a button is somebody deciding.
 *
 * The app comes here only for a button that does something it cannot do alone:
 * file a template, tell somebody, send something on. The rest it does itself
 * from the same plan, offline if need be, and the changes say which button
 * they came from.
 */
export function pressButton(
  rule: Row, userId: string, taskIds: string[], answers: Record<string, string>,
  /** Who really pressed, where a program did it under this person's name, who then has not seen it happen. */
  by: RuleMaker = 'person',
  /**
   * `id` is the app's own name for this press, under which it is done once
   * however often it arrives. `steps` are the ones to do, where the app has
   * done the others. `offered` says that the button was for this task when the
   * press began, and into which project its own steps took it: the rules have
   * heard of the task since, and may have carried it on.
   */
  part: { id?: string; steps?: readonly number[]; offered?: Offer } = {},
): { task_id: string; outcome: Outcome }[] {
  const { steps, offered } = part;
  const whole = definitionFor(rule);
  const definition = whole && steps ? { ...whole, if: offered ? [] : whole.if, then: steps.map((step) => whole.then[step]) } : whole;
  if (!definition || definition.when.on !== 'button') throw badRequest('That rule is not a button');
  for (const question of definition.when.ask ?? []) {
    if (question.required && !answers[question.id]) throw badRequest(`“${question.label}” needs an answer`);
  }
  const people = (definition.when.ask ?? []).filter((question) => question.kind === 'person' && answers[question.id]);
  for (const question of people) {
    if (!roleOf(String(rule.workspace_id), answers[question.id])) throw badRequest(`“${question.label}” needs somebody from this workspace`);
  }
  const finished = new Set<string>();
  return taskIds.map((id) => {
    const task = get<Row>(`SELECT * FROM tasks WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`, id, rule.workspace_id);
    // One answer per task, whatever became of the one before: some are done
    // by now, and "not found" about the third would say nothing about them.
    // A button of one project, or one a private project has not let in, is not
    // offered here and does nothing here either: who presses it has not read it.
    // Unless the press itself took the task there, and this is the rest of it.
    // Online it is all done before a rule hears of any of it, so what a rule
    // made of the first part does not stop what was left.
    const gone = !!task && !canSeeTask(userId, id);
    if (!task || (gone && !offered?.just) || !(offered || reaches(rule, String(task.project_id)))) {
      return { task_id: id, outcome: { skipped: 'not-found', detail: {}, createdTaskId: null } };
    }
    // The task itself is changed by nobody who cannot open it. The app has done that part.
    const left = definition.then.flatMap((step, index) => (gone && actionSpec(step.do)?.offline && step.do !== 'comment' ? [] : [index]));
    return tx(() => {
      if (part.id && !firstTime(`${part.id}:${id}`, rule.workspace_id)) return { task_id: id, outcome: { skipped: 'again', detail: {}, createdTaskId: null } };
      // A press each, also where one press named them all: what the rules made of
      // the first task says nothing about what is done to the second.
      return {
        task_id: id,
        outcome: runRule({ row: rule, definition: gone ? { ...definition, then: left.map((index) => definition.then[index]) } : definition }, { on: 'button', subject: task }, {
          actorId: userId, chain: newChain(), by, button: true, answers, numbers: gone ? left.map((index) => steps?.[index] ?? index) : steps, finished,
          ...(offered ? { pressedIn: offered.project } : {}),
        }),
      };
    });
  });
}

/** Under which it is remembered that this button was for this task when this person pressed it without a connection. The project the press left it in stands behind it. */
const offerOf = (ruleId: unknown, taskId: unknown, userId: string): string => `offered:${ruleId}:${taskId}:${userId}:`;

interface Offer {
  /** Where the task was when the press began, or where the button itself has taken it. */
  project: string;
  at: number;
  /** A moment ago, as the parts of one press arrive. Later than that it opens no task that is closed to them by now. */
  just: boolean;
}

/** Long enough for the queue behind the first edit, also where a part of it has to be sent again. */
const ONE_PRESS = 10 * 60_000;

/**
 * Whether what arrives now is the rest of a press that began on this task.
 *
 * Of this press, and not left from one whose rest was taken back: no older than
 * the first of the edits it names.
 */
function standing(ruleId: string, taskId: string, userId: string, after: readonly string[]): Offer | undefined {
  const offer = offerOf(ruleId, taskId, userId);
  const began = get<Row>(`SELECT min(applied_at) AS at FROM applied_mutations WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(after))?.at;
  const row = get<Row>(`SELECT id, applied_at FROM applied_mutations WHERE id > ? AND id < ? AND applied_at >= ?`, offer, `${offer}~`, began ?? 0);
  return row && { project: String(row.id).slice(offer.length), at: Number(row.applied_at), just: Number(row.applied_at) > Date.now() - ONE_PRESS };
}

const forget = (ruleId: string, taskId: string, userId: string): void => {
  const offer = offerOf(ruleId, taskId, userId);
  run(`DELETE FROM applied_mutations WHERE id > ? AND id < ?`, offer, `${offer}~`);
};

/**
 * Whether a comment is one this button says, on a task the same press began on.
 *
 * It arrives behind the move, and a rule may have handed the finished task to
 * people its writer is not among. As many as the button has, and in the moments
 * a press takes: it is no way to go on writing where somebody cannot look. What
 * a rule says meanwhile stands under their name as well, for having set it off,
 * and is not one of the button's.
 */
export function saidWith(ruleId: string, taskId: string, userId: string, after: readonly string[]): boolean {
  const offer = standing(ruleId, taskId, userId, after);
  if (!offer?.just) return false;
  const rule = get<Row>(`SELECT * FROM automations WHERE id = ?`, ruleId);
  const says = (rule && definitionFor(rule)?.then.filter((step) => step.do === 'comment').length) || 0;
  return says > Number(get<Row>(`SELECT count(*) AS n FROM comments WHERE task_id = ? AND author_id = ? AND rule_name IS NULL AND created_at >= ?`, taskId, userId, offer.at)!.n);
}

/**
 * An edit of a press made without a connection, about to be written.
 *
 * What only the server can do arrives behind the edits, and by then the press
 * itself may have taken the task out of what the button is for. So that is asked
 * here, of the task as it still is, and kept for the rest: whether the button
 * reaches the task, and its conditions. Asked on the device alone it would be
 * the device's word, and the conditions are what a button that uses another
 * system is limited by. What names an edit of the same press in `after` begins
 * nothing: a rule may have carried the task on by then, and what was kept says
 * where the press left it. `into` is the project this very edit takes it to.
 */
export function pressBegins(ruleId: string, taskId: unknown, userId: string, after: readonly string[], into?: unknown): void {
  if (after.length && standing(ruleId, String(taskId), userId, after)) return;
  const rule = get<Row>(`SELECT * FROM automations WHERE id = ?`, ruleId);
  const task = get<Row>(`SELECT * FROM tasks WHERE id = ? AND deleted_at IS NULL`, taskId);
  const definition = rule && definitionFor(rule);
  if (!rule || !task || !definition || definition.when.on !== 'button') return;
  // Nothing of it comes behind the edits.
  if (definition.then.every((step) => step.do !== 'comment' && actionSpec(step.do)?.offline)) return;
  // Asked of what they can open: this is what stands for it when they no longer can.
  if (!canSeeTask(userId, String(task.id)) || !reaches(rule, String(task.project_id)) || !fits({ row: rule, definition }, task, userId)) return;
  forget(ruleId, String(task.id), userId);
  run(`INSERT INTO applied_mutations (id, workspace_id, applied_at) VALUES (?, ?, ?)`, `${offerOf(ruleId, task.id, userId)}${into ?? task.project_id}`, rule.workspace_id, Date.now());
}

/** Remembered where every change a device sends is, under the same kind of id, so a press handed over and one that waited in the queue are one press. */
const firstTime = (id: string, workspaceId: unknown): boolean => {
  if (get(`SELECT 1 FROM applied_mutations WHERE id = ?`, id)) return false;
  run(`INSERT INTO applied_mutations (id, workspace_id, applied_at) VALUES (?, ?, ?)`, id, workspaceId, Date.now());
  return true;
};

/**
 * What was left of a press made without a connection, once there is one.
 *
 * The button as it was pressed or not at all: one that was changed or switched
 * off since is no longer what somebody read before they pressed it, and one
 * that was not for this task when the press arrived (`pressBegins`) is not for
 * it now either. Refused as any queued change is, and then the app says so
 * where it lists those.
 */
export function finishPress(ruleId: string, workspaceId: string, userId: string, press: QueuedPress, by: RuleMaker): void {
  const rule = get<Row>(`SELECT * FROM automations WHERE id = ? AND workspace_id = ?`, ruleId, workspaceId);
  if (!rule || rule.deleted_at || Number(rule.enabled) !== 1 || (rule.project_id && !canSeeProject(userId, String(rule.project_id)))) {
    throw new HttpError(409, 'The button was switched off before the rest of it could be done', 'press_off');
  }
  if ((press.saved_at ?? null) !== ((rule.saved_at as number | null) ?? null)) {
    throw new HttpError(409, 'Somebody changed the button before the rest of it could be done', 'press_changed');
  }
  const answers = Object.fromEntries(Object.entries(press.answers ?? {}).map(([key, answer]) => [key, String(answer ?? '').slice(0, 2000)]));
  // Each step once and in its order, and only those the button has.
  const named = new Set<unknown>(Array.isArray(press.steps) ? press.steps : []);
  const steps = (definitionFor(rule)?.then ?? []).flatMap((_step, index) => (named.has(index) ? [index] : []));
  const offered = standing(ruleId, String(press.task_id), userId, press.after ?? []);
  const [{ outcome }] = pressButton(rule, userId, [String(press.task_id)], answers, by, { steps, offered });
  // For one press. The next begins with edits of its own.
  if (offered) forget(ruleId, String(press.task_id), userId);
  if (outcome.skipped === 'not-found') throw notFound('Task not found');
  if (outcome.skipped === 'conditions') throw new HttpError(409, 'The button is not for this task as it is now, so the rest of it was not done', 'press_unfit');
  if (outcome.detail.error) throw new HttpError(409, outcome.detail.error);
}

/* ----------------------------------------------- when something has gone */

const KINDS: Partial<Record<EntityName, RefKind>> = {
  state: 'state', label: 'label', template: 'template', webhook: 'webhook', team: 'team', project: 'project',
  // What a condition asks about. Without its field, "only if the customer is
  // ACME" is a question nobody can answer, and never an "always".
  field: 'field', cycle: 'cycle', module: 'module',
};

/**
 * Something a rule needs has been deleted.
 *
 * The rule is switched off and says why, and whoever saved it is told. It used
 * to stay on, pointing at a column that was not there, and never fire again —
 * which a review process stops by without anybody noticing until the work is
 * missed. It is not pointed at another column: that would be a rule nobody
 * wrote. The dialog that deletes a column offers to.
 *
 * A project takes its columns, labels and templates with it, and those rows go
 * without a word of their own. So its deletion asks after everything that was
 * in it.
 */
function noticeGone(entity: EntityName, row: Row, before: Row | undefined, opts: WriteOpts): void {
  const kind = KINDS[entity];
  if (!kind || !row.deleted_at || before?.deleted_at) return;
  const workspaceId = String(row.workspace_id);
  const look = lookFor(workspaceId, null);
  for (const rule of all<Row>(`SELECT * FROM automations WHERE workspace_id = ? AND enabled = 1 AND deleted_at IS NULL`, workspaceId)) {
    if (entity === 'project' && rule.project_id === row.id) continue;
    const definition = definitionFor(rule);
    const lost = definition && refsOf(definition).find((ref) => {
      if (!(ref.kind === kind && ref.id === row.id) && !(entity === 'project' && ref.kind !== 'user' && look(ref.kind, ref.id)?.project === row.id)) return false;
      // In a rule for every project the id stands for a name, and another project may still have it.
      if (rule.project_id || (ref.kind !== 'state' && ref.kind !== 'label')) return true;
      return !stillNamed(workspaceId, ref.kind, calledOf(definition, ref.kind, ref.id), ref.id);
    });
    if (!definition || !lost) continue;
    const name = goneName(rule, definition, lost.kind, lost.id);
    // By whoever deleted it: its history says who that was, beside the reason.
    writeEntity('automation', String(rule.id), { enabled: 0, paused_reason: reasonOf({ kind: lost.kind, name }) }, {
      workspaceId, actorId: opts.actorId, hlc: serverClock.now(), system: true,
    });
    tellOwners(rule, 'notify.ruleGone', name);
  }
}

/**
 * What went is called this where the reason is written. Everybody who reads the
 * rule reads that, so what was never written into it, because it is a private
 * project's, is not written there now.
 */
function goneName(rule: Row, definition: RuleDefinition, kind: RefKind, id: string): string {
  const home = kind === 'project' ? id : lookFor(String(rule.workspace_id), null)(kind, id)?.project;
  return home && home !== rule.project_id && !isOpen(home) ? '' : calledOf(definition, kind, id);
}

/**
 * On again, now that what switched them off is over: the column is back, or
 * nothing does the same as a rule that rested for that (`same.ts`).
 *
 * Only those that are still off for `why`, and that miss nothing else: a
 * rule that is off is not asked when the next thing it needs is deleted, and
 * switched on without that it would run on every task and do nothing. It says
 * what is missing now, and waits for somebody to choose.
 */
export function wakeRules(workspaceId: string, userId: string, ids: readonly string[], why: 'gone:state:%' | 'same:%' = 'gone:state:%'): void {
  for (const id of ids) {
    const rule = get<Row>(`SELECT * FROM automations WHERE id = ? AND deleted_at IS NULL AND enabled = 0 AND paused_reason LIKE ?`, id, why);
    const definition = rule && definitionFor(rule);
    if (!rule || !definition) continue;
    const [missing] = missingIn(rule, definition);
    const reason = missing ? reasonOf({ kind: missing.what as RefKind, name: goneName(rule, definition, missing.what as RefKind, String(missing.id)) }) : null;
    if (reason === rule.paused_reason) continue;
    writeEntity('automation', id, { enabled: missing ? 0 : 1, paused_reason: reason }, {
      workspaceId, actorId: userId, hlc: serverClock.now(), system: true,
    });
  }
}

const NAMED: Record<RefKind, string> = {
  state: 'states', label: 'labels', project: 'projects', cycle: 'cycles', module: 'modules', user: 'users',
  team: 'teams', template: 'templates', webhook: 'webhooks', field: 'custom_fields',
};
const calledOf = (definition: RuleDefinition, kind: RefKind, id: string): string =>
  String(definition.names?.[id] ?? get<Row>(`SELECT name FROM ${NAMED[kind]} WHERE id = ?`, id)?.name ?? '');

/** Beside the rules themselves on the write path; see `installRules`. */
export const installGone = (): void => onWrite((entity, row, before, _changed, opts) => noticeGone(entity, row, before, opts));

/* --------------------------------------------------------- replacing ids */

/** One thing that named something else before, with both answers: enough to take it back. */
export interface RefChange {
  entity: 'automation' | 'view' | 'template';
  id: string;
  before: unknown;
  after: unknown;
}

type Holder = RefChange['entity'];

/** What one of them holds, with its ids replaced. */
const swapIn = (entity: Holder, value: unknown, remap: Remap): unknown => (
  entity === 'automation' ? remapRule(value as RuleDefinition, remap).value
    : entity === 'view' ? remapFilters(value as Filters, remap).value
      : [...new Set((value as unknown[]).map((id) => remap('label', String(id)) ?? id))]
);

/** Every rule, button, saved view and template of a workspace, with the part of it that holds ids. */
function holders(workspaceId: string): { entity: Holder; row: Row; value: unknown }[] {
  const read = (raw: unknown): unknown => { try { return JSON.parse(String(raw)); } catch { return null; } };
  const live = (table: string) => all<Row>(`SELECT * FROM ${table} WHERE workspace_id = ? AND deleted_at IS NULL`, workspaceId);
  const held = (entity: Holder, table: string, part: (row: Row) => unknown) => live(table).flatMap((row) => {
    const value = part(row);
    return value ? [{ entity, row, value }] : [];
  });
  return [
    ...held('automation', 'automations', definitionOf),
    ...held('view', 'views', (row) => read(row.filters)),
    ...held('template', 'templates', (row) => { const labels = read(row.labels); return Array.isArray(labels) ? labels : null; }),
  ];
}

const HELD = { automation: 'definition', view: 'filters', template: 'labels' } as const;
const alike = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
type RefWrite = Omit<WriteOpts, 'hlc' | 'workspaceId'>;

/** `by` is whose the rule is from now on, where the change is somebody's and not only another name for the same thing. */
function writeRef(entity: RefChange['entity'], row: Row, value: unknown, opts: RefWrite, same: boolean, by?: string): void {
  const savedAt = Math.max(Date.now(), Number(row.saved_at ?? 0) + 1);
  writeEntity(entity, String(row.id), {
    [HELD[entity]]: value,
    ...(entity === 'automation' ? { trigger_kind: 'definition', saved_at: savedAt, ...(by ? { saved_by: by } : {}) } : {}),
  }, { ...opts, workspaceId: String(row.workspace_id), hlc: serverClock.now(), system: true });
  if (entity === 'automation' && by) onWordOf(String(row.id), String(row.workspace_id), by);
  if (entity === 'automation') {
    keepLetIn(row, savedAt, value as RuleDefinition, same);
    lookAfter(String(row.id), { quiet: true });
  }
}

/**
 * Put other ids into everything that names them: rules, buttons, saved views,
 * templates. For labels that are merged, and for a column's rules that move on
 * with its cards. Answers with what it changed, so it can be put back.
 *
 * `same` says the new id means what the old one did. A private project that
 * let a rule in goes on letting it in then; one that is pointed at something
 * else is a rule nobody there has read. `by` is whoever decides that, and then
 * it is their rule: `only` has to have asked whether it may be.
 */
export function replaceRefs(
  workspaceId: string, remap: Remap, opts: RefWrite,
  { same = false, by, only }: { same?: boolean; by?: string; only?: (entity: RefChange['entity'], row: Row, after: unknown) => boolean } = {},
): RefChange[] {
  const changes: RefChange[] = [];
  for (const { entity, row, value } of holders(workspaceId)) {
    const swapped = swapIn(entity, value, (kind, id) => remap(kind, id) ?? id);
    if (alike(swapped, value)) continue;
    const after = entity === 'automation'
      ? carried(value as RuleDefinition, swapped as RuleDefinition, (row.project_id as string | null) ?? null, same) : swapped;
    if (only && !only(entity, row, after)) continue;
    writeRef(entity, row, after, opts, same, by);
    changes.push({ entity, id: String(row.id), before: value, after });
  }
  return changes;
}

/** Everything of one kind that one of them names. */
function idsIn(entity: Holder, value: unknown, kind: RefKind): string[] {
  const ids: string[] = [];
  swapIn(entity, value, (at, id) => { if (at === kind) ids.push(id); return id; });
  return ids;
}

/** One label that was made of several, taken apart again. */
export interface Apart {
  label: string;
  /** This project's own part of it, or the label itself where it had none. */
  own: (projectId: string) => string;
  /** All its parts. */
  parts: readonly string[];
  /** What everybody may read of them: for something new that is about no project in particular. */
  open: readonly string[];
  /** Whether the merge made it. What has been written since then can mean nothing else by it. */
  made: boolean;
}

/**
 * The way back. A row that still says what the change made of it says what it
 * said before. In one somebody has edited since, or written since, only the
 * label is swapped again: for the project's own, and in one that is about no
 * project for what it had named. A rule goes by the name and needs one of them;
 * a view finds a label by its id and needs them all.
 */
export function putRefsBack(workspaceId: string, changes: RefChange[], { label, own, parts, open, made }: Apart, opts: RefWrite): number {
  const known = new Map(changes.map((change) => [`${change.entity}:${change.id}`, change]));
  let put = 0;
  for (const { entity, row, value } of holders(workspaceId)) {
    const change = known.get(`${entity}:${row.id}`);
    if ((!change && !made) || !idsIn(entity, value, 'label').includes(label)) continue;
    const said = entity === 'automation' ? (definition: unknown) => bare(definition as RuleDefinition) : (held: unknown) => held;
    const swapped = () => {
      const had = change ? idsIn(entity, change.before, 'label').filter((id) => id === label || parts.includes(id)) : [];
      const to = row.project_id ? [own(String(row.project_id))] : had.length ? had : entity === 'view' ? open : [label];
      if (entity === 'view' && to.length) return spread(value as Filters, label, to);
      const next = swapIn(entity, value, (kind, id) => (kind === 'label' && id === label ? to[0] ?? id : id));
      return entity === 'automation' ? carried(value as RuleDefinition, next as RuleDefinition, (row.project_id as string | null) ?? null, true) : next;
    };
    const next = change && alike(said(value), said(change.after)) ? change.before : swapped();
    if (alike(said(next), said(value))) continue;
    writeRef(entity, row, next, opts, true);
    put++;
  }
  return put;
}

/** A view's labels, with several in the place of one. */
function spread(filters: Filters, label: string, to: readonly string[]): Filters {
  const each = (ids: string[] | undefined) => ids && [...new Set(ids.flatMap((id) => (id === label ? to : [id])))];
  return {
    ...filters, ...(filters.label ? { label: each(filters.label) } : {}),
    ...(filters.not?.label ? { not: { ...filters.not, label: each(filters.not.label) } } : {}),
  };
}

/** Every rule, button, saved view and template that names one of a kind, and which. */
export const namersOf = (workspaceId: string, kind: RefKind): { entity: RefChange['entity']; row: Row; ids: string[] }[] =>
  holders(workspaceId).map(({ entity, row, value }) => ({ entity, row, ids: idsIn(entity, value, kind) })).filter(({ ids }) => ids.length);

/** Whether anything at all still names this. */
export const namesRef = (workspaceId: string, kind: RefKind, id: string): boolean =>
  holders(workspaceId).some(({ entity, value }) => idsIn(entity, value, kind).includes(id));

/**
 * A rule that says something else is let in nowhere until somebody has read it.
 *
 * Two do not. One that has only other names for the same things, which is what
 * `same` says. And one that says again, word for word, what it said when a
 * project let it in: a column was deleted and the deletion taken back, or an
 * earlier version has been brought back. That is what was agreed to, whatever
 * number the version has, and to stop there would be a rule that ends without a
 * word to anybody.
 */
function keepLetIn(rule: Row, savedAt: number, now: RuleDefinition, same: boolean): void {
  if (rule.project_id) return;
  const [says, was] = [sayingOf(now), (rule.saved_at as number | null) ?? null];
  for (const project of all<Row>(`SELECT * FROM projects WHERE workspace_id = ? AND rules_let_in LIKE ?`, rule.workspace_id, `%${rule.id}%`)) {
    const entries = letIn(project);
    const holds = (entry: LetIn): boolean => entry.rule === rule.id && (entry.says === says || (same && entry.saved_at === was));
    if (!entries.some(holds)) continue;
    writeEntity('project', String(project.id), {
      rules_let_in: entries.map((entry) => (holds(entry) ? { ...entry, saved_at: savedAt, says } : entry)),
    }, { workspaceId: String(rule.workspace_id), actorId: 'system', hlc: serverClock.now(), system: true });
  }
}

/* ------------------------------------------------- private projects */

/**
 * Let one rule for the whole workspace into a private project, or put it out
 * again.
 *
 * The version that was read, not whatever the rule says by the time the answer
 * arrives: its author may be saving it at that moment, and a yes to "set the
 * priority" would have been a yes to "copy the title somewhere public".
 */
export function setLetIn(project: Row, rule: Row, allow: boolean, userId: string, read: number | null | undefined): LetIn[] {
  if (allow && read === undefined) throw badRequest('Say which version of the rule this is about: saved_at');
  if (allow && read !== ((rule.saved_at as number | null) ?? null)) throw new HttpError(409, 'Somebody has changed this rule. Read it again before you let it in.', 'rule_changed');
  const news = allow && !reaches(rule, String(project.id));
  const others = letIn(project).filter((entry) => entry.rule !== rule.id);
  const said = definitionFor(rule);
  const next = allow ? [...others, { rule: String(rule.id), saved_at: (rule.saved_at as number | null) ?? null, by: userId, ...(said ? { says: sayingOf(said) } : {}) }] : others;
  writeEntity('project', String(project.id), { rules_let_in: next }, {
    workspaceId: String(project.workspace_id), actorId: userId, hlc: serverClock.now(), system: true,
  });
  if (news) settleWork(String(project.id), { rules: (one) => one.id === rule.id });
  return next;
}

/** Rules from before anybody was recorded, taken over by the administrator who read them. */
export function adoptRules(workspaceId: string, userId: string): number {
  const rows = all<Row>(`SELECT id, project_id FROM automations WHERE workspace_id = ? AND deleted_at IS NULL AND created_by IS NULL`, workspaceId)
    .filter((row) => !row.project_id || canSeeProject(userId, String(row.project_id)));
  for (const row of rows) {
    writeEntity('automation', String(row.id), { created_by: userId, saved_by: userId }, {
      workspaceId, actorId: userId, hlc: serverClock.now(), system: true,
    });
    onWordOf(String(row.id), workspaceId, userId);
  }
  return rows.length;
}

/**
 * A rule put back the way it was, its place in the list included.
 *
 * The world may have moved on while it lay in the history. Its columns and
 * labels are looked up again by the names it knew them by, so a merge of ten
 * labels does not end what every rule before it said. What has no namesake left
 * is no reason to refuse either: the rule is back then, switched off, and says
 * what is missing. What whoever asks may not save is refused, as a save is, and
 * so is something that is there and not theirs to see.
 */
export function restoreVersion(rule: Row, version: Row, userId: string): Row {
  const snapshot = JSON.parse(String(version.snapshot)) as Row;
  const said = definitionOf(snapshot);
  if (!said) throw badRequest('That version cannot be read any more');
  const projectId = (snapshot.project_id as string | null) ?? null;
  if (!mayEditRule({ ...rule, project_id: projectId }, userId)) throw forbidden('You may not change this rule');
  const workspaceId = String(rule.workspace_id);
  const look = lookFor(workspaceId, userId);
  const definition = respell(said, projectId, (kind, id, home) => {
    const found = look(kind, id);
    if (!home || (found && !found.gone)) return null;
    return (kind === 'state' ? columnIn : labelIn)(home, id, said.names);
  });
  const no = refused(workspaceId, projectId, userId, remember(definition, projectId, said.names));
  const there = lookFor(workspaceId, null);
  const gone = (problem: RuleProblem): boolean => {
    if (!isMissing(problem)) return false;
    const found = there(problem.what as RefKind, String(problem.id));
    return problem.code === 'elsewhere' || !found || !!found.gone;
  };
  if (no && !(no.problems.length && no.problems.every(gone))) throw no.error;
  const [missing] = no?.problems ?? [];
  // All of it or nothing: a version that is refused used to leave the deleted rule back, and on.
  return tx(() => {
    if (rule.deleted_at) {
      writeEntity('automation', String(rule.id), { name: snapshot.name }, {
        workspaceId, actorId: userId, hlc: serverClock.now(), system: true,
      });
    }
    const now = get<Row>(`SELECT * FROM automations WHERE id = ?`, rule.id)!;
    return saveRule(workspaceId, userId, String(rule.id), {
      name: String(snapshot.name ?? ''), project_id: projectId, definition,
      enabled: !!Number(snapshot.enabled), base: (now.saved_at as number | null) ?? null,
    }, undefined, {
      place: snapshot.sort_order ? String(snapshot.sort_order) : undefined,
      off: missing ? reasonOf({ kind: missing.what as RefKind, name: calledFor(missing) }) : null,
      back: !!rule.deleted_at,
    });
  });

  /** What the version called it, or what it was called when it went. Nothing where that was never this person's to know. */
  function calledFor({ what, id }: RuleProblem): string {
    return look(what as RefKind, String(id)) ? calledOf(said!, what as RefKind, String(id)) : said!.names?.[String(id)] ?? '';
  }
}
