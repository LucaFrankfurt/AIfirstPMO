/**
 * The one thing in Kolibri that happens because time passed.
 *
 * Everything else is a reaction to somebody doing something: a write fires the
 * rules, a comment sends a notification. Three things cannot work that way —
 * a reminder before a due date, a rule that fires *n* days before one, and the
 * next occurrence of a repeating task — so they get a sweep.
 *
 * It runs once an hour and is idempotent by construction: every effect records
 * that it happened, and the sweep skips what it already did. A restart, a
 * double tick or a clock jump therefore cost nothing.
 */
import { all, get, run, type Row } from '../../kernel/platform/db/index.ts';
import { serverClock } from '../../kernel/write-path/bootstrap.ts';
import { uid } from '../../kernel/platform/ids.ts';
import { todayFor, translatorFor } from '../../kernel/i18n/i18n.ts';
import { createNotification } from '../notifications/notify.ts';
import { canSeeProject, writeEntity, type WriteOpts } from '../../kernel/write-path/repo.ts';
import { clockTurns, runClock, runWaits } from './clock.ts';
import { lookAfterRules } from './engine.ts';
import { dayOfTask } from './facts.ts';
import { pruneRuns } from './log.ts';
import { applyRetention } from '../trash/trash.ts';
import { sweepBackups } from '../operations/backups.ts';

const HOUR = 3_600_000;
const MINUTE = 60_000;
let timer: ReturnType<typeof setInterval> | null = null;
let waits: ReturnType<typeof setInterval> | null = null;

/** Today in UTC. Dates on tasks are plain days, not instants; no zone's day is more than one after this. */
export const todayISO = (at = Date.now()): string => new Date(at).toISOString().slice(0, 10);

const addDays = (iso: string, days: number): string =>
  new Date(new Date(`${iso}T00:00:00Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10);

/* --------------------------------------------------------- due reminders */

/** How many days ahead is "soon". Short on purpose: a reminder people ignore is noise. */
const SOON_DAYS = 2;

/**
 * Tell assignees about a task that is due soon, once.
 *
 * The `due_soon` notification kind has been reserved since the first release
 * and nothing emitted it. Once per task per due date: moving a due date is a
 * new deadline and worth a new reminder, missing one is not worth a daily
 * repeat of the same sentence.
 */
export function remindAboutDueTasks(now = Date.now()): number {
  // Wide enough for every zone; each recipient's own day decides below.
  const limit = addDays(todayISO(now), SOON_DAYS + 1);
  const due = all<Row>(
    `SELECT t.*, p.name AS project_name FROM tasks t
       JOIN projects p ON p.id = t.project_id
      WHERE t.deleted_at IS NULL AND t.archived = 0
        AND t.due_date IS NOT NULL AND t.due_date <= ? AND t.completed_at IS NULL
        AND EXISTS (SELECT 1 FROM states s WHERE s.id = t.state_id AND s.group_key NOT IN ('completed','cancelled'))`,
    limit,
  );

  let sent = 0;
  for (const task of due) {
    const audience = new Set<string>([...parse(task.assignees), ...parse(task.subscribers)]);
    for (const userId of audience) {
      if (!userId) continue;
      const today = todayFor(userId, now);
      if (String(task.due_date) > addDays(today, SOON_DAYS)) continue;
      // The due date is part of the key, so moving a deadline earns one more
      // reminder and leaving it alone does not.
      const marker = `due:${task.id}:${task.due_date}`;
      if (get(`SELECT marker FROM reminders WHERE marker = ? AND user_id = ?`, marker, userId)) continue;
      if (!canSeeProject(userId, String(task.project_id))) continue;

      const t = translatorFor(userId);
      const overdue = String(task.due_date) < today;
      createNotification({
        workspaceId: String(task.workspace_id),
        userId,
        kind: 'due_soon',
        title: t(overdue ? 'notify.overdue' : 'notify.dueSoon', { identifier: task.identifier, title: task.title, date: task.due_date }),
        taskId: String(task.id),
      });
      run(`INSERT OR IGNORE INTO reminders (marker, user_id, created_at) VALUES (?, ?, ?)`, marker, userId, Date.now());
      sent++;
    }
  }
  return sent;
}

/* -------------------------------------------------------------- recurrence */

/** `weekly:2` → two weeks. A bare unit means every one. `day` is the day of month a monthly series is set for. */
export function nextDueDate(from: string, recurrence: string, day?: number): string | null {
  const [unit, every] = String(recurrence).split(':');
  const step = Math.max(1, Number(every) || 1);
  if (unit === 'daily') return addDays(from, step);
  if (unit === 'weekly') return addDays(from, 7 * step);
  if (unit === 'monthly') {
    const [year, month, date] = from.split('-').map(Number);
    // A monthly task set for the 31st is due on the last day of a shorter month, not the next one.
    const last = new Date(Date.UTC(year, month + step, 0)).getUTCDate();
    return new Date(Date.UTC(year, month - 1 + step, Math.min(day ?? date, last))).toISOString().slice(0, 10);
  }
  return null;
}

const isLastOfMonth = (iso: string): boolean => addDays(iso, 1).endsWith('-01');

/** The day a monthly series is set for: a last-of-month date may be clamped, so the earlier ones decide. */
function seriesDay(task: Row): number {
  let day = 0;
  let current: Row | undefined = task;
  for (let hops = 0; current?.due_date && hops < 24; hops++) {
    const due = String(current.due_date);
    day = Math.max(day, Number(due.slice(8, 10)));
    if (day === 31 || !isLastOfMonth(due)) break;
    current = current.recurred_from
      ? get<Row>(`SELECT due_date, recurred_from FROM tasks WHERE id = ?`, current.recurred_from)
      : undefined;
  }
  return day;
}

/**
 * Create the next occurrence of a finished repeating task.
 *
 * Driven by *completion*, not by the calendar. A weekly task nobody did four
 * times is one task that is late, not four tasks nobody will do.
 */
const stillHere = (task: Row, userId: unknown): string | null =>
  (userId && canSeeProject(String(userId), String(task.project_id)) ? String(userId) : null);

export function rollRecurringTasks(): number {
  const finished = all<Row>(
    `SELECT t.* FROM tasks t
      WHERE t.deleted_at IS NULL AND t.recurrence IS NOT NULL AND t.recurrence <> ''
        AND t.completed_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM tasks n WHERE n.recurred_from = t.id)
        AND NOT EXISTS (SELECT 1 FROM reminders r WHERE r.marker = 'recur:' || t.id)`,
  );

  let made = 0;
  for (const task of finished) {
    const base = String(task.due_date || dayOfTask(task, Number(task.completed_at)));
    const next = nextDueDate(base, String(task.recurrence), task.due_date ? seriesDay(task) : undefined);
    if (!next) continue;

    const state = get<Row>(
      `SELECT id FROM states WHERE project_id = ? AND deleted_at IS NULL
        AND group_key NOT IN ('completed','cancelled') ORDER BY sort_order LIMIT 1`,
      task.project_id,
    );
    const opts = (): WriteOpts => ({
      workspaceId: String(task.workspace_id), actorId: String(task.created_by), hlc: serverClock.now(),
      system: true, announce: true, cause: { door: 'recurrence' },
    });
    const { row: copy } = writeEntity('task', uid(), {
      workspace_id: task.workspace_id,
      project_id: task.project_id,
      title: task.title,
      description: task.description,
      state_id: state?.id ?? null,
      priority: task.priority,
      assignees: parse(task.assignees),
      labels: parse(task.labels),
      estimate: task.estimate,
      due_date: next,
      recurrence: task.recurrence,
      recurred_from: task.id,
      created_by: task.created_by,
      // Where it is filed goes round with it. The cycle does not: the next one
      // is due in another.
      module_id: task.module_id,
      // Whoever looked at it last month looks at it again, unless they have left since.
      reviewer_id: stillHere(task, task.reviewer_id),
    }, opts());
    // And so do its parts, open again. A month's end is a checklist, and only
    // its headline used to come back.
    for (const child of all<Row>(`SELECT * FROM tasks WHERE parent_id = ? AND deleted_at IS NULL ORDER BY sort_order`, task.id)) {
      writeEntity('task', uid(), {
        workspace_id: task.workspace_id, project_id: child.project_id, title: child.title, description: child.description,
        priority: child.priority, assignees: parse(child.assignees), labels: parse(child.labels), estimate: child.estimate,
        parent_id: copy.id, created_by: child.created_by, reviewer_id: stillHere(child, child.reviewer_id),
      }, opts());
    }
    // Deleting the next occurrence ends the series, also once the trash has purged it.
    run(`INSERT OR IGNORE INTO reminders (marker, user_id, created_at) VALUES (?, '', ?)`, `recur:${task.id}`, Date.now());
    made++;
  }
  return made;
}

/* ------------------------------------------------------------------ sweep */

/**
 * Periodic work somebody else owns.
 *
 * The sweep used to retry Telegram messages, expire link codes and flush
 * webhook deliveries by name, which meant a capability's timer knew which
 * adapters had housekeeping. An adapter with periodic work says so now, and a
 * fourth one is a registration rather than an edit to this file.
 *
 * A named chore's count appears in the sweep's result; an unnamed one is
 * fire-and-forget, which is what the two network-facing ones are — somebody
 * else's endpoint being down is not this sweep failing.
 */
export interface Chore {
  name?: string;
  run(now: number): number | void;
}

const chores: Chore[] = [];

/** @port a chore for the periodic sweep to run */
export function onSweep(chore: Chore): void {
  if (!chores.includes(chore)) chores.push(chore);
}

/** For a test that wants the sweep with nothing hanging off it. */
export function clearChores(): void {
  chores.length = 0;
}

/**
 * One part of the sweep, on its own.
 *
 * Every part used to stand in one `try`, so the first that threw took the rest
 * with it: one task a rule could not file stopped the trash being emptied, for
 * every workspace, every hour.
 */
function part(name: string, work: () => number | void): number {
  try {
    const done = work();
    return typeof done === 'number' ? done : 0;
  } catch (error) {
    console.error(`[scheduler] ${name} failed`, error);
    return 0;
  }
}

/** `rules` runs the clock's rules in one go. The server's own round leaves them out and takes them in turns; see `rulesInTurns`. */
export function sweep(now = Date.now(), rules: (now: number) => number = runClock): Record<string, number> {
  const counted: Record<string, number> = {};
  for (const chore of chores) {
    const done = part(chore.name ?? 'a chore', () => chore.run(now));
    if (chore.name) counted[chore.name] = done;
  }
  part('rules that have stopped', lookAfterRules);
  return {
    reminders: part('reminders', () => remindAboutDueTasks(now)),
    recurred: part('repeating tasks', () => rollRecurringTasks()),
    rules: part('rules', () => rules(now)),
    // Off unless somebody set a window. It runs on the hourly tick rather than
    // on a daily one because the cutoff is an age, not a date: running it
    // twice in one day purges nothing the first pass did not already take.
    purged: part('the trash', () => applyRetention(now)),
    logged: part('the rule log', () => pruneRuns(now)),
    ...counted,
  };
}

/**
 * The clock's rules with an answer to whoever is waiting after each of them.
 *
 * Everything here runs in the one thread that also answers the app. A rule
 * takes a moment to look through a large workspace, and fifty moments in a row
 * were a server that seemed to have gone down once an hour.
 */
async function rulesInTurns(now: number): Promise<number> {
  try {
    const turns = clockTurns(now);
    let turn = turns.next();
    while (!turn.done) {
      await new Promise((next) => { setImmediate(next); });
      if (!timer) return 0;
      turn = turns.next();
    }
    return turn.value;
  } catch (error) {
    console.error('[scheduler] rules failed', error);
    return 0;
  }
}

export function startScheduler(): void {
  if (timer || process.env.NODE_ENV === 'test') return;
  // Pages somebody has stopped editing, and what a rule at its limit has left
  // for later. A minute's own timer, because an hour is too long to wait for
  // "the page was changed" and the query is one index.
  waits = setInterval(() => { part('what has been waiting', () => runWaits()); }, MINUTE);
  waits.unref?.();
  const tick = async () => {
    try {
      const now = Date.now();
      const done = sweep(now, () => 0);
      done.rules = await rulesInTurns(now);
      if (!timer) return;
      if (done.reminders || done.recurred || done.rules || done.purged) {
        console.log(`[scheduler] ${done.reminders} reminders, ${done.recurred} repeats, ${done.rules} rules, ${done.purged} purged`);
      }
    } catch (error) {
      console.error('[scheduler] sweep failed', error);
    }
    /* The backup is its own attempt, on purpose: a sweep that threw before
       reaching it would be a night with no snapshot, and the whole point of
       this being here rather than in somebody's crontab is that it does not
       depend on anything else having gone well. It is also the one part of the
       sweep that waits on a network, so it is not inside the try above. */
    void sweepBackups().then((result) => {
      if (!result) return;
      if (result.problem) console.error(`[backup] ${result.problem}`);
      else if (result.taken) {
        console.log(`[backup] took ${result.taken}${result.pruned.length ? `, removed ${result.pruned.join(', ')}` : ''}`);
      }
      // One line per place, and a failed one on stderr: a bucket that refused
      // tonight's copy is the line somebody grepping for errors has to find.
      for (const sent of result.sent) {
        if (sent.ok) console.log(`[backup] ${sent.kind}: ${sent.detail}`);
        else console.error(`[backup] ${sent.kind} failed: ${sent.detail}`);
      }
      // Only the notice that did not go out: what it was about is above.
      for (const told of result.told) if (!told.ok) console.error(`[backup] ${told.kind} could not be told: ${told.detail}`);
    }).catch((error) => console.error('[backup] failed', error));
  };
  timer = setInterval(() => void tick(), HOUR);
  timer.unref?.();
  // Once at boot, so an instance that is restarted daily still reminds anybody.
  setTimeout(() => void tick(), 5_000).unref?.();
}

export function stopScheduler(): void {
  if (timer) clearInterval(timer);
  if (waits) clearInterval(waits);
  timer = null;
  waits = null;
}

const parse = (value: unknown): string[] => {
  try {
    const parsed = JSON.parse(String(value ?? '[]'));
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
};
