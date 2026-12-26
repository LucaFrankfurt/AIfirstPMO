/**
 * What the rules did, and what they must not do twice.
 *
 * Two memories, kept apart. The **log** is for people: every decision a rule
 * made, the ones to do nothing included, because a rule that decided to do
 * nothing looks exactly like a broken one from the outside. It is pruned. The
 * **marks** are for the rule itself — this task was handled, this deadline was
 * — and are kept for as long as the rule is, because "at most once" read out
 * of a pruned log means "at most once every ninety days".
 */
import { all, get, run, type Row } from '../../kernel/platform/db/index.ts';
import { uid } from '../../kernel/platform/ids.ts';
import { canSeePage, canSeeProject, canSeeTask } from '../../kernel/write-path/repo.ts';

/**
 * Why a rule did nothing. Empty means it did something.
 *
 * `failed` is an error; every other reason is the rule working as written,
 * and no screen may call it a failure.
 */
export type SkipReason =
  | '' | 'failed' | 'conditions' | 'nothing' | 'no-recipients' | 'already-run' | 'generated-task' | 'no-template'
  | 'again' | 'loop' | 'limit' | 'broken'
  /** Another rule had already taken the task where this one may not follow. */
  | 'left'
  /** Pressed on something that is not there, or not this button's to touch. */
  | 'not-found';

export interface RunDetail {
  /** Fields it changed, with what they were. Enough to put them back. */
  changed?: { field: string; from: unknown; to: unknown }[];
  filed?: string[];
  told?: string[];
  commented?: boolean;
  sent?: string[];
  /** Steps that came to nothing, by number, and why. */
  skipped?: { index: number; why: string; needs?: string[] }[];
  /** The conditions that did not hold, as the filters they were. */
  missed?: unknown[];
  /** For each of them what the task had instead, in the same shape. Null where the condition says it already. */
  had?: unknown[];
  /** For `limit`: how often it had run in ten minutes when another system went on asking. */
  often?: number;
  /** Beside it, where nothing is lost by that: what it was about waits, and the rule takes it up later. */
  waits?: boolean;
  /** Which alert or order a call was about, by its key. */
  about?: string;
  error?: string;
  /** For a column kept for some roles: which, and for whom. The error says the same in English. */
  closed?: { column: string; roles: string[] };
}

export interface RunRecord {
  rule: Row;
  taskId?: string | null;
  pageId?: string | null;
  projectId?: string | null;
  createdTaskId?: string | null;
  actorId: string;
  skipped: SkipReason;
  chainId?: string;
  detail?: RunDetail;
}

export function record(entry: RunRecord): string {
  const id = uid();
  run(
    `INSERT INTO automation_runs
       (id, workspace_id, automation_id, task_id, created_task_id, actor_id, skipped, project_id, page_id, chain_id, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, entry.rule.workspace_id, entry.rule.id, entry.taskId ?? '', entry.createdTaskId ?? null, entry.actorId,
    entry.skipped, entry.projectId ?? null, entry.pageId ?? null, entry.chainId ?? null,
    entry.detail ? JSON.stringify(entry.detail) : null, Date.now(),
  );
  return id;
}

/** Add to a line just written, where there is one. Says whether there was. */
export function amend(line: { ruleId: string; taskId: string; actorId: string; within: number }, more: RunDetail): boolean {
  const last = get<Row>(
    `SELECT id, detail FROM automation_runs WHERE automation_id = ? AND task_id = ? AND actor_id = ? AND skipped = '' AND created_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    line.ruleId, line.taskId, line.actorId, Date.now() - line.within,
  );
  if (!last) return false;
  const detail = readDetail(last.detail) ?? {};
  run(`UPDATE automation_runs SET detail = ? WHERE id = ?`, JSON.stringify({
    ...detail, ...more, ...(detail.changed || more.changed ? { changed: [...(detail.changed ?? []), ...(more.changed ?? [])] } : {}),
  }), last.id);
  return true;
}

/* ------------------------------------------------------------------- marks */

export const marked = (ruleId: string, mark: string): Row | undefined =>
  get<Row>(`SELECT * FROM rule_marks WHERE rule_id = ? AND mark = ?`, ruleId, mark);

export function mark(ruleId: string, key: string, ref: string | null = null): void {
  run(
    `INSERT INTO rule_marks (rule_id, mark, ref, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (rule_id, mark) DO UPDATE SET ref = excluded.ref`,
    ruleId, key, ref, Date.now(),
  );
}

export const unmark = (ruleId: string, key: string): void => { run(`DELETE FROM rule_marks WHERE rule_id = ? AND mark = ?`, ruleId, key); };

/* --------------------------------------------------------------- reading */

export interface RunFilter {
  workspaceId: string;
  ruleId?: string;
  taskId?: string;
  /** Only the ones that failed. */
  problems?: boolean;
  limit: number;
}

/**
 * The log, as one reader may have it.
 *
 * A rule for the whole workspace runs in every open project, and its log used
 * to name the tasks of all of them to every member who opened it. A row about
 * work this reader cannot open still counts — that the rule ran is no secret —
 * and says nothing about what it ran on.
 */
export function runsFor(userId: string, filter: RunFilter): Row[] {
  const where = ['r.workspace_id = ?'];
  const params: unknown[] = [filter.workspaceId];
  if (filter.ruleId) { where.push('r.automation_id = ?'); params.push(filter.ruleId); }
  if (filter.taskId) { where.push('(r.task_id = ? OR r.created_task_id = ?)'); params.push(filter.taskId, filter.taskId); }
  if (filter.problems) where.push(`r.skipped IN ('failed', 'broken', 'limit')`);
  const seen = new Map<string, boolean>();
  const may = (projectId: unknown): boolean => {
    const id = String(projectId ?? '');
    if (!id) return true;
    if (!seen.has(id)) seen.set(id, canSeeProject(userId, id));
    return seen.get(id)!;
  };
  const out: Row[] = [];
  // Page by page until there are enough this reader may have. The limit used to
  // come first, and fifty failures in a project they cannot open hid their own.
  for (let page = 0; out.length < filter.limit && page < PAGES; page += 1) {
    const rows = all<Row>(
      `SELECT r.*, a.name AS rule_name, a.project_id AS rule_project_id,
              t.identifier AS task_identifier, t.title AS task_title, t.project_id AS task_project_id,
              c.identifier AS created_identifier, c.title AS created_title,
              p.title AS page_title
         FROM automation_runs r
         LEFT JOIN automations a ON a.id = r.automation_id
         LEFT JOIN tasks t ON t.id = r.task_id
         LEFT JOIN tasks c ON c.id = r.created_task_id
         LEFT JOIN pages p ON p.id = r.page_id
        WHERE ${where.join(' AND ')}
        ORDER BY r.created_at DESC, r.rowid DESC LIMIT ? OFFSET ?`,
      ...params, PAGE, page * PAGE,
    );
    for (const row of rows) if (may(row.rule_project_id) && out.length < filter.limit) out.push(forReader(row, userId, may));
    if (rows.length < PAGE) break;
  }
  return out;
}

/** How much of the log one question reads, at most: ten thousand lines. */
const PAGE = 200;
const PAGES = 50;

function forReader(row: Row, userId: string, may: (projectId: unknown) => boolean): Row {
  const open = may(row.project_id) && may(row.task_project_id)
    // A page can be made private after a rule has looked at it.
    && (!row.page_id || canSeePage(userId, String(row.page_id)))
    && (!row.created_task_id || canSeeTask(userId, String(row.created_task_id)));
  if (open) return { ...row, detail: readDetail(row.detail), hidden: false };
  return {
    id: row.id, workspace_id: row.workspace_id, automation_id: row.automation_id, rule_name: row.rule_name,
    skipped: row.skipped, created_at: row.created_at, hidden: true,
    task_id: '', created_task_id: null, actor_id: null, detail: null,
  };
}

function readDetail(raw: unknown): RunDetail | null {
  if (typeof raw !== 'string') return null;
  try { return JSON.parse(raw) as RunDetail; } catch { return null; }
}

/* ------------------------------------------------------------- housekeeping */

const DAY = 86_400_000;
/** How long the log is kept, and how much of a quiet rule's is kept whatever its age. */
export const LOG_DAYS = 90;
const LOG_KEEP = 20;

/** Old lines out, and everything of a rule that has left the trash. */
export function pruneRuns(now = Date.now()): number {
  const gone = run(
    `DELETE FROM automation_runs WHERE created_at < ? AND id NOT IN (
       SELECT id FROM (SELECT id, row_number() OVER (PARTITION BY automation_id ORDER BY created_at DESC) AS place FROM automation_runs)
        WHERE place <= ?)`,
    now - LOG_DAYS * DAY, LOG_KEEP,
  ).changes;
  for (const table of ['rule_marks', 'rule_waits', 'rule_versions']) {
    run(`DELETE FROM ${table} WHERE rule_id NOT IN (SELECT id FROM automations)`);
  }
  return Number(gone);
}
