/**
 * What the rules make of a call from another system.
 *
 * The adapter that owns the address decides what counts as a call and reads
 * the formats it knows; this is only told what came in. Two triggers wait for
 * one: a pull request, which is about the tasks it names, and a call as such,
 * which is about nothing here until the rule says where in it to look.
 *
 * A call that says *which* thing it is about — an alert's fingerprint, an
 * order's number — is a conversation rather than a message. The first one
 * files a task and the rule remembers it under that key; the same thing again
 * brings that task up to date; "resolved" finishes it and lets go of the key.
 * Without that, every alert that repeats every five minutes is a new task
 * every five minutes, and the first thing anybody does is switch it off.
 *
 * Every rule that waits on the address answers for itself, the ones that did
 * nothing included. That list is what the address's own card shows, because
 * "why did nothing happen" is the question somebody has when they come here.
 */
import { createHash } from 'node:crypto';
import {
  entriesOf, isDoneGroup, namedIn, readEntry, type RuleDefinition, type RuleStep, type RuleWhen,
} from '@kolibri/shared';
import { all, get, type Row } from '../../kernel/platform/db/index.ts';
import { translatorFor } from '../../kernel/i18n/i18n.ts';
import { tasksNamed } from '../work/named.ts';
import { definitionFor, mayFinish, newChain, reaches, rulesOf, runRule, type Chain, type Outcome, type Rule, type RunContext, type RunText } from './engine.ts';
import { mark, marked, unmark, type RunDetail, type SkipReason } from './log.ts';

/** A pull or merge request, in the same words whoever hosts it. */
export interface PullRequest {
  what: 'opened' | 'merged' | 'closed';
  title: string;
  url: string;
  branch: string;
  body: string;
  author: string;
  /** Where it was merged into, when that is not the main branch. */
  aside?: string;
}

export interface Call {
  /** The incoming hook it arrived at. */
  hook: Row;
  body: unknown;
  pull?: PullRequest | null;
  chain: Chain;
  /**
   * The same bytes as a moment ago, from a sender that numbers nothing: a
   * retry, or the same monitor down for the second time. Only a rule with a
   * key can tell, so only those hear it.
   */
  repeat?: boolean;
  /** Set by "Try it", which also shows what would be written. */
  trying?: boolean;
}

/** One rule's answer to one call, or to one task or entry in it. */
export interface CallResult {
  rule: string;
  name: string;
  /**
   * Why nothing came of it, empty when something did. Beside the log's own
   * reasons: `off`, `other` for a different moment of a pull request, `match`
   * when a field did not say what it should, `no-task` when no task is named
   * where it should be, `not-open` when it is over and nothing was open,
   * `branch` for a pull request merged somewhere else than where finished work
   * ends up, `cut` for the entries of a list beyond the most one rule runs for.
   */
  skipped: SkipReason | 'off' | 'other' | 'match' | 'no-task' | 'not-open' | 'branch' | 'cut';
  /** For `cut`: how many. */
  left?: number;
  missed?: { path: string; is: string[]; was: string | null };
  detail?: RunDetail;
  /** The task it was about, and the one it filed. */
  task?: string | null;
  created?: string | null;
  /** Only while a rule is tried. */
  texts?: RunText[];
}

type Waiting<On extends RuleWhen['on']> = Extract<RuleWhen, { on: On }>;

export function hearCall(call: Call): CallResult[] {
  return all<Row>(
    `SELECT * FROM automations WHERE workspace_id = ? AND deleted_at IS NULL ORDER BY sort_order, created_at`, call.hook.workspace_id,
  ).flatMap((row): CallResult[] => {
    const definition = definitionFor(row);
    const when = definition?.when;
    if (!definition || (when?.on !== 'call' && when?.on !== 'pull_request') || when.hook !== call.hook.id) return [];
    // A push at an address whose rules wait for pull requests is not news to them.
    if (when.on === 'pull_request' && !call.pull) return [];
    const say = teller(row);
    if (Number(row.enabled) !== 1) return [say('off')];
    try {
      const rule = { row, definition };
      return when.on === 'pull_request' ? hearPull(rule, when, call, call.pull!, say) : hearPlain(rule, when, call, say);
    } catch (error) {
      // A rule fails alone, here too: the next one, and the commits beside it, go on.
      console.error('[rules]', row.id, 'could not read a call:', error);
      return [say('broken')];
    }
  });
}

/**
 * What one rule would make of a call, for "Try it" with the last one.
 *
 * For real, inside a transaction the caller takes back. The titles are read
 * before that: a task that never was is best described by what it was called.
 */
export function tryCall(rule: Rule, hook: Row, body: unknown): (CallResult & { title: string | null })[] {
  const { when } = rule.definition;
  if (when.on !== 'call') return [];
  return hearPlain(rule, when, { hook, body, chain: newChain(), trying: true }, teller(rule.row)).map((answer) => ({
    ...answer, title: (get<Row>(`SELECT title FROM tasks WHERE id = ?`, answer.created ?? answer.task ?? '')?.title as string | undefined) ?? null,
  }));
}

type Say = (skipped: CallResult['skipped'], more?: Partial<CallResult>) => CallResult;
const teller = (row: Row): Say => (skipped, more) => ({ rule: String(row.id), name: String(row.name), skipped, ...more });

const ran = (say: Say, outcome: Outcome, task: Row | undefined): CallResult =>
  say(outcome.skipped, { detail: outcome.detail, task: task?.id ? String(task.id) : null, created: outcome.createdTaskId, ...(outcome.texts ? { texts: outcome.texts } : {}) });

/** Nobody here did it, and what a rule writes says that. Each run has the allowance one change has. */
function context(call: Call, vars: Record<string, string>, more: Partial<RunContext> = {}): RunContext {
  call.chain.writes = 0;
  return { actorId: '', chain: call.chain, by: 'system', vars, trying: call.trying, ...more };
}

const scopeOf = (hook: Row) => ({ workspaceId: String(hook.workspace_id), projectId: (hook.project_id as string | null) ?? null });

const digest = (value: unknown): string => createHash('sha256').update(String(value ?? '')).digest('base64url').slice(0, 22);

/* ----------------------------------------------------------- pull requests */

function hearPull(rule: Rule, when: Waiting<'pull_request'>, call: Call, pull: PullRequest, say: Say): CallResult[] {
  if (when.what !== pull.what) return [say('other', { missed: { path: '', is: [when.what], was: pull.what } })];
  if (call.repeat) return [];
  // The same question the commits are asked: onto a feature branch is not done yet.
  if (pull.what === 'merged' && pull.aside) return [say('branch', { missed: { path: '', is: [], was: pull.aside } })];
  // An underscore is part of a word, and `KOL-12_login` is a common way to name a branch.
  const tasks = tasksNamed([pull.title, pull.branch.replace(/_/g, ' '), pull.body].join('\n'), scopeOf(call.hook))
    .filter((task) => reaches(rule.row, String(task.project_id)));
  if (!tasks.length) return [say('no-task')];
  return tasks.map((task) => {
    // Merged is merged: however often it is delivered, it has happened once.
    const once = when.what === 'merged' ? `pull:${digest(pull.url || pull.title)}:${task.id}` : null;
    if (once && marked(String(rule.row.id), once)) return say('already-run', { task: String(task.id) });
    const outcome = runRule(rule, { on: 'pull_request', subject: task }, context(call, { pull_request: pull.url, actor: pull.author }));
    if (once && !STILL_TO_DO.has(outcome.skipped)) mark(String(rule.row.id), once);
    return ran(say, outcome, task);
  });
}

/** Outcomes that say nothing about next time. */
const STILL_TO_DO = new Set<SkipReason>(['failed', 'conditions', 'limit', 'loop']);

/* ------------------------------------------------------------- other calls */

function hearPlain(rule: Rule, when: Waiting<'call'>, call: Call, say: Say): CallResult[] {
  if (call.repeat && !when.key) return [];
  const id = String(rule.row.id);
  const vars = { actor: String(call.hook.name ?? '') };
  const seen = new Set<string>();
  const { entries, left } = entriesOf(call.body, when);

  const answers = entries.flatMap((body): CallResult[] => {
    // The same reading the editor shows beside the last call: `readEntry`.
    const { key: value, over, missed } = readEntry(body, when);
    // A key is remembered for as long as the rule is. One that is a whole
    // description, or an object, stands as its beginning and its digest.
    const about = value && value.length > 120 ? `${value.slice(0, 80)}… ${digest(value)}` : value;
    // Whatever this is, it is not about one of the things the rule keeps apart.
    if (when.key && !about) return [say('match', { missed: missed! })];
    const key = about;
    const filed = key ? marked(id, `call:${key}`) : undefined;
    const open = filed?.ref ? openTask(String(filed.ref)) : undefined;
    const forget = () => { for (const what of ['call', 'said', 'over']) unmark(id, `${what}:${key}`); };

    /*
     * Asked before the values, not after: the rule took this alert on when it
     * fitted, and "it is over" is often said in the very field that had to say
     * "firing". What was never taken on still has to fit, or a rule for
     * critical alerts would speak of every other one that ends.
     */
    if (over && filed) {
      if (!open) {
        forget();
        return [say('not-open', { task: String(filed.ref ?? '') || null })];
      }
      return [finish(open, about, { said: !!marked(id, `over:${key}`), forget, keep: () => mark(id, `over:${key}`) })];
    }
    if (missed) return [say('match', { missed })];

    const named = when.tasks_in?.length
      ? tasksNamed(namedIn(body, when), scopeOf(call.hook))
        .filter((task) => reaches(rule.row, String(task.project_id)) && !seen.has(String(task.id)))
      : null;
    if (named && !named.length) return seen.size ? [] : [say('no-task')];
    for (const task of named ?? []) seen.add(String(task.id));

    if (over) return named ? named.map((task) => (isOpen(task) ? finish(task, about) : say('not-open', { task: String(task.id) }))) : [say('not-open')];

    const subjects = named ?? [{ id: '', project_id: rule.row.project_id ?? null, workspace_id: rule.row.workspace_id }];
    return (open ? subjects.slice(0, 1) : subjects).map((subject) => {
      // Back again while its task is still open: the next end is news once more.
      if (open) unmark(id, `over:${key}`);
      const known = open && { task: open, mine: untouched(open, marked(id, `said:${key}`)) };
      const outcome = runRule(rule, { on: 'call', subject, about }, context(call, vars, { body, known }));
      if (key && outcome.createdTaskId) mark(id, `call:${key}`, outcome.createdTaskId);
      if (key && (outcome.createdTaskId || (known && outcome.skipped === ''))) wrote(id, key, outcome.createdTaskId ?? String(open!.id), known?.mine);
      return ran(say, outcome, open ?? subject);
    });
  });
  // "Does not fit" once, and not for each of the thirty alerts of a list that has no key to tell them apart by.
  const misses = when.key ? [] : answers.filter((answer) => answer.skipped === 'match');
  return [
    // First, because a line of the list keeps thirty answers and this one is about all of them.
    ...(left ? [say('cut', { left })] : []),
    ...answers.filter((answer) => !misses.includes(answer) || (misses.length === answers.length && answer === misses[0])),
  ];

  /**
   * It is over: the task goes to its project's first finished column and says why.
   *
   * The column may ask for something the task does not have, or not be the
   * author's to move work into. Then the task says it is over and stays, and
   * the rule goes on knowing it: letting go of it filed the next alert as a
   * second task beside the first, and the one after as a third.
   */
  function finish(task: Row, about: string | undefined, kept?: { said: boolean; forget: () => void; keep: () => void }): CallResult {
    const done = get<Row>(
      `SELECT id FROM states WHERE project_id = ? AND group_key = 'completed' AND deleted_at IS NULL ORDER BY sort_order LIMIT 1`, task.project_id,
    );
    const then: RuleStep[] = [
      ...(done && mayFinish(rule.row, String(done.id)) ? [{ do: 'move' as const, state: String(done.id) }] : []),
      ...(kept?.said ? [] : [{ do: 'comment' as const, text: translatorFor(rule.row.saved_by ?? rule.row.created_by)('rule.callOver', { hook: String(call.hook.name || 'Webhook') }) }]),
    ];
    // The rule's other half, said about the task its first half filed: the same engine, guards, log and signature.
    const ending: RuleDefinition = { ...rule.definition, when: { ...when, tasks_in: [when.done!.path] }, if: [], then, options: {} };
    if (!then.length) return say('nothing', { task: String(task.id) });
    const outcome = runRule({ row: rule.row, definition: ending }, { on: 'call', subject: task, about }, context(call, vars, { body: call.body, ending: true }));
    if (!STILL_TO_DO.has(outcome.skipped)) (done && outcome.skipped === '' && openTask(String(task.id)) ? kept?.keep : kept?.forget)?.();
    return ran(say, outcome, task);
  }
}

const isOpen = (task: Row): boolean =>
  !task.archived && !isDoneGroup(get<Row>(`SELECT group_key FROM states WHERE id = ?`, task.state_id)?.group_key);

/** The task a key was filed as, while it is still being worked on. */
function openTask(id: string): Row | undefined {
  const task = get<Row>(`SELECT * FROM tasks WHERE id = ? AND deleted_at IS NULL`, id);
  return task && isOpen(task) ? task : undefined;
}

/* -------------------------------------------------- whose words they are */

const TEXTS = ['title', 'description'] as const;

/** What the rule wrote into its task, so a later call can tell it from what somebody wrote there since. */
function wrote(ruleId: string, key: string, taskId: string, only: readonly string[] = TEXTS): void {
  const task = get<Row>(`SELECT title, description FROM tasks WHERE id = ?`, taskId);
  mark(ruleId, `said:${key}`, JSON.stringify(TEXTS.map((field) => (only.includes(field) ? digest(task?.[field]) : ''))));
}

/** The texts nobody has touched. Notes made while looking into an alert are not the alert's to overwrite. */
function untouched(task: Row, said: Row | undefined): string[] {
  let written: string[];
  try { written = JSON.parse(String(said?.ref ?? '[]')) as string[]; } catch { written = []; }
  return TEXTS.filter((field, index) => written[index] === digest(task[field]));
}

/* ------------------------------------------------------------- for others */

/** Whether merging a pull request that names this task moves it: said to an assistant that is about to open one. */
export function mergeMoves(task: Row): boolean {
  return rulesOf(String(task.workspace_id)).some(({ row, definition: { when, then } }) => (
    when.on === 'pull_request' && when.what === 'merged' && then.some((step) => step.do === 'move')
    && reaches(row, String(task.project_id))
    && !!get(
      `SELECT 1 FROM webhooks WHERE id = ? AND direction = 'in' AND enabled = 1 AND deleted_at IS NULL AND (project_id IS NULL OR project_id = ?)`,
      when.hook, task.project_id,
    )
  ));
}
