/**
 * Which writes become an outgoing call, and what a receiver is handed.
 *
 * `repo.ts` used to build these payloads itself — the task shape, the three
 * events a task write can be, the extra `task.moved` that fires *in addition*
 * to whichever of them did. None of that is the write path's business: it is
 * this adapter's contract with somebody else's server, and it belongs beside
 * the delivery that honours it.
 *
 * On `onCommitted`, not `onWrite`: a call that has left cannot be rolled back,
 * so inside a wrapped transaction it waits for the commit.
 */
import type { EntityName } from '@kolibri/shared';
import { all, get, type Row } from '../../kernel/platform/db/index.ts';
import { env } from '../../kernel/platform/env.ts';
import {
  displayName, onCommitted, parseIds, withCause, type Door, type WriteOpts,
} from '../../kernel/write-path/repo.ts';
import { dispatch } from './webhooks.ts';

/**
 * Tell anybody who asked that something happened.
 *
 * After the write, never before: a slow receiver must not slow down the person
 * who pressed the button, and a webhook that can fail a write is a webhook that
 * takes the app down when somebody else's endpoint dies.
 */
function fireWebhooks(
  entity: EntityName,
  row: Row,
  before: Row | undefined,
  changed: Record<string, unknown>,
  opts: WriteOpts,
): void {
  const workspaceId = String(row.workspace_id ?? opts.workspaceId);

  // Said before the early return that keeps every other event about rows which
  // still exist. A deletion is the one thing a receiver cannot find out later:
  // what it would go back and read is a tombstone.
  if (opts.op === 'delete' || row.deleted_at) {
    if (entity === 'task' && !before?.deleted_at) {
      dispatch(workspaceId, 'task.deleted', {
        id: row.id,
        identifier: row.identifier,
        title: row.title,
        project_id: row.project_id,
        ...who(opts),
      });
    }
    /*
     * The only news a receiver gets that a project's contents are gone — and
     * that is not a design choice, it is what the write path does.
     *
     * A cascade writes with `system: true`, because the server deleting rows
     * on its own behalf must not be refused by guards written for people. And
     * `afterWrite` returns before the committed listeners for a system write,
     * so **not one `task.deleted` fires for a cascaded task**. Measured, after
     * this was first documented the other way round: deleting a project with
     * two tasks, a page and a nested project produced exactly one event.
     *
     * A receiver that mirrors tasks and subscribes only to `task.deleted`
     * therefore keeps every task of a deleted project forever. Subscribing to
     * this is how it finds out, which is why the counts are on it: a receiver
     * can reconcile what it drops against what the server says went.
     *
     * One message per project, including every nested one the cascade reached,
     * rather than a list of children on the parent's. Each is then a
     * self-contained piece of news — and a hook scoped to a child project
     * hears about its own project rather than about its parent's.
     */
    if (entity === 'project' && !before?.deleted_at) {
      const since = Number(row.deleted_at ?? 0);
      const nested = all<Row>(
        `WITH RECURSIVE sub(id) AS (
             SELECT id FROM projects WHERE parent_id = ?1 AND deleted_at >= ?2
              UNION
             SELECT p.id FROM projects p JOIN sub ON p.parent_id = sub.id WHERE p.deleted_at >= ?2)
         SELECT p.id, p.key, p.name FROM projects p JOIN sub ON sub.id = p.id`,
        row.id, since,
      );
      for (const project of [row, ...nested]) {
        // What this deletion took, counted with the predicate the restore uses
        // — deleted at or after the project itself — so the tally is this
        // deletion's rather than everything the trash happens to hold.
        const took = (table: string) => Number(get<Row>(
          `SELECT count(*) AS n FROM ${table} WHERE project_id = ? AND deleted_at >= ?`, project.id, since,
        )?.n ?? 0);
        dispatch(workspaceId, 'project.deleted', {
          id: project.id,
          key: project.key,
          name: project.name,
          // Its own id, so a hook scoped to this project hears that it is gone.
          project_id: project.id,
          deleted: { tasks: took('tasks'), pages: took('pages') },
          ...who(opts),
        });
      }
    }
    return;
  }

  if (entity === 'task') {
    const state = row.state_id ? get<Row>(`SELECT name, group_key FROM states WHERE id = ?`, row.state_id) : undefined;
    const wasState = before?.state_id
      ? get<Row>(`SELECT name, group_key FROM states WHERE id = ?`, before.state_id)
      : undefined;
    const finished = state?.group_key === 'completed';
    const wasFinished = wasState?.group_key === 'completed';
    const payload = taskPayload(row, state, changed, opts);

    if (!before) dispatch(workspaceId, 'task.created', payload);
    else if (finished && !wasFinished) dispatch(workspaceId, 'task.completed', payload);
    else dispatch(workspaceId, 'task.updated', payload);

    // In *addition* to whichever of those three fired, never instead of one.
    // "When it reaches In Review" is the archetypal workflow and cannot be
    // written against `task.updated`, which does not say what it left — but a
    // hook already subscribed to `task.updated` must not go quiet because this
    // event was added underneath it.
    if (before && before.state_id !== row.state_id) {
      dispatch(workspaceId, 'task.moved', {
        ...payload,
        from: wasState ? { id: before.state_id, name: wasState.name, group: wasState.group_key } : null,
        to: state ? { id: row.state_id, name: state.name, group: state.group_key } : null,
      });
    }
    return;
  }

  if (entity === 'comment' && !before) {
    // A comment has no project of its own. This used to say so — `null` — and a
    // hook narrowed to one project therefore never heard a comment in it.
    const on = row.task_id
      ? get<Row>(`SELECT identifier, title, project_id FROM tasks WHERE id = ?`, row.task_id)
      : get<Row>(`SELECT title, project_id FROM pages WHERE id = ?`, row.page_id);
    dispatch(workspaceId, 'comment.created', {
      id: row.id, task_id: row.task_id, page_id: row.page_id, author_id: row.author_id,
      // What it was written on: the task's identifier and title, or the page's title.
      identifier: on?.identifier ?? null, title: on?.title ?? null,
      body: String(row.body ?? '').slice(0, 500), project_id: on?.project_id ?? null,
      // Where a person would go to read it, which is the task or the page — not
      // the comment, which has no screen of its own.
      url: env.publicUrl
        ? row.task_id ? `${env.publicUrl}/t/${row.task_id}`
          : row.page_id ? `${env.publicUrl}/pages/${row.page_id}` : null
        : null,
      ...who(opts),
    });
    return;
  }

  if (entity === 'page') {
    // A page fires on creation, and on an edit only when the *text* changed —
    // moving one in the tree is not news to a receiver. The body itself is not
    // sent: it is a document, and a receiver that wants it can read it.
    if (!before) {
      dispatch(workspaceId, 'page.created', {
        id: row.id, title: row.title, project_id: row.project_id, parent_id: row.parent_id ?? null,
        url: env.publicUrl ? `${env.publicUrl}/pages/${row.id}` : null,
        ...who(opts),
      });
    } else if (changed.content !== undefined) {
      dispatch(workspaceId, 'page.updated', {
        id: row.id, title: row.title, project_id: row.project_id,
        url: env.publicUrl ? `${env.publicUrl}/pages/${row.id}` : null,
        changed: Object.keys(changed),
        ...who(opts),
      });
    }
    return;
  }

  // A cycle and a module are what a report is usually *about*: the sprint that
  // ended, the milestone whose date moved. `changed` carries which fields did,
  // so a workflow can watch the one it cares about without a second call.
  if (entity === 'cycle' || entity === 'module') {
    dispatch(workspaceId, before ? `${entity}.updated` : `${entity}.created`, {
      id: row.id,
      name: row.name,
      ...scope(row),
      status: row.status ?? null,
      start_date: row.start_date ?? null,
      end_date: row.end_date ?? row.target_date ?? null,
      changed: Object.keys(changed),
      ...who(opts),
    });
    return;
  }

  if (entity === 'budget') {
    dispatch(workspaceId, before ? 'budget.updated' : 'budget.created', {
      id: row.id,
      name: row.name,
      ...scope(row),
      currency: row.currency,
      approved: Number(row.approved ?? 0),
      status: row.status ?? null,
      period_start: row.period_start ?? null,
      period_end: row.period_end ?? null,
      changed: Object.keys(changed),
      ...who(opts),
    });
    return;
  }

  // Every write, not only the first: an invoice that moves from committed to
  // paid is the event a ledger is waiting for, and correcting an amount is the
  // event an approval workflow is.
  if (entity === 'budgetActual' && !row.deleted_at) {
    const budget = get<Row>(`SELECT name, currency, project_id, projects FROM budgets WHERE id = ?`, row.budget_id);
    dispatch(workspaceId, 'budget.spent', {
      id: row.id,
      budget_id: row.budget_id,
      budget: budget?.name ?? null,
      // The budget's, for the reason a comment has its task's.
      ...scope(budget),
      line_id: row.line_id ?? null,
      description: row.description ?? '',
      category: row.category,
      amount: Number(row.amount ?? 0),
      currency: budget?.currency ?? null,
      spent_on: row.spent_on,
      stage: row.stage,
      vendor: row.vendor ?? null,
      reference: row.reference ?? null,
      changed: Object.keys(changed),
      ...who(opts),
    });
    return;
  }

  if (entity === 'timeEntry' && !before) {
    const task = row.task_id ? get<Row>(`SELECT identifier, title FROM tasks WHERE id = ?`, row.task_id) : undefined;
    dispatch(workspaceId, 'time.logged', {
      id: row.id, task_id: row.task_id, project_id: row.project_id, user_id: row.user_id,
      identifier: task?.identifier ?? null, title: task?.title ?? null,
      project: row.project_id ? get<Row>(`SELECT name FROM projects WHERE id = ?`, row.project_id)?.name ?? null : null,
      minutes: row.minutes, spent_on: row.spent_on, billable: row.billable ?? 0,
      note: String(row.note ?? '').slice(0, 200) || null,
      ...who(opts),
    });
  }
}

/**
 * Who did it, and how: the id for a workflow, the name for a chat window.
 *
 * `cause` is the half `actor` cannot say. A rule, a commit and an assistant all
 * act under somebody's name, and a receiver that writes back needs to tell a
 * change a person made from one it brought about itself — without that, two
 * systems that answer each other go on answering. `person` is said outright
 * rather than left out, so a filter can be written on it.
 */
const who = (opts: WriteOpts): { actor_id: string; actor: string; cause: { door: Door; name: string | null } } => ({
  actor_id: opts.actorId,
  actor: displayName(opts.actorId),
  cause: { door: opts.cause?.door ?? 'person', name: opts.cause?.name ?? null },
});

/**
 * Which projects a cycle, a milestone or a budget is about.
 *
 * These may be one project's own or cover a named few, and then `project_id` is
 * empty: `project_ids` names them either way, and a hook narrowed to any of
 * them hears it. Empty means the whole workspace, which is no project's news.
 */
function scope(row: Row | undefined): { project_id: string | null; project_ids: string[] } {
  const own = (row?.project_id as string | null | undefined) ?? null;
  return { project_id: own, project_ids: own ? [own] : parseIds(row?.projects) };
}

/**
 * A task as a receiver sees it.
 *
 * Wide enough that a workflow building a report does not have to call back for
 * the name of the state or the project, and no wider. The description is left
 * out because it is somebody's writing and can be six thousand characters; the
 * assignees are ids rather than names because a receiver that needs the names
 * reads them once from `/api/workspaces/:id/members` instead of being handed
 * everybody's, on every event, forever.
 *
 * `state` stays the *group* it has always been. The name arrived later and got
 * its own field rather than taking that one over, because a receiver reading
 * `state === 'completed'` today has to go on working.
 */
function taskPayload(
  row: Row,
  state: Row | undefined,
  changed: Record<string, unknown>,
  opts: WriteOpts,
): Record<string, unknown> {
  return { ...taskShape(row, state), changed: Object.keys(changed), ...who(opts) };
}

/** The half that is the task itself, for a rule that sends one on without anything having changed. */
export function taskShape(
  row: Row, state = row.state_id ? get<Row>(`SELECT name, group_key FROM states WHERE id = ?`, row.state_id) : undefined,
): Record<string, unknown> {
  const labels = parseIds(row.labels);
  return {
    id: row.id,
    identifier: row.identifier,
    title: row.title,
    project_id: row.project_id,
    project: get<Row>(`SELECT name FROM projects WHERE id = ?`, row.project_id)?.name ?? null,
    state: state?.group_key ?? null,
    state_id: row.state_id ?? null,
    state_name: state?.name ?? null,
    priority: row.priority,
    assignee_ids: parseIds(row.assignees),
    labels: labelNames(labels),
    cycle_id: row.cycle_id ?? null,
    module_id: row.module_id ?? null,
    parent_id: row.parent_id ?? null,
    estimate: row.estimate ?? null,
    start_date: row.start_date ?? null,
    due_date: row.due_date ?? null,
    completed_at: row.completed_at ?? null,
    url: env.publicUrl ? `${env.publicUrl}/t/${row.id}` : null,
  };
}

/** Labels by name, because a name is what a workflow filters on. */
function labelNames(ids: string[]): string[] {
  if (!ids.length) return [];
  return all<Row>(
    `SELECT name FROM labels WHERE id IN (${ids.map(() => '?').join(',')}) AND deleted_at IS NULL`,
    ...ids,
  ).map((row) => String(row.name));
}

/**
 * Hung off the write path by `wiring.ts`.
 *
 * Under the cause the write came with: by the time it is committed the rule
 * that made it is done, and the call has to say which run of rules it is from.
 */
export const installWebhookEvents = (): void => onCommitted((entity, row, before, changed, opts) => {
  const fire = () => fireWebhooks(entity, row, before, changed, opts);
  if (opts.cause) withCause(opts.cause, fire);
  else fire();
});
