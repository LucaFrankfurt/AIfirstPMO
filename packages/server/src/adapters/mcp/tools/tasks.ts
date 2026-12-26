/**
 * The backlog: reading it, filing into it, and moving things through it.
 */
import {
  byDueDate, isWorkList, parseQuery, PRIORITIES, readFieldValue, RELATION_KINDS, viewFilter, waitsForReview,
  WORK_LISTS, workList, workListOrder,
  type Filters, type RelationKind, type ReviewColumn, type Task,
} from '@kolibri/shared';
import { all, each, get, limitOf, type Row, tx } from '../../../kernel/platform/db/index.ts';
import {
  canSeeProject, coversProjectSql, deleteEntity, lineFor, parseIds, serialize, visibleProjectIds, visibleProjectsSql, writeEntity,
} from '../../../kernel/write-path/repo.ts';
import { queryVocabulary, viewLookup } from '../../../modules/work/viewquery.ts';
import { mergeMoves } from '../../../modules/automation/calls.ts';
import { uid } from '../../../kernel/platform/ids.ts';
import { todayFor } from '../../../kernel/i18n/i18n.ts';
import { blockingLoop, fileTask, findMember, findModule, findProject, findTask, INVERSE_RELATION, isoDay, McpError, requireWrite, resolveCycle, resolveLabels, resolveState, resolveUsers, str, taskView, type ToolDef, workspaceOf, writeCustomFields, writeOpts } from '../kit.ts';

/**
 * What to say about new tasks nobody is on, or nothing.
 *
 * A task filed without anybody is one no person's list shows, and an assistant
 * files most of them: it was asked for the task, not for who does it, and the
 * answer it got back said `assignees: []` and left it at that. So the answer
 * says it in words and names whom to ask. A note rather than a refusal,
 * because "somebody will pick this up on Monday" is a perfectly good plan.
 */
function nobodyOn(tasks: Row[]): { note?: string } {
  const open = tasks.filter((task) => !parseIds(task.assignees).length);
  if (!open.length) return {};
  const byProject = new Map<string, Row[]>();
  for (const task of open) {
    const id = String(task.project_id);
    byProject.set(id, [...(byProject.get(id) ?? []), task]);
  }
  const where = [...byProject].map(([id, rows]) => {
    const project = get<Row>(
      `SELECT p.name, u.name AS lead FROM projects p
         LEFT JOIN users u ON u.id = p.lead_id AND u.deleted_at IS NULL WHERE p.id = ?`, id,
    );
    const lead = project?.lead ? `led by ${project.lead}` : 'which has no lead';
    // By key while that is a line somebody reads; a plan of forty is a number.
    const which = rows.length > 5 ? `${rows.length} tasks` : rows.map((row) => row.identifier).join(', ');
    return `${which} in ${project?.name}, ${lead}`;
  });
  return {
    note: `Nobody is on ${where.join('; ')}. Ask who takes ${open.length > 1 ? 'them' : 'it'}, then set \`assignees\` with update_task.`,
  };
}

/** A rule may have taken it on already, into a project whoever asked is not in. Then its key is all there is to say. */
const carriedOff = (row: Row): Record<string, unknown> => ({ id: row.id, identifier: row.identifier, note: 'It is filed. A rule has taken it somewhere you cannot open.' });

const filed = (rows: Row[], userId: string): Record<string, unknown>[] => rows.map((row) => (
  canSeeProject(userId, String(row.project_id)) ? { ...taskView(row), ...nobodyOn([row]) } : carriedOff(row)));

/** The four lists `my_work` splits somebody's open work into, and what others wait for them to look at. */
const MY_WORK_LISTS = ['overdue', 'today', 'upcoming', 'unscheduled', 'review'] as const;

/**
 * What waits for this person to look at it, whoever has waited longest first.
 *
 * The question is `waitsForReview`, the one the day's screen asks. Since when
 * is the later of two moments: when the task came to its column, and when they
 * were last asked.
 */
function reviewsFor(userId: string, workspaceId: string, shown: (task: Row) => boolean): Row[] {
  const columns = new Map<string, ReviewColumn[]>();
  const of = (projectId: string): ReviewColumn[] => {
    if (!columns.has(projectId)) {
      columns.set(projectId, all<Row>(
        `SELECT id, name, group_key, sort_order FROM states WHERE project_id = ? AND deleted_at IS NULL`, projectId,
      ) as unknown as ReviewColumn[]);
    }
    return columns.get(projectId)!;
  };
  return all<Row>(
    `SELECT t.*, max(COALESCE(t.state_since, t.created_at), COALESCE((
              SELECT max(n.created_at) FROM notifications n
               WHERE n.task_id = t.id AND n.user_id = t.reviewer_id AND n.kind = 'review_requested'), 0)) AS waiting_since
       FROM tasks t
      WHERE t.workspace_id = ? AND t.reviewer_id = ? AND t.deleted_at IS NULL AND t.archived = 0
      ORDER BY waiting_since`,
    workspaceId, userId,
  ).filter((task) => shown(task) && waitsForReview(task as never, of(String(task.project_id))))
    .map((task) => ({ ...taskView(task), waiting_since: task.waiting_since }));
}

export const taskTools: ToolDef[] = [
  {
    name: 'list_tasks',
    title: 'List tasks',
    description:
      'Query tasks by project, state, state group, assignee, priority, cycle, module, label, or by a line in the filter language of the app. '
      + 'Without a project it answers for every project that is not archived. Most recently changed first; a `list` starts with what nobody has touched longest, or with the oldest date.',
    readOnly: true,
    schema: {
      type: 'object',
      properties: {
        workspace_id: { type: 'string' },
        project: { type: 'string', description: 'Project id, key or name' },
        state: { type: 'string', description: 'State name or group: backlog, unstarted, started, completed, cancelled' },
        assignee: { type: 'string', description: 'User id, email or name; use "me" for the token owner' },
        priority: { type: 'string', enum: [...PRIORITIES] },
        cycle: { type: 'string', description: 'Cycle id or name, or "current"' },
        module: { type: 'string', description: 'Module id or name' },
        label: {
          type: 'string',
          description: 'Label id or name — use list_labels to see what exists. Matched across the workspace, so a per-project label of the same name is found too.',
        },
        list: {
          type: 'string', enum: [...WORK_LISTS],
          description:
            'One of the ready lists of open work, as on the "All work" screen and its dashboard tiles: unassigned (nobody is on it), '
            + 'stuck (begun, and untouched for 14 days), blocked (waits for something unfinished), review (in a column whose name says '
            + 'somebody has to look at it), overdue.',
        },
        query: {
          type: 'string',
          description:
            'A line in the app\'s filter language. Plain words search title and description; clauses join with AND: '
            + '`created_by = me AND assignee != me`, `state in ("In Review", Done)`, `is: open` (unfinished), `blocked = yes`, `is: review`, `quiet > 14` '
            + '(untouched for 14 days), `waiting > 3` (in its column for 3 days), `subtasks = open`, `due = overdue`, `priority = high`. '
            + 'A filter word that does not exist is an error, not a search.',
        },
        due_before: { type: 'string', description: 'ISO date' },
        limit: { type: 'number', default: 50 },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      const where = ['t.workspace_id = ?', 't.deleted_at IS NULL', 't.archived = 0'];
      const params: unknown[] = [workspaceId];
      let project: Row | undefined;

      if (args.project) {
        project = findProject(String(args.project), workspaceId, ctx);
        where.push('t.project_id = ?');
        params.push(project.id);
      }
      if (args.state) {
        const state = project ? resolveState(project.id, String(args.state)) : undefined;
        if (state) {
          where.push('t.state_id = ?');
          params.push(state.id);
        } else {
          where.push(`EXISTS (SELECT 1 FROM states s WHERE s.id = t.state_id AND (s.group_key = lower(?) OR lower(s.name) = lower(?)))`);
          params.push(String(args.state), String(args.state));
        }
      }
      if (args.assignee) {
        const userId = args.assignee === 'me' ? ctx.auth.userId : resolveUsers(workspaceId, [args.assignee])[0];
        if (!userId) throw new McpError(`Unknown assignee ${args.assignee}`);
        where.push(`EXISTS (SELECT 1 FROM json_each(t.assignees) WHERE json_each.value = ?)`);
        params.push(userId);
      }
      if (args.priority) {
        where.push('t.priority = ?');
        params.push(String(args.priority));
      }
      if (args.due_before) {
        where.push('t.due_date IS NOT NULL AND t.due_date <= ?');
        params.push(String(args.due_before));
      }
      if (args.label) {
        // Advertised by this tool's own description since it was written, and
        // never implemented: an assistant passed `label` and got an unfiltered
        // list back, described as filtered. By name across the workspace, like
        // `type` above — "show me the bugs" should not need the id of each
        // project's own `bug` row.
        const ids = all<Row>(
          `SELECT id FROM labels WHERE workspace_id = ? AND deleted_at IS NULL AND (id = ? OR lower(name) = lower(?))`,
          workspaceId, String(args.label), String(args.label),
        ).map((row) => String(row.id));
        if (!ids.length) throw new McpError(`No label in this workspace is called "${args.label}" — list_labels shows what there is`);
        where.push(`EXISTS (SELECT 1 FROM json_each(t.labels) WHERE json_each.value IN (${ids.map(() => '?').join(', ')}))`);
        params.push(...ids);
      }
      if (args.cycle) {
        const ref = String(args.cycle);
        // With a project, the cycle that covers it; without one, every match — two projects can each run a "current" one.
        const ids = project
          ? [resolveCycle(workspaceId, ref, String(project.id))?.id].filter((id) => id !== undefined)
          : all<Row>(
            `SELECT id FROM cycles WHERE workspace_id = ? AND deleted_at IS NULL AND ${ref === 'current'
              ? `start_date <= date('now') AND end_date >= date('now')`
              : '(id = ? OR lower(name) = lower(?))'}`,
            workspaceId, ...(ref === 'current' ? [] : [ref, ref]),
          ).map((row) => row.id);
        if (!ids.length) throw new McpError(project ? `No cycle matching "${ref}" covers ${project.key}` : `Cycle ${ref} not found`);
        where.push(`t.cycle_id IN (${ids.map(() => '?').join(', ')})`);
        params.push(...ids);
      }
      if (args.module) {
        // `findModule` rather than a lookup that can miss: a name nobody
        // recognises would otherwise filter nothing and answer with the whole
        // backlog, which reads as "no tasks are in that milestone".
        where.push('t.module_id = ?');
        params.push(findModule(String(args.module), workspaceId, ctx).id);
      }

      /*
       * What the app's own box and lists ask, through the function they ask it
       * with. `query` used to be a full-text search: `priorty = high` looked for
       * three words, found nothing, and an assistant reported that nothing was
       * urgent. Every sentence that is wrong with the line goes back at once.
       */
      const asked: Filters[] = [];
      if (args.query) {
        const { filters, errors } = parseQuery(String(args.query), queryVocabulary(workspaceId, ctx.auth.userId));
        if (errors.length) throw new McpError(errors.map((error) => error.message).join('. '));
        asked.push(filters);
      }
      if (args.list !== undefined) {
        if (!isWorkList(args.list)) throw new McpError(`There is no list called "${args.list}" — one of: ${WORK_LISTS.join(', ')}`);
        asked.push(workList(args.list));
        where.push(`NOT EXISTS (SELECT 1 FROM states s WHERE s.id = t.state_id AND s.deleted_at IS NULL AND s.group_key IN ('completed', 'cancelled'))`);
      }
      // An archived project is put away; its tasks are there for whoever names it.
      if (!project) {
        where.push(`NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = t.project_id AND p.archived = 1 AND p.id NOT IN (SELECT value FROM json_each(?)))`);
        params.push(JSON.stringify(asked.flatMap((filters) => filters.project ?? [])));
      }
      const holds = asked.map((filters) => viewFilter(filters, viewLookup(workspaceId, ctx.auth.userId, filters)));

      // In the query, not after it: a LIMIT spent on hidden rows returns a short or empty list.
      where.push(`t.project_id IN (${visibleProjectsSql()})`);
      params.push(workspaceId, ctx.auth.userId);
      const limit = limitOf(args.limit, 50, 200);
      // Counted here rather than by a LIMIT, which would count rows the filters have yet to turn down.
      const found: Row[] = [];
      for (const row of each<Row>(`SELECT t.* FROM tasks t WHERE ${where.join(' AND ')} ORDER BY t.updated_at DESC`, ...params)) {
        const task = holds.length ? serialize('task', row) as unknown as Task : null;
        if (task && !holds.every((inView) => inView(task))) continue;
        found.push(row);
        // A ready list has an order of its own, which is known when all of it is.
        if (found.length === limit && args.list === undefined) break;
      }
      if (isWorkList(args.list)) found.sort(workListOrder(args.list) as unknown as (a: Row, b: Row) => number);
      return found.slice(0, limit).map(taskView);
    },
  },
  {
    name: 'get_task',
    title: 'Get task',
    description: 'Full detail for one task: description, comments, sub-tasks, relations and recent activity.',
    readOnly: true,
    schema: {
      type: 'object',
      required: ['task'],
      properties: { task: { type: 'string', description: 'Task id or identifier like KOL-42' }, workspace_id: { type: 'string' } },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      const task = findTask(String(args.task), workspaceId, ctx);
      return {
        ...taskView(task),
        // Read here because this is what an assistant has just opened when it
        // starts on the work; the pull request comes hours later, from memory.
        pull_request: `Write ${task.identifier} into the title or description of the pull request, so that ${
          mergeMoves(task) ? 'merging it moves this task' : 'whoever reads it finds this task'}.`,
        description: task.description,
        created_at: task.created_at,
        completed_at: task.completed_at,
        project: get<Row>(`SELECT id, key, name FROM projects WHERE id = ?`, task.project_id),
        reviewer: task.reviewer_id ? get<Row>(`SELECT id, name FROM users WHERE id = ?`, task.reviewer_id) ?? null : null,
        // The fields the project asks — its own and the ones shared with it.
        fields: all<Row>(
          `SELECT f.id, f.name, f.kind, v.value
             FROM custom_fields f
             LEFT JOIN field_values v ON v.field_id = f.id AND v.task_id = ? AND v.deleted_at IS NULL
            WHERE f.workspace_id = ? AND ${coversProjectSql('f')} AND f.deleted_at IS NULL AND f.archived = 0
            ORDER BY f.sort_order`,
          task.id, workspaceId, task.project_id, task.project_id,
        )
          .map((field) => ({ name: field.name, kind: field.kind, value: readFieldValue(field.kind, field.value) })),
        subtasks: all<Row>(`SELECT * FROM tasks WHERE parent_id = ? AND deleted_at IS NULL`, task.id)
          .filter((part) => canSeeProject(ctx.auth.userId, String(part.project_id))).map(taskView),
        // Both directions, as the task detail shows them, and only far ends the caller may see.
        relations: [
          ...all<Row>(
            `SELECT r.kind, t.id, t.identifier, t.title FROM task_relations r JOIN tasks t ON t.id = r.related_task_id
              WHERE r.task_id = ? AND r.deleted_at IS NULL AND t.deleted_at IS NULL
                AND t.project_id IN (${visibleProjectsSql()})`, task.id, workspaceId, ctx.auth.userId,
          ),
          ...all<Row>(
            `SELECT r.kind, t.id, t.identifier, t.title FROM task_relations r JOIN tasks t ON t.id = r.task_id
              WHERE r.related_task_id = ? AND r.deleted_at IS NULL AND t.deleted_at IS NULL
                AND t.project_id IN (${visibleProjectsSql()})`, task.id, workspaceId, ctx.auth.userId,
          ).map((row) => ({ ...row, kind: INVERSE_RELATION[row.kind as RelationKind] ?? row.kind })),
        ],
        comments: all<Row>(
          `SELECT c.id, c.body, c.created_at, u.name AS author FROM comments c LEFT JOIN users u ON u.id = c.author_id
            WHERE c.task_id = ? AND c.deleted_at IS NULL ORDER BY c.created_at`, task.id,
        ),
        /*
         * What is attached, which is how anybody learns there is an image here.
         *
         * `get_attachment` can hand over the picture, and a tool nothing points
         * at is a tool nobody calls: this said "full detail for one task" and
         * left the files out, so an assistant reading a task saw a description
         * mentioning "the mockup" and no reason to believe there was one. Four
         * columns and a URL, not the bytes — asking for those is a second call
         * on purpose, since most tasks are read without anybody wanting them.
         *
         * `task_id` only, which is the same set `list_attachments` answers for
         * a task. The two disagreeing about what is on a task would be worse
         * than either being incomplete.
         */
        attachments: all<Row>(
          `SELECT id, name, mime, size, width, height, url FROM attachments
            WHERE task_id = ? AND deleted_at IS NULL ORDER BY created_at`, task.id,
        ),
        activity: all<Row>(
          `SELECT verb, field, old_value, new_value, created_at, actor_id FROM activities
            WHERE task_id = ? ORDER BY created_at DESC LIMIT 20`, task.id,
        ).map((line) => { const { project_id: _where, ...said } = lineFor(ctx.auth.userId, line); return said; }),
      };
    },
  },
  {
    name: 'create_task',
    title: 'Create task',
    description: 'File a new task. Returns the created task including its identifier, and a `note` when nobody is assigned to it.',
    schema: {
      // Neither is required on its own: `quick_add` can carry both the title
      // and — through `#KEY` — the project. One of the two has to say which.
      type: 'object',
      required: [],
      properties: {
        project: { type: 'string', description: 'Project id, key or name. Required unless quick_add names one with #KEY' },
        title: { type: 'string', description: 'Required unless quick_add is given' },
        /**
         * Opt-in, and deliberately not applied to `title` on its own.
         *
         * A tool with a schema should mean what the schema says: an assistant
         * that writes "Discuss with @ada" as a title means those words, and a
         * parser that quietly removed them and assigned the task would be a
         * surprise nobody asked for. This is for the other case — relaying a
         * line a person actually typed, sigils and all.
         */
        quick_add: {
          type: 'string',
          description: 'A one-line task in quick-add syntax, e.g. "Redraw the empty state !high @ada #WEB *design due:friday". Overrides title, priority, assignees, labels and due_date where it names them. Use `title` for an ordinary title, even one containing @ or #.',
        },
        description: { type: 'string', description: 'Markdown' },
        state: { type: 'string' },
        priority: { type: 'string', enum: [...PRIORITIES] },
        assignees: { type: 'array', items: { type: 'string' }, description: 'User ids, emails or names' },
        labels: { type: 'array', items: { type: 'string' }, description: 'Label names; unknown ones are created' },
        due_date: { type: 'string', description: 'YYYY-MM-DD' },
        estimate: { type: 'number' },
        parent: { type: 'string', description: 'Parent task id or identifier' },
        cycle: { type: 'string' },
        module: { type: 'string', description: 'Module id or name' },
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      const row = fileTask(args, workspaceId, ctx, str(args.project));
      return filed([row], ctx.auth.userId)[0];
    },
  },
  {
    /**
     * File many tasks in one call.
     *
     * The point is not the round trips — it is that a plan arrives as a plan.
     * Twenty separate `create_task` calls can fail on the eleventh and leave
     * ten tasks behind that nobody asked for on their own, and an assistant
     * that then retries the whole list makes ten more. So the whole batch is
     * one transaction: every task or none.
     *
     * Each entry takes what `create_task` takes, through the same code, so a
     * batch cannot quietly follow different rules from a single call. `project`
     * names the project once; an entry may still override it, which is how one
     * call files a feature into WEB and its infrastructure work into OPS.
     */
    name: 'create_tasks_batch',
    title: 'Create several tasks',
    description: 'File a list of tasks in one call, as one transaction — if any entry is rejected, none of them are created. Each entry takes the same fields as create_task. Use this for a plan or a checklist rather than calling create_task repeatedly.',
    schema: {
      type: 'object',
      required: ['tasks'],
      properties: {
        project: { type: 'string', description: 'Project for every task that does not name its own' },
        tasks: {
          type: 'array',
          minItems: 1,
          maxItems: 100,
          description: 'Up to 100. Each entry takes the fields create_task takes.',
          items: {
            type: 'object',
            properties: {
              project: { type: 'string', description: 'Overrides the call-level project' },
              title: { type: 'string' },
              quick_add: { type: 'string', description: 'One-line quick-add syntax; see create_task' },
              description: { type: 'string' },
              state: { type: 'string' },
              priority: { type: 'string', enum: [...PRIORITIES] },
              assignees: { type: 'array', items: { type: 'string' } },
              labels: { type: 'array', items: { type: 'string' } },
              due_date: { type: 'string', description: 'YYYY-MM-DD' },
              estimate: { type: 'number' },
              parent: { type: 'string', description: 'Parent task id or identifier' },
              cycle: { type: 'string' },
              module: { type: 'string' },
            },
          },
        },
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      const entries = Array.isArray(args.tasks) ? args.tasks : null;
      if (!entries?.length) throw new McpError('`tasks` must be a non-empty array', -32602);
      // A cap rather than a stream. Everything here is one synchronous
      // transaction, and a runaway list would hold the write lock for as long
      // as it took — with the rest of the workspace waiting behind it.
      if (entries.length > 100) {
        throw new McpError(`${entries.length} tasks in one call is too many — 100 at a time`, -32602);
      }

      const fallback = str(args.project);
      // `tx` rolls back on a throw, so a rejected entry takes the whole batch
      // with it — and so do the webhooks and pushes of the early entries, which
      // wait for the commit instead of announcing tasks that end up never
      // existing. See `afterCommit` in platform/db.
      const order = new Map<string, { prev: string | null; bound: string | null }>();
      const rows = tx(() => entries.map((entry, index) => {
        if (!entry || typeof entry !== 'object') {
          throw new McpError(`tasks[${index}] is not an object`, -32602);
        }
        try {
          return fileTask(entry as Record<string, any>, workspaceId, ctx, fallback, order);
        } catch (error) {
          // Which one failed, out of a hundred. Without the index this reads
          // as "a task needs a title" against a list nobody can point at.
          const detail = error instanceof Error ? error.message : String(error);
          throw new McpError(`tasks[${index}]: ${detail}`, error instanceof McpError ? error.code : -32602);
        }
      }));

      const visible = rows.filter((row) => canSeeProject(ctx.auth.userId, String(row.project_id)));
      return { created: rows.length, tasks: rows.map((row) => (visible.includes(row) ? taskView(row) : carriedOff(row))), ...nobodyOn(visible) };
    },
  },
  {
    name: 'update_task',
    title: 'Update task',
    description: 'Change any field of a task: title, description, state, priority, assignees, reviewer, dates, cycle, module, parent — and the project it is filed in.',
    schema: {
      type: 'object',
      required: ['task'],
      properties: {
        task: { type: 'string' },
        project: {
          type: 'string',
          description: 'File the task under another project — id, key or name. It lands in the column that means the same there (the one by the same name, where several do), keeps the workspace\'s labels and any the destination has by the same word, keeps a cycle or module that covers the destination and loses one that does not, its sub-tasks follow it, and its identifier does not change. Its custom-field answers come along: kept when the destination asks the same field, copied into the destination\'s field of the same name and kind, and otherwise the field is extended to the destination.',
        },
        title: { type: 'string' },
        description: { type: 'string' },
        state: { type: 'string' },
        priority: { type: 'string', enum: [...PRIORITIES] },
        assignees: { type: 'array', items: { type: 'string' } },
        reviewer: {
          type: ['string', 'null'],
          description: 'The one person asked to look at it — user id, email or name — or null for nobody. They are told, and it waits in their `my_work` while the task is in a review column.',
        },
        labels: { type: 'array', items: { type: 'string' } },
        due_date: { type: ['string', 'null'] },
        start_date: { type: ['string', 'null'] },
        estimate: { type: ['number', 'null'] },
        cycle: { type: ['string', 'null'] },
        module: { type: ['string', 'null'], description: 'Module id or name, or null to take it out of one' },
        archived: { type: 'boolean' },
        fields: {
          type: 'object',
          description: "The project's own fields, by name — e.g. {\"Severity\": \"Major\"}. Null clears one.",
          additionalProperties: true,
        },
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      const task = findTask(String(args.task), workspaceId, ctx);
      /**
       * The destination, resolved before anything else is.
       *
       * Everything project-scoped in this call has to be read against the
       * project the task is *going to*, not the one it is leaving:
       * `update_task(task, {project: 'API', state: 'Doing'})` means the API
       * project's "Doing", and resolving it against the old project either
       * finds the wrong column or refuses a name that does exist. The move and
       * the fields arrive in one call because that is one edit to whoever is
       * making it.
       */
      const destination = args.project === undefined
        ? undefined
        : findProject(String(args.project), workspaceId, ctx);
      // A container holds projects, not tasks. The write path refuses this as
      // well — through `forced`, which an assistant would read as success.
      if (destination && Number(destination.is_container ?? 0) === 1) {
        throw new McpError(`${destination.name} is a container — it holds projects, not tasks`);
      }
      const scope = String(destination?.id ?? task.project_id);
      const patch: Record<string, unknown> = {};
      if (destination && destination.id !== task.project_id) patch.project_id = destination.id;
      if (args.title !== undefined) patch.title = String(args.title);
      if (args.description !== undefined) patch.description = args.description;
      if (args.priority !== undefined) patch.priority = args.priority;
      // `isoDay` maps null to null, so clearing still works; what it refuses
      // is a date the app's string comparisons would silently mis-sort.
      if (args.due_date !== undefined) patch.due_date = isoDay(args.due_date, 'due_date');
      if (args.start_date !== undefined) patch.start_date = args.start_date;
      if (args.estimate !== undefined) patch.estimate = args.estimate;
      // Refused rather than coerced: "false" is truthy, and a non-list read as [] clears the field.
      if (args.archived !== undefined) {
        if (typeof args.archived !== 'boolean') throw new McpError('`archived` must be true or false');
        patch.archived = args.archived ? 1 : 0;
      }
      if (args.assignees !== undefined) {
        if (!Array.isArray(args.assignees) || args.assignees.some((ref: unknown) => typeof ref !== 'string')) {
          throw new McpError('`assignees` must be a list of user ids, emails or names');
        }
        patch.assignees = args.assignees.map((ref: string) => String(findMember(ref, workspaceId).id));
      }
      if (args.reviewer !== undefined) {
        patch.reviewer_id = args.reviewer === null || args.reviewer === '' ? null : String(findMember(String(args.reviewer), workspaceId).id);
      }
      if (args.labels !== undefined) {
        if (!Array.isArray(args.labels)) throw new McpError('`labels` must be a list of label names or ids');
        patch.labels = resolveLabels(workspaceId, scope, args.labels, ctx);
      }
      if (args.state !== undefined) {
        const state = resolveState(scope, String(args.state));
        if (!state) throw new McpError(`No state matching "${args.state}" in this project`);
        patch.state_id = state.id;
      }
      if (args.module !== undefined) {
        patch.module_id = args.module === null ? null : String(findModule(String(args.module), workspaceId, ctx).id);
      }
      if (args.cycle !== undefined) {
        if (args.cycle === null) patch.cycle_id = null;
        else {
          const cycle = resolveCycle(workspaceId, String(args.cycle), scope);
          if (!cycle) throw new McpError(`No cycle matching "${args.cycle}" covers this project`);
          patch.cycle_id = cycle.id;
        }
      }
      const { row } = writeEntity('task', task.id, patch, writeOpts(workspaceId, ctx));
      if (args.fields && typeof args.fields === 'object') writeCustomFields(row, args.fields, workspaceId, ctx);
      return taskView(row);
    },
  },
  {
    name: 'delete_task',
    title: 'Delete task',
    description: 'Soft-delete a task. It disappears from every client but stays recoverable in the database.',
    destructive: true,
    schema: { type: 'object', required: ['task'], properties: { task: { type: 'string' }, workspace_id: { type: 'string' } } },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      const task = findTask(String(args.task), workspaceId, ctx);
      deleteEntity('task', task.id, writeOpts(workspaceId, ctx));
      return { deleted: task.identifier };
    },
  },
  {
    name: 'comment_task',
    title: 'Comment on a task',
    description: 'Add a markdown comment; assignees and subscribers get a notification.',
    schema: {
      type: 'object',
      required: ['task', 'body'],
      properties: { task: { type: 'string' }, body: { type: 'string' }, workspace_id: { type: 'string' } },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      const task = findTask(String(args.task), workspaceId, ctx);
      const { row } = writeEntity('comment', uid(), {
        workspace_id: workspaceId, task_id: task.id, body: String(args.body), author_id: ctx.auth.userId,
      }, writeOpts(workspaceId, ctx));
      return { id: row.id, task: task.identifier, created_at: row.created_at };
    },
  },
  {
    /**
     * Link two tasks.
     *
     * One row, one direction. The interface derives the other side when it
     * reads — a `blocks` row shows as "blocked by" on the task at the far end —
     * so writing both directions would show every link twice and let the two
     * halves disagree the moment one is deleted.
     *
     * `blocks` is load-bearing beyond the task detail: the planner and the
     * Gantt chart schedule from it, so a loop there is not a cosmetic mistake.
     * There is no guard on the pair anywhere else in the server, because until
     * now the only way to make one was by hand in the interface, one link at a
     * time, looking at both tasks. An assistant working from a list can build a
     * ten-task ring without ever seeing it, so the check lives here.
     */
    name: 'create_task_relation',
    title: 'Link two tasks',
    description: 'Relate two tasks: blocks, blocked_by, relates_to, duplicates or duplicated_by. One row is written; the other task shows the mirror image automatically. blocked_by is stored as the equivalent blocks row, which is the direction everything that schedules reads.',
    schema: {
      type: 'object',
      required: ['source_task', 'target_task', 'type'],
      properties: {
        source_task: { type: 'string', description: 'Task id or identifier, e.g. WEB-12' },
        target_task: { type: 'string', description: 'Task id or identifier' },
        type: {
          type: 'string',
          enum: [...RELATION_KINDS],
          description: 'Read as "source <type> target": WEB-1 blocks WEB-2 means WEB-2 waits for WEB-1',
        },
        lag: {
          type: 'integer',
          minimum: 0,
          maximum: 365,
          description: 'Working days the target waits after the source finishes. Only meaningful for `blocks`, and only the blocker owns it.',
        },
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      const first = findTask(String(args.source_task), workspaceId, ctx);
      const second = findTask(String(args.target_task), workspaceId, ctx);

      if (first.id === second.id) throw new McpError('A task cannot be related to itself');

      // `duplicate` is not one of the five, and is the obvious thing to reach
      // for. Naming the alternatives beats "invalid enum value".
      const asked = String(args.type ?? '').toLowerCase();
      let kind = (asked === 'duplicate' ? 'duplicates' : asked) as RelationKind;
      if (!RELATION_KINDS.includes(kind)) {
        throw new McpError(`Unknown relation ${args.type}. One of: ${RELATION_KINDS.join(', ')}`);
      }

      /*
       * `blocked_by` is stored as the flipped `blocks` row.
       *
       * The two spellings are one statement, but only one of them is read by
       * everything that schedules: the planner, the Gantt chart and the
       * server-side cascade all filter `kind = 'blocks'`. A `blocked_by` row
       * stored verbatim *displayed* correctly — the task detail derives the
       * mirror image — and drew no edge and cascaded nothing, while this tool's
       * own description promised scheduling. The importer has always normalised
       * this way (`import.ts`), so this is joining a convention, not adding
       * one. It also lets `lag` mean something: after the flip the blocker owns
       * the row, which is the side lag lives on.
       */
      let [source, target] = [first, second];
      if (kind === 'blocked_by') {
        [source, target] = [second, first];
        kind = 'blocks';
      }

      // Already linked, in either direction, counting the mirror image: a
      // `blocks` row from A to B and a `blocked_by` row from B to A are the
      // same statement, and both would be drawn.
      const mirror = INVERSE_RELATION[kind];
      const existing = get<Row>(
        `SELECT * FROM task_relations
          WHERE workspace_id = ? AND deleted_at IS NULL
            AND ((task_id = ? AND related_task_id = ? AND kind = ?)
              OR (task_id = ? AND related_task_id = ? AND kind = ?))
          LIMIT 1`,
        workspaceId, source.id, target.id, kind, target.id, source.id, mirror,
      );
      if (existing) {
        return { id: String(existing.id), kind: String(existing.kind), already: true,
          source: source.identifier, target: target.identifier };
      }

      if (kind === 'blocks' && blockingLoop(workspaceId, source, target, kind)) {
        throw new McpError(
          `${source.identifier} and ${target.identifier} would block each other in a circle, and nothing in that circle could ever start`,
        );
      }

      const { row } = writeEntity('relation', uid(), {
        workspace_id: workspaceId,
        task_id: source.id,
        related_task_id: target.id,
        kind,
        // `NOT NULL DEFAULT 0`, and clamped to the same 0–365 whole days the
        // interface allows. Negative would be a lead time — "may start before
        // its blocker ends" — which is the one rule the scheduler exists to
        // keep, and a fractional working day means nothing to it.
        lag: kind === 'blocks' && typeof args.lag === 'number'
          ? Math.max(0, Math.min(365, Math.round(args.lag)))
          : 0,
      }, writeOpts(workspaceId, ctx));

      return {
        id: String(row.id),
        kind,
        lag: Number(row.lag ?? 0),
        source: { id: String(source.id), identifier: source.identifier, title: source.title },
        target: { id: String(target.id), identifier: target.identifier, title: target.title },
      };
    },
  },
  {
    name: 'my_work',
    title: 'My work',
    description:
      'Everything assigned to the token owner across the workspace, split into overdue, today, upcoming and unscheduled — '
      + 'soonest due first, then the more urgent. `project` narrows to one project, `only` returns one of the four lists, '
      + 'and `flat` returns them as one list in that order, which is the dashboard\'s "my open tasks". A fifth list, `review`, is '
      + 'what others have asked them to look at, longest waiting first.',
    readOnly: true,
    schema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Only tasks in this project, by key, id or name' },
        only: { type: 'string', enum: [...MY_WORK_LISTS], description: 'Only this one of the lists' },
        flat: { type: 'boolean', description: 'One list of what they are on, soonest due first and undated last, instead of four' },
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      const visible = visibleProjectIds(ctx.auth.userId, workspaceId);
      const project = str(args.project) ? String(findProject(String(args.project), workspaceId, ctx).id) : null;
      const only = str(args.only);
      if (only && !(MY_WORK_LISTS as readonly string[]).includes(only)) throw new McpError(`only must be one of: ${MY_WORK_LISTS.join(', ')}`);
      // The query narrows; the order is `byDueDate`, the dashboard's, so a tile
      // read through this tool comes back in the lines the tile draws.
      const rows = all<Row>(
        `SELECT t.* FROM tasks t JOIN states s ON s.id = t.state_id
          WHERE t.workspace_id = ? AND t.deleted_at IS NULL AND t.archived = 0
            AND s.group_key NOT IN ('completed','cancelled')
            AND EXISTS (SELECT 1 FROM json_each(t.assignees) WHERE json_each.value = ?)`,
        workspaceId, ctx.auth.userId,
      ).filter((t) => visible.has(t.project_id) && (!project || t.project_id === project))
        .sort((a, b) => byDueDate(a as never, b as never))
        .map(taskView);
      if (args.flat) return { tasks: rows, total: rows.length };
      const today = todayFor(ctx.auth.userId);
      const lists = {
        overdue: rows.filter((t) => t.due_date && t.due_date < today),
        today: rows.filter((t) => t.due_date === today),
        upcoming: rows.filter((t) => t.due_date && t.due_date > today),
        unscheduled: rows.filter((t) => !t.due_date),
        review: reviewsFor(ctx.auth.userId, workspaceId, (task) => visible.has(task.project_id) && (!project || task.project_id === project)),
      };
      return only ? { [only]: lists[only as keyof typeof lists] } : lists;
    },
  },

  /* --------------------------------------------------------------- rates --
   *
   * Four tools over what an hour is worth. Every one of them is refused for
   * anybody below admin — a rate is close enough to somebody's pay that the
   * restriction has to hold on every door, and a total is a rate anybody can
   * divide back out.
   */
];
