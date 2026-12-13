/**
 * Automatic AI test-brief drafting when a task moves into a Testing column.
 *
 * Registered on `onCommitted` rather than `onWrite`: AI calls are slow network
 * requests and must never sit inside a SQLite write transaction.
 *
 * Safeguards:
 *   - Requires workspace `testing` + `ai` flags and server `env.aiEnabled`.
 *   - Never overwrites an existing human- or MCP-authored brief automatically.
 *   - Deduplicates concurrent moves for the same task and caps auto-drafts per
 *     workspace per day so rapid board shuffling cannot burn the API budget.
 */
import { isTestingState, sourceFingerprint, type CodeRef, type State } from '@kolibri/shared';
import { all, get, type Row } from '../../kernel/platform/db/index.ts';
import { env } from '../../kernel/platform/env.ts';
import { hasFeature } from '../../kernel/platform/features.ts';
import { onCommitted } from '../../kernel/write-path/repo.ts';
import { modelFor } from '../ai-review/model.ts';
import { dayOf } from '../ai-review/usage.ts';
import { generateAndSaveTestBrief } from './brief.ts';
import { isFeedbackTaskRow } from './feedback.ts';

const MAX_AUTO_DRAFTS_PER_DAY = 50;
const inFlight = new Set<string>();
const reservedInFlight = new Map<string, number>();

function toState(row: Row): Pick<State, 'id' | 'name' | 'group_key' | 'sort_order' | 'is_testing'> {
  return {
    id: String(row.id),
    name: String(row.name ?? ''),
    group_key: row.group_key as State['group_key'],
    sort_order: String(row.sort_order ?? ''),
    is_testing: Number(row.is_testing ?? 0),
  };
}

function autoCallsToday(workspaceId: string, day: string): number {
  const row = get<Row>(
    `SELECT calls FROM ai_usage WHERE workspace_id = ? AND day = ? AND kind = 'testing'`,
    workspaceId,
    day,
  );
  return Number(row?.calls ?? 0);
}

/**
 * Evaluate whether a committed task write should trigger an automatic AI test
 * brief draft, and launch it asynchronously if so. Exported for direct testing.
 */
export function maybeAutoDraftBrief(
  row: Row,
  before: Row | undefined,
  actorId: string,
): Promise<Row | null> | null {
  if (row.deleted_at || !before || before.deleted_at) return null;
  if (!row.state_id || before.state_id === row.state_id) return null;
  if (isFeedbackTaskRow(row)) return null;

  const workspaceId = String(row.workspace_id);
  if (!env.aiEnabled || !modelFor(env.aiProvider)) return null;
  if (!hasFeature(workspaceId, 'testing') || !hasFeature(workspaceId, 'ai')) return null;

  const projectStates = all<Row>(
    `SELECT id, name, group_key, sort_order, is_testing FROM states WHERE project_id = ? AND deleted_at IS NULL`,
    row.project_id,
  ).map(toState);

  const oldState = projectStates.find((one) => one.id === before.state_id);
  const newState = projectStates.find((one) => one.id === row.state_id);
  if (!newState || !isTestingState(newState, projectStates) || isTestingState(oldState, projectStates)) {
    return null;
  }

  const existing = get<Row>(
    `SELECT source_kind, summary, source_fingerprint FROM test_briefs WHERE task_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1`,
    row.id,
  );
  if (existing && (existing.source_kind === 'mcp' || existing.source_kind === 'human') && String(existing.summary ?? '').trim()) {
    return null;
  }

  const codeRefs = all<Row>(
    `SELECT external_id, head_sha, state FROM code_refs WHERE task_id = ? AND deleted_at IS NULL`,
    row.id,
  ).map((ref) => ({
    external_id: String(ref.external_id ?? ''),
    head_sha: ref.head_sha ? String(ref.head_sha) : null,
    state: String(ref.state ?? 'open') as CodeRef['state'],
  }));
  const subtasks = all<Row>(
    `SELECT title FROM tasks WHERE parent_id = ? AND deleted_at IS NULL`,
    row.id,
  ).map((sub) => String(sub.title ?? ''));
  const fp = sourceFingerprint(
    {
      title: String(row.title ?? ''),
      description: String(row.description ?? ''),
      subtask_titles: subtasks,
    },
    codeRefs,
  );
  if (existing && existing.source_fingerprint === fp) return null;

  const taskId = String(row.id);
  if (inFlight.has(taskId)) return null;

  const day = dayOf(Date.now());
  const reserveKey = `${workspaceId}:${day}`;
  const inFlightForDay = reservedInFlight.get(reserveKey) ?? 0;
  if (autoCallsToday(workspaceId, day) + inFlightForDay >= MAX_AUTO_DRAFTS_PER_DAY) return null;

  inFlight.add(taskId);
  reservedInFlight.set(reserveKey, inFlightForDay + 1);
  const runPromise = generateAndSaveTestBrief(row, actorId || String(row.created_by ?? ''), {
    system: true,
    automatic: true,
  })
    .catch((error) => {
      console.error(`[testing] auto-draft failed for task ${taskId}:`, error instanceof Error ? error.message : error);
      return null;
    })
    .finally(() => {
      inFlight.delete(taskId);
      const remaining = (reservedInFlight.get(reserveKey) ?? 1) - 1;
      if (remaining > 0) reservedInFlight.set(reserveKey, remaining);
      else reservedInFlight.delete(reserveKey);
    });

  return runPromise;
}

export function installTestingEffects(): void {
  onCommitted((entity, row, before, _changed, opts) => {
    if (entity !== 'task') return;
    void maybeAutoDraftBrief(row, before, opts.actorId);
  });
}
