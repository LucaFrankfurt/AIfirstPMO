/**
 * What an incoming hook does with what it is sent.
 *
 * Two things, side by side. The commits in it are read here, with nothing to
 * set up: a message that says `fixes WEB-12` should reach WEB-12. What arrives
 * is somebody else's JSON, so nothing is trusted: only commit messages and the
 * branch are read, only task identifiers are taken out of them, and the most
 * that can happen is a comment and a move to a Done column. And the rules that
 * wait on this address are told, a pull request in one shape whoever hosts it;
 * what they make of it is theirs (`automation/calls.ts`).
 *
 * Both are **announced**. They are written as the server, because the guards
 * written for people do not apply to a machine nobody signed in — but a commit
 * that finishes a task is news like any other: the trail names the hook, the
 * people on the task are told, and the rules and outgoing hooks that wait for
 * a finished task hear it. It used to be written in silence, so a task was done
 * and nothing that follows from a task being done had happened.
 */
import { createHash } from 'node:crypto';
import type { HookResult, Task } from '@kolibri/shared';
import { all, get, run, tx, type Row } from '../../kernel/platform/db/index.ts';
import { uid } from '../../kernel/platform/ids.ts';
import { serverClock } from '../../kernel/write-path/bootstrap.ts';
import { parseIds, quote, withCause, writeEntity } from '../../kernel/write-path/repo.ts';
import { hearCall } from '../../modules/automation/calls.ts';
import { chainFromOutside, type Chain } from '../../modules/automation/engine.ts';
import { REFERENCE } from '../../modules/work/named.ts';
import { keptOut } from '../../modules/work/rules/work.ts';
import { noteCall } from './inbox.ts';
import { pullRequestIn } from './pulls.ts';
import { noteOnHook } from './webhooks.ts';

/** The words that mean "and it is done", in the two languages this speaks. */
const CLOSING = /\b(fix|fixes|fixed|close|closes|closed|resolve|resolves|resolved|erledigt|schließt|schliesst|behebt)\b/i;

interface Commit {
  message: string;
  url?: string;
  author?: string;
}

/**
 * The commits in a push, from GitHub, GitLab or anybody willing to send the
 * same three fields. Deliberately shallow: this reads what it recognises and
 * ignores the rest of somebody else's payload.
 */
function commitsIn(body: any): Commit[] {
  const raw = Array.isArray(body?.commits) ? body.commits : [];
  return raw
    .map((commit: any) => ({
      message: String(commit?.message ?? commit?.title ?? ''),
      url: typeof commit?.url === 'string' ? commit.url : undefined,
      author: String(commit?.author?.name ?? commit?.author?.username ?? commit?.author_name ?? '') || undefined,
    }))
    .filter((commit: Commit) => commit.message.trim());
}

/**
 * Whether these commits are where finished work ends up.
 *
 * "fixes WEB-12" on a feature branch is a promise: the work is finished when it
 * is merged, and closing the task on the first push skipped the review it was
 * written for. GitHub names the repository's main branch in every push, GitLab
 * under `project`. A sender that says nothing about branches — a script with
 * three fields — has only the one kind of push, and it counts.
 */
function onMainBranch(body: any): boolean {
  const main = body?.repository?.default_branch ?? body?.project?.default_branch;
  if (typeof main !== 'string' || !main || typeof body?.ref !== 'string') return true;
  return body.ref === `refs/heads/${main}`;
}

/* ------------------------------------------------------ the same one twice */

/** How long an identical body with no id of its own counts as the same delivery. */
const SAME_BODY_MS = 10 * 60_000;
/** How long an id is remembered: somebody presses "Redeliver" on last week's push, not on last year's. */
const SAME_ID_MS = 30 * 86_400_000;

const bodyKey = (raw: Buffer): string => `body:${createHash('sha256').update(raw).digest('base64url')}`;

/**
 * What tells this delivery from the next one.
 *
 * Whatever id the sender put on it, and the body itself where there is none.
 * GitLab's event id is the exception: it is shared by every event one webhook
 * sets off from inside another, so on its own it would swallow the second of
 * two different ones. With the body beside it, only the same one twice matches.
 */
export function deliveryKey(headers: Record<string, unknown>, raw: Buffer): string {
  for (const name of ['x-github-delivery', 'webhook-id', 'idempotency-key']) {
    const id = String(headers[name] ?? '').trim();
    if (id) return `id:${name}:${id.slice(0, 200)}`;
  }
  const event = String(headers['x-gitlab-event-uuid'] ?? '').trim();
  return event ? `id:gitlab:${event.slice(0, 200)}:${bodyKey(raw)}` : bodyKey(raw);
}

const forgottenAt = (delivery: string, now: number): number =>
  now - (delivery.startsWith('id:') ? SAME_ID_MS : SAME_BODY_MS);

function actedOn(hookId: string, delivery: string, now: number): boolean {
  return !!get(
    `SELECT 1 AS found FROM webhook_arrivals WHERE webhook_id = ? AND delivery = ? AND arrived_at > ?`,
    hookId, delivery, forgottenAt(delivery, now),
  );
}

/** Drop what is too old to be sent again. On the hourly sweep. */
export function pruneArrivals(now = Date.now()): number {
  return Number(run(
    `DELETE FROM webhook_arrivals WHERE arrived_at <= CASE WHEN delivery LIKE 'id:%' THEN ? ELSE ? END`,
    now - SAME_ID_MS, now - SAME_BODY_MS,
  ).changes ?? 0);
}

/* ----------------------------------------------------------- the arrival */

/** What the request said beside its body. */
export interface Arrival {
  /** `x-kolibri-chain`, where the sender passes on what it is answering. */
  chain?: string | null;
  /** What the sender calls this kind of event. */
  event?: string | null;
}

/**
 * Act on one delivery, all of it or none, and write on the hook what came of it.
 *
 * One transaction, so a failure halfway leaves nothing behind — including the
 * note that this delivery was dealt with — and the sender's own retry finds the
 * same work still to do.
 */
export function receive(hook: Row, body: unknown, delivery: string, now = Date.now(), arrival: Arrival = {}): HookResult {
  const name = String(hook.name ?? '').trim();
  const chain = chainFromOutside(arrival.chain);
  return withCause({ door: 'hook', ref: String(hook.id), name: name || null, chain }, () => tx(() => {
    const again = actedOn(String(hook.id), delivery, now);
    const result: HookResult = again ? { outcome: 'repeat', linked: 0, closed: 0, held: 0 } : readPush(hook, body, chain);
    // The same id is the same delivery. The same bytes may be the same monitor
    // down for the second time, and a rule that keeps things apart by a key can tell.
    const rules = again && delivery.startsWith('id:') ? []
      : hearCall({ hook, body, pull: pullRequestIn(body), chain, repeat: again });
    const did = rules.filter((answer) => answer.skipped === '').length;
    if (did) result.rules = did;
    else if (rules.length) result.asked = rules.length;
    if (did && again) result.outcome = 'done';
    if (result.linked || result.closed || did) {
      run(`INSERT OR REPLACE INTO webhook_arrivals (webhook_id, delivery, arrived_at) VALUES (?, ?, ?)`,
        hook.id, delivery, now);
    }
    noteCall(hook, { event: arrival.event ?? null, body, result, rules, at: now });
    noteOnHook(hook.id, 'last_received_at', { last_result: JSON.stringify(result) });
    return result;
  }));
}

function readPush(hook: Row, body: unknown, chain: Chain): HookResult {
  const result: HookResult = { outcome: 'no-commits', linked: 0, closed: 0, held: 0 };
  const commits = commitsIn(body);
  if (!commits.length) return result;
  const closes = onMainBranch(body);

  const opts = () => ({
    workspaceId: String(hook.workspace_id),
    // Whoever set the hook up. One from before `created_by` has nobody, and
    // then it is the server — the same name the roadmap's own rule writes under.
    actorId: String(hook.created_by || 'system'),
    hlc: serverClock.now(),
    system: true as const,
    announce: true as const,
  });

  // Only tasks this hook is allowed to touch: its project, or the workspace.
  const byIdentifier = new Map(all<Row>(
    `SELECT t.id, t.identifier, t.project_id, s.group_key AS state_group
       FROM tasks t LEFT JOIN states s ON s.id = t.state_id
      WHERE ${hook.project_id ? 't.project_id' : 't.workspace_id'} = ? AND t.deleted_at IS NULL`,
    hook.project_id ?? hook.workspace_id,
  ).map((task) => [String(task.identifier).toUpperCase(), task]));

  const seen = new Set<string>();
  const finished = new Set<string>();
  let named = false;

  for (const commit of commits) {
    // One chain for the push, and for each commit the room one change has.
    chain.writes = 0;
    const first = commit.message.split('\n')[0];
    for (const match of commit.message.matchAll(REFERENCE)) {
      const task = byIdentifier.get(`${match[1].toUpperCase()}-${match[2]}`);
      if (!task) continue;

      named = true;

      // One comment per task per commit, however often it is named. And a
      // commit reaches the main branch a second time, with the merge: it is on
      // the task already, and what is new then is only that it counts.
      const key = `${task.id}:${commit.url ?? first}`;
      if (!seen.has(key) && !alreadyThere(String(task.id), commit.url)) {
        writeEntity('comment', uid(), {
          workspace_id: hook.workspace_id,
          task_id: task.id,
          author_id: hook.created_by ?? null,
          // The handles in a commit are the code host's, not ours.
          body: quote(String(hook.workspace_id), `**${commit.author ? `${commit.author} ` : ''}committed**: ${first}`)
            + (commit.url ? `\n\n${commit.url}` : ''),
        }, opts());
        result.linked++;
      }
      seen.add(key);

      // "fixes WEB-12" moves it; a bare mention only links. Asked of every
      // mention, not of the first: "WEB-12 add a limit … fixes WEB-12" is the
      // usual way to write one, and it never closed anything.
      const before = commit.message.slice(0, match.index ?? 0);
      if (!CLOSING.test(before.slice(-30))) continue;
      if (task.state_group === 'completed' || finished.has(String(task.id))) continue;
      const done = get<Row>(
        `SELECT id FROM states WHERE project_id = ? AND group_key = 'completed' AND deleted_at IS NULL ORDER BY sort_order LIMIT 1`,
        task.project_id,
      );
      if (!done) continue;
      finished.add(String(task.id));
      if (!closes) { result.held++; continue; }
      // The column asks a commit what it asks a card. The comment is there
      // either way, so whoever has the task sees that the work is in.
      const whole = get<Row>(`SELECT * FROM tasks WHERE id = ?`, task.id)!;
      if (keptOut(String(done.id), { ...whole, assignees: parseIds(whole.assignees) } as unknown as Task).length) { result.kept = (result.kept ?? 0) + 1; continue; }
      writeEntity('task', String(task.id), { state_id: done.id }, opts());
      result.closed++;
    }
  }

  result.outcome = named ? 'done' : 'no-task';
  return result;
}

/** Whether this commit already left its comment here. The comment ends with the commit's address. */
const alreadyThere = (taskId: string, url: string | undefined): boolean => !!url && !!get(
  `SELECT 1 AS found FROM comments WHERE task_id = ?1 AND deleted_at IS NULL AND substr(body, -length(?2)) = ?2`,
  taskId, `\n\n${url}`,
);
