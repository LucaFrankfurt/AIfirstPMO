/**
 * Testing Management tools for coding agents and assistants.
 *
 * Lets a coding agent author plain-language test briefs straight from full
 * codebase context (`upsert_test_brief`) and read back failed test rounds
 * (`list_test_runs`, `get_test_brief`) to fix what QA or business testers found.
 */
import {
  isBriefStale,
  isDoneGroup,
  isTestingState,
  sourceFingerprint,
  TEST_BRIEF_READINESS,
  TEST_ENVIRONMENTS,
  TEST_RUN_VERDICTS,
  TEST_STEP_STATUSES,
  testingTargetState,
  type CodeRef,
  type State,
  type TestBriefReadiness,
  type TestEnvironment,
  type TestRunVerdict,
  type TestStep,
  type TestStepResult,
} from '@kolibri/shared';
import { all, get, limitOf, type Row } from '../../../kernel/platform/db/index.ts';
import { env } from '../../../kernel/platform/env.ts';
import { hasFeature } from '../../../kernel/platform/features.ts';
import { HttpError } from '../../../kernel/platform/http.ts';
import { uid } from '../../../kernel/platform/ids.ts';
import { canSeeProject, serialize, writeEntity } from '../../../kernel/write-path/repo.ts';
import { generateAndSaveTestBrief } from '../../../modules/testing/brief.ts';
import { isFeedbackTaskRow, linkedFeedbackRows, resolveFeedbackOnVerdict } from '../../../modules/testing/feedback.ts';
import {
  findProject,
  findTask,
  McpError,
  requireFeature,
  requireWrite,
  resolveCycle,
  str,
  type ToolDef,
  workspaceOf,
  writeOpts,
} from '../kit.ts';

function reqStr(value: unknown, field: string): string {
  const s = str(value);
  if (!s) throw new McpError(`${field} is required`);
  return s;
}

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

function codeRefsFor(taskId: string) {
  return all<Row>(
    `SELECT * FROM code_refs WHERE task_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC`,
    taskId,
  ).map((row) => serialize('codeRef', row)!);
}

function briefFor(taskId: string) {
  const row = get<Row>(
    `SELECT * FROM test_briefs WHERE task_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1`,
    taskId,
  );
  return row ? serialize('testBrief', row) : null;
}

function runsFor(taskId: string) {
  return all<Row>(
    `SELECT * FROM test_runs WHERE task_id = ? AND deleted_at IS NULL ORDER BY round DESC, created_at DESC`,
    taskId,
  ).map((row) => serialize('testRun', row)!);
}

function subtaskTitlesFor(taskId: string): string[] {
  return all<Row>(
    `SELECT title FROM tasks WHERE parent_id = ? AND deleted_at IS NULL`,
    taskId,
  ).map((row) => String(row.title ?? ''));
}

export const testingTools: ToolDef[] = [
  {
    name: 'list_testing_queue',
    title: 'List testing queue',
    description: 'List tasks currently sitting in Testing columns (with brief readiness, staleness, latest test round, and linked PR/preview info).',
    readOnly: true,
    schema: {
      type: 'object',
      properties: {
        workspace_id: { type: 'string' },
        project: { type: 'string', description: 'Project id, key or name' },
        cycle: { type: 'string', description: 'Cycle id or name, or "current"' },
        readiness: { type: 'string', enum: [...TEST_BRIEF_READINESS, 'missing'] },
        verdict: { type: 'string', enum: [...TEST_RUN_VERDICTS, 'untested'] },
        limit: { type: 'number', default: 50 },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireFeature(workspaceId, 'testing');

      const where = ['t.workspace_id = ?', 't.deleted_at IS NULL', 't.archived = 0'];
      const params: unknown[] = [workspaceId];
      let project: Row | undefined;

      if (args.project) {
        project = findProject(String(args.project), workspaceId, ctx);
        where.push('t.project_id = ?');
        params.push(project.id);
      }
      if (args.cycle) {
        const ref = String(args.cycle);
        const cycle = project
          ? resolveCycle(workspaceId, ref, String(project.id))
          : resolveCycle(workspaceId, ref);
        if (!cycle) throw new McpError(`Cycle "${ref}" not found`);
        where.push('t.cycle_id = ?');
        params.push(cycle.id);
      }

      const stateRows = all<Row>(
        project
          ? `SELECT * FROM states WHERE project_id = ? AND deleted_at IS NULL`
          : `SELECT * FROM states WHERE workspace_id = ? AND deleted_at IS NULL`,
        project ? project.id : workspaceId,
      );
      const statesByProject = new Map<string, State[]>();
      for (const row of stateRows) {
        const pid = String(row.project_id);
        if (!canSeeProject(ctx.auth.userId, pid)) continue;
        const arr = statesByProject.get(pid) ?? [];
        arr.push(toState(row));
        statesByProject.set(pid, arr);
      }
      const testingStateIds: string[] = [];
      const stateById = new Map<string, State>();
      for (const projectStates of statesByProject.values()) {
        for (const st of projectStates) {
          if (isTestingState(st, projectStates)) {
            testingStateIds.push(st.id);
            stateById.set(st.id, st);
          }
        }
      }
      if (!testingStateIds.length) return { items: [], count: 0 };

      where.push(`t.state_id IN (${testingStateIds.map(() => '?').join(',')})`);
      params.push(...testingStateIds);

      const tasks = all<Row>(
        `SELECT t.* FROM tasks t WHERE ${where.join(' AND ')} ORDER BY t.updated_at DESC`,
        ...params,
      ).filter((row) => canSeeProject(ctx.auth.userId, String(row.project_id)));

      const limit = limitOf(args.limit, 50, 200);
      const items = [];

      for (const task of tasks) {
        if (isFeedbackTaskRow(task)) continue;
        const state = stateById.get(String(task.state_id ?? ''));
        if (!state) continue;

        const brief = briefFor(String(task.id));
        const refs = codeRefsFor(String(task.id));
        const runs = runsFor(String(task.id));
        const feedback = linkedFeedbackRows(String(task.id), ctx.auth.userId);
        const latestRun = runs[0] ?? null;

        if (args.readiness === 'missing' && brief) continue;
        if (args.readiness && args.readiness !== 'missing' && brief?.readiness !== args.readiness) continue;
        if (args.verdict === 'untested' && latestRun) continue;
        if (args.verdict && args.verdict !== 'untested' && latestRun?.verdict !== args.verdict) continue;

        const stale = brief
          ? isBriefStale(
            { source_fingerprint: String(brief.source_fingerprint ?? '') },
            {
              title: String(task.title ?? ''),
              description: String(task.description ?? ''),
              subtask_titles: subtaskTitlesFor(String(task.id)),
            },
            refs.map((r) => ({
              external_id: String(r.external_id ?? ''),
              head_sha: r.head_sha ? String(r.head_sha) : null,
              state: String(r.state ?? 'open') as CodeRef['state'],
            })),
          )
          : false;

        items.push({
          id: task.id,
          identifier: task.identifier,
          title: task.title,
          state: state?.name ?? null,
          brief_readiness: brief ? brief.readiness : 'missing',
          brief_stale: stale,
          brief_source: brief?.source_kind ?? null,
          latest_run: latestRun ? { id: latestRun.id, round: latestRun.round, verdict: latestRun.verdict, finished_at: latestRun.finished_at } : null,
          code_refs: refs.map((r) => ({
            external_id: r.external_id,
            state: r.state,
            ci_status: r.ci_status,
            preview_url: r.preview_url,
          })),
          feedback_tickets: {
            total: feedback.length,
            open: feedback.filter((f) => !f.completed).length,
            mine_open: feedback.filter((f) => !f.completed && f.assignees.includes(ctx.auth.userId)).length,
            items: feedback.map((f) => ({
              id: f.id,
              identifier: f.identifier,
              assignees: f.assignees,
              completed: f.completed,
            })),
          },
        });
        if (items.length >= limit) break;
      }

      return { items, count: items.length };
    },
  },
  {
    name: 'get_test_brief',
    title: 'Get test brief',
    description: 'Return the plain-language test brief, staleness flag, linked PR/CI/preview code refs, and test round history for a task.',
    readOnly: true,
    schema: {
      type: 'object',
      required: ['task'],
      properties: {
        workspace_id: { type: 'string' },
        task: { type: 'string', description: 'Task identifier (e.g. WEB-42) or id' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireFeature(workspaceId, 'testing');
      const task = findTask(reqStr(args.task, 'task'), workspaceId, ctx);
      const brief = briefFor(String(task.id));
      const refs = codeRefsFor(String(task.id));
      const runs = runsFor(String(task.id));
      const feedback = linkedFeedbackRows(String(task.id), ctx.auth.userId);
      const stale = brief
        ? isBriefStale(
          { source_fingerprint: String(brief.source_fingerprint ?? '') },
          {
            title: String(task.title ?? ''),
            description: String(task.description ?? ''),
            subtask_titles: subtaskTitlesFor(String(task.id)),
          },
          refs.map((r) => ({
            external_id: String(r.external_id ?? ''),
            head_sha: r.head_sha ? String(r.head_sha) : null,
            state: String(r.state ?? 'open') as CodeRef['state'],
          })),
        )
        : false;
      return {
        task: { id: task.id, identifier: task.identifier, title: task.title },
        brief,
        stale,
        code_refs: refs,
        test_runs: runs,
        feedback_tickets: feedback,
      };
    },
  },
  {
    name: 'upsert_test_brief',
    title: 'Write or update test brief',
    description: 'Author or update a plain-language test brief on a task directly from codebase/diff context. Marks source_kind="mcp" so auto-AI does not overwrite it.',
    schema: {
      type: 'object',
      required: ['task', 'summary'],
      properties: {
        workspace_id: { type: 'string' },
        task: { type: 'string', description: 'Task identifier (e.g. WEB-42) or id' },
        readiness: { type: 'string', enum: [...TEST_BRIEF_READINESS], default: 'ready' },
        summary: { type: 'string', description: 'Plain-language summary of what changed for end users (no internal code jargon)' },
        where_to_test: { type: 'string', description: 'Screen path, URL, or environment instructions' },
        preconditions: { type: 'array', items: { type: 'string' } },
        steps: {
          type: 'array',
          items: {
            type: 'object',
            required: ['title', 'instructions', 'expected'],
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              instructions: { type: 'string' },
              expected: { type: 'string' },
            },
          },
        },
        risks: { type: 'array', items: { type: 'string' } },
        open_questions: { type: 'array', items: { type: 'string' } },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      requireFeature(workspaceId, 'testing');
      const task = findTask(reqStr(args.task, 'task'), workspaceId, ctx);

      const refs = codeRefsFor(String(task.id));
      const fingerprint = sourceFingerprint(
        {
          title: String(task.title ?? ''),
          description: String(task.description ?? ''),
          subtask_titles: subtaskTitlesFor(String(task.id)),
        },
        refs.map((r) => ({
          external_id: String(r.external_id ?? ''),
          head_sha: r.head_sha ? String(r.head_sha) : null,
          state: String(r.state ?? 'open') as CodeRef['state'],
        })),
      );

      const steps: TestStep[] = Array.isArray(args.steps)
        ? args.steps.map((s: any, i: number) => ({
          id: typeof s?.id === 'string' && s.id.trim() ? s.id.trim() : `step-${i + 1}`,
          title: String(s?.title ?? `Step ${i + 1}`).trim().slice(0, 200),
          instructions: String(s?.instructions ?? '').trim().slice(0, 600),
          expected: String(s?.expected ?? '').trim().slice(0, 500),
        })).filter((s) => s.title || s.instructions)
        : [];

      const existing = get<Row>(
        `SELECT id FROM test_briefs WHERE task_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1`,
        task.id,
      );
      const id = existing ? String(existing.id) : uid();
      const readiness: TestBriefReadiness = args.readiness
        ? (args.readiness as TestBriefReadiness)
        : (steps.length ? 'ready' : 'draft');

      const { row } = writeEntity('testBrief', id, {
        workspace_id: workspaceId,
        project_id: task.project_id,
        task_id: task.id,
        readiness,
        summary: reqStr(args.summary, 'summary').slice(0, 1500),
        where_to_test: args.where_to_test ? String(args.where_to_test).trim().slice(0, 500) : null,
        preconditions: Array.isArray(args.preconditions) ? args.preconditions.map(String) : [],
        steps,
        risks: Array.isArray(args.risks) ? args.risks.map(String) : [],
        open_questions: Array.isArray(args.open_questions) ? args.open_questions.map(String) : [],
        source_kind: 'mcp',
        model: null,
        source_fingerprint: fingerprint,
        authored_by: ctx.auth.userId,
      }, writeOpts(workspaceId, ctx));

      return { brief: serialize('testBrief', row) };
    },
  },
  {
    name: 'list_test_runs',
    title: 'List test runs',
    description: 'List QA/UAT test execution rounds for a task or recent test runs (e.g. failed runs) across a project.',
    readOnly: true,
    schema: {
      type: 'object',
      properties: {
        workspace_id: { type: 'string' },
        task: { type: 'string', description: 'Task identifier (e.g. WEB-42) or id' },
        project: { type: 'string', description: 'Project id, key or name' },
        verdict: { type: 'string', enum: [...TEST_RUN_VERDICTS] },
        limit: { type: 'number', default: 25 },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireFeature(workspaceId, 'testing');
      const where = ['r.workspace_id = ?', 'r.deleted_at IS NULL'];
      const params: unknown[] = [workspaceId];

      if (args.task) {
        const task = findTask(reqStr(args.task, 'task'), workspaceId, ctx);
        where.push('r.task_id = ?');
        params.push(task.id);
      } else if (args.project) {
        const project = findProject(String(args.project), workspaceId, ctx);
        where.push('r.project_id = ?');
        params.push(project.id);
      }
      if (args.verdict) {
        where.push('r.verdict = ?');
        params.push(String(args.verdict));
      }

      const limit = limitOf(args.limit, 25, 100);
      const rows = all<Row>(
        `SELECT r.*, t.identifier AS task_identifier, t.title AS task_title
           FROM test_runs r
           JOIN tasks t ON t.id = r.task_id AND t.deleted_at IS NULL
          WHERE ${where.join(' AND ')}
          ORDER BY r.created_at DESC
          LIMIT ?`,
        ...params,
        limit,
      ).filter((row) => canSeeProject(ctx.auth.userId, String(row.project_id)));

      return {
        runs: rows.map((row) => ({
          ...serialize('testRun', row),
          task_identifier: row.task_identifier,
          task_title: row.task_title,
        })),
      };
    },
  },
  {
    name: 'record_test_run',
    title: 'Record test run',
    description: 'Record a completed QA/UAT test run (passed, failed, or blocked) on a task and optionally transition the task state.',
    schema: {
      type: 'object',
      required: ['task', 'verdict'],
      properties: {
        workspace_id: { type: 'string' },
        task: { type: 'string', description: 'Task identifier (e.g. WEB-42) or id' },
        verdict: { type: 'string', enum: ['passed', 'failed', 'blocked'] },
        environment: { type: 'string', enum: [...TEST_ENVIRONMENTS], default: 'preview' },
        environment_url: { type: 'string' },
        notes: { type: 'string' },
        step_results: {
          type: 'array',
          items: {
            type: 'object',
            required: ['step_id', 'status'],
            properties: {
              step_id: { type: 'string' },
              status: { type: 'string', enum: [...TEST_STEP_STATUSES] },
              note: { type: 'string' },
            },
          },
        },
        move_task: { type: 'boolean', default: true },
        post_comment: { type: 'boolean', default: true },
        close_feedback_tickets: { type: 'boolean', default: true },
        close_all_feedback_tickets: { type: 'boolean', default: false },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      requireFeature(workspaceId, 'testing');
      const task = findTask(reqStr(args.task, 'task'), workspaceId, ctx);

      const verdict = String(args.verdict) as TestRunVerdict;
      if (verdict !== 'passed' && verdict !== 'failed' && verdict !== 'blocked') {
        throw new McpError('verdict must be passed, failed, or blocked');
      }

      if (verdict === 'passed') {
        const currentState = task.state_id
          ? get<Row>(`SELECT group_key FROM states WHERE id = ? AND deleted_at IS NULL`, task.state_id)
          : undefined;
        if (isDoneGroup(currentState?.group_key as State['group_key'] | undefined)) {
          throw new McpError('Task is already completed and approved');
        }
      }

      const brief = get<Row>(
        `SELECT id FROM test_briefs WHERE task_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1`,
        task.id,
      );
      const stepResults: TestStepResult[] = Array.isArray(args.step_results)
        ? args.step_results.map((s: any) => ({
          step_id: String(s.step_id),
          status: s.status,
          ...(s.note ? { note: String(s.note).slice(0, 500) } : {}),
        }))
        : [];
      const environment: TestEnvironment = (TEST_ENVIRONMENTS as readonly string[]).includes(String(args.environment))
        ? (args.environment as TestEnvironment)
        : 'preview';
      const notes = args.notes ? String(args.notes).trim().slice(0, 4000) : null;

      const { row } = writeEntity('testRun', uid(), {
        workspace_id: workspaceId,
        project_id: task.project_id,
        task_id: task.id,
        brief_id: brief?.id ?? null,
        tester_id: ctx.auth.userId,
        verdict,
        environment,
        environment_url: args.environment_url ? String(args.environment_url) : null,
        step_results: stepResults,
        notes,
        started_at: Date.now(),
        finished_at: Date.now(),
      }, writeOpts(workspaceId, ctx));

      const feedbackOutcome = resolveFeedbackOnVerdict(task, verdict, ctx.auth.userId, {
        closeFeedback: args.close_feedback_tickets as boolean | undefined,
        closeAllFeedback: args.close_all_feedback_tickets as boolean | undefined,
        round: Number(row.round ?? 1),
        environment,
      });
      const closedFeedbackList = feedbackOutcome.closedFeedback.map((fb) => ({
        id: fb.id,
        identifier: fb.identifier,
      }));

      let movedTo: string | null = null;
      let moveWarning: string | null = feedbackOutcome.warnings[0] ?? null;
      if (args.move_task !== false && feedbackOutcome.shouldMoveTask && (verdict === 'passed' || verdict === 'failed')) {
        const projectStates = all<Row>(
          `SELECT * FROM states WHERE project_id = ? AND deleted_at IS NULL`,
          task.project_id,
        ).map(toState);
        const target = testingTargetState(projectStates, verdict);
        if (target && target.id !== task.state_id) {
          try {
            writeEntity('task', String(task.id), { state_id: target.id }, writeOpts(workspaceId, ctx));
            movedTo = target.name;
          } catch (err) {
            // Mirror the HTTP route: keep the recorded verdict and surface role refusal as a warning
            // so retries don't duplicate test rounds.
            if (err instanceof HttpError) moveWarning = err.message;
            else throw err;
          }
        }
      }

      const shouldComment = verdict === 'failed' || verdict === 'blocked' || !!notes;
      if (args.post_comment !== false && shouldComment) {
        const label = verdict === 'passed' ? 'Passed' : verdict === 'failed' ? 'Failed' : 'Blocked';
        const parts = [`**Testing Round ${row.round}: ${label}** (${environment})`];
        if (notes) parts.push('', notes);
        if (closedFeedbackList.length) parts.push('', `Closed feedback: ${closedFeedbackList.map((f) => f.identifier).join(', ')}`);
        writeEntity('comment', uid(), {
          workspace_id: workspaceId,
          task_id: task.id,
          body: parts.join('\n'),
        }, writeOpts(workspaceId, ctx));
      }

      return {
        run: serialize('testRun', row),
        moved_to: movedTo,
        closed_feedback: closedFeedbackList,
        remaining_feedback_count: feedbackOutcome.remainingOpen.length,
        ...(moveWarning ? { warning: moveWarning } : {}),
      };
    },
  },
  {
    name: 'generate_test_brief',
    title: 'Generate AI test brief',
    description: 'Run Kolibri’s OpenRouter/AI brief generator on a task and save the resulting plain-language test brief.',
    schema: {
      type: 'object',
      required: ['task'],
      properties: {
        workspace_id: { type: 'string' },
        task: { type: 'string', description: 'Task identifier (e.g. WEB-42) or id' },
      },
    },
    run: async (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      requireFeature(workspaceId, 'testing');
      if (!env.aiEnabled) throw new McpError('No AI model is configured on this server', -32000);
      if (!hasFeature(workspaceId, 'ai')) throw new McpError('AI assistance is switched off in this workspace (Settings → Workspace)', -32000);
      const task = findTask(reqStr(args.task, 'task'), workspaceId, ctx);
      const brief = await generateAndSaveTestBrief(task, ctx.auth.userId);
      return { brief };
    },
  },
];
