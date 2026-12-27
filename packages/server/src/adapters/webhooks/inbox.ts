/**
 * What arrived at an incoming hook, kept to be looked at.
 *
 * Whoever connects a service presses a button over there and looks here. The
 * card used to know one thing, the last arrival and how many comments it left,
 * so a call nobody was waiting for and a call that never came looked much the
 * same. Every call is a line now, with each rule that waits on the address and
 * why it did nothing.
 *
 * The body is kept for the newest call alone, so a rule can be built by
 * pointing at its fields. It is somebody else's data and may name people, so
 * it is small and it is an administrator's to read. A line and a body alike go
 * after a fortnight: long enough to look up on Monday what did nothing the week
 * before, and no longer than somebody would think it is there.
 */
import type { HookResult } from '@kolibri/shared';
import { all, get, run, type Row } from '../../kernel/platform/db/index.ts';
import { uid } from '../../kernel/platform/ids.ts';
import { canSeeProject, canSeeTask } from '../../kernel/write-path/repo.ts';
import type { CallResult } from '../../modules/automation/calls.ts';

/** How long a call is kept, its line and its body. */
const KEPT_MS = 14 * 86_400_000;
/**
 * And the most lines of one hook, whatever their age. Not a number anybody
 * should meet: a monitor that calls every twenty minutes fits its fortnight in.
 * It is for a sender that has gone wrong, whose calls would fill the disk.
 */
const MOST = 1000;
/** Answers of rules one line keeps. A call of fifty alerts is fifty, and the log of the rule has them all. */
const ANSWERS = 30;
const MAX_SAMPLE = 64 * 1024;

const word = (value: unknown): string => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, 60) : '');

/**
 * What the sender calls it, for telling the lines apart.
 *
 * Its own header where it has one, otherwise the field most senders put it in:
 * `type` at Stripe, `event` at n8n flows and here, `status` at Alertmanager and
 * Grafana. Null when it says nothing of the kind.
 */
export function kindOf(headers: Record<string, unknown>, body: unknown): string | null {
  const from = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const named = word(headers['x-github-event'] ?? headers['x-gitea-event'])
    || word(from.object_kind) || word(headers['x-gitlab-event'] ?? headers['x-event-key'])
    || word(from.event) || word(from.event_type) || word(from.type);
  const how = word(from.action) || word((from.object_attributes as { action?: unknown } | undefined)?.action) || (named ? '' : word(from.status));
  return [named, how].filter(Boolean).join(' ') || null;
}

/** The body as it is kept: whole if it is small, otherwise its shape with the long parts cut short. */
export function sampleOf(body: unknown): string | null {
  // A body can be nested deeper than it can be written out again. It has done
  // its work by now, and there is only no example of it.
  try { return written(body); } catch { return null; }
}

function written(body: unknown): string | null {
  const whole = JSON.stringify(body ?? {});
  if (Buffer.byteLength(whole) <= MAX_SAMPLE) return whole;
  const cut = JSON.stringify(body, (_key, value: unknown) => (
    typeof value === 'string' && value.length > 200 ? `${value.slice(0, 200)}…` : Array.isArray(value) ? value.slice(0, 3) : value));
  return Buffer.byteLength(cut) <= MAX_SAMPLE ? cut : null;
}

export interface Arrived { event: string | null; body: unknown; result: HookResult; rules: CallResult[]; at: number }

export function noteCall(hook: Row, { event, body, result, rules, at }: Arrived): void {
  run(`UPDATE webhook_calls SET body = NULL WHERE webhook_id = ? AND body IS NOT NULL`, hook.id);
  run(
    `INSERT INTO webhook_calls (id, workspace_id, webhook_id, received_at, event, result, body) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    uid(), hook.workspace_id, hook.id, at, event,
    JSON.stringify({ ...result, answers: rules.slice(0, ANSWERS).map(brief), more: Math.max(0, rules.length - ANSWERS) }), sampleOf(body),
  );
  run(
    `DELETE FROM webhook_calls WHERE webhook_id = ?1 AND id NOT IN (
       SELECT id FROM webhook_calls WHERE webhook_id = ?1 ORDER BY received_at DESC, rowid DESC LIMIT ?2)`,
    hook.id, MOST,
  );
}

const short = (value: unknown): unknown => (typeof value === 'string' && value.length > 120 ? `${value.slice(0, 120)}…` : value);

/** One rule's answer without the texts it wrote: which fields, not what a page of description now says. */
const brief = (answer: CallResult): CallResult => ({
  ...answer,
  ...(answer.missed ? { missed: { ...answer.missed, was: short(answer.missed.was) as string | null } } : {}),
  ...(answer.detail ? {
    detail: { ...answer.detail, changed: answer.detail.changed?.map(({ field, to }) => ({ field, from: null, to: field === 'description' ? null : short(to) })) },
  } : {}),
});

/* --------------------------------------------------------------- reading */

/**
 * The lines of one hook, as one administrator may read them.
 *
 * Running the workspace is not being in every project. A rule or a task of a
 * private one is left as "something you may not open": that it ran is no
 * secret, and what it is called is.
 */
export function callsOf(hookId: string, readerId: string, now = Date.now()): Row[] {
  return all<Row>(
    `SELECT id, received_at, event, result FROM webhook_calls WHERE webhook_id = ? AND received_at > ? ORDER BY received_at DESC, rowid DESC LIMIT ?`,
    hookId, now - KEPT_MS, MOST,
  ).map(({ result, ...line }) => {
    const { answers, more, ...counts } = JSON.parse(String(result)) as HookResult & { answers: CallResult[]; more: number };
    return { ...line, result: counts, more, answers: answers.map((answer) => forReader(answer, readerId)) };
  });
}

function forReader(answer: CallResult, readerId: string): Row {
  const rule = get<Row>(`SELECT project_id FROM automations WHERE id = ?`, answer.rule);
  const named = (id: string | null | undefined) => (id
    ? get<Row>(`SELECT id, identifier, title FROM tasks WHERE id = ? AND deleted_at IS NULL`, id) ?? null : null);
  const tasks = [answer.task, answer.created].filter(Boolean).map(String);
  // One that has left the trash cannot be asked any more, and may have been a private project's.
  const hidden = !rule || (!!rule.project_id && !canSeeProject(readerId, String(rule.project_id)))
    || tasks.some((id) => !canSeeTask(readerId, id));
  if (hidden) return { rule: null, name: null, skipped: answer.skipped, hidden: true };
  return { ...answer, hidden: false, task: named(answer.task), created: named(answer.created) };
}

/** The last call's body, for picking fields out of. Null when it was too large, or too long ago. */
export function lastSample(hookId: string, now = Date.now()): { id: string; received_at: number; body: unknown } | null {
  const row = get<Row>(
    `SELECT id, received_at, body FROM webhook_calls WHERE webhook_id = ? AND body IS NOT NULL AND received_at > ? ORDER BY received_at DESC, rowid DESC LIMIT 1`,
    hookId, now - KEPT_MS,
  );
  return row ? { id: String(row.id), received_at: Number(row.received_at), body: JSON.parse(String(row.body)) } : null;
}

/** Calls past their fortnight, and everything of a hook that has left the trash. On the hourly sweep. */
export const pruneCalls = (now = Date.now()): number => Number(run(
  `DELETE FROM webhook_calls WHERE received_at <= ? OR webhook_id NOT IN (SELECT id FROM webhooks)`, now - KEPT_MS,
).changes ?? 0);
