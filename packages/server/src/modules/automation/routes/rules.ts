/**
 * The rules' own doors.
 *
 * Reading, switching, naming and deleting a rule are the ordinary collection
 * routes, because a rule is a row like any other for those. These are the ones
 * it is not: saving a definition as a whole, trying one, pressing a button,
 * and the log and the history, which are the server's.
 */
import type { RuleDefinition } from '@kolibri/shared';
import { all, get, limitOf, type Row } from '../../../kernel/platform/db/index.ts';
import { badRequest, flag, forbidden, notFound, readJson, type Ctx, type Router } from '../../../kernel/platform/http.ts';
import { doorOf, hasRole, requireAuth, requireWorkspace, throughDoor, type Auth } from '../../../kernel/identity/auth.ts';
import { uid } from '../../../kernel/platform/ids.ts';
import { serverClock } from '../../../kernel/write-path/bootstrap.ts';
import { canSeeProject, canSeeTask, isWorkspaceAdmin, serialize, writeEntity, writtenTask } from '../../../kernel/write-path/repo.ts';
import { reaches } from '../engine.ts';
import { runsFor } from '../log.ts';
import { mayEditRule, versionsOf } from '../rules/automation.ts';
import { adoptRules, pressButton, restoreVersion, saveRule, setLetIn, tryRule, type RuleInput } from '../save.ts';
import { instantiateTemplate, taskVars, TYPED_FIELDS, type TypedFields } from '../templates.ts';

/** Somebody who may write here at all: a member, with a token that may. */
function writer(ctx: Ctx, workspaceId: string): Auth {
  const auth = requireAuth(ctx);
  const role = requireWorkspace(ctx, workspaceId, 'member');
  if (!hasRole(role, 'member')) throw forbidden('Rules are for members of the workspace');
  if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
  return auth;
}

/** One in a private project is not there for somebody outside it, in the same words. */
const ruleRow = (id: string, ctx: Ctx): Row => {
  const row = get<Row>(`SELECT * FROM automations WHERE id = ?`, id);
  if (!row || (row.project_id && !canSeeProject(requireAuth(ctx).userId, String(row.project_id)))) throw notFound('Rule not found');
  return row;
};

/** Tasks one press may take. The app asks again for the rest. */
const MAX_PRESSED = 100;

const strings = (value: unknown): Record<string, string> => Object.fromEntries(
  Object.entries(value && typeof value === 'object' ? value : {}).map(([key, entry]) => [key, String(entry ?? '').slice(0, 2000)]),
);

export function registerRuleRoutes(router: Router): void {
  /** What a rule has actually done, so one that never fires is not a mystery. */
  router.get('/api/automations/:id/runs', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    const rule = ruleRow(ctx.params.id, ctx);
    // Members, like the list of every rule's: what ran on whose work is not a guest's to read.
    requireWorkspace(ctx, String(rule.workspace_id), 'member');
    return runsFor(auth.userId, {
      workspaceId: String(rule.workspace_id), ruleId: String(rule.id), limit: limitOf(ctx.query.get('limit'), 25, 500),
    });
  });

  /** Every rule's log in one list, newest first — or only what went wrong. */
  router.get('/api/workspaces/:ws/rule-runs', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    requireWorkspace(ctx, ctx.params.ws, 'member');
    return runsFor(auth.userId, {
      workspaceId: ctx.params.ws, problems: flag(ctx.query, 'problems'), limit: limitOf(ctx.query.get('limit'), 50, 500),
    });
  });

  /** Which rules looked at this task, and what each made of it. */
  router.get('/api/tasks/:id/rule-runs', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    const task = get<Row>(`SELECT id, workspace_id FROM tasks WHERE id = ?`, ctx.params.id);
    if (!task || !canSeeTask(auth.userId, String(task.id))) throw notFound('Task not found');
    requireWorkspace(ctx, String(task.workspace_id), 'member');
    return runsFor(auth.userId, { workspaceId: String(task.workspace_id), taskId: String(task.id), limit: limitOf(ctx.query.get('limit'), 25, 200) });
  });

  /** What this person hears from rules, whatever a project decided. Changed with `PATCH /api/me`. */
  router.get('/api/me/rule-messages', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    return { preference: get<Row>(`SELECT rule_prefs FROM users WHERE id = ?`, auth.userId)?.rule_prefs ?? 'project' };
  });

  /** Save a new rule, whole. */
  router.post('/api/workspaces/:ws/rules', async (ctx: Ctx) => {
    const auth = writer(ctx, ctx.params.ws);
    const body = await readJson<RuleInput>(ctx);
    return serialize('automation', saveRule(ctx.params.ws, auth.userId, null, body, doorOf(auth).cause));
  });

  /** Save a rule that exists. `base` is the `saved_at` it was edited from; a stale one is refused with what the rule says now. */
  router.put('/api/rules/:id', async (ctx: Ctx) => {
    const rule = ruleRow(ctx.params.id, ctx);
    const auth = writer(ctx, String(rule.workspace_id));
    const body = await readJson<RuleInput>(ctx);
    return serialize('automation', saveRule(String(rule.workspace_id), auth.userId, ctx.params.id, body, doorOf(auth).cause));
  });

  /** What a rule would do to one task, or with one call (`body`), or how many a clock's rule matches today. Changes nothing. */
  router.post('/api/workspaces/:ws/rules/try', async (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    requireWorkspace(ctx, ctx.params.ws, 'member');
    const body = await readJson<{ id?: string | null; name?: string; project_id?: string | null; definition: RuleDefinition; task_id?: string | null; answers?: unknown; body?: unknown }>(ctx);
    return tryRule(ctx.params.ws, auth.userId, {
      id: body.id ? String(body.id) : null, name: String(body.name ?? ''), project_id: body.project_id ?? null, definition: body.definition,
    }, body.task_id ?? null, strings(body.answers), body.body);
  });

  /** Press a button on some tasks, as the person who asks. With an `id` of the caller's own, sending it again does nothing again. */
  router.post('/api/rules/:id/press', async (ctx: Ctx) => {
    const rule = ruleRow(ctx.params.id, ctx);
    const auth = writer(ctx, String(rule.workspace_id));
    if (rule.deleted_at || Number(rule.enabled) !== 1) throw badRequest('That button is switched off');
    const body = await readJson<{ task_ids?: string[]; answers?: unknown; id?: unknown }>(ctx);
    const ids = Array.isArray(body.task_ids) ? body.task_ids.map(String) : [];
    if (!ids.length) throw badRequest('Name the tasks to press it on');
    if (ids.length > MAX_PRESSED) throw badRequest(`At most ${MAX_PRESSED} tasks at once`);
    const id = typeof body.id === 'string' && /^[\w-]{8,64}$/.test(body.id) ? body.id : undefined;
    return { results: pressButton(rule, auth.userId, ids, strings(body.answers), auth.tokenId ? 'system' : 'person', { id }) };
  });

  /** What the rule said before, and who changed it. */
  router.get('/api/rules/:id/versions', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    const rule = ruleRow(ctx.params.id, ctx);
    requireWorkspace(ctx, String(rule.workspace_id), 'member');
    if (!mayEditRule(rule, auth.userId)) throw forbidden('You may not change this rule');
    return versionsOf(ctx.params.id, auth.userId);
  });

  /** Put it back the way it was, deleted or not. */
  router.post('/api/rules/:id/versions/:version/restore', (ctx: Ctx) => {
    const rule = ruleRow(ctx.params.id, ctx);
    const auth = writer(ctx, String(rule.workspace_id));
    if (!mayEditRule(rule, auth.userId)) throw forbidden('You may not change this rule');
    const version = get<Row>(`SELECT * FROM rule_versions WHERE id = ? AND rule_id = ?`, ctx.params.version, rule.id);
    if (!version) throw notFound('Version not found');
    return serialize('automation', throughDoor(auth, () => restoreVersion(rule, version, auth.userId)));
  });

  /** Rules somebody deleted lately, so they can be brought back. */
  router.get('/api/workspaces/:ws/rules/deleted', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    requireWorkspace(ctx, ctx.params.ws, 'member');
    return all<Row>(
      `SELECT a.*, (SELECT v.id FROM rule_versions v WHERE v.rule_id = a.id ORDER BY v.created_at DESC, v.rowid DESC LIMIT 1) AS version,
              (SELECT v.actor_id FROM rule_versions v WHERE v.rule_id = a.id AND v.what = 'deleted' ORDER BY v.created_at DESC LIMIT 1) AS deleted_by
         FROM automations a WHERE a.workspace_id = ? AND a.deleted_at IS NOT NULL ORDER BY a.deleted_at DESC LIMIT 50`,
      ctx.params.ws,
    ).filter((row) => mayEditRule(row, auth.userId))
      .map((row) => ({ ...serialize('automation', row), version: row.version ?? null, deleted_by: row.deleted_by ?? null }));
  });

  /**
   * Which rules for the whole workspace a private project lets in, asked by
   * somebody in it. Anybody in it may answer: they are who the project is
   * private to.
   */
  router.get('/api/projects/:id/let-in', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    const project = projectFor(ctx, auth);
    return all<Row>(
      `SELECT * FROM automations WHERE workspace_id = ? AND project_id IS NULL AND deleted_at IS NULL ORDER BY sort_order, created_at`, project.workspace_id,
    ).map((rule) => ({ rule: serialize('automation', rule), let_in: reaches(rule, String(project.id)) }));
  });

  router.post('/api/projects/:id/let-in', async (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    const project = projectFor(ctx, auth);
    writer(ctx, String(project.workspace_id));
    const body = await readJson<{ rule_id?: string; allow?: boolean; saved_at?: number | null }>(ctx);
    const rule = ruleRow(String(body.rule_id ?? ''), ctx);
    if (rule.workspace_id !== project.workspace_id || rule.project_id || rule.deleted_at) throw notFound('Rule not found');
    setLetIn(project, rule, body.allow === true, auth.userId, body.saved_at);
    return { rule_id: rule.id, let_in: body.allow === true };
  });

  /**
   * Rules nobody is on record for: written before that was kept, or by
   * somebody who has left. Shown to an administrator once, to look over.
   */
  router.get('/api/workspaces/:ws/rules/unowned', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    requireWorkspace(ctx, ctx.params.ws, 'member');
    if (!isWorkspaceAdmin(ctx.params.ws, auth.userId)) return [];
    return all<Row>(
      `SELECT * FROM automations WHERE workspace_id = ? AND deleted_at IS NULL AND created_by IS NULL ORDER BY created_at`, ctx.params.ws,
    ).filter((row) => !row.project_id || canSeeProject(auth.userId, String(row.project_id))).map((row) => serialize('automation', row));
  });

  /** Looked over and kept: from here on they are this administrator's. */
  router.post('/api/workspaces/:ws/rules/unowned', (ctx: Ctx) => {
    const auth = writer(ctx, ctx.params.ws);
    if (!isWorkspaceAdmin(ctx.params.ws, auth.userId)) throw forbidden('Only an administrator can take these over');
    return { adopted: adoptRules(ctx.params.ws, auth.userId) };
  });

  /**
   * Make a real task out of a template by hand. The same code path a rule
   * uses, so what you get from the button is what the rule files — except where
   * somebody had started writing the task, and says so in the same names.
   */
  router.post('/api/templates/:id/apply', async (ctx: Ctx) => {
    const template = get<Row>(`SELECT * FROM templates WHERE id = ? AND deleted_at IS NULL`, ctx.params.id);
    if (!template) throw notFound('Template not found');
    const auth = writer(ctx, String(template.workspace_id));
    // Filing it is reading it, whichever project it is filed into.
    if (!canSeeProject(auth.userId, template.project_id as string | null)) throw notFound('Template not found');
    const body = await readJson<{ project_id?: string; assignees?: string[]; source_task_id?: string } & TypedFields>(ctx);
    const target = canSeeProject(auth.userId, template.target_project_id as string | null) ? template.target_project_id : null;
    const projectId = body.project_id ?? target ?? template.project_id;
    if (!projectId) throw badRequest('This template has no project — pass project_id');
    if (!canSeeProject(auth.userId, String(projectId))) throw forbidden('Project is private');

    let sourceTask: Row | undefined;
    let sourceState: Row | undefined;
    if (body.source_task_id) {
      sourceTask = get<Row>(
        `SELECT * FROM tasks WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`,
        body.source_task_id,
        template.workspace_id,
      );
      if (!sourceTask || !canSeeProject(auth.userId, String(sourceTask.project_id))) throw notFound('No such task');
      sourceState = sourceTask.state_id ? get<Row>(`SELECT * FROM states WHERE id = ?`, sourceTask.state_id) : undefined;
    }

    const project = get<Row>(`SELECT * FROM projects WHERE id = ? AND workspace_id = ?`, projectId, template.workspace_id);
    if (!project) throw notFound('Project not found');
    const actor = get<Row>(`SELECT name FROM users WHERE id = ?`, auth.userId);
    const task = instantiateTemplate(template, {
      workspaceId: String(template.workspace_id),
      actorId: auth.userId,
      projectId: String(projectId),
      assignees: Array.isArray(body.assignees) ? body.assignees : undefined,
      typed: Object.fromEntries(TYPED_FIELDS.filter((field) => body[field]).map((field) => [field, body[field]])),
      vars: sourceTask
        ? taskVars(sourceTask, project, String(actor?.name ?? ''), sourceState)
        : { project: String(project.name ?? ''), actor: String(actor?.name ?? '') },
      ...doorOf(auth),
    });
    if (sourceTask) {
      writeEntity('relation', uid(), {
        workspace_id: String(template.workspace_id),
        task_id: task.id,
        related_task_id: sourceTask.id,
        kind: 'relates_to',
      }, {
        workspaceId: String(template.workspace_id),
        actorId: auth.userId,
        hlc: serverClock.now(),
        system: true,
        ...doorOf(auth),
      });
    }
    return writtenTask(task, auth.userId);
  });
}

function projectFor(ctx: Ctx, auth: Auth): Row {
  const project = get<Row>(`SELECT * FROM projects WHERE id = ? AND deleted_at IS NULL`, ctx.params.id);
  if (!project || !canSeeProject(auth.userId, String(project.id))) throw notFound('Project not found');
  requireWorkspace(ctx, String(project.workspace_id), 'member');
  return project;
}
