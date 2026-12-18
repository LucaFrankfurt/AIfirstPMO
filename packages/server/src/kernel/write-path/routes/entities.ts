import {
  ENTITIES, IMPORT_FIELDS, REST_ENTITIES, attachmentSubject, canReadMailbox, convert, detectFormat, guessMapping,
  isCrossWorkspace, isGuestWritable, isProductLinkKind, parseCsv,
  type EntityName, type ImportField, type Mapping, type WorkspaceRole,
} from '@kolibri/shared';
import { all, get, limitOf, run, type Row } from '../../platform/db/index.ts';
import { hasRole, requireAuth, requireWorkspace } from '../../identity/auth.ts';
import { serverClock, createProject } from '../bootstrap.ts';
import { badRequest, flag, forbidden, notFound, readJson, type Ctx, type Router } from '../../platform/http.ts';
import { uid } from '../../platform/ids.ts';
import { automationRuns, instantiateTemplate, templateVars } from '../../../modules/automation/automation.ts';
import { importCsv } from '../../../adapters/transfer/import.ts';
import { copyProject, type CopyOptions } from '../../../modules/planning/copy.ts';
import { canSeeSecret } from '../../../modules/secrets/rules/secrets.ts';
import { openEnvironmentSql } from '../../../modules/secrets/rules/environments.ts';
import { exportProject, importProject, type ProjectDoc } from '../../../adapters/transfer/transfer.ts';
import {
  canSeeBudget, canSeeChannel, canSeeField, canSeeKpi, canSeePage, canSeeProject, canSeeSubject, canSeeTask,
  coversProjectSql, deleteEntity,
  inWriteScope, pageIsVisible, parseIds, serialize, serializeFor, visiblePageSql, visibleProjectsSql, visibleTaskSql,
  writeEntity,
} from '../repo.ts';
import { emptyTrash, purgeable } from '../../../modules/trash/trash.ts';
import { listVersions, nameVersion } from '../../../modules/pages/rules/pages.ts';
import { env } from '../../platform/env.ts';

const resolve = (segment: string): EntityName => {
  const entity = REST_ENTITIES[segment];
  if (!entity) throw notFound(`Unknown collection ${segment}`);
  return entity;
};

const workspaceOf = (entity: EntityName, id: string): Row => {
  const row = get<Row>(`SELECT * FROM ${ENTITIES[entity].table} WHERE id = ?`, id);
  if (!row) throw notFound(`${entity} not found`);
  return row;
};

/** A project row guards itself; everything else guards through its project. */
const projectOf = (entity: EntityName, row: Row): string | null =>
  (entity === 'project' ? row.id : row.project_id) ?? null;

/**
 * The two rows that hang off a task and carry no `project_id` of their own.
 *
 * `projectOf` above asked them for a column they do not have, so the guard
 * below refused nobody on them — see `canSeeTask` in `repo.ts` for what that
 * opened and why the pull filter had it right all along. Named here rather
 * than derived, because "has `task_id` and no `project_id`" is a fact about
 * these tables and a short list is easier to check than a predicate.
 *
 * An attachment used to be the third. It is not any more, and the difference is
 * a refusal this door did not make: `row.task_id == null` was *true* for a file
 * on a private page, so `GET`, `PATCH` and `DELETE /api/attachments/:id` were
 * open to every member of the workspace — the name of the file, and the right
 * to detach it. The pull filter and the bytes route had both been taught the
 * page half (see `canSeeFile` in `repo.ts`); this one had not, which is the
 * third time the same question has been answered differently depending on the
 * door. It now asks `canSeeSubject`, which is that question with one answer.
 */
const TASK_BOUND = new Set<EntityName>(['comment', 'relation']);

/** A body of `null`, a number or a list is the caller's mistake, not a 500. */
async function readObject<T>(ctx: Ctx, limit?: number): Promise<T> {
  const body = await readJson<T>(ctx, limit);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest('Send a JSON object');
  return body;
}

/**
 * Whether this row is one this person may have at all.
 *
 * The single-row guard and the listing filter both go through here so that a
 * read and a listing cannot come to disagree — which is the shape of the bug
 * this replaced, one door answering differently from another.
 */
function visibleRow(userId: string, entity: EntityName, row: Row): boolean {
  /*
   * An attachment has no visibility of its own: it is whatever it hangs on.
   *
   * One rule, in `repo.ts`, shared with the pull filter, the bytes route and
   * MCP. A row that names no subject is the loose case — an avatar, a workspace
   * logo — and stays the workspace's, which membership has already settled by
   * the time this is asked. A row naming a subject this build cannot resolve is
   * refused rather than waved through; that fall-through is what cost the two
   * disclosures in `TODO.md`.
   */
  // Somebody's dashboard is theirs, at this door as in the pull.
  if (entity === 'dashboard') return row.user_id === userId;
  if (entity === 'attachment') {
    const subject = attachmentSubject(row);
    if (!subject) return !row.subject_kind && !row.subject_id;
    return canSeeSubject(userId, subject.kind, subject.id);
  }
  // A board on a canvas is its page's, all of it — read, change and delete.
  if (entity === 'artboard') return canSeePage(userId, String(row.page_id ?? ''));
  /*
   * A product's link to a piece of work is the work's, the way an attachment is
   * its subject's: the pull's `case 'productLink'`, at this door. A kind this
   * build cannot name is refused rather than waved through — the fall-through
   * that cost the two disclosures in `TODO.md`.
   */
  if (entity === 'productLink') {
    return isProductLinkKind(row.subject_kind) && canSeeSubject(userId, row.subject_kind, String(row.subject_id ?? ''));
  }
  // A support message carries no project; its conversation does.
  if (entity === 'conversationMessage') {
    const conversation = get<Row>(`SELECT project_id FROM conversations WHERE id = ?`, row.conversation_id);
    return !!conversation && canSeeProject(userId, String(conversation.project_id));
  }
  /*
   * A comment is its task's or its page's — both halves, the pull filter's two
   * clauses read the same way. Only the task half used to be asked here, so a
   * comment on somebody's private page answered `GET /api/comments/:id` and the
   * listing for every member of the workspace, while their devices were
   * correctly never sent it. Measured against a seeded instance before the fix:
   * 200 and the comment's text, for a page that answered 403.
   */
  if (entity === 'comment') {
    if (row.task_id != null) return canSeeTask(userId, String(row.task_id));
    return row.page_id == null || canSeePage(userId, String(row.page_id));
  }
  // A comment with no task hangs off a page, whose own access rule is
  // `guardPage`; a relation always has a task. Exactly the pull filter's
  // reading of the same two tables.
  if (TASK_BOUND.has(entity)) return row.task_id == null || canSeeTask(userId, String(row.task_id));
  // A link to a page is the page's, as the pull filter reads it.
  if (entity === 'share' && row.page_id != null && !canSeePage(userId, String(row.page_id))) return false;
  // A field may be asked in several projects and owned by none (KOL-15).
  if (entity === 'field') return canSeeField(userId, String(row.id));
  return canSeeProject(userId, projectOf(entity, row));
}

function guardProject(userId: string, entity: EntityName, row: Row): void {
  if (!visibleRow(userId, entity, row)) throw forbidden('Project is private');
}

/**
 * A page also guards through its own `access` column.
 *
 * This is what `guardProject` cannot say. A page is the one row that can be
 * private without its project being private — `access: 'private'` means its
 * author and nobody else — and every other way in already knew: the sync engine
 * applies both halves together (`projectFilter` in `sync.ts`), and so do
 * `list_pages` and `get_page` over MCP. Plain REST did not, so a workspace
 * member holding a page id could read a colleague's private page — and, worse,
 * `/api/pages/:id/versions/:versionId`, which hands back the full text of every
 * revision it ever had.
 *
 * Shaped like `guardChat` and called beside it: a rule that lives on one route
 * is a rule the next route will not have.
 */
function guardPage(userId: string, entity: EntityName, row: Row): void {
  if (entity !== 'page') return;
  // `pageIsVisible` rather than the `access` half written out again. It asks
  // the project half too, which `guardProject` has already asked a line above —
  // redundant, and cheaper than a copy of the rule that agrees until it does
  // not. See `repo.ts` for what the fifth copy cost.
  if (!pageIsVisible(userId, row)) throw forbidden('That page is private');
}

/**
 * A secret guards itself the way a page does, and one step further.
 *
 * `canSeeSecret` is the same two-part rule — the project, then the author — but
 * the *label* is all this protects, because the value is not in any row these
 * routes serialise. That is what makes this guard cheap to get right and easy
 * to under-estimate: the interesting refusal lives on the reveal route, and
 * this one only keeps a name and a description from being read by somebody the
 * secret was not written for. A name is a disclosure too — `Stripe live key`
 * tells you what a team has and where.
 */
function guardSecret(userId: string, entity: EntityName, row: Row, role: WorkspaceRole): void {
  if (entity !== 'secret') return;
  if (!canSeeSecret(row, userId, role)) throw forbidden('That secret is not yours');
}

/**
 * A conversation guards itself, and its messages and read markers guard through
 * it.
 *
 * The write paths already refuse through `repo.ts`; this is the read side,
 * which has no write to refuse. Reading a row by its id is the one way into a
 * private channel that does not go through a list, so it is the one that has
 * to be closed explicitly.
 */
function guardChat(userId: string, entity: EntityName, row: Row): void {
  if (entity === 'channel' && !canSeeChannel(userId, String(row.id))) {
    throw forbidden('You are not in that conversation');
  }
  if ((entity === 'message' || entity === 'channelRead') && !canSeeChannel(userId, String(row.channel_id))) {
    throw forbidden('You are not in that conversation');
  }
  if (entity === 'channelRead' && row.user_id !== userId) {
    throw forbidden('That read marker is somebody else\'s');
  }
}

/**
 * A mailbox guards itself, and it is the fifth door onto the same rule.
 *
 * The other four — `canReadMailbox` in shared, the sync filter's SQL,
 * `visibleMailboxes` for the mail routes, the same function again behind every
 * MCP tool — were all in place, and this one was not, which is exactly how a
 * rule with several spellings goes wrong. `GET /api/mailboxes/<id>` handed any
 * member of the workspace the row for a restricted inbox: not the password,
 * which is a `secret` in its own table, but its host, its login name, and the
 * list of who is allowed to read it.
 *
 * `PATCH` and `DELETE` go through the same guard, and there the stake is
 * higher: without it a member could not only read that row but repoint the
 * mailbox at a host they control — which is `admin@`'s credential being tried
 * against somebody else's server. The entity rule already refuses a write from
 * a non-admin; this is the check that also refuses one from an admin who has
 * been left off the list.
 *
 * `canReadMailbox` rather than a fresh clause, because the point of a rule with
 * five spellings is that all five say the same thing.
 */
function guardMailbox(userId: string, entity: EntityName, row: Row): void {
  if (entity !== 'mailbox') return;
  const members = ((): string[] => {
    try {
      const parsed = JSON.parse(String(row.members ?? '[]'));
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  })();
  // An `access` value nobody recognises reads as restricted with nobody on it,
  // which is the direction a corrupted row should fail in.
  const access = row.access === 'workspace' || row.access === 'members' ? row.access : 'members';
  if (!canReadMailbox({ access, members }, userId)) throw forbidden('That mailbox is not yours to read');
}

/**
 * A budget guards itself, and its lines, invoices and scenarios guard through
 * it.
 *
 * Shaped like `guardChat`, and for the same reason: a child row names its
 * parent and carries no project of its own, so `guardProject` above has nothing
 * to test and would wave it through. Without this, any member of the workspace
 * holding a line id could read the plan for a private project's budget — and
 * the plan is where the money is.
 */
function guardBudget(userId: string, entity: EntityName, row: Row): void {
  if (entity === 'budget' && !canSeeBudget(userId, String(row.id))) {
    throw forbidden('That budget is not yours to see');
  }
  if (BUDGET_CHILDREN.has(entity) && !canSeeBudget(userId, String(row.budget_id))) {
    throw forbidden('That budget is not yours to see');
  }
  // A KPI is scoped the same way and has the same hole: a target hanging off
  // one carries no `project_id` of its own for `guardProject` to test.
  if (entity === 'kpi' && !canSeeKpi(userId, String(row.id))) {
    throw forbidden('That KPI is not yours to see');
  }
  if (KPI_CHILDREN.has(entity) && !canSeeKpi(userId, String(row.kpi_id))) {
    throw forbidden('That KPI is not yours to see');
  }
}

/**
 * A meeting is for the members of a workspace, on every route that reads one.
 *
 * The pull already leaves a guest without them — see `case 'meeting'` in the
 * sync filter — and the two doors have to agree, because a guest who cannot
 * pull an agenda but can `GET /api/agenda-items/:id` has no restriction at all.
 * Writing is already refused to a guest everywhere; this is the reading half.
 */
const MEETING_ENTITIES = new Set<EntityName>(['meeting', 'agendaItem']);

function guardMeeting(entity: EntityName, role: WorkspaceRole): void {
  if (MEETING_ENTITIES.has(entity) && !hasRole(role, 'member')) {
    throw forbidden('Meetings are for members of the workspace');
  }
}

/** An incident is for the members of a workspace too — the pull's `case 'incident'`, at the other door. */
const INCIDENT_ENTITIES = new Set<EntityName>(['application', 'incident', 'incidentUpdate']);

function guardIncident(entity: EntityName, role: WorkspaceRole): void {
  if (INCIDENT_ENTITIES.has(entity) && !hasRole(role, 'member')) {
    throw forbidden('Incidents are for members of the workspace');
  }
}

const BUDGET_CHILDREN = new Set<EntityName>(['budgetLine', 'budgetActual', 'budgetScenario']);
const KPI_CHILDREN = new Set<EntityName>(['kpiTarget', 'kpiReading']);

/**
 * A rate is owners' and admins' business, on every route that touches one.
 *
 * `requireWorkspace(ctx, ws, 'admin')` is how the rest of this file asks; this
 * exists because the generic collection routes do not know which entity they
 * are about until they have resolved it. The pull applies the same rule in SQL
 * — see `filterFor` in `sync.ts` — and the two have to agree, because a member
 * who cannot pull a rate but can `GET /api/rates/:id` has no restriction at
 * all.
 */
function guardRate(ctx: Ctx, entity: EntityName, workspaceId: string): void {
  if (entity !== 'rate') return;
  if (!hasRole(requireWorkspace(ctx, workspaceId), 'admin')) {
    throw forbidden('Rates are visible to owners and admins');
  }
}

/** Every guard a stored row answers to, as one list so the doors that reach a row by id cannot drift. */
function guardRow(ctx: Ctx, userId: string, entity: EntityName, row: Row, role: WorkspaceRole): void {
  guardProject(userId, entity, row);
  guardChat(userId, entity, row);
  guardMailbox(userId, entity, row);
  guardPage(userId, entity, row);
  guardSecret(userId, entity, row, role);
  guardBudget(userId, entity, row);
  guardMeeting(entity, role);
  guardIncident(entity, role);
  guardRate(ctx, entity, String(row.workspace_id));
  if (entity === 'notification' && row.user_id !== userId) throw forbidden('Not your notification');
}

export function registerEntityRoutes(router: Router): void {
  /* ----------------------------------------------------- audit log */

  /**
   * What happened in this workspace.
   *
   * Activity has always been recorded per task; this is the same rows read
   * across the whole workspace, which is the question an auditor actually asks.
   * Admins only — "who did what" is not something every member should browse,
   * and the per-task trail is already visible to anybody who can see the task.
   */
  router.get('/api/workspaces/:ws/audit', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    const role = requireWorkspace(ctx, ctx.params.ws, 'admin');
    void role;

    const limit = limitOf(ctx.query.get('limit'), 100, 500);
    const before = Number(ctx.query.get('before') ?? 0) || Date.now() + 1;
    const beforeId = ctx.query.get('before_id');
    const actor = ctx.query.get('actor');
    const project = ctx.query.get('project');

    // Keyset on (created_at, id): one write records several entries in the same millisecond.
    const where = ['a.workspace_id = ?', 'a.deleted_at IS NULL'];
    const params: unknown[] = [ctx.params.ws];
    if (beforeId) { where.push('(a.created_at < ? OR (a.created_at = ? AND a.id < ?))'); params.push(before, before, beforeId); }
    else { where.push('a.created_at < ?'); params.push(before); }
    // The private projects this admin is not a member of stay out: being an
    // admin is not the same as being invited.
    // In SQL rather than after the LIMIT, so a page of hidden entries cannot end the paging.
    where.push(`(a.project_id IS NULL OR a.project_id IN (${visibleProjectsSql()}))`);
    params.push(ctx.params.ws, auth.userId);
    if (actor) { where.push('a.actor_id = ?'); params.push(actor); }
    if (project) { where.push('a.project_id = ?'); params.push(project); }

    const rows = all<Row>(
      `SELECT a.*, u.name AS actor_name, t.identifier AS task_identifier, t.title AS task_title,
              p.title AS page_title, pr.name AS project_name, pd.name AS product_name
         FROM activities a
         LEFT JOIN users u ON u.id = a.actor_id
         LEFT JOIN tasks t ON t.id = a.task_id
         LEFT JOIN pages p ON p.id = a.page_id
         LEFT JOIN projects pr ON pr.id = a.project_id
         LEFT JOIN products pd ON pd.id = a.product_id
        WHERE ${where.join(' AND ')}
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT ?`,
      ...params, limit,
    );
    const last = rows[rows.length - 1];
    return { entries: rows, oldest: last?.created_at ?? null, oldest_id: last?.id ?? null };
  });

  /* -------------------------------------------------------- import */

  /**
   * CSV import. Always run twice by the interface: once with `dry_run` to show
   * what would happen, once without to do it.
   *
   * The file is parsed here rather than trusting rows the client assembled, so
   * what the preview promised and what lands are the same code path.
   */
  router.post('/api/workspaces/:ws/import', async (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    requireWorkspace(ctx, ctx.params.ws, 'member');
    if (!auth.scopes.has('write')) throw forbidden('Token is read-only');

    const body = await readJson<{
      csv?: string;
      project_id?: string;
      mapping?: Record<string, string>;
      delimiter?: string;
      dry_run?: boolean;
    }>(ctx, 12 * 1024 * 1024);

    if (typeof body.csv !== 'string' || !body.csv.trim()) throw badRequest('csv is required');
    if (!body.project_id) throw badRequest('project_id is required');
    const project = get<Row>(
      `SELECT id FROM projects WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`,
      body.project_id, ctx.params.ws,
    );
    if (!project) throw notFound('Project not found');
    if (!canSeeProject(auth.userId, project.id)) throw forbidden('That project is private');

    // Only the fields the importer knows; anything else is a column to ignore,
    // not a way to write a column the registry does not expose.
    const mapping: Mapping = {};
    for (const [column, field] of Object.entries(body.mapping ?? {})) {
      if ((IMPORT_FIELDS as readonly string[]).includes(field)) mapping[column] = field as ImportField;
    }
    /* With no mapping at all, guess one from the headers — the same guess the
       screen shows before anybody changes it. Without this, a caller that is
       not the screen (a script, `curl`, the CSV this server itself wrote)
       imports a file and is told it created nothing, which is the one failure
       mode an import must never have. */
    if (!Object.keys(mapping).length) {
      Object.assign(mapping, guessMapping(parseCsv(body.csv, body.delimiter).columns));
    }

    return importCsv(body.csv, {
      workspaceId: ctx.params.ws,
      projectId: project.id,
      actorId: auth.userId,
      mapping,
      dryRun: body.dry_run !== false,
      delimiter: body.delimiter,
      opts: { workspaceId: ctx.params.ws, actorId: auth.userId, hlc: serverClock.now() },
    });
  });

  /** List: `/api/workspaces/:ws/tasks?project_id=…&state_id=…&limit=100`. */
  /**
   * Copy a project.
   *
   * Any project can be a template — a project that has been run for six months
   * describes how a team works better than a form somebody filled in once. One
   * transaction on the server, because half a copied project is worse than none.
   */
  router.post('/api/workspaces/:ws/projects/:id/copy', async (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    requireWorkspace(ctx, ctx.params.ws, 'member');
    if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
    const source = get<Row>(`SELECT id FROM projects WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`,
      ctx.params.id, ctx.params.ws);
    if (!source) throw notFound('Project not found');
    if (!canSeeProject(auth.userId, source.id)) throw forbidden('That project is private');

    const body = await readJson<CopyOptions>(ctx);
    const report = copyProject(ctx.params.ws, auth.userId, String(source.id), {
      name: String(body.name ?? ''),
      key: body.key,
      parentId: body.parentId,
      teamId: body.teamId,
      include: body.include,
    });
    return { project: serialize('project', report.project), counts: report.counts };
  });

  /**
   * A project as a JSON document — for moving it to another instance, and for
   * reading it. Deliberately not the backup format: `kolibri backup` copies the
   * database because a backup has to be exact, while this is a portable
   * description that survives a schema that has moved on.
   */
  router.get('/api/workspaces/:ws/projects/:id/export', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    requireWorkspace(ctx, ctx.params.ws);
    const project = get<Row>(`SELECT id FROM projects WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`,
      ctx.params.id, ctx.params.ws);
    if (!project) throw notFound('Project not found');
    if (!canSeeProject(auth.userId, project.id)) throw forbidden('That project is private');
    return exportProject(ctx.params.ws, String(project.id));
  });

  /**
   * Read such a document back, as a new project — or one of the other tools'.
   *
   * A Jira search response, a Linear query result, a Plane issue list or an
   * OpenProject collection is recognised by its shape and converted first. The
   * conversion's notes come back with the report, because "1 204 tasks
   * imported" without "and 84 custom fields were dropped" is a lie by omission.
   */
  router.post('/api/workspaces/:ws/import/json', async (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    requireWorkspace(ctx, ctx.params.ws, 'member');
    if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
    const body = await readObject<{
      document?: unknown; name?: string; key?: string; match_people?: boolean;
      /** Merge into a project that already exists rather than making one. */
      project_id?: string;
    }>(ctx, env.maxImportBytes);

    let document = body.document;
    let notes: string[] = [];
    let from: string | null = null;
    if (detectFormat(document)) {
      const converted = convert(document);
      document = converted.document;
      notes = converted.notes;
      from = converted.format;
    }

    const report = importProject(ctx.params.ws, auth.userId, document as ProjectDoc, {
      name: body.name,
      key: body.key,
      matchPeople: body.match_people !== false,
      intoProjectId: body.project_id,
    });
    return {
      project: serialize('project', report.project),
      counts: report.counts,
      unmatched: report.unmatched,
      // How many landed on a task the project already had. Zero on a new
      // project by construction, and the number somebody checks after a merge.
      updated: report.updated,
      // Named rather than counted: "3 files were missing" is a shrug, and
      // "diagram.png was missing" is something somebody can go and find.
      missingFiles: report.missingFiles,
      from,
      notes,
    };
  });

  /**
   * What a file is, before anybody imports it. A dry run for the JSON path,
   * matching the one CSV already has: nothing is written.
   */
  router.post('/api/workspaces/:ws/import/json/inspect', async (ctx: Ctx) => {
    requireAuth(ctx);
    requireWorkspace(ctx, ctx.params.ws, 'member');
    const body = await readObject<{ document?: unknown }>(ctx, env.maxImportBytes);
    const doc = body.document as Record<string, unknown> | undefined;
    if (doc && typeof doc.format === 'string' && doc.format.startsWith('kolibri.workspace/')) {
      const projects = (doc.projects as { tasks?: unknown[] }[] | undefined) ?? [];
      return {
        from: 'kolibri-workspace',
        name: (doc.workspace as Record<string, unknown>)?.name ?? '',
        projects: projects.length,
        tasks: projects.reduce((sum, project) => sum + (project.tasks?.length ?? 0), 0),
        files: Array.isArray(doc.files) ? doc.files.length : 0,
        notes: [] as string[],
      };
    }
    if (doc && typeof doc.format === 'string' && doc.format.startsWith('kolibri.project/')) {
      return {
        from: 'kolibri',
        name: (doc.project as Record<string, unknown>)?.name ?? '',
        tasks: Array.isArray(doc.tasks) ? doc.tasks.length : 0,
        files: Array.isArray(doc.files) ? doc.files.length : 0,
        notes: [] as string[],
      };
    }
    if (!detectFormat(body.document)) throw badRequest('That file is not an export this can read');
    const converted = convert(body.document);
    const project = converted.document.project as Record<string, unknown>;
    return {
      from: converted.format,
      name: project.name ?? '',
      tasks: (converted.document.tasks as unknown[]).length,
      notes: converted.notes,
    };
  });

  /**
   * Accept a report, or decline it.
   *
   * Accepting is what turns it into a task — which is why it is a route rather
   * than a field somebody sets: a task has to be created, numbered and told to
   * whoever is on it, and none of that is a patch on an intake row.
   */
  router.post('/api/intakes/:id/:verb', async (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
    const verb = ctx.params.verb;
    if (verb !== 'accept' && verb !== 'decline') throw notFound('Unknown action');

    const intake = get<Row>(`SELECT * FROM intakes WHERE id = ? AND deleted_at IS NULL`, ctx.params.id);
    if (!intake) throw notFound('Not found');
    requireWorkspace(ctx, String(intake.workspace_id), 'member');
    if (!canSeeProject(auth.userId, intake.project_id)) throw forbidden('That project is private');
    if (intake.status !== 'new') throw badRequest('That report has already been dealt with');

    const hlc = serverClock.now();
    const done = { status: verb === 'accept' ? 'accepted' : 'declined', handled_by: auth.userId, handled_at: Date.now() };

    if (verb === 'decline') {
      writeEntity('intake', String(intake.id), done, { workspaceId: String(intake.workspace_id), actorId: auth.userId, hlc, system: true });
      return { intake: serialize('intake', get<Row>(`SELECT * FROM intakes WHERE id = ?`, intake.id)!) };
    }

    const body = await readJson<{ title?: string; state_id?: string; assignees?: string[] }>(ctx);
    // The reporter's words are the description, credited. Their name is not a
    // user here and never will be, so it is prose rather than a foreign key.
    const credit = [intake.reporter, intake.email].filter(Boolean).join(' · ');
    const { row: task } = writeEntity('task', uid(), {
      workspace_id: intake.workspace_id,
      project_id: intake.project_id,
      title: String(body.title ?? intake.title),
      description: [intake.body, credit ? `\n\n— reported by ${credit}` : ''].filter(Boolean).join(''),
      state_id: body.state_id,
      assignees: body.assignees ?? [],
      created_by: auth.userId,
    }, { workspaceId: String(intake.workspace_id), actorId: auth.userId, hlc: serverClock.now() });

    writeEntity('intake', String(intake.id), { ...done, task_id: task.id }, {
      workspaceId: String(intake.workspace_id), actorId: auth.userId, hlc, system: true,
    });
    return {
      intake: serialize('intake', get<Row>(`SELECT * FROM intakes WHERE id = ?`, intake.id)!),
      task: serialize('task', task),
    };
  });

  /**
   * What is waiting in the trash, and how much disk it is holding.
   *
   * `days` asks the same question of an age — "what would a thirty-day policy
   * take", so the number in the confirmation is the number that will go.
   */
  router.get('/api/workspaces/:ws/trash', (ctx: Ctx) => {
    requireAuth(ctx);
    requireWorkspace(ctx, ctx.params.ws, 'admin');
    const days = Math.max(0, Number(ctx.query.get('days') ?? 0) || 0);
    const before = days ? Date.now() - days * 86_400_000 : Date.now();
    return { ...purgeable(ctx.params.ws, before), retentionDays: env.trashDays };
  });

  /**
   * Empty it. Admins only, and not because the interface says so: a delete is
   * reversible until this runs, and this is the one call in the app that ends
   * that.
   */
  router.post('/api/workspaces/:ws/trash/empty', async (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    requireWorkspace(ctx, ctx.params.ws, 'admin');
    if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
    const body = await readJson<{ days?: number }>(ctx);
    const days = Math.max(0, Number(body.days ?? 0) || 0);
    const before = days ? Date.now() - days * 86_400_000 : Date.now();
    return emptyTrash(ctx.params.ws, 'manual', before);
  });

  /**
   * The newest thing this person has not read, for the service worker.
   *
   * One row, already worded for them, so a push can carry nothing and the
   * worker can still show a sentence rather than "something happened".
   */
  router.get('/api/notifications/latest', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    // Notifications are the person's, not a workspace's, so this route never
    // named one — which makes it another way past a confined token's boundary:
    // the title and body of the newest unread thing name a task somewhere.
    const row = get<Row>(
      `SELECT * FROM notifications
        WHERE user_id = ?1 AND read_at IS NULL AND archived_at IS NULL AND deleted_at IS NULL
          AND (?2 IS NULL OR workspace_id = ?2)
        ORDER BY created_at DESC LIMIT 1`,
      auth.userId, auth.confinedTo,
    );
    if (!row) return null;
    return {
      title: row.title,
      body: row.body,
      // The fourth place that turns a notification into a link — the others are
      // the web inbox, the Telegram deep link and the email digest — and the
      // ordering is load-bearing in all four: a ballot carries a project as
      // well, so the project branch would answer with an intake queue.
      url: row.task_id ? `/t/${row.task_id}`
        : row.page_id ? `/pages/${row.page_id}`
          : row.channel_id ? `/chat/${row.channel_id}`
            : row.decision_id ? `/decisions/${row.decision_id}`
              : row.meeting_id ? `/meetings/${row.meeting_id}`
                : row.conversation_id ? `/support/${row.conversation_id}`
                  : row.incident_id ? `/incidents/${row.incident_id}`
                    : row.product_id ? `/products/${row.product_id}?tab=roadmap`
                    : row.project_id ? `/projects/${row.project_id}?tab=intake`
                      : '/inbox',
      unread: Number(get<Row>(
        `SELECT count(*) AS n FROM notifications
          WHERE user_id = ?1 AND read_at IS NULL AND deleted_at IS NULL
            AND (?2 IS NULL OR workspace_id = ?2)`,
        auth.userId, auth.confinedTo,
      )?.n ?? 0),
    };
  });

  router.get('/api/workspaces/:ws/:collection', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    const role = requireWorkspace(ctx, ctx.params.ws);
    const entity = resolve(ctx.params.collection);
    // The vault is not for a guest, and an empty list would be a lie rather
    // than a refusal: they are in the workspace, so "there is nothing here"
    // would read as a fact about the workspace.
    if (entity === 'secret' && !hasRole(role, 'member')) throw forbidden('The vault is for members of the workspace');
    guardMeeting(entity, role);
    guardIncident(entity, role);
    guardRate(ctx, entity, ctx.params.ws);
    const def = ENTITIES[entity];
    // A direct conversation belongs to no workspace, so listing this one has
    // to include the rows that belong to none. The chat clauses further down
    // are what keep that honest: they are about membership, not location.
    const filters: string[] = [isCrossWorkspace(entity) ? `(workspace_id = ? OR workspace_id IS NULL)` : `workspace_id = ?`];
    const params: unknown[] = [ctx.params.ws];

    for (const field of def.fields) {
      const value = ctx.query.get(field);
      if (value === null) continue;
      if (value === 'null') filters.push(`${field} IS NULL`);
      else if (entity === 'field' && field === 'project_id') {
        // "The fields of project X" means the fields X asks, its own and the
        // ones shared with it (KOL-15) — an exact match on the owner would
        // answer a shared field's projects with nothing at all.
        filters.push(coversProjectSql(def.table));
        params.push(value, value);
      } else {
        filters.push(`${field} = ?`);
        params.push(value);
      }
    }
    if (!flag(ctx.query, 'include_deleted')) filters.push('deleted_at IS NULL');
    if (entity === 'notification' || entity === 'channelRead' || entity === 'dashboard') {
      filters.push('user_id = ?');
      params.push(auth.userId);
    }
    // A private conversation is not listed to somebody who is not in it. In SQL
    // rather than only in the filter below, so `limit` counts rows the caller
    // may actually have — a page trimmed afterwards is a page that lies about
    // how much is left.
    if (entity === 'channel') {
      filters.push(`(is_private = 0 OR EXISTS (SELECT 1 FROM json_each(channels.members) WHERE json_each.value = ?))`);
      params.push(auth.userId);
    }
    /*
     * A private secret is not listed to anybody but its author, and a private
     * *page* is not either — which this route did not say until a secret needed
     * the same sentence. `guardPage` closed the single-row read; the collection
     * beside it went on answering `GET /api/workspaces/:ws/pages` with every
     * private page in the workspace, which is the same disclosure with a
     * different verb.
     *
     * In SQL rather than in the filter below for the reason the channel clause
     * above gives: `limit` should count rows the caller may actually have.
     */
    if (entity === 'page' || entity === 'secret') {
      filters.push(`(access <> 'private' OR created_by = ?)`);
      params.push(auth.userId);
    }
    /*
     * And the environment's own floor, which is the second axis: the clause
     * above said who the secret is for, this says which rank may open the
     * environment it sits in at all. In SQL for the reason that one is — a
     * `limit` should count rows the caller may actually have — and read from
     * the module the single-row guard reads, so a listing and a read cannot
     * come to disagree about production.
     */
    if (entity === 'secret') {
      filters.push(openEnvironmentSql(def.table).replace(/^\s*AND\s+/, ''));
      params.push(auth.userId);
    }
    /*
     * A comment, an attachment or a relation reaches only somebody who may see
     * the task it hangs off. In SQL for the reason the two clauses above give
     * — a `limit` should count rows the caller may actually have — and out of
     * the same helper the pull filter uses, so the two cannot drift.
     */
    if (TASK_BOUND.has(entity)) {
      const clause = visibleTaskSql(`${def.table}.task_id`);
      filters.push(entity === 'relation' ? clause : `(${def.table}.task_id IS NULL OR ${clause})`);
      params.push(ctx.params.ws, auth.userId);
    }
    // And a comment's page half, which the listing did not ask either.
    if (entity === 'comment') {
      filters.push(`(${def.table}.page_id IS NULL OR ${visiblePageSql(`${def.table}.page_id`)})`);
      params.push(auth.userId, ctx.params.ws, auth.userId);
    }
    // The same for a board, through its page. `visiblePageSql` asks the user
    // twice around the workspace — the author half, then the project half.
    if (entity === 'artboard') {
      filters.push(visiblePageSql(`${def.table}.page_id`));
      params.push(auth.userId, ctx.params.ws, auth.userId);
    }
    if (entity === 'message') {
      filters.push(`EXISTS (SELECT 1 FROM channels c
                             WHERE c.id = messages.channel_id AND c.deleted_at IS NULL
                               AND (c.is_private = 0
                                    OR EXISTS (SELECT 1 FROM json_each(c.members) WHERE json_each.value = ?)))`);
      params.push(auth.userId);
    }

    const limit = limitOf(ctx.query.get('limit'), 200, 1000);
    const offset = Math.max(Number(ctx.query.get('offset') ?? 0) || 0, 0);
    const sortable = new Set([...def.fields, 'created_at', 'updated_at', 'seq']);
    const orderField = ctx.query.get('order_by') ?? 'created_at';
    const order = sortable.has(orderField) ? orderField : 'created_at';
    const direction = (ctx.query.get('order') ?? 'asc').toLowerCase() === 'desc' ? 'DESC' : 'ASC';

    const rows = all<Row>(
      `SELECT * FROM ${def.table} WHERE ${filters.join(' AND ')} ORDER BY ${order} ${direction} LIMIT ? OFFSET ?`,
      ...params, limit, offset,
    );
    return rows
      // The task-bound three are already gone in SQL above; this is the same
      // question for everything that carries a project of its own.
      .filter((row) => visibleRow(auth.userId, entity, row))
      // A message carries no project of its own, so its project answer is its
      // channel's. Asked here rather than folded into the SQL above because it
      // is the same question `canSeeChannel` already answers for every write.
      .filter((row) => entity !== 'message' || canSeeChannel(auth.userId, row.channel_id))
      // The same for a budget and its children, for the same reason: neither a
      // budget scoped to two projects nor a line hanging off one carries a
      // `project_id` the filter above could have tested.
      .filter((row) => entity !== 'budget' || canSeeBudget(auth.userId, String(row.id)))
      .filter((row) => !BUDGET_CHILDREN.has(entity) || canSeeBudget(auth.userId, String(row.budget_id)))
      .filter((row) => entity !== 'kpi' || canSeeKpi(auth.userId, String(row.id)))
      // `mail/routes` registers a more specific handler for this collection and
      // wins the match — so this line is never what answers a mailbox list. It
      // is here because "a more specific route is registered first" is a fact
      // about `index.ts` and not a property of this file, and a rule that holds
      // only while somebody remembers the registration order is not a rule.
      .filter((row) => entity !== 'mailbox' || canReadMailbox({
        access: row.access === 'workspace' ? 'workspace' : 'members',
        members: parseIds(row.members),
      }, auth.userId))
      .filter((row) => !KPI_CHILDREN.has(entity) || canSeeKpi(auth.userId, String(row.kpi_id)))
      .map((row) => serializeFor(entity, row, auth.userId));
  });

  /** Create. Projects get their default states/labels for free. */
  router.post('/api/workspaces/:ws/:collection', async (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    const role = requireWorkspace(ctx, ctx.params.ws);
    if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
    const entity = resolve(ctx.params.collection);
    // A guest may write the rows that are only about themselves — a read marker
    // is not content, it is a note somebody keeps about their own position in
    // one. Everything else is still refused.
    if (!hasRole(role, 'member') && !isGuestWritable(entity)) throw forbidden('Guests cannot create content');
    guardRate(ctx, entity, ctx.params.ws);
    const body = await readObject<Record<string, unknown>>(ctx);

    if (entity === 'project') {
      const project = createProject(ctx.params.ws, auth.userId, {
        name: String(body.name ?? 'Untitled project'),
        key: body.key as string | undefined,
        description: body.description as string | undefined,
        teamId: (body.team_id as string) ?? null,
        icon: body.icon as string | undefined,
        color: body.color as string | undefined,
        parentId: (body.parent_id as string) || null,
        visibility: body.visibility === 'private' ? 'private' : 'public',
      });
      return serialize('project', project);
    }

    const id = typeof body.id === 'string' ? body.id : uid();
    // A chosen id that is already taken makes this an edit, and an edit answers to what PATCH does.
    const existing = typeof body.id === 'string' ? get<Row>(`SELECT * FROM ${ENTITIES[entity].table} WHERE id = ?`, id) : undefined;
    if (existing) {
      if (!inWriteScope(entity, existing, ctx.params.ws)) throw notFound(`${entity} not found`);
      guardRow(ctx, auth.userId, entity, existing, role);
    }
    const { row } = writeEntity(entity, id, { ...body, workspace_id: ctx.params.ws }, {
      workspaceId: ctx.params.ws,
      actorId: auth.userId,
      hlc: serverClock.now(),
    });
    return serializeFor(entity, row, auth.userId);
  });

  router.get('/api/:collection/:id', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    const entity = resolve(ctx.params.collection);
    const row = workspaceOf(entity, ctx.params.id);
    const role = requireWorkspace(ctx, row.workspace_id);
    guardRow(ctx, auth.userId, entity, row, role);
    return serializeFor(entity, row, auth.userId);
  });

  router.patch('/api/:collection/:id', async (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    const entity = resolve(ctx.params.collection);
    const row = workspaceOf(entity, ctx.params.id);
    const role = requireWorkspace(ctx, row.workspace_id);
    if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
    if (!hasRole(role, 'member') && !isGuestWritable(entity)) throw forbidden('Guests cannot edit content');
    guardRow(ctx, auth.userId, entity, row, role);
    const body = await readObject<Record<string, unknown>>(ctx);
    const { row: updated } = writeEntity(entity, ctx.params.id, body, {
      workspaceId: row.workspace_id,
      actorId: auth.userId,
      hlc: serverClock.now(),
    });
    return serializeFor(entity, updated, auth.userId);
  });

  router.delete('/api/:collection/:id', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    const entity = resolve(ctx.params.collection);
    const row = workspaceOf(entity, ctx.params.id);
    const role = requireWorkspace(ctx, row.workspace_id, 'member');
    if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
    guardRow(ctx, auth.userId, entity, row, role);
    deleteEntity(entity, ctx.params.id, {
      workspaceId: row.workspace_id, actorId: auth.userId, hlc: serverClock.now(),
    });
    return { ok: true };
  });

  /* --------------------------------------------------- task extras */

  /** What a rule has actually done, so one that never fires is not a mystery. */
  router.get('/api/automations/:id/runs', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    const rule = workspaceOf('automation', ctx.params.id);
    requireWorkspace(ctx, String(rule.workspace_id));
    guardProject(auth.userId, 'automation', rule);
    return automationRuns(ctx.params.id, limitOf(ctx.query.get('limit'), 25, 500));
  });

  /**
   * Make a real task out of a template by hand. The same code path an
   * automation uses, so what you get from the button is what the rule files.
   */
  router.post('/api/templates/:id/apply', async (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
    const template = workspaceOf('template', ctx.params.id);
    const role = requireWorkspace(ctx, String(template.workspace_id), 'member');
    if (!hasRole(role, 'member')) throw forbidden('Guests cannot create content');

    const body = await readJson<{ project_id?: string; assignees?: string[]; source_task_id?: string }>(ctx);
    const projectId = body.project_id ?? template.target_project_id ?? template.project_id;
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

    const project = get<Row>(`SELECT * FROM projects WHERE id = ?`, projectId);
    const actor = get<Row>(`SELECT name FROM users WHERE id = ?`, auth.userId);
    const vars = sourceTask
      ? templateVars(sourceTask, project, actor, sourceState)
      : { project: String(project?.name ?? ''), actor: String(actor?.name ?? '') };

    const task = instantiateTemplate(template, {
      workspaceId: String(template.workspace_id),
      actorId: auth.userId,
      projectId: String(projectId),
      assignees: Array.isArray(body.assignees) ? body.assignees : undefined,
      vars,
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
      });
    }
    return serialize('task', task);
  });

  router.get('/api/tasks/:id/activity', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    const task = workspaceOf('task', ctx.params.id);
    requireWorkspace(ctx, task.workspace_id);
    guardProject(auth.userId, 'task', task);
    return all<Row>(
      `SELECT * FROM activities WHERE task_id = ? ORDER BY created_at DESC LIMIT 200`,
      ctx.params.id,
    ).map((row) => serialize('activity', row));
  });

  router.get('/api/tasks/:id/children', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    const task = workspaceOf('task', ctx.params.id);
    requireWorkspace(ctx, task.workspace_id);
    guardProject(auth.userId, 'task', task);
    return all<Row>(`SELECT * FROM tasks WHERE parent_id = ? AND deleted_at IS NULL ORDER BY sort_order`, ctx.params.id)
      .map((row) => serialize('task', row));
  });

  /** Look a task up the way humans refer to it: `KOL-42`. */
  router.get('/api/workspaces/:ws/by-identifier/:identifier', (ctx: Ctx) => {
    requireWorkspace(ctx, ctx.params.ws);
    const row = get<Row>(
      `SELECT * FROM tasks WHERE workspace_id = ? AND identifier = ? AND deleted_at IS NULL`,
      ctx.params.ws, ctx.params.identifier.toUpperCase(),
    );
    if (!row) throw notFound(`No task ${ctx.params.identifier}`);
    guardProject(requireAuth(ctx).userId, 'task', row);
    return serialize('task', row);
  });

  /* --------------------------------------------------- page history */

  router.get('/api/pages/:id/versions', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    const page = workspaceOf('page', ctx.params.id);
    requireWorkspace(ctx, page.workspace_id);
    guardPage(auth.userId, 'page', page);
    return listVersions(ctx.params.id);
  });

  router.get('/api/pages/:id/versions/:versionId', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    const page = workspaceOf('page', ctx.params.id);
    requireWorkspace(ctx, page.workspace_id);
    guardPage(auth.userId, 'page', page);
    const version = get<Row>(`SELECT * FROM page_versions WHERE id = ? AND page_id = ?`, ctx.params.versionId, ctx.params.id);
    if (!version) throw notFound('Version not found');
    return version;
  });

  /**
   * What happened to the page that was not the text: renamed, moved, archived,
   * labelled, made private.
   *
   * These rows have been written since pages were added — `recordActivity`
   * names `page` alongside `task` and `project` — and until now there was no
   * route to read them, so a page's whole non-textual history was recorded and
   * invisible. The text half is `/versions`, and the screen shows the two
   * interleaved: one trail, in the order things happened.
   */
  router.get('/api/pages/:id/activity', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    const page = workspaceOf('page', ctx.params.id);
    requireWorkspace(ctx, page.workspace_id);
    guardPage(auth.userId, 'page', page);
    return all<Row>(
      `SELECT * FROM activities WHERE page_id = ? ORDER BY created_at DESC LIMIT 200`,
      ctx.params.id,
    ).map((row) => serialize('activity', row));
  });

  /**
   * Where a product or a topic has stood, and when it moved: its rung, its
   * target, whether it became a product. Written by `recordActivity` since the
   * roadmap learned to keep it, and read here because activities are history
   * rather than state and are never mirrored. A product is the whole
   * workspace's, so membership is the whole of the rule.
   */
  router.get('/api/products/:id/activity', (ctx: Ctx) => {
    requireAuth(ctx);
    const product = workspaceOf('product', ctx.params.id);
    requireWorkspace(ctx, product.workspace_id);
    return all<Row>(
      `SELECT * FROM activities WHERE product_id = ? ORDER BY created_at DESC LIMIT 200`,
      ctx.params.id,
    ).map((row) => serialize('activity', row));
  });

  router.post('/api/pages/:id/versions', async (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    // Both halves write — a restore rewrites the page, a name rewrites its
    // history — and a read-only token is a promise to do neither. The restore
    // half had no such check before names were added beside it.
    if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
    const page = workspaceOf('page', ctx.params.id);
    requireWorkspace(ctx, page.workspace_id, 'member');
    guardPage(auth.userId, 'page', page);
    const body = await readJson<{ restore?: string; name?: string; note?: string }>(ctx);
    if (body.restore) {
      const version = get<Row>(`SELECT * FROM page_versions WHERE id = ? AND page_id = ?`, body.restore, ctx.params.id);
      if (!version) throw notFound('Version not found');
      const { row } = writeEntity('page', ctx.params.id, { content: version.content, title: version.title }, {
        workspaceId: page.workspace_id, actorId: auth.userId, hlc: serverClock.now(),
      });
      return serialize('page', row);
    }
    // A name for what the page says now — see `nameVersion`.
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : '';
    if (name) {
      const current = get<Row>(`SELECT * FROM pages WHERE id = ?`, ctx.params.id)!;
      const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 500) : null;
      const id = nameVersion(current, auth.userId, name, note);
      return get<Row>(
        `SELECT id, title, author_id, created_at, length(content) AS size, name, note FROM page_versions WHERE id = ?`, id,
      );
    }
    throw badRequest('Pass { restore: versionId } to restore a version, or { name } to keep this one');
  });

  /**
   * Name a version after the fact, or say why it matters.
   *
   * The automatic snapshots are most of a history, and the one somebody wants
   * to point at later — "the text we sent the bank" — is usually one of them,
   * found by diffing backwards. An empty name takes the name away again, and
   * the version goes back to being one the list may let fall off its end.
   */
  router.patch('/api/pages/:id/versions/:versionId', async (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
    const page = workspaceOf('page', ctx.params.id);
    requireWorkspace(ctx, page.workspace_id, 'member');
    guardPage(auth.userId, 'page', page);
    const version = get<Row>(`SELECT id FROM page_versions WHERE id = ? AND page_id = ?`, ctx.params.versionId, ctx.params.id);
    if (!version) throw notFound('Version not found');
    const body = await readJson<{ name?: string | null; note?: string | null }>(ctx);
    const clean = (value: unknown, max: number) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);
    if (body.name !== undefined) run(`UPDATE page_versions SET name = ? WHERE id = ?`, clean(body.name, 120), version.id);
    if (body.note !== undefined) run(`UPDATE page_versions SET note = ? WHERE id = ?`, clean(body.note, 500), version.id);
    return get<Row>(
      `SELECT id, title, author_id, created_at, length(content) AS size, name, note FROM page_versions WHERE id = ?`, version.id,
    );
  });

  /* --------------------------------------------------- board history */

  /**
   * A board's history, through its page.
   *
   * Server-side only, like a page's — what a board said last week is read when
   * somebody asks, not mirrored to every device. Who may ask is who may see
   * the canvas, and nobody else: the same `canSeePage` every other door to a
   * board uses.
   */
  const boardFor = (ctx: Ctx, userId: string, role?: 'member'): Row => {
    const board = workspaceOf('artboard', ctx.params.id);
    requireWorkspace(ctx, board.workspace_id, role);
    if (!canSeePage(userId, String(board.page_id))) throw forbidden('That canvas is private');
    return board;
  };

  router.get('/api/artboards/:id/versions', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    boardFor(ctx, auth.userId);
    return all<Row>(
      `SELECT id, title, author_id, created_at, length(content) AS size FROM artboard_versions
        WHERE artboard_id = ? ORDER BY created_at DESC LIMIT 100`,
      ctx.params.id,
    );
  });

  router.get('/api/artboards/:id/versions/:versionId', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    boardFor(ctx, auth.userId);
    const version = get<Row>(`SELECT * FROM artboard_versions WHERE id = ? AND artboard_id = ?`, ctx.params.versionId, ctx.params.id);
    if (!version) throw notFound('Version not found');
    return version;
  });

  /**
   * Put a board back as it was. A content-only write, so the board's CRDT is
   * moved to match by a diff — and the state being replaced becomes a version
   * of its own, so a restore is itself undoable.
   */
  router.post('/api/artboards/:id/versions', async (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
    const board = boardFor(ctx, auth.userId, 'member');
    const body = await readJson<{ restore?: string }>(ctx);
    if (!body.restore) throw badRequest('Pass { restore: versionId } to restore a version');
    const version = get<Row>(`SELECT * FROM artboard_versions WHERE id = ? AND artboard_id = ?`, body.restore, ctx.params.id);
    if (!version) throw notFound('Version not found');
    const { row } = writeEntity('artboard', ctx.params.id, { content: version.content }, {
      workspaceId: board.workspace_id, actorId: auth.userId, hlc: serverClock.now(),
    });
    return serialize('artboard', row);
  });

  /* --------------------------------------------------- bulk helpers */

  /** One round trip for "move these five tasks to In Progress". */
  router.post('/api/workspaces/:ws/tasks/bulk', async (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    requireWorkspace(ctx, ctx.params.ws, 'member');
    if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
    const body = await readJson<{ ids?: string[]; patch?: Record<string, unknown>; op?: 'update' | 'delete' }>(ctx);
    if (!Array.isArray(body.ids) || !body.ids.length) throw badRequest('ids is required');
    if (body.ids.length > 500) throw badRequest('Too many ids (max 500)');
    const updated: Row[] = [];
    for (const id of body.ids) {
      const task = get<Row>(`SELECT * FROM tasks WHERE id = ? AND workspace_id = ?`, id, ctx.params.ws);
      // A task in a private project is skipped like a missing one, so the answer does not confirm it exists.
      if (!task || !visibleRow(auth.userId, 'task', task)) continue;
      const { row } = writeEntity('task', id, body.op === 'delete' ? {} : body.patch ?? {}, {
        workspaceId: ctx.params.ws, actorId: auth.userId, hlc: serverClock.now(),
        op: body.op === 'delete' ? 'delete' : 'upsert',
      });
      updated.push(serialize('task', row)!);
    }
    return { updated: updated.length, tasks: updated };
  });
}
