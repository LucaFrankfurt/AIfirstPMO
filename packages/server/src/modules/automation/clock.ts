/**
 * The rules a clock sets off.
 *
 * Nothing happens to a task when a date arrives, or when three days pass with
 * nobody looking — which is the whole difficulty, and the reason somebody asks
 * a rule to. So the sweep looks, and three things about how it looks are the
 * scars of an earlier version:
 *
 * - **"n days or more", never "exactly n".** It used to ask for the one day,
 *   once a day, so a deadline pulled forward in the afternoon was never seen
 *   and a server that was off that day never caught up.
 * - **One mark per task and date, never one per rule and day.** A mark on the
 *   rule was written after the whole pass, so a single task that failed left
 *   it unwritten and its neighbours were filed again every hour.
 * - **As nobody.** It used to act as each task's creator. A creator who had
 *   left could not see their own old project, and that stopped every rule on
 *   the server that came after.
 * - **What is handled is not looked at again.** Every rule used to read every
 *   late task of the workspace each hour, and ask a dozen questions about each,
 *   to find out from its marks that there was nothing to do. With ten thousand
 *   tasks and fifty rules nobody got an answer from the server for eight seconds.
 */
import { addDays, todayIn, type RuleWhen } from '@kolibri/shared';
import { all, get, run, tx, type Row } from '../../kernel/platform/db/index.ts';
import { todayFor } from '../../kernel/i18n/i18n.ts';
import { onWrite } from '../../kernel/write-path/repo.ts';
import { definitionFor, fitting, letIn, listening, memo, newChain, reaches, rulesOf, runRule, type Outcome, type Rule } from './engine.ts';
import type { RuleEvent } from './events.ts';
import { dayOfTask, spellFor, whoseDay } from './facts.ts';
import { mark, marked } from './log.ts';
import { hearLater } from './moments.ts';

const DAY = 86_400_000;

/** Tasks one rule may take in one pass. The rest wait for the next, an hour later. */
export const PER_SWEEP = 100;

interface Due {
  task: Row;
  /** What is handled once this has run: this date, this stay in the column, this silence. */
  mark: string;
  days: number;
}

const OPEN = `t.completed_at IS NULL AND s.group_key NOT IN ('completed', 'cancelled')`;

/** The whole days from one date to another, both as a due date is written. */
const daysFrom = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

/**
 * The tasks a clock's trigger is about right now and the rule has not handled.
 * Or whether one of them still is.
 *
 * The database is asked for no more than that. A rule reaches the same projects
 * and means the same columns for all of their tasks, so that is worked out
 * before the question and not for each row of the answer. `home` narrows it to
 * one project the caller knows the rule reaches.
 */
export function matching(rule: Row, when: RuleWhen, now = Date.now(), only: string | null = null, home: string | null = null): Due[] {
  const projects = home ? [home] : rule.project_id ? [String(rule.project_id)]
    : all<Row>(`SELECT id FROM projects WHERE workspace_id = ?1 AND (?2 IS NULL OR id = (SELECT project_id FROM tasks WHERE id = ?2))`, rule.workspace_id, only)
      .map((row) => String(row.id)).filter((id) => reaches(rule, id));
  /** `key` is what is handled once this has run, and what a mark that is there already is compared with. */
  const find = (key: string, first: string, where: string, ...params: unknown[]): { task: Row; mark: string }[] => all<Row>(
    `SELECT t.*, ${key} AS sweep_mark FROM tasks t JOIN states s ON s.id = t.state_id
      WHERE t.project_id IN (SELECT value FROM json_each(?1)) AND (?2 IS NULL OR t.id = ?2) AND t.deleted_at IS NULL AND t.archived = 0
        AND NOT EXISTS (SELECT 1 FROM rule_marks m WHERE m.rule_id = ?3 AND m.mark = ${key})
        AND ${where} ORDER BY ${first}`,
    JSON.stringify(projects), only, rule.id, ...params,
  ).map((task) => ({ task, mark: String(task.sweep_mark) }));

  switch (when.on) {
    case 'due': {
      // Every zone's day is within one of this, so the window holds each task's own.
      const utc = new Date(now).toISOString().slice(0, 10);
      const zones = memo((whose: string) => todayFor(whose, now));
      return find(
        `'due:' || t.id || ':' || t.due_date`, 't.due_date', `${OPEN} AND t.due_date <> '' AND t.due_date BETWEEN ?4 AND ?5`,
        // "Two days before" has nothing left to say about a date that has passed.
        when.days < 0 ? addDays(utc, -1) : '', addDays(utc, 1 - when.days),
      ).flatMap(({ task, mark: handled }) => {
        const late = daysFrom(String(task.due_date), zones(whoseDay(task)));
        if (late < when.days || (when.days < 0 && late > 0)) return [];
        // How late it is and not what the rule says: a task found forty days
        // after its date is forty days overdue to whoever reads the message.
        return [{ task, mark: handled, days: Math.abs(late) }];
      });
    }
    case 'waiting': {
      const names = definitionFor(rule)?.names;
      const states = when.states?.length
        ? [...new Set(rule.project_id ? when.states : projects.flatMap((id) => spellFor(id, { state: when.states }, names).state ?? []))] : null;
      return find(
        `'in:' || t.id || ':' || t.state_since`, 't.state_since',
        `t.state_since <= ?4 AND ${states ? 't.state_id' : 's.group_key'} IN (SELECT value FROM json_each(?5))`,
        now - when.days * DAY, JSON.stringify(states ?? when.groups ?? []),
      ).map(({ task, mark: handled }) => ({ task, mark: handled, days: Math.floor((now - Number(task.state_since)) / DAY) }));
    }
    case 'quiet': return find(
      `'quiet:' || t.id || ':' || COALESCE(t.touched_at, t.created_at)`, 't.touched_at', `${OPEN} AND COALESCE(t.touched_at, t.created_at) <= ?4`,
      now - when.days * DAY,
    ).map(({ task, mark: handled }) => ({ task, mark: handled, days: Math.floor((now - Number(task.touched_at ?? task.created_at)) / DAY) }));
    default: return [];
  }
}

/**
 * What the rule would take today: matching, and its conditions hold as well.
 *
 * The ones its conditions do not want are left out here, before anything is
 * counted: they are never marked, because they may be wanted tomorrow, and a
 * hundred of them once filled every pass and kept the rule from the rest.
 */
export function present(rule: Row, when: RuleWhen, now = Date.now(), home?: string): Due[] {
  const definition = definitionFor(rule);
  const found = matching(rule, when, now, null, home);
  if (!definition) return found;
  const fits = fitting({ row: rule, definition }, now);
  return found.filter(({ task }) => fits(task));
}

/**
 * Take what matches today as read, without doing anything about it.
 *
 * When a clock's rule is switched on, unless whoever did it asked for the
 * tasks that already match; and once for every such rule at an upgrade.
 * Otherwise the first pass of "three days overdue" is every task that has been
 * overdue since spring, in one go.
 */
export function settle(rule: Row, when: RuleWhen, now = Date.now()): number {
  const due = present(rule, when, now);
  for (const entry of due) mark(String(rule.id), entry.mark);
  return due.length;
}

/**
 * The same for work that has come into the rules' reach and not into being
 * late: a copied project, a file read in, a private project that has let a rule
 * in or been opened. It was overdue long before, and nobody is to hear of it an
 * hour later as if it had just happened.
 *
 * `tasks` are the ones that came, where the project was there already: what is
 * still to be said about the others is not taken from them. `rules` are the
 * ones it is new to.
 */
export function settleWork(projectId: string, { tasks, rules }: { tasks?: Iterable<string>; rules?: (rule: Row) => boolean } = {}): void {
  const project = get<Row>(`SELECT workspace_id FROM projects WHERE id = ?`, projectId);
  const came = tasks && new Set(tasks);
  if (!project || came?.size === 0) return;
  for (const { row, definition: { when } } of rulesOf(String(project.workspace_id))) {
    if (!isClock(when) || (rules && !rules(row)) || !reaches(row, projectId)) continue;
    for (const due of present(row, when, Date.now(), projectId)) if (!came || came.has(String(due.task.id))) mark(String(row.id), due.mark);
  }
}

/** A private project opened to everybody is one every rule for all projects reaches from then on. */
export const installSettling = (): void => onWrite((entity, row, before) => {
  if (entity !== 'project' || !before || before.visibility === 'public' || row.visibility !== 'public') return;
  settleWork(String(row.id), { rules: (rule) => !rule.project_id && !letIn(before).some((entry) => entry.rule === rule.id && entry.saved_at === (rule.saved_at ?? null)) });
});

const isClock = (when: RuleWhen): boolean => when.on === 'due' || when.on === 'waiting' || when.on === 'quiet';

/**
 * The rules of the clock, one after another, with a pause after each.
 *
 * Whoever draws the turns decides what a pause is: `runClock` goes straight
 * on, and the server on its hourly round answers whoever has been waiting.
 * One rule's pass is not divided: what it finds has to be true when it acts.
 */
export function* clockTurns(now = Date.now()): Generator<void, number> {
  let ran = 0;
  const workspaces = all<Row>(`SELECT DISTINCT workspace_id FROM automations WHERE enabled = 1 AND deleted_at IS NULL`);
  for (const { workspace_id: workspaceId } of workspaces) {
    for (const { row: listed, definition: { when } } of rulesOf(String(workspaceId))) {
      if (!isClock(when)) continue;
      // As it is by now: somebody may have changed it, or switched it off, since the round began.
      const row = get<Row>(`SELECT * FROM automations WHERE id = ? AND enabled = 1 AND deleted_at IS NULL`, listed.id);
      const definition = row && definitionFor(row);
      if (!definition) continue;
      ran += take({ row, definition }, now);
      wentRound(row, now);
      yield;
    }
  }
  return ran;
}

function take(rule: Rule, now: number): number {
  const { when } = rule.definition;
  let ran = 0;
  for (const found of listening(rule, '', newChain(), () => present(rule.row, when, now).slice(0, PER_SWEEP)) ?? []) {
    // Looked at once more: the one before it may have finished this one.
    const [due] = matching(rule.row, when, now, String(found.task.id));
    if (!due || due.mark !== found.mark) continue;
    const event: RuleEvent = { on: when.on, subject: due.task, days: due.days };
    const outcome = runRule(rule, event, { actorId: '', chain: newChain() });
    // A condition that does not hold today may tomorrow. Everything else is
    // settled: a failure is in the log and was told, and saying it again
    // every hour is how one bad task used to fill a day.
    if (outcome.skipped !== 'conditions') mark(String(rule.row.id), due.mark);
    if (outcome.skipped === '') ran++;
  }
  return ran;
}

export function runClock(now = Date.now()): number {
  const turns = clockTurns(now);
  let turn = turns.next();
  while (!turn.done) turn = turns.next();
  return turn.value;
}

/**
 * What has been waiting: pages left alone long enough for their edit to be one,
 * and what a rule that was held back had not got to.
 *
 * In the order it came. A rule that is at its limit again puts the rest back,
 * so a hundred mails are taken sixty at a time and none of them is left out.
 */
export function runWaits(now = Date.now()): number {
  let ran = 0;
  for (const waiting of all<Row>(`SELECT * FROM rule_waits WHERE due_at <= ? ORDER BY due_at, rowid LIMIT ?`, now, PER_SWEEP)) {
    // Taken off the list with what comes of it, so that a restart in between loses nothing.
    if (tx(() => takeUp(waiting))?.skipped === '') ran++;
  }
  return ran;
}

function takeUp(waiting: Row): Outcome | undefined {
  run(`DELETE FROM rule_waits WHERE rule_id = ? AND subject_id = ?`, waiting.rule_id, waiting.subject_id);
  const row = get<Row>(`SELECT * FROM automations WHERE id = ? AND enabled = 1 AND deleted_at IS NULL`, waiting.rule_id);
  const definition = row && definitionFor(row);
  if (!row || !definition) return undefined;
  // By what the rule waits for now: somebody may have made another one of it since.
  const { when } = definition;
  if (when.on === 'moment') return hearLater({ row, definition }, when.moment, String(waiting.subject_id));
  const page = when.on === 'page_edited' ? get<Row>(`SELECT * FROM pages WHERE id = ? AND deleted_at IS NULL`, waiting.subject_id) : undefined;
  // Asked again: it may have been made private since it was edited.
  if (!page || page.access === 'private' || !reaches(row, page.project_id as string | null)) return undefined;
  return runRule({ row, definition }, { on: 'page_edited', subject: page }, { actorId: String(waiting.actor_id ?? ''), chain: newChain() });
}

/* ------------------------------------------- beside an older version */

/** The mark that says up to which day of an older version's this one knows about a rule. */
const SETTLED = 'settled';

/**
 * Write down that a rule has been through today, where an older version looks:
 * for a due-date rule in the form that one reads, and runs.
 *
 * It keeps one day on the rule and goes by nothing else. So somebody who goes
 * back to it is not told a second time about what was dealt with this morning.
 * The mark beside it holds the same day, and once the two differ, an older
 * version has been at work since.
 */
function wentRound(rule: Row, now: number): void {
  const today = todayIn(null, now);
  if (rule.trigger_kind !== 'due_in' || rule.definition || rule.last_run_day === today) return;
  run(`UPDATE automations SET last_run_day = ? WHERE id = ?`, today, rule.id);
  mark(String(rule.id), SETTLED, today);
}

/**
 * For the rules an older version ran until now: what a sweep would find today
 * is what that one had already dealt with, or had missed long ago.
 *
 * Asked at every start, and answered for a rule whose day has moved since this
 * version last wrote it down. That is the first start after an update, and the
 * one after a week back on the older version as well.
 *
 * One thing is left for the sweep. The older version asked for "in exactly two
 * days" once a day, so where it has not been round today yet, nobody has heard
 * about the tasks that reach that day today. It would have caught up on them
 * seconds after it had started.
 */
export function settleOldClocks(now = Date.now()): number {
  let settled = 0;
  for (const row of all<Row>(`SELECT * FROM automations WHERE deleted_at IS NULL AND trigger_kind = 'due_in' AND definition IS NULL`)) {
    const day = (row.last_run_day as string | null) ?? null;
    const known = marked(String(row.id), SETTLED);
    if (known && known.ref === day) continue;
    const when = definitionFor(row)?.when;
    if (when?.on === 'due') {
      const open = (task: Row) => day !== todayIn(null, now) && task.due_date === addDays(dayOfTask(task, now), -when.days);
      for (const due of present(row, when, now)) {
        if (open(due.task)) continue;
        mark(String(row.id), due.mark);
        settled++;
      }
    }
    mark(String(row.id), SETTLED, day);
  }
  return settled;
}
