/**
 * Write-path defaults, guards, and invariants for Testing Management entities:
 * `testBrief`, `testRun`, and `codeRef`.
 *
 * Every one of them hangs off a task and inherits that task's project and
 * visibility (`canSeeTask`), so a member who cannot open a private project
 * cannot read, file, or run tests on its tickets through REST, sync, or MCP.
 */
import {
  CODE_REF_CI, CODE_REF_KINDS, CODE_REF_PROVIDERS, CODE_REF_REVIEWS, CODE_REF_STATES,
  TEST_BRIEF_READINESS, TEST_BRIEF_SOURCES, TEST_ENVIRONMENTS, TEST_RUN_VERDICTS,
} from '@kolibri/shared';
import { all, get, type Row } from '../../../kernel/platform/db/index.ts';
import { badRequest, forbidden } from '../../../kernel/platform/http.ts';
import { canSeeTask, writeEntity, type EntityRule, type WriteOpts } from '../../../kernel/write-path/repo.ts';

function taskFor(taskId: unknown, workspaceId: string, label: string): Row {
  if (typeof taskId !== 'string' || !taskId) throw badRequest(`${label}.task_id is required`);
  const task = get<Row>(`SELECT id, workspace_id, project_id FROM tasks WHERE id = ? AND deleted_at IS NULL`, taskId);
  if (!task || task.workspace_id !== workspaceId) throw badRequest(`${label}.task_id must reference a task in this workspace`);
  return task;
}

function guardEnum(value: unknown, allowed: readonly string[], field: string, nullable = false): void {
  if (value === undefined) return;
  if (value === null && nullable) return;
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw badRequest(`${field} must be one of: ${allowed.join(', ')}`);
  }
}

function guardTaskScope(values: Record<string, unknown>, existing: Row | undefined, opts: WriteOpts, label: string): void {
  const taskId = values.task_id ?? existing?.task_id;
  if (typeof taskId !== 'string' || !taskId) throw badRequest(`${label}.task_id is required`);
  if (!canSeeTask(opts.actorId, taskId)) throw forbidden('That task is not yours to see');
}

export const testingRules = {
  entities: ['task', 'testBrief', 'testRun', 'codeRef'],
  defaults(entity, _id, values, opts, setForced) {
    if (entity === 'task') return;
    const task = taskFor(values.task_id, opts.workspaceId, entity);
    if (values.project_id !== task.project_id) setForced('project_id', task.project_id);

    if (entity === 'testBrief') {
      if (!values.readiness) setForced('readiness', 'draft');
      if (!values.source_kind) setForced('source_kind', 'human');
      if (!values.authored_by) setForced('authored_by', opts.actorId);
    }

    if (entity === 'testRun') {
      if (!values.tester_id) setForced('tester_id', opts.actorId);
      if (!values.verdict) setForced('verdict', 'in_progress');
      if (!values.environment) setForced('environment', 'preview');
      if (!values.started_at) setForced('started_at', Date.now());
      if (values.round === undefined || values.round === null) {
        const last = get<Row>(
          `SELECT COALESCE(MAX(round), 0) AS max_round FROM test_runs WHERE task_id = ? AND deleted_at IS NULL`,
          task.id,
        );
        setForced('round', Number(last?.max_round ?? 0) + 1);
      }
    }

    if (entity === 'codeRef') {
      if (!values.provider) setForced('provider', 'github');
      if (!values.kind) setForced('kind', 'pr');
      if (!values.state) setForced('state', 'open');
    }
  },
  guards(entity, _id, values, existing, opts) {
    if (entity === 'task') return;
    guardTaskScope(values, existing, opts, entity);

    if (entity === 'testBrief') {
      guardEnum(values.readiness, TEST_BRIEF_READINESS, 'testBrief.readiness');
      guardEnum(values.source_kind, TEST_BRIEF_SOURCES, 'testBrief.source_kind');
    }

    if (entity === 'testRun') {
      guardEnum(values.verdict, TEST_RUN_VERDICTS, 'testRun.verdict');
      guardEnum(values.environment, TEST_ENVIRONMENTS, 'testRun.environment');
    }

    if (entity === 'codeRef') {
      guardEnum(values.provider, CODE_REF_PROVIDERS, 'codeRef.provider');
      guardEnum(values.kind, CODE_REF_KINDS, 'codeRef.kind');
      guardEnum(values.state, CODE_REF_STATES, 'codeRef.state');
      guardEnum(values.review_state, CODE_REF_REVIEWS, 'codeRef.review_state', true);
      guardEnum(values.ci_status, CODE_REF_CI, 'codeRef.ci_status', true);
      guardEnum(values.deploy_state, CODE_REF_CI, 'codeRef.deploy_state', true);
    }
  },
  invariants(entity, _id, values, existing, forced) {
    if (entity === 'task') return;
    // Keep project_id pinned to the task's project on every write so a
    // moved task's testing rows follow or never split across projects.
    const taskId = (values.task_id ?? existing?.task_id) as string | undefined;
    if (taskId) {
      const task = get<Row>(`SELECT project_id FROM tasks WHERE id = ?`, taskId);
      if (task && (values.project_id !== undefined ? values.project_id !== task.project_id : existing && existing.project_id !== task.project_id)) {
        values.project_id = task.project_id;
        forced.project_id = task.project_id;
      }
    }

    if (entity === 'testRun' && values.verdict !== undefined) {
      const finished = values.verdict !== 'in_progress';
      const wasFinished = existing?.finished_at != null;
      if (finished && !wasFinished && values.finished_at === undefined) {
        const at = Date.now();
        values.finished_at = at;
        forced.finished_at = at;
      } else if (!finished && wasFinished) {
        values.finished_at = null;
        forced.finished_at = null;
      }
    }
  },
  effects(entity, row, before, _changed, opts) {
    if (entity === 'task' && before && !row.deleted_at && row.project_id !== before.project_id) {
      const destination = String(row.project_id);
      const childTables = [
        ['testBrief', 'test_briefs'],
        ['testRun', 'test_runs'],
        ['codeRef', 'code_refs'],
      ] as const;
      for (const [childEntity, table] of childTables) {
        const rows = all<Row>(
          `SELECT id, project_id FROM ${table} WHERE task_id = ? AND deleted_at IS NULL`,
          row.id,
        );
        for (const child of rows) {
          if (String(child.project_id) === destination) continue;
          writeEntity(childEntity, String(child.id), { project_id: destination }, {
            ...opts,
            op: 'upsert',
            silent: true,
            system: true,
          });
        }
      }
    }
  },
} satisfies EntityRule;
