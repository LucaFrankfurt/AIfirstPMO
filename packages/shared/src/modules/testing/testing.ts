/**
 * Pure domain helpers for Testing Management: which columns count as Testing,
 * which column a pass or fail moves to, brief staleness fingerprinting, and
 * testing queue/pass-rate summaries.
 *
 * Shared across server, web, and MCP so the server's auto-trigger and the
 * Testing screen always agree on what sits in the queue.
 */
import type {
  CodeRef,
  Relation,
  State,
  StateGroup,
  Task,
  Template,
  TemplateKind,
  TestBrief,
  TestRun,
  TestStep,
  TestStepResult,
} from '../../kernel/registry/types.ts';
import { compareOrder } from '../../kernel/registry/order.ts';

const TESTING_NAME = /\b(review|testing|test|qa|uat)\b/i;

/**
 * Whether a project column is a Testing column.
 *
 * Projects can mark any column explicitly with `is_testing = 1`. When no
 * column in the project has been marked yet, we fall back to `started`
 * columns whose name signals testing/review (like the seeded `In Review`
 * state), or the last `started` column when a project has at least two.
 */
export function isTestingState(
  state: Pick<State, 'id' | 'name' | 'group_key' | 'is_testing'> | undefined,
  projectStates: readonly Pick<State, 'id' | 'name' | 'group_key' | 'sort_order' | 'is_testing'>[],
): boolean {
  if (!state) return false;
  const anyExplicit = projectStates.some((one) => Number(one.is_testing ?? 0) === 1);
  if (anyExplicit) return Number(state.is_testing ?? 0) === 1;

  if (state.group_key !== 'started') return false;
  if (TESTING_NAME.test(String(state.name ?? ''))) return true;

  const started = [...projectStates]
    .filter((one) => one.group_key === 'started')
    .sort((a, b) => compareOrder(a.sort_order ?? '', b.sort_order ?? ''));
  const hasNamedMatch = started.some((one) => TESTING_NAME.test(String(one.name ?? '')));
  if (hasNamedMatch) return false;
  return started.length >= 2 && started[started.length - 1].id === state.id;
}

/**
 * Target state when a tester clicks Pass or Fail.
 *
 * Pass moves to the first `completed` column; Fail returns to the first
 * non-testing `started` column (falling back to the first `unstarted` column).
 */
export function testingTargetState<T extends Pick<State, 'id' | 'name' | 'group_key' | 'sort_order' | 'is_testing'>>(
  projectStates: readonly T[],
  outcome: 'passed' | 'failed',
): T | undefined {
  const ordered = [...projectStates].sort((a, b) => compareOrder(a.sort_order ?? '', b.sort_order ?? ''));
  if (outcome === 'passed') {
    return ordered.find((one) => one.group_key === 'completed');
  }
  return ordered.find((one) => one.group_key === 'started' && !isTestingState(one, ordered))
    ?? ordered.find((one) => one.group_key === 'unstarted');
}

export interface BriefSourceTask {
  title?: string | null;
  description?: string | null;
  subtask_titles?: readonly string[];
}

function hashText(input: string): string {
  // Dual 32-bit FNV-1a gives a synchronous, zero-dependency 64-bit hex digest
  // that runs identically in Node and the browser without SubtleCrypto async overhead.
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + (i & 0xff)), 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

/**
 * Deterministic fingerprint of the inputs a test brief was derived from.
 * Only changes to content (title, description, subtasks) or PR commit/state
 * shift the fingerprint — state moves, assignees, or label tweaks do not.
 */
export function sourceFingerprint(
  task: BriefSourceTask,
  codeRefs: readonly Pick<CodeRef, 'external_id' | 'head_sha' | 'state'>[],
): string {
  const title = String(task.title ?? '').trim();
  const description = String(task.description ?? '').trim();
  const subtasks = [...(task.subtask_titles ?? [])]
    .map((s) => s.trim())
    .filter(Boolean)
    .sort()
    .join('\n');
  const contentHash = `v2:${hashText(`${title}\0${description}\0${subtasks}`)}`;
  const refs = [...codeRefs]
    .map((one) => `${one.external_id}:${one.head_sha ?? ''}:${one.state ?? ''}`)
    .sort()
    .join('|');
  return refs ? `${contentHash}:${refs}` : contentHash;
}

export function isBriefStale(
  brief: Pick<TestBrief, 'source_fingerprint'> | undefined,
  task: BriefSourceTask,
  codeRefs: readonly Pick<CodeRef, 'external_id' | 'head_sha' | 'state'>[],
): boolean {
  if (!brief?.source_fingerprint) return false;
  return brief.source_fingerprint !== sourceFingerprint(task, codeRefs);
}

/** Next 1-based round number for a task's test runs. */
export function nextTestRound(runs: readonly Pick<TestRun, 'round'>[]): number {
  let highest = 0;
  for (const run of runs) {
    const n = Number(run.round ?? 0);
    if (Number.isFinite(n) && n > highest) highest = n;
  }
  return highest + 1;
}

/** Pick the most relevant linked PR/commit carrying a live preview URL. */
export function primaryPreviewRef<T extends Pick<CodeRef, 'kind' | 'state' | 'preview_url' | 'updated_at'>>(
  refs: readonly T[],
): T | undefined {
  const withPreview = refs.filter((one) => !!one.preview_url);
  if (!withPreview.length) return undefined;
  const rank = (one: T): number => (one.kind === 'pr' ? 2 : 0) + (one.state === 'open' || one.state === 'merged' ? 1 : 0);
  return [...withPreview].sort((a, b) => rank(b) - rank(a) || (b.updated_at ?? 0) - (a.updated_at ?? 0))[0];
}

/**
 * Defensive array normalizers for offline-synced rows where newly added JSON
 * columns may be absent or null on older clients.
 */
export function withBriefLists<T extends Partial<TestBrief>>(brief: T): T & {
  preconditions: string[];
  steps: TestStep[];
  risks: string[];
  open_questions: string[];
} {
  return {
    ...brief,
    preconditions: Array.isArray(brief.preconditions) ? brief.preconditions : [],
    steps: Array.isArray(brief.steps) ? brief.steps : [],
    risks: Array.isArray(brief.risks) ? brief.risks : [],
    open_questions: Array.isArray(brief.open_questions) ? brief.open_questions : [],
  };
}

export function withRunLists<T extends Partial<TestRun>>(run: T): T & { step_results: TestStepResult[] } {
  return {
    ...run,
    step_results: Array.isArray(run.step_results) ? run.step_results : [],
  };
}

export interface TestingStatsSummary {
  passed30d: number;
  failed30d: number;
  firstPassRate: number | null;
}

/**
 * Summary stats over the last `days` days from recorded test runs.
 * First-pass rate counts tasks whose Round 1 finished with `passed` out of all
 * tasks that completed a Round 1 in that window.
 */
export function testingStats(
  runs: readonly Pick<TestRun, 'task_id' | 'round' | 'verdict' | 'finished_at' | 'started_at'>[],
  nowMs = Date.now(),
  days = 30,
): TestingStatsSummary {
  const cutoff = nowMs - days * 86_400_000;
  let passed30d = 0;
  let failed30d = 0;
  let round1Total = 0;
  let round1Passed = 0;

  const seenRound1 = new Set<string>();
  const ordered = [...runs].sort((a, b) => (a.finished_at ?? a.started_at) - (b.finished_at ?? b.started_at));
  for (const run of ordered) {
    const at = run.finished_at ?? run.started_at ?? 0;
    if (at < cutoff) continue;
    if (run.verdict === 'passed') passed30d++;
    else if (run.verdict === 'failed') failed30d++;

    if (run.round === 1 && (run.verdict === 'passed' || run.verdict === 'failed') && !seenRound1.has(run.task_id)) {
      seenRound1.add(run.task_id);
      round1Total++;
      if (run.verdict === 'passed') round1Passed++;
    }
  }

  return {
    passed30d,
    failed30d,
    firstPassRate: round1Total ? Math.round((round1Passed / round1Total) * 100) : null,
  };
}

const isDoneStateGroup = (group: StateGroup | string | null | undefined): boolean =>
  group === 'completed' || group === 'cancelled';

/** Template kinds whose generated tasks represent feedback/review asks on another ticket. */
export function isFeedbackTemplateKind(kind: TemplateKind | string | null | undefined): boolean {
  return kind === 'feedback' || kind === 'review';
}

/** Whether a task was spawned from a feedback or review template. */
export function isFeedbackTask(
  task: Pick<Task, 'template_id'> | undefined,
  templateById: ReadonlyMap<string, Pick<Template, 'kind'>>,
): boolean {
  if (!task?.template_id) return false;
  return isFeedbackTemplateKind(templateById.get(task.template_id)?.kind);
}

/**
 * Given a feedback/review task, return the source ticket id it was created to
 * review (via its outgoing `relates_to` or fallback relation link).
 */
export function feedbackSourceTaskId(
  task: Pick<Task, 'id' | 'template_id'>,
  relations: readonly Pick<Relation, 'task_id' | 'related_task_id' | 'kind'>[],
  templateById: ReadonlyMap<string, Pick<Template, 'kind'>>,
): string | null {
  if (!isFeedbackTask(task, templateById)) return null;
  const preferred = relations.find((r) => r.task_id === task.id && r.kind === 'relates_to');
  if (preferred) return preferred.related_task_id;
  const fallback = relations.find((r) => r.task_id === task.id);
  return fallback ? fallback.related_task_id : null;
}

/**
 * Return all non-archived feedback/review tasks linked to `sourceTaskId`, ordered
 * oldest-first so multi-reviewer queues render stably.
 */
export function linkedFeedbackTasks<T extends Pick<Task, 'id' | 'template_id' | 'archived' | 'created_at'>>(
  sourceTaskId: string,
  tasks: readonly T[],
  relations: readonly Pick<Relation, 'task_id' | 'related_task_id'>[],
  templateById: ReadonlyMap<string, Pick<Template, 'kind'>>,
): T[] {
  const linkedIds = new Set<string>();
  for (const r of relations) {
    if (r.related_task_id === sourceTaskId && r.task_id !== sourceTaskId) {
      linkedIds.add(r.task_id);
    }
  }
  if (!linkedIds.size) return [];
  return tasks
    .filter((t) => linkedIds.has(t.id) && !t.archived && isFeedbackTask(t, templateById))
    .sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0));
}

export interface FeedbackSummary {
  total: number;
  open: number;
  done: number;
  mineOpen: number;
  othersOpen: number;
  isAssignedViaFeedback: boolean;
}

export function feedbackSummary<T extends Pick<Task, 'id' | 'state_id' | 'assignees'>>(
  feedbackTasks: readonly T[],
  stateById: ReadonlyMap<string, Pick<State, 'group_key'>>,
  userId?: string | null,
): FeedbackSummary {
  let done = 0;
  let open = 0;
  let mineOpen = 0;
  let othersOpen = 0;
  for (const fb of feedbackTasks) {
    const group = fb.state_id ? stateById.get(fb.state_id)?.group_key : undefined;
    if (isDoneStateGroup(group)) {
      done++;
    } else {
      open++;
      if (userId && (fb.assignees ?? []).includes(userId)) mineOpen++;
      else othersOpen++;
    }
  }
  return {
    total: feedbackTasks.length,
    open,
    done,
    mineOpen,
    othersOpen,
    isAssignedViaFeedback: mineOpen > 0,
  };
}

/**
 * Whether `userId` owns testing this ticket either directly as an assignee or
 * through an open linked feedback ticket assigned to them.
 */
export function isInMyTestingQueue(
  task: Pick<Task, 'assignees'>,
  userId: string | null | undefined,
  feedbackTasks: readonly Pick<Task, 'id' | 'state_id' | 'assignees'>[],
  stateById: ReadonlyMap<string, Pick<State, 'group_key'>>,
): boolean {
  if (!userId) return false;
  if ((task.assignees ?? []).includes(userId)) return true;
  return feedbackSummary(feedbackTasks, stateById, userId).isAssignedViaFeedback;
}
