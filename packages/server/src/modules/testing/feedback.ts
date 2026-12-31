/**
 * Coordination between Testing Management and feedback/review tickets generated
 * by workspace automations (`Ask for feedback when a task enters review`).
 *
 * Keeps Testing clean when no feedback automation is active, and leverages
 * linked feedback tickets whenever they exist:
 *   - Excludes feedback wrapper tasks from the Testing queue & auto-briefing.
 *   - Surfaces linked feedback review criteria to the AI brief generator.
 *   - Automatically closes the tester's own open feedback ticket(s) when they
 *     record a Pass or Fail verdict, and holds multi-reviewer tickets in Testing
 *     on Pass until every open feedback ticket finishes (unless overridden).
 */
import {
  compareOrder,
  isFeedbackTemplateKind,
  type StateGroup,
} from '@kolibri/shared';
import { all, get, type Row } from '../../kernel/platform/db/index.ts';
import { HttpError } from '../../kernel/platform/http.ts';
import { uid } from '../../kernel/platform/ids.ts';
import { serverClock } from '../../kernel/write-path/bootstrap.ts';
import { canSeeProject, writeEntity } from '../../kernel/write-path/repo.ts';

export interface LinkedFeedbackSubtask {
  id: string;
  identifier: string;
  title: string;
  completed: boolean;
}

export interface LinkedFeedbackTicket {
  id: string;
  identifier: string;
  title: string;
  project_id: string;
  state_id: string | null;
  state_name: string | null;
  state_group: StateGroup | null;
  assignees: string[];
  due_date: string | null;
  completed: boolean;
  subtasks: LinkedFeedbackSubtask[];
}

export interface FeedbackVerdictOutcome {
  closedFeedback: LinkedFeedbackTicket[];
  remainingOpen: LinkedFeedbackTicket[];
  shouldMoveTask: boolean;
  warnings: string[];
}

const isDoneStateGroup = (group: string | null | undefined): boolean =>
  group === 'completed' || group === 'cancelled';

function parseStringArray(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

/**
 * Whether a task row was spawned from a feedback/review template or automation.
 * Falls back to `automation_runs` if `template_id` has not been stamped.
 */
export function isFeedbackTaskRow(task: Row): boolean {
  if (task.template_id) {
    const tpl = get<Row>(
      `SELECT kind FROM templates WHERE id = ? AND deleted_at IS NULL`,
      task.template_id,
    );
    if (isFeedbackTemplateKind(tpl?.kind as string | undefined)) return true;
  }
  const runRow = get<Row>(
    `SELECT tp.kind
       FROM automation_runs r
       JOIN automations a ON a.id = r.automation_id
       JOIN templates tp ON tp.id = a.template_id
      WHERE r.created_task_id = ?
      ORDER BY r.created_at DESC LIMIT 1`,
    task.id,
  );
  return isFeedbackTemplateKind(runRow?.kind as string | undefined);
}

/**
 * Load all active (non-deleted, non-archived) feedback/review tickets linked to
 * a source task via `task_relations` or `automation_runs`.
 */
export function linkedFeedbackRows(sourceTaskId: string, viewerUserId?: string): LinkedFeedbackTicket[] {
  const relationIds = all<Row>(
    `SELECT task_id AS id FROM task_relations WHERE related_task_id = ? AND deleted_at IS NULL`,
    sourceTaskId,
  ).map((r) => String(r.id));

  const runIds = all<Row>(
    `SELECT created_task_id AS id FROM automation_runs WHERE task_id = ? AND created_task_id IS NOT NULL AND skipped = ''`,
    sourceTaskId,
  ).map((r) => String(r.id));

  const candidateIds = [...new Set([...relationIds, ...runIds])].filter((id) => id && id !== sourceTaskId);
  if (!candidateIds.length) return [];

  const placeholders = candidateIds.map(() => '?').join(',');
  const rows = all<Row>(
    `SELECT t.*, s.name AS state_name, s.group_key AS state_group
       FROM tasks t
       LEFT JOIN states s ON s.id = t.state_id AND s.deleted_at IS NULL
      WHERE t.id IN (${placeholders}) AND t.deleted_at IS NULL AND t.archived = 0
      ORDER BY t.created_at ASC`,
    ...candidateIds,
  );

  const out: LinkedFeedbackTicket[] = [];
  for (const row of rows) {
    if (!isFeedbackTaskRow(row)) continue;
    if (viewerUserId && !canSeeProject(viewerUserId, String(row.project_id))) continue;

    const childSubtasks = all<Row>(
      `SELECT t.id, t.identifier, t.title, s.group_key
         FROM tasks t
         LEFT JOIN states s ON s.id = t.state_id AND s.deleted_at IS NULL
        WHERE t.parent_id = ? AND t.deleted_at IS NULL
        ORDER BY t.sort_order`,
      row.id,
    ).map((sub) => ({
      id: String(sub.id),
      identifier: String(sub.identifier ?? ''),
      title: String(sub.title ?? ''),
      completed: isDoneStateGroup(sub.group_key ? String(sub.group_key) : null),
    }));

    const subtasks = childSubtasks.length
      ? childSubtasks
      : [...String(row.description ?? '').matchAll(/^\s*-\s+\[([ xX])\]\s+(.+)$/gm)].map((match, index) => ({
          id: `${row.id}:md:${index}`,
          identifier: '',
          title: match[2].trim(),
          completed: match[1].toLowerCase() === 'x',
        }));

    const stateGroup = (row.state_group ? String(row.state_group) : null) as StateGroup | null;
    out.push({
      id: String(row.id),
      identifier: String(row.identifier ?? ''),
      title: String(row.title ?? ''),
      project_id: String(row.project_id),
      state_id: row.state_id ? String(row.state_id) : null,
      state_name: row.state_name ? String(row.state_name) : null,
      state_group: stateGroup,
      assignees: parseStringArray(row.assignees),
      due_date: row.due_date ? String(row.due_date) : null,
      completed: isDoneStateGroup(stateGroup),
      subtasks,
    });
  }
  return out;
}

function firstCompletedStateId(projectId: string): string | null {
  const states = all<Row>(
    `SELECT id, sort_order FROM states WHERE project_id = ? AND group_key = 'completed' AND deleted_at IS NULL`,
    projectId,
  ).sort((a, b) => compareOrder(String(a.sort_order ?? ''), String(b.sort_order ?? '')));
  return states[0] ? String(states[0].id) : null;
}

/**
 * Resolve linked feedback tickets when a tester completes a run on `task`.
 *
 * - Closes open feedback ticket(s) assigned to `actorId` (or all linked open
 *   feedback tickets when `opts.closeAllFeedback` is true) when `verdict` is
 *   `passed` or `failed`, leaving a reference comment on each closed feedback ticket.
 * - Moves the source task to its target state (`Done` on `passed`, `In Progress` on `failed`)
 *   by default on either verdict.
 */
export function resolveFeedbackOnVerdict(
  task: Row,
  verdict: 'passed' | 'failed' | 'blocked',
  actorId: string,
  opts: { closeFeedback?: boolean; closeAllFeedback?: boolean; round?: number; environment?: string } = {},
): FeedbackVerdictOutcome {
  const linked = linkedFeedbackRows(String(task.id));
  const open = linked.filter((fb) => !fb.completed);

  if (!open.length) {
    return {
      closedFeedback: [],
      remainingOpen: [],
      shouldMoveTask: verdict === 'passed' || verdict === 'failed',
      warnings: [],
    };
  }

  if (verdict === 'blocked') {
    return {
      closedFeedback: [],
      remainingOpen: open,
      shouldMoveTask: false,
      warnings: [],
    };
  }

  const closedFeedback: LinkedFeedbackTicket[] = [];
  const closedIds = new Set<string>();
  const warnings: string[] = [];

  if (opts.closeFeedback !== false) {
    for (const fb of open) {
      if (!opts.closeAllFeedback && !fb.assignees.includes(actorId)) continue;
      const doneStateId = firstCompletedStateId(fb.project_id);
      if (!doneStateId || doneStateId === fb.state_id) continue;
      try {
        writeEntity('task', fb.id, { state_id: doneStateId }, {
          workspaceId: String(task.workspace_id),
          actorId,
          hlc: serverClock.now(),
        });
        const verdictLabel = verdict === 'passed' ? 'Passed' : 'Failed';
        const envPart = opts.environment ? `, ${opts.environment}` : '';
        const roundPart = opts.round ? `Round ${opts.round}` : 'test run';
        writeEntity('comment', uid(), {
          workspace_id: String(task.workspace_id),
          task_id: fb.id,
          body: `Closed automatically by Testing ${roundPart} (${verdictLabel}${envPart}) on ${String(task.identifier ?? task.id)}.`,
        }, {
          workspaceId: String(task.workspace_id),
          actorId,
          hlc: serverClock.now(),
        });
        closedIds.add(fb.id);
        closedFeedback.push({ ...fb, state_id: doneStateId, completed: true });
      } catch (err) {
        if (err instanceof HttpError) warnings.push(err.message);
        else throw err;
      }
    }
  }

  const remainingOpen = open.filter((fb) => !closedIds.has(fb.id));
  const shouldMoveTask = verdict === 'passed' || verdict === 'failed';

  return { closedFeedback, remainingOpen, shouldMoveTask, warnings };
}
