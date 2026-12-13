/**
 * HTTP routes for Testing Management:
 *   - `POST /api/tasks/:id/test-brief/draft` — generate/refresh an AI test brief
 *   - `POST /api/tasks/:id/test-runs/:runId/complete` — record Pass/Fail/Blocked,
 *     optionally move the task state and post a structured summary comment.
 */
import {
  isDoneGroup,
  TEST_ENVIRONMENTS,
  TEST_RUN_VERDICTS,
  TEST_STEP_STATUSES,
  testingTargetState,
  type State,
  type TestEnvironment,
  type TestRunVerdict,
  type TestStepResult,
} from '@kolibri/shared';
import { all, get, type Row } from '../../../kernel/platform/db/index.ts';
import { env } from '../../../kernel/platform/env.ts';
import { hasFeature } from '../../../kernel/platform/features.ts';
import { badRequest, conflict, forbidden, HttpError, notFound, readJson, type Ctx, type Router } from '../../../kernel/platform/http.ts';
import { uid } from '../../../kernel/platform/ids.ts';
import { hasRole, requireAuth, requireWorkspace } from '../../../kernel/identity/auth.ts';
import { byValue, enforce } from '../../../kernel/identity/ratelimit.ts';
import { serverClock } from '../../../kernel/write-path/bootstrap.ts';
import { canSeeProject, serialize, writeEntity } from '../../../kernel/write-path/repo.ts';
import { AiError } from '../../../adapters/ai/ai.ts';
import { generateAndSaveTestBrief } from '../brief.ts';
import { linkedFeedbackRows, resolveFeedbackOnVerdict } from '../feedback.ts';

const TESTING_LIMIT = { burst: env.ai.burst, everySeconds: env.ai.everySeconds, deepens: false };

function toState(row: Row): State {
  return {
    id: String(row.id),
    workspace_id: String(row.workspace_id),
    project_id: String(row.project_id),
    name: String(row.name ?? ''),
    group_key: row.group_key as State['group_key'],
    color: String(row.color ?? '#94a3b8'),
    sort_order: String(row.sort_order ?? ''),
    wip_limit: Number(row.wip_limit ?? 0),
    allowed_roles: [],
    is_testing: Number(row.is_testing ?? 0),
    created_at: Number(row.created_at ?? 0),
    updated_at: Number(row.updated_at ?? 0),
    deleted_at: row.deleted_at ? Number(row.deleted_at) : null,
    seq: Number(row.seq ?? 0),
  };
}

function formatRunComment(
  verdict: TestRunVerdict,
  round: number,
  environment: TestEnvironment,
  notes: string,
  stepResults: TestStepResult[],
  stepsById: Map<string, string>,
  closedFeedbackIdentifiers: string[],
): string {
  const label = verdict === 'passed' ? 'Passed' : verdict === 'failed' ? 'Failed' : 'Blocked';
  const lines = [`**Testing Round ${round}: ${label}** (${environment})`];
  if (notes) lines.push('', notes);
  const failed = stepResults.filter((s) => s.status === 'fail');
  if (failed.length) {
    lines.push('', '**Failed steps:**');
    for (const step of failed) {
      const title = stepsById.get(step.step_id) ?? step.step_id;
      lines.push(`- ${title}${step.note ? ` — ${step.note}` : ''}`);
    }
  }
  if (closedFeedbackIdentifiers.length) {
    lines.push('', `Closed feedback: ${closedFeedbackIdentifiers.join(', ')}`);
  }
  return lines.join('\n');
}

export function registerTestingRoutes(router: Router): void {
  router.post('/api/tasks/:id/test-brief/draft', async (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    if (!auth.scopes.has('write')) throw forbidden('Token is read-only');

    let task = get<Row>(`SELECT * FROM tasks WHERE id = ? AND deleted_at IS NULL`, ctx.params.id);
    if (!task) {
      const byIdentifier = all<Row>(
        `SELECT * FROM tasks WHERE UPPER(identifier) = UPPER(?) AND deleted_at IS NULL`,
        ctx.params.id,
      ).filter((row) => canSeeProject(auth.userId, String(row.project_id)));
      if (byIdentifier.length === 1) task = byIdentifier[0];
    }
    if (!task) throw notFound('No such task');

    const workspaceId = String(task.workspace_id);
    const role = requireWorkspace(ctx, workspaceId);
    if (!hasRole(role, 'member')) throw forbidden('Guests cannot generate test briefs');
    if (!canSeeProject(auth.userId, String(task.project_id))) throw notFound('No such task');

    if (!hasFeature(workspaceId, 'testing')) throw forbidden('Testing is switched off for this workspace');
    if (!env.aiEnabled) throw badRequest('No model is configured on this server');
    if (!hasFeature(workspaceId, 'ai')) throw forbidden('AI assistance is switched off for this workspace');

    enforce(ctx, [byValue(TESTING_LIMIT, 'ai-testing', auth.userId)]);

    try {
      const brief = await generateAndSaveTestBrief(task, auth.userId);
      return { brief };
    } catch (error) {
      if (!(error instanceof AiError)) throw error;
      throw new HttpError(error.permanent ? 400 : 502, error.message, 'ai_failed');
    }
  });

  router.post('/api/tasks/:id/test-runs/:runId/complete', async (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    if (!auth.scopes.has('write')) throw forbidden('Token is read-only');

    const body = await readJson<{
      workspace_id?: string | null;
      project_id?: string | null;
      verdict?: TestRunVerdict;
      brief_id?: string | null;
      step_results?: TestStepResult[];
      notes?: string | null;
      environment?: TestEnvironment;
      environment_url?: string | null;
      commit_sha?: string | null;
      pr_number?: number | null;
      move_task?: boolean;
      post_comment?: boolean;
      close_feedback_tickets?: boolean;
      close_all_feedback_tickets?: boolean;
    }>(ctx);

    const scopeWorkspace = typeof body.workspace_id === 'string' && body.workspace_id.trim()
      ? body.workspace_id.trim()
      : null;
    const scopeProject = typeof body.project_id === 'string' && body.project_id.trim()
      ? body.project_id.trim()
      : null;

    let task = get<Row>(`SELECT * FROM tasks WHERE id = ? AND deleted_at IS NULL`, ctx.params.id);
    if (!task) {
      const sql = scopeProject
        ? `SELECT * FROM tasks WHERE UPPER(identifier) = UPPER(?) AND project_id = ? AND deleted_at IS NULL`
        : scopeWorkspace
          ? `SELECT * FROM tasks WHERE UPPER(identifier) = UPPER(?) AND workspace_id = ? AND deleted_at IS NULL`
          : `SELECT * FROM tasks WHERE UPPER(identifier) = UPPER(?) AND deleted_at IS NULL`;
      const sqlParams = scopeProject
        ? [ctx.params.id, scopeProject]
        : scopeWorkspace
          ? [ctx.params.id, scopeWorkspace]
          : [ctx.params.id];
      const byIdentifier = all<Row>(sql, ...sqlParams)
        .filter((row) => canSeeProject(auth.userId, String(row.project_id)));
      if (byIdentifier.length === 1) task = byIdentifier[0];
    }
    if (!task) throw notFound('No such task');

    const workspaceId = String(task.workspace_id);
    if (scopeWorkspace && workspaceId !== scopeWorkspace) throw notFound('No such task');
    const role = requireWorkspace(ctx, workspaceId);
    if (!hasRole(role, 'member')) throw forbidden('Guests cannot record test runs');
    if (!canSeeProject(auth.userId, String(task.project_id))) throw notFound('No such task');
    if (scopeProject && String(task.project_id) !== scopeProject) {
      throw forbidden('Task is outside the configured project');
    }
    if (!hasFeature(workspaceId, 'testing')) throw forbidden('Testing is switched off for this workspace');

    const verdict = body.verdict;
    if (!verdict || !(TEST_RUN_VERDICTS as readonly string[]).includes(verdict) || verdict === 'in_progress') {
      throw badRequest('verdict must be passed, failed, or blocked');
    }

    const environment: TestEnvironment = body.environment && (TEST_ENVIRONMENTS as readonly string[]).includes(body.environment)
      ? body.environment
      : 'preview';

    const stepResults: TestStepResult[] = Array.isArray(body.step_results)
      ? body.step_results
        .filter((entry) => entry && typeof entry.step_id === 'string' && (TEST_STEP_STATUSES as readonly string[]).includes(entry.status))
        .map((entry) => ({
          step_id: entry.step_id,
          status: entry.status,
          ...(typeof entry.note === 'string' && entry.note.trim() ? { note: entry.note.trim().slice(0, 500) } : {}),
        }))
      : [];

    const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 4000) : '';
    const existingRun = get<Row>(
      `SELECT * FROM test_runs WHERE id = ? AND task_id = ? AND deleted_at IS NULL`,
      ctx.params.runId,
      task.id,
    );

    if (existingRun?.finished_at) {
      const remainingOpen = linkedFeedbackRows(String(task.id)).filter((fb) => !fb.completed).length;
      return {
        run: serialize('testRun', existingRun),
        moved_to: null,
        closed_feedback: [],
        remaining_feedback_count: remainingOpen,
        already_completed: true,
      };
    }

    if (verdict === 'passed') {
      const currentState = task.state_id
        ? get<Row>(`SELECT group_key FROM states WHERE id = ? AND deleted_at IS NULL`, task.state_id)
        : undefined;
      if (isDoneGroup(currentState?.group_key as State['group_key'] | undefined)) {
        throw conflict('Task is already completed and approved');
      }
    }

    const hlc = serverClock.now();
    const runPatch: Record<string, unknown> = {
      workspace_id: workspaceId,
      project_id: task.project_id,
      task_id: task.id,
      verdict,
      environment,
      step_results: stepResults,
      notes: notes || null,
      finished_at: Date.now(),
      ...(body.brief_id !== undefined ? { brief_id: body.brief_id } : {}),
      ...(body.environment_url !== undefined ? { environment_url: body.environment_url } : {}),
      ...(body.commit_sha !== undefined ? { commit_sha: body.commit_sha } : {}),
      ...(body.pr_number !== undefined ? { pr_number: body.pr_number } : {}),
    };
    if (!existingRun) {
      runPatch.tester_id = auth.userId;
      runPatch.started_at = Date.now();
    }

    const { row: savedRun } = writeEntity('testRun', ctx.params.runId, runPatch, {
      workspaceId,
      actorId: auth.userId,
      hlc,
    });

    const feedbackOutcome = resolveFeedbackOnVerdict(task, verdict, auth.userId, {
      closeFeedback: body.close_feedback_tickets,
      closeAllFeedback: body.close_all_feedback_tickets,
      round: Number(savedRun.round ?? 1),
      environment,
    });
    const closedFeedbackList = feedbackOutcome.closedFeedback.map((fb) => ({
      id: fb.id,
      identifier: fb.identifier,
    }));

    let movedToState: { id: string; name: string } | null = null;
    let moveWarning: string | null = feedbackOutcome.warnings[0] ?? null;

    if (body.move_task !== false && feedbackOutcome.shouldMoveTask && (verdict === 'passed' || verdict === 'failed')) {
      const projectStates = all<Row>(
        `SELECT * FROM states WHERE project_id = ? AND deleted_at IS NULL`,
        task.project_id,
      ).map(toState);
      const target = testingTargetState(projectStates, verdict);
      if (target && target.id !== task.state_id) {
        try {
          writeEntity('task', String(task.id), { state_id: target.id }, {
            workspaceId,
            actorId: auth.userId,
            hlc: serverClock.now(),
          });
          movedToState = { id: target.id, name: target.name };
        } catch (err) {
          // A column guarded by `allowed_roles` refuses a tester who lacks that role,
          // without losing the test run verdict they just recorded.
          if (err instanceof HttpError) moveWarning = err.message;
          else throw err;
        }
      }
    }

    const shouldComment = verdict === 'failed' || verdict === 'blocked' || !!notes;
    if (body.post_comment !== false && shouldComment) {
      const brief = get<Row>(
        `SELECT steps FROM test_briefs WHERE id = ? AND deleted_at IS NULL`,
        savedRun.brief_id ?? '',
      ) ?? get<Row>(
        `SELECT steps FROM test_briefs WHERE task_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1`,
        task.id,
      );
      const stepsById = new Map<string, string>();
      try {
        const parsed = JSON.parse(String(brief?.steps ?? '[]')) as { id?: string; title?: string }[];
        if (Array.isArray(parsed)) {
          for (const s of parsed) if (s.id && s.title) stepsById.set(s.id, s.title);
        }
      } catch { /* ignore malformed brief steps */ }

      const commentBody = formatRunComment(
        verdict,
        Number(savedRun.round ?? 1),
        environment,
        notes,
        stepResults,
        stepsById,
        closedFeedbackList.map((fb) => fb.identifier),
      );
      writeEntity('comment', uid(), {
        workspace_id: workspaceId,
        task_id: task.id,
        body: commentBody,
      }, {
        workspaceId,
        actorId: auth.userId,
        hlc: serverClock.now(),
      });
    }

    return {
      run: serialize('testRun', savedRun),
      moved_to: movedToState,
      closed_feedback: closedFeedbackList,
      remaining_feedback_count: feedbackOutcome.remainingOpen.length,
      ...(moveWarning ? { warning: moveWarning } : {}),
    };
  });
}
