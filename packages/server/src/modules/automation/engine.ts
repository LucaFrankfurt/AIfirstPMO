/**
 * The rules: when something happens, only if it matches, do these things.
 *
 * Called from the write path for every write, synchronously and inside its
 * transaction — `create_tasks_batch` promises every task or none, and that has
 * to include what a rule files. What keeps that from being dangerous is five
 * things, and each of them is here because it was missing once:
 *
 * - **A rule fails alone.** Each runs in a savepoint. One that cannot do its
 *   job is rolled back and written down; the card somebody was moving moves.
 *   It used to be refused, with an error about a project they had never opened.
 * - **A chain ends.** Everything one write sets off shares a `Chain`. A rule
 *   runs once per task in it, a task changes its column once in it, and it
 *   writes so much and no more. A depth limit was the only guard before, and a
 *   depth of three let one new task become eighty-five.
 * - **The list decides.** Every rule waiting for a change is asked, in the
 *   order of the list, before anything one of them set off is heard; see
 *   `settling`. Otherwise the last rule of the list could move a task before
 *   the second one was asked, only because the first one had set it off.
 * - **A rule knows its own work.** A task carries the rule that filed it from
 *   the moment it exists, sub-tasks included, so no rule files a follow-up to
 *   its own follow-up unless somebody asks for exactly that.
 * - **A rule acts under its own name.** What it may do was settled when it was
 *   saved (`save.ts`) and does not change with who set it off or who has left.
 *   What it did says so: in the task's history, in the message, in the webhook.
 */
import {
  DEFAULT_RULE_CHANNELS, SENT_BACK, actionSpec, checkFilters, definitionOf, fillCall, fillText, insteadOf, leaves, meeting, meetsAny, oneLine, planSteps, sayClosed, sayDay, sayRule, subjectOf, unfilled,
  type EntityName, type Filters, type Plan, type RuleCondition, type RuleDefinition, type RuleMaker, type RuleStep, type StateGroup, type Task,
} from '@kolibri/shared';
import { all, get, run, savepoint, tx, type Row } from '../../kernel/platform/db/index.ts';
import { env } from '../../kernel/platform/env.ts';
import { localeOf, translatorFor } from '../../kernel/i18n/i18n.ts';
import { HttpError } from '../../kernel/platform/http.ts';
import { uid } from '../../kernel/platform/ids.ts';
import { serverClock } from '../../kernel/write-path/bootstrap.ts';
import { isRecalled } from '../../kernel/write-path/moments.ts';
import {
  canSeePage, canSeeProject, canSeeTask, displayName, onWrite, parseIds, quote, withCause, writeEntity, type Door, type WriteOpts,
} from '../../kernel/write-path/repo.ts';
import { createNotification } from '../notifications/notify.ts';
import { guardTaskFields, keptOut, mayMoveInto } from '../work/rules/work.ts';
import { eventsOf, makerOf, type RuleEvent } from './events.ts';
import { filesAsAgreed, isOpen, leadsAsAgreed, lookup, namesFor, planContextFor, spellFor, takesWork, taskOf } from './facts.ts';
import { idleIn, MAY_LAST, type Idle } from './idle.ts';
import { amend, mark, marked, record, type RunDetail, type SkipReason } from './log.ts';
import { resolveRecipients } from './recipients.ts';
import { instantiateTemplate, taskVars } from './templates.ts';

/* ------------------------------------------------------------------- chains */

/** Everything one write sets off, however many rules long. */
export interface Chain {
  id: string;
  /** `rule:task` pairs that have run. */
  ran: Set<string>;
  /** Tasks whose column a rule has already chosen. A button is no rule: whoever presses it may still be answered by one. */
  moved: Set<string>;
  writes: number;
  /** What the rules running now have set off, to be heard after them. Null while none is running. See `settling`. */
  waiting: (() => void)[] | null;
  /** Set when another system set it off, which may be answering something said here. */
  outside?: boolean;
  /** `rule:task` pairs that had run in this chain before it left and came back. */
  before?: ReadonlySet<string>;
}

export const newChain = (): Chain => ({ id: uid(), ran: new Set(), moved: new Set(), writes: 0, waiting: null });

/**
 * Ask some rules, and only then hear what they set off.
 *
 * A rule's write used to be heard on the spot, so what the first rule of a list
 * set off ran before the second rule had been asked. "The first one in the
 * list moves it" was then true of every pair of rules except the ones that set
 * each other off, which are the ones somebody orders a list for.
 *
 * Whoever is first in the chain waits for all of it. Everybody further in has
 * their writes put at the end of the queue by `hearWrite`.
 *
 * All of it in one transaction, also where no write of somebody's has opened
 * one: the clock, a page left alone, a mail that has come in. What the run did
 * is then told as one act, as it is where a person set it off.
 */
export function settling<T>(chain: Chain, ask: () => T): T {
  if (chain.waiting) return ask();
  const waiting: (() => void)[] = [];
  chain.waiting = waiting;
  try {
    return tx(() => {
      const answer = ask();
      for (let next = waiting.shift(); next; next = waiting.shift()) next();
      return answer;
    });
  } finally {
    chain.waiting = null;
  }
}

/**
 * The chain a call from outside belongs to.
 *
 * Every call out carries its chain in `x-kolibri-chain`. A flow that hands it
 * back says "this is my answer to that", and then a rule that has done its part
 * for this task stays quiet: that is how two systems that answer each other come
 * to an end. For this task and not for good, because one press on three tasks is
 * three calls out and three answers. A sender that says nothing gets a chain of
 * its own, and `tooOften`.
 */
export function chainFromOutside(id?: string | null): Chain {
  const known = id && /^[\w-]{8,64}$/.test(id) ? id : null;
  if (!known) return { ...newChain(), outside: true };
  const acted = all<Row>(
    `SELECT DISTINCT automation_id, coalesce(json_extract(detail, '$.about'), task_id, page_id, '') AS what FROM automation_runs WHERE chain_id = ? AND skipped = ''`, known,
  );
  return { ...newChain(), id: known, outside: true, before: new Set(acted.map((row) => `${row.automation_id}:${row.what}`)) };
}

/** Rows one chain may write. A starting value rather than a measured one: the log says when it is hit. */
export const MAX_WRITES = 50;

class LimitReached extends Error {}

function spend(chain: Chain): void {
  chain.writes += 1;
  if (chain.writes > MAX_WRITES) throw new LimitReached(`More than ${MAX_WRITES} changes in one go`);
}

/**
 * How often one rule may run in ten minutes when another system sets it off:
 * about one task or one alert, about nothing in particular, and in all.
 *
 * Starting values rather than measured ones. A flow that answers itself passes
 * the first in under a minute, and nobody's alert changes its mind ten times in
 * ten minutes. The third is for a key that is new every time, which the first
 * would never notice, and the last for one chain that comes back with one.
 */
const OFTEN = { window: 10 * 60_000, same: 10, loose: 60, all: 300, chain: 100 };

/**
 * The limit this rule has reached, or null. Only runs that did something count.
 *
 * `known` is a repeat about a task that is there already: a monitor that posts
 * its number every minute is no loop, so that has the wider of the two.
 */
function tooOften(ruleId: string, chain: Chain, taskId: string, about: string | undefined, known: boolean): number | null {
  const since = Date.now() - OFTEN.window;
  const ran = (where: string, ...params: unknown[]): number => Number(get<Row>(
    `SELECT count(*) AS n FROM automation_runs WHERE automation_id = ? AND created_at > ? AND skipped = '' ${where}`, ruleId, since, ...params,
  )?.n ?? 0);
  const same = known ? OFTEN.loose : OFTEN.same;
  if (about && ran(`AND json_extract(detail, '$.about') = ?`, about) >= same) return same;
  if (!about && taskId && ran('AND task_id = ?', taskId) >= OFTEN.same) return OFTEN.same;
  if (chain.before && ran('AND chain_id = ?', chain.id) >= OFTEN.chain) return OFTEN.chain;
  const most = about || taskId ? OFTEN.all : OFTEN.loose;
  return ran('') >= most ? most : null;
}

/* -------------------------------------------------------------- the rulebook */

export interface Rule {
  row: Row;
  definition: RuleDefinition;
}

/**
 * Definitions by what they say: read once, not once a write.
 *
 * By the text itself and not by the row and its version. A version number that
 * was given out inside a save that is then rolled back is given out again, and
 * the next good save was read as the bad one before it.
 */
const read = new Map<string, RuleDefinition | null>();
const READ_MAX = 500;

export function definitionFor(row: Row): RuleDefinition | null {
  const text = row.definition ? String(row.definition) : JSON.stringify(FLAT.map((field) => row[field] ?? null));
  const known = read.get(text);
  if (known !== undefined) return known;
  const definition = definitionOf(row);
  if (read.size >= READ_MAX) read.clear();
  read.set(text, definition);
  return definition;
}

/** The columns a rule was before definitions, and the only ones that say what it does. */
export const FLAT = [
  'trigger_kind', 'trigger_state_id', 'trigger_days', 'trigger_group', 'action_kind', 'action_patch', 'template_id',
  'recipients', 'fan_out', 'exclude_actor', 'link_kind', 'apply_to_generated', 'once',
] as const;

/** The rules that are on, in the order the list shows them. Buttons are pressed, not triggered. */
export function rulesOf(workspaceId: string): Rule[] {
  return all<Row>(
    `SELECT * FROM automations WHERE workspace_id = ? AND enabled = 1 AND deleted_at IS NULL ORDER BY sort_order, created_at`,
    workspaceId,
  ).flatMap((row) => {
    const definition = definitionFor(row);
    return definition && definition.when.on !== 'button' ? [{ row, definition }] : [];
  });
}

/**
 * Whether a rule reaches into this project at all.
 *
 * One for the whole workspace covers the projects that are open to the whole
 * workspace. It used to cover every one, and filing "Seen: {title}" somewhere
 * public was then a way to read a private project — without anybody meaning
 * it. A private project lets a rule in by naming it, and names the version it
 * read: a rule that is changed afterwards has to be let in again, or its
 * author could turn a harmless one into that.
 */
export function reaches(rule: Row, projectId: string | null | undefined): boolean {
  if (rule.project_id) return rule.project_id === projectId;
  if (!projectId) return true;
  const project = get<Row>(`SELECT visibility, rules_let_in FROM projects WHERE id = ?`, projectId);
  if (!project) return false;
  if (project.visibility === 'public') return true;
  return letIn(project).some((entry) => entry.rule === rule.id && entry.saved_at === (rule.saved_at ?? null));
}

/**
 * Whether a rule may touch something that is in this project now.
 *
 * Asked again of whatever a rule finds on its way: a task the rule before it
 * has carried off, a sub-task that lives somewhere else. Its own project and
 * the open ones, and a private one only where that lets it in.
 */
export const within = (rule: Row, projectId: unknown): boolean =>
  !projectId || rule.project_id === projectId || isOpen(projectId) || (!rule.project_id && reaches(rule, String(projectId)));

/**
 * What whoever saved the rule last may do.
 *
 * As they are now where they are still here, and as they were when they saved
 * it once they are not: somebody who has left takes no rule with them, and
 * somebody who is no longer an administrator leaves none behind.
 */
const authorRole = (rule: Row): string | null => (get<Row>(
  `SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND deleted_at IS NULL`, rule.workspace_id, rule.saved_by ?? '',
)?.role ?? rule.saved_role ?? null) as string | null;

/** Whether a rule may move work into this column on its author's authority. Asked before, where being refused is no failure of the rule. */
export function mayFinish(rule: Row, stateId: string): boolean {
  try { mayMoveInto(stateId, authorRole(rule)); return true; } catch { return false; }
}

export interface LetIn {
  rule: string;
  saved_at: number | null;
  by?: string;
  /** What it said then, as a mark, for the day it says that again. */
  says?: string;
}

export function letIn(project: Row): LetIn[] {
  try {
    const parsed = JSON.parse(String(project.rules_let_in ?? '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

/** Whether this trigger is waiting for this. */
function hears(rule: Rule, event: RuleEvent): boolean {
  const { when } = rule.definition;
  if (when.on !== event.on) return false;
  switch (when.on) {
    case 'entered': {
      if (when.states?.length) {
        if (when.states.includes(event.state!)) return true;
        // In a rule for every project a column stands for its name.
        return !rule.row.project_id && !!spelt(rule, String(event.subject.project_id), { state: when.states }).state?.includes(event.state!);
      }
      return !!event.group && !!when.groups?.includes(event.group as StateGroup);
    }
    case 'changed': {
      if (when.field !== event.field) return false;
      // "Changes", with no value named, is about a task that was there before.
      if (!when.to?.length) return !event.born;
      if (when.field === 'labels' && !rule.row.project_id) {
        return !!spelt(rule, String(event.subject.project_id), { label: when.to }).label?.some((id) => event.to!.includes(id));
      }
      return when.to.some((value) => event.to!.includes(value));
    }
    default: return true;
  }
}

const spelt = <T extends Filters>(rule: Rule, projectId: string, filters: T): T =>
  (rule.row.project_id ? filters : spellFor(projectId, filters, rule.definition.names));

/* ---------------------------------------------------------------- hearing */

/** Doors whose writes start nothing: old data arriving, and a date moving because another did. */
const DEAF = new Set(['import', 'cascade']);

export function installRules(): void {
  onWrite(hearWrite);
}

export function hearWrite(entity: EntityName, row: Row, before: Row | undefined, changed: Record<string, unknown>, opts: WriteOpts): void {
  if (opts.op === 'delete' || row.deleted_at) return;
  if (opts.cause && DEAF.has(opts.cause.door)) return;
  if (entity !== 'task' && entity !== 'comment' && entity !== 'page') return;
  pressedInApp(entity, row, before, changed, opts);
  const rules = rulesOf(String(row.workspace_id));
  if (!rules.length) return;
  const events = eventsOf(entity, row, before, changed, opts);
  if (!events.length) return;
  const chain = (opts.cause?.chain as Chain | undefined) ?? newChain();
  const { door, name } = opts.cause ?? { door: 'person' as const };
  // A commit is written down under whoever set the hook up, and a repeating
  // task under whoever wrote the first one. Neither of them did anything.
  const nobody = door === 'hook' || door === 'recurrence';
  const context = {
    actorId: nobody ? '' : opts.actorId, chain, by: makerOf(door), ...(door === 'hook' ? { vars: { actor: name ?? '' } } : {}),
  };
  const hear = () => hearEvents(rules, events, context);
  if (chain.waiting) chain.waiting.push(hear);
  else hear();
}

/** Fields that follow from a change rather than being one. */
const STAMPS = new Set(['sort_order', 'state_since', 'touched_at', 'completed_at', 'subscribers']);

/**
 * A button the app pressed by itself, for the log.
 *
 * It made the changes from the same plan and they arrive as somebody's own, so
 * nothing here runs; without a line the button would look as if nobody ever
 * used it. One run through the server says so itself, and brings its chain.
 */
function pressedInApp(entity: EntityName, row: Row, before: Row | undefined, changed: Record<string, unknown>, opts: WriteOpts): void {
  // An app that syncs with a token comes through the token's door, and says which button it was all the same.
  // Work sent back is marked the same way and is no button: there is no log it would stand in.
  if ((opts.cause?.door !== 'button' && opts.cause?.door !== 'api') || !opts.cause.ref || opts.cause.ref === SENT_BACK || opts.cause.chain) return;
  const about = entity === 'task' && before ? row : entity === 'comment' && !before ? get<Row>(`SELECT * FROM tasks WHERE id = ?`, row.task_id) : undefined;
  if (!about) return;
  const short = opts.cause.short?.length ? { skipped: opts.cause.short } : {};
  const detail: RunDetail = entity === 'comment' ? { commented: true, ...short } : {
    ...short,
    changed: Object.keys(changed).filter((field) => !STAMPS.has(field)).map((field) => ({ field, from: before![field] ?? null, to: row[field] ?? null })),
  };
  // A press that changes a task and comments on it arrives as two edits, one
  // right after the other. It is one press, and one line.
  if (amend({ ruleId: opts.cause.ref, taskId: String(about.id), actorId: opts.actorId, within: 5_000 }, detail)) return;
  record({
    rule: { id: opts.cause.ref, workspace_id: about.workspace_id }, taskId: String(about.id), projectId: String(about.project_id),
    actorId: opts.actorId, skipped: '', detail,
  });
}

export function hearEvents(rules: Rule[], events: RuleEvent[], context: RunContext): void {
  const { actorId, chain } = context;
  settling(chain, () => {
    for (const rule of rules) {
      for (const event of listening(rule, actorId, chain, () => heardBy(rule, events)) ?? []) {
        if (event.on === 'page_edited') wait(rule.row, event.subject, actorId, SITTING);
        else runRule(rule, event, context);
      }
    }
  });
}

/**
 * What of it is for this rule: one thing for each task it is about.
 *
 * One write is one thing that happened to a task, however many ways a rule
 * could have heard of it. But it can be news to several tasks: finishing what
 * three others were waiting for frees all three, and the rule is for each.
 */
function heardBy(rule: Rule, events: RuleEvent[]): RuleEvent[] {
  const found = new Map<string, RuleEvent>();
  for (const event of events) {
    const about = String(event.subject.id);
    if (!found.has(about) && hears(rule, event) && reaches(rule.row, event.subject.project_id as string | null)) found.set(about, event);
  }
  return [...found.values()];
}

/**
 * Asking a rule whether something is for it, without letting it answer for
 * everybody. A rule nobody can read is that rule's problem: the change that
 * was being made goes on, and whoever wrote the rule is told.
 */
export function listening<T>(rule: Rule, actorId: string, chain: Chain, ask: () => T): T | undefined {
  try {
    return ask();
  } catch (error) {
    const detail = whatFailed(error);
    record({ rule: rule.row, actorId, chainId: chain.id, projectId: (rule.row.project_id as string | null) ?? null, skipped: 'broken', detail });
    failed(rule.row, detail);
    return undefined;
  }
}

/**
 * How long a page has to be left alone before its edit is one.
 *
 * The editor saves whenever typing pauses, and a rule that ran on each of
 * those filed a ticket per pause.
 */
export const SITTING = 10 * 60_000;

function wait(rule: Row, subject: Row, actorId: string, ms: number): void {
  run(
    `INSERT INTO rule_waits (rule_id, subject_id, actor_id, due_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (rule_id, subject_id) DO UPDATE SET actor_id = excluded.actor_id, due_at = excluded.due_at`,
    rule.id, subject.id, actorId, Date.now() + ms,
  );
}

/* ---------------------------------------------------------------- running */

export interface RunContext {
  actorId: string;
  chain: Chain;
  /** Who made the change. Anything but a person acted under the actor's name, who then has not seen it. Unset for a clock. */
  by?: RuleMaker;
  /** What a service sent, for `{body.…}`. */
  body?: unknown;
  /** What a text can name beside the task's own. */
  vars?: Record<string, string>;
  /** Set when a person pressed a button: it is their change, with their rights. */
  button?: boolean;
  /**
   * The project the first part of the press left the task in, where the rest of
   * it arrives by itself. A rule has heard of the first part and may have carried
   * the task on, also to where whoever pressed cannot look. What is written about
   * the task is still theirs then, and what they file, and whom they tell as the
   * lead, is what it would have been with a connection.
   */
  pressedIn?: string;
  /** What the button asked, by question. */
  answers?: Record<string, string>;
  /** Which step of the button each of these is, where the app has done the others: the log counts as the button does. */
  numbers?: readonly number[];
  /**
   * The sub-tasks this press has finished along with their parents. Where one
   * of them was selected beside its parent it is done with, in whichever order
   * the two were named.
   */
  finished?: Set<string>;
  /**
   * The open task an earlier call about the same thing was filed as, and which
   * of its texts still read the way the rule wrote them. It is brought up to
   * date then, and nothing else in the rule happens a second time.
   */
  known?: { task: Row; mine: readonly string[] };
  /** Set when the thing is over. That happens once, and is said however much was said before. */
  ending?: boolean;
  /** Set by "Try it": also say what was written, word for word. */
  trying?: boolean;
}

/** Steps that file something, and so could answer themselves. */
const files = (definition: RuleDefinition): boolean => definition.then.some((step) => step.do === 'file' || step.do === 'task');

/** The conditions this task does not meet, or null when it meets enough of them. */
function missedBy({ row, definition }: Rule, task: Row, actorId: string, by: RuleMaker | undefined): RuleCondition[] | null {
  if (!definition.if.length) return null;
  const at = lookup(actorId || String(task.created_by ?? ''));
  const conditions = definition.if.map((filters) => spelt({ row, definition }, String(task.project_id), filters));
  const read = taskOf(task);
  return meetsAny(read, conditions, at, by) ? null
    : conditions.flatMap((filters) => checkFilters(read, filters, at, by).filter((entry) => !entry.ok).map((entry) => entry.filter));
}

/** Whether a button is for this task, asked as pressing it asks. */
export const fits = (rule: Rule, task: Row, userId: string): boolean => !missedBy(rule, task, userId, 'person');

/**
 * Whether tasks meet a rule's conditions, for a clock that asks it of
 * thousands: what a name means in a project, and what day it is for somebody,
 * is looked up once and not once a task.
 */
export function fitting(rule: Rule, now: number): (task: Row) => boolean {
  if (!rule.definition.if.length) return () => true;
  const at = memo((whose: string) => lookup(whose, now));
  const holds = memo((where: string) => {
    const [projectId, whose] = where.split(' ');
    return meeting(rule.definition.if.map((filters) => spelt(rule, projectId, filters)), at(whose));
  });
  // The row as it is, with the two lists a filter reads: the whole of what a
  // client is sent would be most of the work, and no condition asks for it.
  return (task) => holds(`${task.project_id} ${task.created_by ?? ''}`)({ ...task, assignees: parseIds(task.assignees), labels: parseIds(task.labels) } as unknown as Task);
}

/** Worked out the first time it is asked for, for as long as whoever asks holds on to this. */
export function memo<T>(find: (key: string) => T): (key: string) => T {
  const known = new Map<string, T>();
  return (key) => {
    if (!known.has(key)) known.set(key, find(key));
    return known.get(key)!;
  };
}

/** One rule against one thing that happened. Never throws: what goes wrong is written down. */
export const runRule = (rule: Rule, event: RuleEvent, context: RunContext): Outcome =>
  settling(context.chain, () => runOne(rule, event, context));

function runOne(rule: Rule, event: RuleEvent, context: RunContext): Outcome {
  const { row, definition } = rule;
  const about = subjectOf(definition.when);
  const { chain, actorId } = context;
  const id = String(event.subject.id ?? '');
  // What it is about: a task, a page, or the thing a call names by its key.
  const what = id || event.about || '';
  const options = definition.options ?? {};
  const where = {
    rule: row, actorId, chainId: chain.id, projectId: (event.subject.project_id as string | null) ?? row.project_id ?? null,
    ...(about === 'task' ? { taskId: id } : about === 'page' ? { pageId: id } : {}),
    ...(context.known ? { taskId: String(context.known.task.id), projectId: String(context.known.task.project_id) } : {}),
  };
  const nothing = (skipped: SkipReason, detail?: RunDetail): Outcome => {
    record({ ...where, skipped, detail });
    return { skipped, detail: detail ?? {}, createdTaskId: null };
  };

  const key = `${row.id}:${what}`;
  if (chain.before?.has(key)) return nothing('loop');
  if (chain.ran.has(key)) return nothing('again');
  // Said outright, as every rule from before says it, it holds for one that files nothing as well.
  const asks = files(definition) || (options.filed === false && !context.button);
  if (about === 'task' && event.subject.rule_id && !options.filed && asks) return nothing('generated-task');
  if (options.once && what && !context.known && marked(String(row.id), `once:${what}`)) return nothing('already-run');

  // What it did is taken back when it fails, and so is the memory of it: a task
  // it had moved has not been moved, what it had set off never happened, and
  // the rows it wrote do not count against the rules that come after.
  const before = { ran: new Set(chain.ran), moved: new Set(chain.moved), writes: chain.writes, waiting: chain.waiting?.length ?? 0 };
  try {
    const outcome = savepoint(() => {
      // Read again: the rule before this one may have changed it, or taken it
      // somewhere this one may not go.
      const subject = about === 'task' ? get<Row>(`SELECT * FROM tasks WHERE id = ?`, id) ?? event.subject : event.subject;
      const at = about === 'task' ? subject.project_id : context.known?.task.project_id;
      if (at && !context.button && !within(row, at)) return { skipped: 'left', detail: {}, createdTaskId: null } satisfies Outcome;
      if (about === 'task' && definition.if.length) {
        const missed = missedBy(rule, subject, actorId, context.by);
        if (missed) {
          const [read, asked] = [taskOf(subject), lookup(actorId || String(subject.created_by ?? ''))];
          return { skipped: 'conditions', detail: { missed, had: missed.map((filters) => insteadOf(read, filters, asked)) }, createdTaskId: null } satisfies Outcome;
        }
      }
      const often = chain.outside && !context.ending ? tooOften(String(row.id), chain, about === 'task' ? id : '', event.about, !!context.known) : null;
      if (often) return { skipped: 'limit', detail: { often }, createdTaskId: null } satisfies Outcome;
      chain.ran.add(key);
      return act(rule, subject, event, context, context.answers);
    });
    if (event.about) outcome.detail = { ...outcome.detail, about: event.about };
    if (outcome.detail.often) {
      // Not the last word on something that happens once. A call that is held
      // back is on the hook's card, and its sender may send it again; a mail is
      // announced to a rule once, and eighty of them after a weekend are no loop.
      const { when } = definition;
      if (when.on === 'moment' && id && !context.trying && isRecalled(when.moment)) {
        wait(row, event.subject, actorId, OFTEN.window);
        outcome.detail.waits = true;
      }
      heldBack(row, outcome.detail, String(context.known?.task.identifier ?? event.subject.identifier ?? event.about ?? context.vars?.title ?? ''), () => record({ ...where, skipped: 'limit', detail: outcome.detail }));
      return outcome;
    }
    // The clock asks again every hour, and "not yet" is not worth a line each time.
    if (outcome.skipped === 'conditions' && event.days !== undefined) return outcome;
    record({ ...where, skipped: outcome.skipped, detail: outcome.detail, createdTaskId: outcome.createdTaskId });
    if (!context.trying && outcome.detail.skipped?.some((step) => MAY_LAST.has(step.why))) {
      lookAfter(String(row.id), { seen: about === 'task' ? get<Row>(`SELECT * FROM tasks WHERE id = ?`, id) : {} });
    } else if (!context.trying && outcome.skipped === '' && isIdle(row)) lookAfter(String(row.id));
    if (outcome.skipped === '') {
      // Kept whether or not the rule says "once" today: somebody may say so
      // tomorrow, and means the times before as well.
      if (what) mark(String(row.id), `once:${what}`);
      if (Number(row.failures ?? 0)) run(`UPDATE automations SET failures = 0 WHERE id = ?`, row.id);
    }
    return outcome;
  } catch (error) {
    const limit = error instanceof LimitReached;
    chain.ran = before.ran.add(key);
    chain.moved = before.moved;
    chain.writes = before.writes;
    chain.waiting?.splice(before.waiting);
    const detail = whatFailed(error);
    record({ ...where, skipped: limit ? 'limit' : 'failed', detail });
    // A person who may not do what their button does is not a rule that broke.
    if (!limit && !context.button) failed(row, detail);
    return { skipped: limit ? 'limit' : 'failed', detail, createdTaskId: null };
  }
}

export interface Outcome {
  skipped: SkipReason;
  detail: RunDetail;
  createdTaskId: string | null;
  /** While a rule is tried: the texts with their names filled in. Beside the detail, because the log keeps that and not what was in a message. */
  texts?: RunText[];
}

/** What a step wrote: the message, the comment, what is sent, or a task's title with its description under it. */
export interface RunText {
  index: number;
  do: 'tell' | 'comment' | 'task' | 'send';
  text: string;
  more?: string;
}

/** On whose behalf the steps are written: the rule's own, or the person who pressed a button. */
function writing(context: RunContext, workspaceId: string, subject: Row): () => WriteOpts {
  return () => {
    spend(context.chain);
    return {
      workspaceId, actorId: context.actorId || 'system', hlc: serverClock.now(),
      ...(context.button ? {} : { system: true, announce: true }), ...(context.pressedIn ? { pressedOn: String(subject.id) } : {}),
    };
  };
}

/** The door a pressed button's changes come through: its own, or the one of the program that pressed it for somebody. */
const BUTTON: Record<RuleMaker, Door> = { person: 'button', rule: 'button', assistant: 'assistant', system: 'api' };

/** Carry the steps out, in order. */
export function act(rule: Rule, subject: Row, event: RuleEvent, context: RunContext, answers?: Record<string, string>): Outcome {
  const { row, definition } = rule;
  const about = subjectOf(definition.when);
  const { chain } = context;
  const workspaceId = String(row.workspace_id);
  const cause = context.button
    ? { door: BUTTON[context.by ?? 'person'], ref: String(row.id), name: String(row.name), chain }
    : { door: 'rule' as const, ref: String(row.id), name: String(row.name), chain };
  const opts = writing(context, workspaceId, subject);
  const detail: RunDetail = {};
  const filed: string[] = [];
  const texts: RunText[] = [];
  const show = (index: number, kind: RunText['do'], text: unknown, more?: unknown): void => {
    if (context.trying && text) texts.push({ index, do: kind, text: String(text), ...(more ? { more: String(more) } : {}) });
  };

  return withCause(cause, () => {
    let task = subject;
    let rest: Plan['rest'] = definition.then.map((step, index) => ({ index, step }));
    const skipped: NonNullable<RunDetail['skipped']> = [];
    const { known } = context;

    if (known) {
      rest = rest.filter(({ step }) => step.do === 'task').slice(0, 1);
      if (!rest.length) skipped.push({ index: 0, why: 'known' });
    } else if (about === 'task') {
      const planned = (): Plan => planSteps(definition.then, taskOf(subject), planContextFor(subject, {
        actorId: context.actorId,
        excludeActor: !!definition.options?.skip_actor,
        answers,
        names: definition.names,
        mayMove: !chain.moved.has(String(subject.id)) && !context.finished?.has(String(subject.id)),
        // A save refuses this one. A rule from before that is stepped over.
        mayFile: (project) => !leaves(definition.when, row.project_id, project),
      }));
      let plan = planned();
      rest = plan.rest;
      // The one thing a column asks for that a step brings and no edit of the
      // task itself does. So it is brought first, and the column asked again.
      const parts = plan.skipped.some((entry) => entry.needs?.includes('subtasks')) && rest.find(({ step }) => step.do === 'finish_subtasks');
      if (parts) {
        const why = doStep(parts.step, parts.index);
        if (why) skipped.push({ index: parts.index, why });
        plan = planned();
        rest = plan.rest.filter(({ index }) => index !== parts.index);
      }
      // A project that may not have it says so in the same words, whatever the
      // reason; this one is the rule's and not the project's.
      skipped.push(...plan.skipped.map((entry) => {
        const step = definition.then[entry.index];
        return entry.why === 'no_access' && step.do === 'move' && leaves(definition.when, row.project_id, step.project) ? { ...entry, why: 'outside' } : entry;
      }));
      const patch: Record<string, unknown> = { ...plan.patch, ...(plan.project ? { project_id: plan.project.id } : {}) };
      if (Object.keys(patch).length) {
        guardTaskFields(patch);
        if (patch.state_id && cause.door === 'rule') mayMoveInto(String(patch.state_id), authorRole(row));
        detail.changed = [...Object.entries(patch).map(([field, to]) => ({ field, from: valueOf(subject, field), to })), ...(detail.changed ?? [])];
        // Not for a button: a press is somebody moving the task, and what the
        // rules make of a move does not depend on which hand made it. The app
        // makes the same press as an ordinary edit, with no chain at all.
        if ((patch.state_id || patch.project_id) && !context.button) chain.moved.add(String(subject.id));
        task = writeEntity('task', String(subject.id), patch, opts()).row;
      }
    }

    const project = get<Row>(`SELECT * FROM projects WHERE id = ?`, context.pressedIn ?? task.project_id ?? row.project_id);
    const state = about === 'task' ? get<Row>(`SELECT * FROM states WHERE id = ?`, task.state_id) : undefined;
    const actorName = context.actorId && context.actorId !== 'system' ? displayName(context.actorId) : '';
    // Written by whoever wrote the rule or presses the button, and by nobody
    // else: a name in these names somebody, and one in a title or a mail that
    // is filled in beside them does not.
    const own = { ...(actorName ? { actor: actorName } : {}), ...named(workspaceId, definition, answers, context.actorId) };
    const vars: Record<string, string> = {
      ...(about === 'task' ? taskVars(task, project, actorName, state, event.days ?? 0) : {}),
      ...(about === 'page' ? { title: String(task.title ?? ''), project: String(project?.name ?? ''), actor: actorName, url: `${env.publicUrl || ''}/pages/${task.id}` } : {}),
      ...(context.vars ?? {}),
      ...own,
    };
    /**
     * The rule by its name, and who set it off, where somebody here did: whoever
     * is told would otherwise have to look for that in the log.
     */
    const signed = (userId: string): string => {
      const t = translatorFor(userId);
      // A rule may tell somebody who is not in its project, and what it is called is that project's.
      const rule = canSeeProject(userId, row.project_id as string | null) ? String(row.name) : t('notify.viaSomeRule');
      if (!actorName || !isMember(workspaceId, context.actorId)) return rule;
      const name = context.by === 'assistant' ? t('notify.viaAssistant', { name: actorName })
        : context.by === 'system' ? t('notify.viaApi', { name: actorName }) : actorName;
      return t('notify.ruleBy', { rule, name });
    };
    /** For a field a call did not bring, in the language of whoever wrote the text around it. */
    const unsaid = context.body === undefined ? '' : translatorFor(row.saved_by ?? row.created_by)('rule.notGiven');
    const text = (value: string | undefined): string => (unsaid ? fillCall(value ?? '', vars, context.body, unsaid) : fillText(value ?? '', vars)).trim();
    /** The same where names are read: a comment, a description. */
    const prose = (value: string | undefined): string => quote(workspaceId, text(value), fillText(value ?? '', own));
    const people = (who: Parameters<typeof resolveRecipients>[0], projectId: string | null, telling = false): string[] => resolveRecipients(who, {
      workspaceId, task: about === 'task' ? task : undefined, project, actorId: context.actorId,
      // Told is not given: whoever's assistant did it has not seen it happen.
      excludeActor: !!definition.options?.skip_actor && (!telling || !context.by || context.by === 'person'),
      targetProjectId: projectId, answers,
    });

    for (const { index, step } of rest) {
      const why = doStep(step, index);
      if (why) skipped.push({ index, why });
    }
    if (skipped.length) detail.skipped = skipped.map((entry) => ({ ...entry, index: context.numbers?.[entry.index] ?? entry.index }));
    if (filed.length) detail.filed = filed;

    const did = detail.changed || filed.length || detail.told || detail.commented || detail.sent;
    const reason: SkipReason = did ? ''
      : skipped.length && skipped.every((entry) => entry.why === 'nobody') ? 'no-recipients'
        : skipped.some((entry) => entry.why === 'no_template') ? 'no-template' : 'nothing';
    return { skipped: reason, detail, createdTaskId: filed[0] ?? null, ...(texts.length ? { texts } : {}) };

    function doStep(step: RuleStep, index: number): string | null {
      const home = (task.project_id as string | null) ?? (row.project_id as string | null) ?? null;
      switch (step.do) {
        case 'tell': {
          const readers = people(step.who, home, true).filter((id) => (about === 'task' ? canSeeTask(id, String(task.id))
            : about === 'page' ? canSeePage(id, String(task.id)) : event.seenBy?.(id) ?? true));
          if (!readers.length) return 'nobody';
          // Nothing is left of a text that was one field of the call, and the call came without it.
          const message = text(step.text) || unsaid;
          show(index, 'tell', message);
          const told: string[] = [];
          for (const userId of readers) {
            // Somebody's own "off" comes before what the project decided.
            const own = get<Row>(`SELECT rule_prefs FROM users WHERE id = ?`, userId)?.rule_prefs;
            if (own === 'off') continue;
            told.push(userId);
            createNotification({
              workspaceId, userId, kind: 'rule', title: message.slice(0, 300), body: signed(userId),
              taskId: about === 'task' ? String(task.id) : null, pageId: about === 'page' ? String(task.id) : null,
              // What has a place of its own opens there; the rest opens its project.
              link: about === 'none' ? event.link ?? null : null,
              projectId: about === 'none' && !event.link ? home : null, channels: own === 'inbox' ? ['inbox'] : channelsOf(project),
            });
          }
          detail.told = [...new Set([...(detail.told ?? []), ...told])];
          return null;
        }
        case 'comment':
          writeEntity('comment', uid(), {
            workspace_id: workspaceId, task_id: task.id, body: prose(step.text) || unsaid,
            author_id: context.actorId || row.saved_by || null,
            // Everybody who reads the task reads this. Out of a private project it is a rule's, and not which one's.
            ...(cause.door === 'rule' ? { rule_name: row.project_id && row.project_id !== task.project_id && !isOpen(row.project_id) ? '' : String(row.name) } : {}),
          }, opts());
          detail.commented = true;
          show(index, 'comment', text(step.text) || unsaid);
          return null;
        case 'finish_subtasks': return finishSubtasks();
        case 'file': return fileTemplate(step, index);
        case 'task': {
          if (known) {
            // Only what this call has something to say about: "acknowledged" often
            // carries no title, and the one that is there is still right.
            const says = (template: string | undefined) => !unfilled(template ?? '', vars, context.body).length;
            return refresh(known, {
              ...(says(step.title) ? { title: text(step.title).slice(0, 500) || String(row.name) } : {}),
              ...(says(step.body) ? { description: prose(step.body) || null } : {}),
            });
          }
          const projectId = step.project ?? context.pressedIn ?? home;
          if (!projectId) return 'no_project';
          if (leaves(definition.when, row.project_id, projectId)) return 'outside';
          if (!mayFileIn(projectId)) return 'no_access';
          const made = writeEntity('task', uid(), {
            workspace_id: workspaceId, project_id: projectId, title: text(step.title).slice(0, 500) || String(row.name),
            description: prose(step.body) || null, assignees: people(step.who ?? [], projectId),
            created_by: context.actorId || row.saved_by || 'system',
            ...(cause.door === 'rule' ? { rule_id: row.id } : {}),
          }, opts()).row;
          if (about === 'task') relate(made, 'relates_to');
          filed.push(String(made.id));
          show(index, 'task', made.title, text(step.body));
          return null;
        }
        case 'send': {
          if (!senders.length) return 'no_connection';
          // Whoever runs the workspace may point a connection elsewhere, or have
          // it sent more. What a private project sends to it was agreed to for
          // where it led and how much it took then.
          if (belongsTo().some((id) => !!id && !isOpen(id)) && !leadsAsAgreed(step.leads, step.hook)) return 'connection_moved';
          const payload = {
            workspaceId, rule: { id: String(row.id), name: String(row.name) }, chain: chain.id,
            text: text(step.text), task: about === 'task' ? task : undefined, vars, projectId: home, thing: event.thing,
          };
          if (!senders.some((send) => send(String(step.hook), payload))) return 'no_connection';
          detail.sent = [...(detail.sent ?? []), String(step.hook)];
          show(index, 'send', payload.text);
          return null;
        }
        // An edit of a task, asked of something that is not one. The save
        // refuses the pair; a definition from elsewhere is stepped over.
        default: return actionSpec(step.do) ? 'pair' : 'unknown';
      }
    }

    /**
     * The projects it comes from. A KPI or a budget can be of several, and each
     * of them has let a rule for every project in; a rule of one of them is
     * that one's.
     */
    function belongsTo(): unknown[] {
      return !row.project_id && event.covers?.length ? event.covers : [task.project_id ?? row.project_id];
    }

    /**
     * Whether something may be filed there now. The save asked about this
     * project as it was that day: it may have been closed since, or made
     * private without anybody inside having let the rule in.
     */
    function mayFileIn(projectId: string): boolean {
      return takesWork(projectId, workspaceId) && (context.button || within(row, projectId));
    }

    function refresh({ task: filed, mine }: NonNullable<RunContext['known']>, says: { title?: string; description?: string | null }): string | null {
      const changed = (['title', 'description'] as const).filter((field) => field in says && mine.includes(field) && (filed[field] ?? null) !== says[field]);
      if (!changed.length) return 'known';
      writeEntity('task', String(filed.id), Object.fromEntries(changed.map((field) => [field, says[field]])), opts());
      detail.changed = changed.map((field) => ({ field, from: filed[field] ?? null, to: says[field] }));
      return null;
    }

    function relate(made: Row, kind: string): void {
      writeEntity('relation', uid(), { workspace_id: workspaceId, task_id: made.id, related_task_id: task.id, kind }, opts());
    }

    function fileTemplate(step: Extract<RuleStep, { do: 'file' }>, index: number): string | null {
      const template = get<Row>(`SELECT * FROM templates WHERE id = ? AND deleted_at IS NULL`, step.template);
      if (!template) return 'no_template';
      const target = (template.target_project_id as string | null) ?? null;
      const home = String(context.pressedIn ?? task.project_id ?? row.project_id ?? '');
      const projectId = target ?? home;
      if (!projectId) return 'no_project';
      if (!filesAsAgreed(step, template, home, belongsTo())) return 'template_moved';
      if (leaves(definition.when, row.project_id, projectId)) return 'outside';
      if (!mayFileIn(projectId)) return 'no_access';
      const takers = people(step.who, projectId);
      // A ticket nobody is on is a ticket nobody reads.
      if (!takers.length) return 'nobody';
      for (const assignees of step.each ? takers.map((id) => [id]) : [takers]) {
        const made = instantiateTemplate(template, {
          workspaceId, actorId: context.actorId || String(row.saved_by ?? 'system'), projectId, assignees, vars, own,
          // A button is somebody's own doing: with their rights, under their name.
          ...(context.button ? {} : { ruleId: String(row.id) }), spend: () => spend(chain),
        });
        if (step.link && about === 'task') relate(made, step.link);
        // Once, also where everybody gets one of their own: they all say the same.
        if (!texts.some((entry) => entry.index === index)) show(index, 'task', made.title, made.description);
        filed.push(String(made.id));
      }
      return null;
    }

    function finishSubtasks(): string | null {
      const open = all<Row>(
        `SELECT t.* FROM tasks t LEFT JOIN states s ON s.id = t.state_id
          WHERE t.parent_id = ? AND t.deleted_at IS NULL AND t.archived = 0 AND (s.group_key IS NULL OR s.group_key NOT IN ('completed', 'cancelled'))`,
        task.id,
      ).filter((child) => (context.button ? canSeeProject(context.actorId, String(child.project_id)) : within(row, child.project_id)));
      if (!open.length) return 'already';
      const changes = [...(detail.changed ?? [])];
      const before = changes.length;
      const kept: string[] = [];
      for (const child of open) {
        // A sub-task is a task: once in a chain, and by the first rule that does.
        if (!context.button && chain.moved.has(String(child.id))) { kept.push('moved'); continue; }
        const done = get<Row>(
          `SELECT id FROM states WHERE project_id = ? AND group_key = 'completed' AND deleted_at IS NULL ORDER BY sort_order LIMIT 1`, child.project_id,
        );
        if (!done) { kept.push('no_column'); continue; }
        // Each part is asked what a card would be. One the column will not have
        // stays open, and the parent says how many went.
        if (keptOut(String(done.id), taskOf(child)).length) { kept.push('needs'); continue; }
        if (cause.door === 'rule') mayMoveInto(String(done.id), authorRole(row));
        if (context.button) context.finished?.add(String(child.id));
        else chain.moved.add(String(child.id));
        writeEntity('task', String(child.id), { state_id: done.id }, opts());
        changes.push({ field: `subtask:${child.id}`, from: child.state_id, to: done.id });
      }
      if (changes.length === before) return kept[0];
      detail.changed = changes;
      return null;
    }
  });
}

/**
 * What a button was told, as words a text can use.
 *
 * A question nobody had to answer, and nobody did, is said to be open: "Until:
 * . Why: no budget" is not a sentence anybody wrote.
 */
function named(workspaceId: string, definition: RuleDefinition, answers: Record<string, string> | undefined, actorId: string): Record<string, string> {
  if (definition.when.on !== 'button' || !answers) return {};
  return Object.fromEntries((definition.when.ask ?? []).map((question) => {
    const answer = (answers[question.id] ?? '').trim();
    const said = !answer ? '' : question.kind === 'person' ? (isMember(workspaceId, answer) ? displayName(answer) : '')
      : question.kind === 'date' ? sayDay(answer, localeOf(actorId)) : answer;
    return [question.id, said || translatorFor(actorId)('rule.unanswered')];
  }));
}

const isMember = (workspaceId: string, userId: string): boolean =>
  !!get(`SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND deleted_at IS NULL`, workspaceId, userId);

/** Somebody here who is no guest: rules are not a guest's to change. */
const mayDecide = (workspaceId: string, userId: string): boolean =>
  !!get(`SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND role <> 'guest' AND deleted_at IS NULL`, workspaceId, userId);

const LISTS = new Set(['assignees', 'labels']);
const valueOf = (row: Row, field: string): unknown => (LISTS.has(field) ? parseIds(row[field]) : row[field] ?? null);

/**
 * Where a project wants what its rules say to go.
 *
 * Until somebody decides it is the inbox and Telegram, rather than each
 * reader's own settings: those know what an "important" kind is, and a rule's
 * message is whatever its author wrote.
 */
export function channelsOf(project: Row | undefined): string[] {
  try {
    const parsed = JSON.parse(String(project?.rule_channels ?? 'null'));
    if (Array.isArray(parsed)) return parsed.map(String);
  } catch { /* nobody has decided, then */ }
  return [...DEFAULT_RULE_CHANNELS];
}

/* ----------------------------------------------------------------- sending */

export interface Sending {
  workspaceId: string;
  rule: { id: string; name: string };
  chain: string;
  text: string;
  task?: Row;
  vars: Record<string, string>;
  projectId: string | null;
  /** What it is about where that is no task: the event outside it goes by, and its id. */
  thing?: { event: string; id: string };
}
export type RuleSender = (connectionId: string, payload: Sending) => boolean;

const senders: RuleSender[] = [];

/** @port a connection a rule can send something out on */
export function onRuleSend(send: RuleSender): void {
  if (!senders.includes(send)) senders.push(send);
}

/* ----------------------------------------------------------------- failing */

/** An error as the log keeps it: its sentence, which is English, and what a reader's own language can be made of. */
function whatFailed(error: unknown): Pick<RunDetail, 'closed'> & { error: string } {
  const { column, roles } = (error instanceof HttpError && error.details) || {};
  return {
    error: error instanceof Error ? error.message : String(error),
    ...(typeof column === 'string' && Array.isArray(roles) ? { closed: { column, roles: roles.map(String) } } : {}),
  };
}

/** Failures in a row before a rule is switched off rather than left to fail for ever. */
export const MAX_FAILURES = 5;

/**
 * A rule that failed, counted — and told to somebody, once a day.
 *
 * Whoever saved it last, or the workspace's administrators once they have
 * left. A rule that fails in a log nobody opens is a rule that stopped working
 * without a word, which is the state this whole file exists to end.
 */
function failed(row: Row, { error, closed }: ReturnType<typeof whatFailed>): void {
  const failures = Number(get<Row>(`SELECT failures FROM automations WHERE id = ?`, row.id)?.failures ?? 0) + 1;
  const stop = failures >= MAX_FAILURES;
  run(`UPDATE automations SET failures = ? WHERE id = ?`, failures, row.id);
  if (stop) {
    writeEntity('automation', String(row.id), { enabled: 0, paused_reason: 'failed' }, {
      workspaceId: String(row.workspace_id), actorId: 'system', hlc: serverClock.now(), system: true,
    });
  }
  const today = new Date().toISOString().slice(0, 10);
  if (!stop && marked(String(row.id), `told:${today}`)) return;
  mark(String(row.id), `told:${today}`);
  tellOwners(row, stop ? 'notify.ruleStopped' : 'notify.ruleFailed', (userId) => (closed ? sayClosed(closed, localeOf(userId)) : error));
}

/**
 * A rule that ran too often, said once: one line in the log for as long as it
 * is held back, and one message a day to whoever saved it. The calls that keep
 * coming are listed on the hook's card, each with this as its reason; mails,
 * chats and reports wait, and both the line and the message say so.
 */
function heldBack(row: Row, { waits }: RunDetail, about: string, note: () => void): void {
  const lately = get(
    `SELECT 1 FROM automation_runs WHERE automation_id = ? AND skipped = 'limit' AND created_at > ? AND json_extract(detail, '$.often') IS NOT NULL LIMIT 1`,
    row.id, Date.now() - OFTEN.window,
  );
  if (!lately) note();
  const today = `held:${new Date().toISOString().slice(0, 10)}`;
  if (marked(String(row.id), today)) return;
  mark(String(row.id), today);
  tellOwners(row, waits ? 'notify.ruleHeldWaits' : 'notify.ruleHeld', about);
}

/** What the row of a rule that is on says about itself: that not all of it can be done, and why. */
const IDLE = 'idle:';
const isIdle = (row: Row): boolean => String(row.paused_reason ?? '').startsWith(IDLE);

/**
 * Whether a rule can still do what it says, told once where it cannot.
 *
 * To whoever saved it, and written on its row, which every list shows. It stays
 * on: most of these come right by themselves, when the connection is switched
 * on again or somebody else leads the project, and then the mark goes too. That
 * mark is also what "once" means here, and not a day: a rule that nobody has
 * put right is told about when it stops and not every morning after.
 *
 * `seen` is the task a run has just come to nothing for, for want of somebody
 * to turn to; a rule that is marked for it stays so until there is a lead, and
 * not until a task has somebody on it. `quiet` is for a save: whoever saved it
 * is looking at the list.
 */
export function lookAfter(ruleId: string, { seen, quiet }: { seen?: Row; quiet?: boolean } = {}): void {
  const row = get<Row>(`SELECT * FROM automations WHERE id = ? AND enabled = 1 AND deleted_at IS NULL`, ruleId);
  const definition = row && definitionFor(row);
  if (!row || !definition) return;
  const [rule, before] = [{ row, definition }, String(row.paused_reason ?? '')];
  const idle = idleWhere(rule, homesOf(row), before === `${IDLE}lead` ? {} : seen);
  const reason = idle && `${IDLE}${idle}`;
  if ((reason ?? '') !== before) {
    writeEntity('automation', ruleId, { paused_reason: reason }, {
      workspaceId: String(row.workspace_id), actorId: 'system', hlc: serverClock.now(), system: true,
    });
    if (idle && !quiet) tellOwners(row, 'notify.ruleIdle', (userId) => translatorFor(userId)(`rule.idle.${idle}`));
  }
  if (!row.project_id) lookAfterLetIn(rule);
}

/** All rules that are on, once an hour: nobody writes a row when the last person of a team leaves it. */
export function lookAfterRules(): void {
  for (const { id } of all<Row>(`SELECT id FROM automations WHERE enabled = 1 AND deleted_at IS NULL`)) lookAfter(String(id));
}

/** Those that say they cannot do it all, now that something has come back they may have been waiting for. */
export function lookAgain(workspaceId: string): void {
  for (const row of all<Row>(`SELECT * FROM automations WHERE workspace_id = ? AND enabled = 1 AND deleted_at IS NULL AND paused_reason LIKE 'idle:%'`, workspaceId)) lookAfter(String(row.id));
}

/** Where a rule is at work: its own project, or every one it reaches. Nowhere once its project is closed. */
const homesOf = (row: Row): string[] => all<Row>(
  `SELECT id FROM projects WHERE workspace_id = ? AND deleted_at IS NULL AND archived = 0 AND coalesce(is_container, 0) = 0 AND (?2 IS NULL OR id = ?2)`,
  row.workspace_id, row.project_id ?? null,
).map(({ id }) => String(id)).filter((id) => reaches(row, id));

/** The reason that holds wherever it is at work. One project without a lead is no trouble of a rule for forty. */
function idleWhere(rule: Rule, homes: readonly string[], seen: Row | undefined): Idle | null {
  if (rule.row.project_id && !homes.length) return null;
  const world = { within: (projectId: string) => within(rule.row, projectId), seen };
  let first: Idle | null = null;
  for (const home of homes.length ? homes : [null]) {
    const why = idleIn(rule, home, world);
    if (!why) return null;
    first ??= why;
  }
  return first;
}

/**
 * The same for the private projects that have let a rule in: where it has been
 * changed since, or what it leads to has, it has stopped there and goes on
 * everywhere else. Told to the people who said yes, and not to its author, who
 * may not even know the project. Once for each yes.
 */
function lookAfterLetIn(rule: Rule): void {
  const { row, definition } = rule;
  for (const project of all<Row>(
    `SELECT * FROM projects WHERE workspace_id = ? AND visibility <> 'public' AND deleted_at IS NULL AND archived = 0 AND rules_let_in LIKE ?`,
    row.workspace_id, `%${row.id}%`,
  )) {
    const id = String(project.id);
    const entry = letIn(project).find((one) => one.rule === row.id);
    if (!entry) continue;
    const idle = reaches(row, id) ? idleIn(rule, id, { within: (projectId) => within(row, projectId) }) : null;
    const moved = idle === 'template_moved' || idle === 'connection_moved' ? idle : null;
    const news = reaches(row, id) ? moved : 'changed';
    const [key, yes] = [`letin:${id}`, `${entry.saved_at}:${news}`];
    if (!news || marked(String(row.id), key)?.ref === yes) continue;
    mark(String(row.id), key, yes);
    const names = { name: String(row.name), project: String(project.name) };
    tellPeopleOf(project, (t) => t(moved ? 'notify.ruleIdleIn' : 'notify.ruleChanged', names), (userId) => {
      if (moved) return translatorFor(userId)(`rule.idle.${moved}`);
      // What it says now: that is what they are asked about.
      const locale = localeOf(userId);
      return oneLine(sayRule(definition, names.name, namesFor(String(row.workspace_id), userId, definition.names), locale), locale);
    });
  }
}

/** To the people of a project who may decide about its rules: its members, without the guests of the workspace. */
export function tellPeopleOf(project: Row, title: (t: ReturnType<typeof translatorFor>) => string, body: (userId: string) => string): void {
  for (const { user_id: member } of all<Row>(
    `SELECT DISTINCT m.user_id FROM project_members m JOIN workspace_members w ON w.user_id = m.user_id AND w.workspace_id = ?1
      WHERE m.project_id = ?2 AND m.deleted_at IS NULL AND w.deleted_at IS NULL AND w.role <> 'guest'`, project.workspace_id, project.id,
  )) {
    const userId = String(member);
    createNotification({
      workspaceId: String(project.workspace_id), userId, kind: 'rule_problem', title: title(translatorFor(userId)), body: body(userId),
      projectId: String(project.id), link: `/projects/${project.id}?tab=settings`,
    });
  }
}

export type OwnerNews = 'notify.ruleStopped' | 'notify.ruleFailed' | 'notify.ruleGone' | 'notify.ruleHeld' | 'notify.ruleHeldWaits' | 'notify.ruleIdle';

export function tellOwners(row: Row, what: OwnerNews, body: string | ((userId: string) => string)): void {
  const workspaceId = String(row.workspace_id);
  // Only somebody who may still open the project it is about: its author, once
  // they are out of it, and an administrator who never was in it, would learn
  // from this what the rule is called and what it could not do. And nobody who
  // is a guest by now, for whom there is nothing to be done about it.
  const may = (userId: unknown): userId is string => !!userId && mayDecide(workspaceId, String(userId))
    && (!row.project_id || canSeeProject(String(userId), String(row.project_id)));
  const everybody = (sql: string, ...params: unknown[]) => all<Row>(sql, ...params).map((member) => String(member.user_id)).filter(may);
  const [author, lead] = [row.saved_by ?? row.created_by, row.project_id && get<Row>(`SELECT lead_id FROM projects WHERE id = ?`, row.project_id)?.lead_id];
  let owners = may(author) ? [String(author)] : everybody(
    `SELECT user_id FROM workspace_members WHERE workspace_id = ? AND role IN ('owner', 'admin') AND deleted_at IS NULL`, workspaceId,
  );
  if (!owners.length && row.project_id) {
    owners = may(lead) ? [String(lead)] : everybody(`SELECT user_id FROM project_members WHERE project_id = ? AND deleted_at IS NULL`, row.project_id);
  }
  for (const userId of owners) {
    createNotification({
      workspaceId, userId, kind: 'rule_problem', title: translatorFor(userId)(what, { name: String(row.name) }),
      body: typeof body === 'string' ? body : body(userId), projectId: row.project_id ?? null,
      // Said here, because the phone, Telegram and the mail go by this, and a
      // project alone leads them to its reports.
      link: '/settings?tab=automation',
    });
  }
}
