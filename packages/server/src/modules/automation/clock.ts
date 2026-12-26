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
 */
import { addDays, type RuleWhen } from '@kolibri/shared';
import { all, get, run, type Row } from '../../kernel/platform/db/index.ts';
import { definitionFor, listening, missedBy, newChain, reaches, rulesOf, runRule } from './engine.ts';
import type { RuleEvent } from './events.ts';
import { dayOfTask, spellFor } from './facts.ts';
import { mark, marked } from './log.ts';
const DAY = 86_400_000;

/** Tasks one rule may take in one pass. The rest wait for the next, an hour later. */
export const PER_SWEEP = 100;

interface Due {
  task: Row;
  /** What is handled once this has run: this date, this stay in the column, this silence. */
  mark: string;
  days: number;
}

const OPEN = `t.deleted_at IS NULL AND t.archived = 0 AND t.completed_at IS NULL
  AND EXISTS (SELECT 1 FROM states s WHERE s.id = t.state_id AND s.group_key NOT IN ('completed', 'cancelled'))`;

/** The tasks a clock's trigger is about right now, whether or not it has handled them. Or whether one of them still is. */
export function matching(rule: Row, when: RuleWhen, now = Date.now(), only: string | null = null): Due[] {
  const scope = `t.workspace_id = ?1 AND (?2 IS NULL OR t.project_id = ?2) AND (?4 IS NULL OR t.id = ?4)`;
  const names = definitionFor(rule)?.names;
  const found = ((): Due[] => {
    switch (when.on) {
      case 'due': {
        // Every zone's day is within one of this, so the window holds each task's own.
        const latest = addDays(new Date(now).toISOString().slice(0, 10), 1 - when.days);
        return all<Row>(
          `SELECT t.* FROM tasks t WHERE ${scope} AND ${OPEN} AND t.due_date IS NOT NULL AND t.due_date <> '' AND t.due_date <= ?3 ORDER BY t.due_date`,
          rule.workspace_id, rule.project_id, latest, only,
        ).flatMap((task) => {
          const due = String(task.due_date);
          const today = dayOfTask(task, now);
          if (due > addDays(today, -when.days)) return [];
          // "Two days before" has nothing left to say about a date that has passed.
          if (when.days < 0 && due < today) return [];
          return [{ task, mark: `due:${task.id}:${due}`, days: Math.abs(when.days) }];
        });
      }
      case 'waiting': return all<Row>(
        `SELECT t.*, s.group_key FROM tasks t JOIN states s ON s.id = t.state_id
          WHERE ${scope} AND t.deleted_at IS NULL AND t.archived = 0 AND t.state_since IS NOT NULL AND t.state_since <= ?3 ORDER BY t.state_since`,
        rule.workspace_id, rule.project_id, now - when.days * DAY, only,
      ).flatMap((task) => {
        const states = when.states?.length
          ? rule.project_id ? when.states : spellFor(String(task.project_id), { state: when.states }, names).state ?? []
          : null;
        if (states ? !states.includes(String(task.state_id)) : !when.groups?.includes(task.group_key)) return [];
        return [{ task, mark: `in:${task.id}:${task.state_since}`, days: Math.floor((now - Number(task.state_since)) / DAY) }];
      });
      case 'quiet': return all<Row>(
        `SELECT t.* FROM tasks t WHERE ${scope} AND ${OPEN} AND COALESCE(t.touched_at, t.created_at) <= ?3 ORDER BY t.touched_at`,
        rule.workspace_id, rule.project_id, now - when.days * DAY, only,
      ).map((task) => {
        const since = Number(task.touched_at ?? task.created_at);
        return { task, mark: `quiet:${task.id}:${since}`, days: Math.floor((now - since) / DAY) };
      });
      default: return [];
    }
  })();
  return found.filter(({ task }) => reaches(rule, String(task.project_id)));
}

/**
 * What of it is still to be done.
 *
 * The ones its conditions do not want are left out here, before anything is
 * counted: they are never marked, because they may be wanted tomorrow, and a
 * hundred of them once filled every pass and kept the rule from the rest.
 */
export const pending = (rule: Row, when: RuleWhen, now = Date.now()): Due[] =>
  present(rule, when, now).filter((due) => !marked(String(rule.id), due.mark));

/** The ones the rule would take today: matching, and its conditions hold as well. */
export function present(rule: Row, when: RuleWhen, now = Date.now()): Due[] {
  const definition = definitionFor(rule);
  const found = matching(rule, when, now);
  return definition ? found.filter(({ task }) => !missedBy({ row: rule, definition }, task, '', now)) : found;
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

export function runClock(now = Date.now()): number {
  let ran = 0;
  const workspaces = all<Row>(`SELECT DISTINCT workspace_id FROM automations WHERE enabled = 1 AND deleted_at IS NULL`);
  for (const { workspace_id: workspaceId } of workspaces) {
    for (const rule of rulesOf(String(workspaceId))) {
      const { when } = rule.definition;
      if (when.on !== 'due' && when.on !== 'waiting' && when.on !== 'quiet') continue;
      const chain = newChain();
      for (const found of listening(rule, '', chain, () => pending(rule.row, when, now).slice(0, PER_SWEEP)) ?? []) {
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
    }
  }
  return ran;
}

/** Pages left alone long enough for their edit to be one. */
export function runWaits(now = Date.now()): number {
  const due = all<Row>(`SELECT * FROM rule_waits WHERE due_at <= ? ORDER BY due_at LIMIT ?`, now, PER_SWEEP);
  let ran = 0;
  for (const waiting of due) {
    run(`DELETE FROM rule_waits WHERE rule_id = ? AND subject_id = ?`, waiting.rule_id, waiting.subject_id);
    const row = get<Row>(`SELECT * FROM automations WHERE id = ? AND enabled = 1 AND deleted_at IS NULL`, waiting.rule_id);
    const page = get<Row>(`SELECT * FROM pages WHERE id = ? AND deleted_at IS NULL`, waiting.subject_id);
    const definition = row && definitionFor(row);
    // Asked again: it may have been made private since it was edited.
    if (!row || !page || page.access === 'private' || !definition || !reaches(row, page.project_id as string | null)) continue;
    const outcome = runRule({ row, definition }, { on: 'page_edited', subject: page }, { actorId: String(waiting.actor_id ?? ''), chain: newChain() });
    if (outcome.skipped === '') ran++;
  }
  return ran;
}

/**
 * Once, for the rules from before marks: what today's sweep would otherwise
 * find is what the old one had already dealt with, or had missed long ago.
 */
export function settleOldClocks(): number {
  let settled = 0;
  for (const row of all<Row>(`SELECT * FROM automations WHERE deleted_at IS NULL AND trigger_kind = 'due_in' AND definition IS NULL`)) {
    if (marked(String(row.id), 'settled')) continue;
    const definition = definitionFor(row);
    if (definition) settled += settle(row, definition.when);
    mark(String(row.id), 'settled');
  }
  return settled;
}
