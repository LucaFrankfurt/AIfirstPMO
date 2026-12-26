/**
 * The way out.
 *
 * Something happened, tell a machine somewhere else: everything of a kind, for
 * whoever ticked it, or one thing a rule sends (`rule-send.ts`). It is the
 * generic answer to "integrate with GitHub / Slack / whatever", and it is a
 * couple of hundred lines rather than one integration per service.
 *
 * Still fire-and-forget from the caller's side: a slow receiver must not slow
 * down the person who pressed the button, and a webhook that can fail a write
 * is a webhook that takes the app down when somebody else's endpoint dies.
 *
 * What changed is what happens after the first attempt. A dropped chat message
 * is a shrug; a dropped event is a workflow that quietly did not run, which is
 * the kind of failure nobody notices until the month is over. So every call out
 * is a row in `webhook_deliveries`, retried with a widening gap, and readable
 * afterwards — the same queue shape `email_queue` already uses, for the same
 * reason and with the same failure classification.
 */
import { createHmac } from 'node:crypto';
import type { AttachmentSubject, WebhookEvent } from '@kolibri/shared';
import { afterCommit, all, get, nextSeq, run, tx, type Row } from '../../kernel/platform/db/index.ts';
import { publish } from '../../kernel/platform/bus.ts';
import { env } from '../../kernel/platform/env.ts';
import { uid } from '../../kernel/platform/ids.ts';
import { canSeeBudget, canSeeProject, canSeeSubject, canSeeTask, currentCause, knowsCause, mayPointAt, parseIds } from '../../kernel/write-path/repo.ts';
import { localeOf } from '../../kernel/i18n/i18n.ts';
import { keyHeader, KeyUnreadable, withoutKey } from './key.ts';
import { BlockedAddress, send } from './outbound.ts';
import type { Chain } from '../../modules/automation/engine.ts';
import { chatMessage, subjectOf, type Payload } from './wording.ts';

// The list itself is in `@kolibri/shared`: the screen that offers the
// checkboxes and the code that fires them have to agree, and they used to
// agree by having been typed twice.
export { WEBHOOK_EVENTS, type WebhookEvent } from '@kolibri/shared';

const TIMEOUT_MS = 5_000;

/**
 * Five tries and then it stops.
 *
 * Long enough to sit out a deploy or a restart on the other end — the gaps are
 * 2, 4, 8 and 16 minutes — and short enough that a receiver which has been
 * gone all week is not still being called on Friday. Anything past that is not
 * a blip, and the row says so where somebody can read it.
 */
const MAX_ATTEMPTS = 5;

/** Doubling minutes, capped: the same curve the mail queue climbs. */
const backoff = (attempts: number): number => Math.min(2 ** attempts, 60) * 60_000;

/** Sent so a receiver can verify the body really came from this instance. */
export const sign = (secret: string, body: string): string =>
  `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

/**
 * Queue one event for whoever asked for it.
 *
 * The rows are written synchronously — inside the caller's transaction, if
 * there is one, so a rollback takes the queue back with the writes — and the
 * sending starts right after, off the caller's thread.
 *
 * `seenBy` is for what no project and no row below decides: a mail is read by
 * whoever may read its mailbox.
 */
export function dispatch(workspaceId: string, event: WebhookEvent, payload: Payload, seenBy?: (userId: string) => boolean): void {
  // A hook that belongs to a project goes into the trash with it, in the same
  // transaction — so by the time its deletion is announced, the one hook that
  // was about nothing else is gone. It hears this one thing still.
  const hooks = all<Row>(
    `SELECT * FROM webhooks
      WHERE workspace_id = ? AND enabled = 1 AND direction = 'out'
        AND (deleted_at IS NULL
             OR (? = 'project.deleted' AND deleted_at >= (SELECT p.deleted_at FROM projects p WHERE p.id = webhooks.project_id)))`,
    workspaceId, event,
  ).filter((hook) => String(hook.events ?? '').split(',').map((name) => name.trim()).includes(event));
  if (!hooks.length) return;

  // One project for nearly everything; several for a cycle, a milestone or a
  // budget that covers a named few.
  const projects = new Set([payload.project_id, ...parseIds(payload.project_ids)]);
  const about = JSON.stringify(Object.fromEntries(
    ['id', 'project_id', 'task_id', 'budget_id'].filter((key) => payload[key]).map((key) => [key, payload[key]]),
  ));
  for (const hook of hooks) {
    // A hook scoped to a project only hears about that project.
    if (hook.project_id && !projects.has(hook.project_id)) continue;
    // A hook hears what the administrator who made it may read; one from before `created_by` is left as it was.
    if (hook.created_by && !(mayHear(String(hook.created_by), event, payload) && (seenBy?.(String(hook.created_by)) ?? true))) continue;
    enqueue(hook, { event, body: bodyFor(hook, event, readBy(hook, payload)), subject: subjectOf(payload), about });
  }
}

/** As much of a text as a rule's own step can carry. */
const DETAILS = 4000;

/**
 * An event as the administrator behind one hook may read it.
 *
 * Most of it is the same for everybody. A figure is not, because how one is
 * written is a matter of language, and it comes as a function for that reason.
 * And three things can be about a project they are not in although the event is
 * not: what brought it about, the column a task has come from, and the others
 * of several projects a KPI or a budget covers. A hook from before anybody was
 * written down behind it is sent all of it, as it always was.
 */
function readBy(hook: Row, payload: Payload): Payload {
  const reader = hook.created_by ? String(hook.created_by) : null;
  const { details, from } = payload;
  const out: Payload = { ...payload };
  if (details !== undefined) out.details = String((typeof details === 'function' ? details(localeOf(reader)) : details) ?? '').slice(0, DETAILS) || null;
  if (!reader) return out;
  const cause = currentCause();
  if (!knowsCause(reader, cause?.door, cause?.ref)) out.cause = { ...(payload.cause as Row), name: null };
  if (from && !mayPointAt(reader, 'states', String((from as Row).id))) out.from = null;
  if (payload.project_ids) out.project_ids = parseIds(payload.project_ids).filter((id) => canSeeProject(reader, id));
  return out;
}

/** A call that is not something the workspace announces: a rule's step sent it, to the one hook it names. */
export const RULE_SENT = 'rule.sent';

/**
 * One call out, written down and on its way.
 *
 * Each goes on its own: two receivers are two conversations, and one of them
 * being slow is not a reason the other waits five seconds. And it goes once the
 * change that caused it is certain. A rule sends from inside the transaction it
 * runs in, and "Try it" takes that transaction back.
 *
 * The run of rules it is part of goes with it: see `chainFromOutside`.
 */
export function enqueue(hook: Row, call: { event: WebhookEvent | typeof RULE_SENT; body: string; subject: string; about: string }): void {
  const now = Date.now();
  const id = uid();
  const chain = currentCause()?.chain as Pick<Chain, 'id'> | undefined;
  run(
    `INSERT INTO webhook_deliveries (id, workspace_id, webhook_id, event, body, subject, about, chain_id, send_after, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, hook.workspace_id, hook.id, call.event, call.body, call.subject.slice(0, 200) || null, call.about, chain?.id ?? null, now, now,
  );
  afterCommit(() => sendInBackground(id));
}

/** The row an event's `id` names, by the event's prefix. `budget.spent` names an actual, and `rule.sent` nothing, so they are not here. */
const SUBJECT: Record<string, AttachmentSubject> = {
  task: 'task', page: 'page', comment: 'comment', project: 'project', cycle: 'cycle', module: 'module',
  budget: 'budget', kpi: 'kpi', decision: 'decision', incident: 'incident',
};

/** Whether this person may read what an event is about. */
function mayHear(userId: string, event: string, payload: Payload): boolean {
  if (event === 'project.deleted' && wentWithProject(userId, String(payload.id))) return true;
  const kind = event === 'budget.spent' ? undefined : SUBJECT[event.split('.')[0]];
  return (!kind || canSeeSubject(userId, kind, String(payload.id)))
    && (!payload.project_id || canSeeProject(userId, String(payload.project_id)))
    && (!payload.task_id || canSeeTask(userId, String(payload.task_id)))
    && (!payload.budget_id || canSeeBudget(userId, String(payload.budget_id)));
}

/**
 * Whether this person was on a project until it was deleted.
 *
 * Who is on a private project is a row in it, and the deletion takes those rows
 * too: asked afterwards, nobody ever was, and nobody's hook heard about it.
 */
const wentWithProject = (userId: string, projectId: string): boolean => !!get(
  `SELECT 1 FROM projects p
     JOIN project_members m ON m.project_id = p.id AND m.user_id = ?1 AND m.deleted_at >= p.deleted_at
     JOIN workspace_members w ON w.workspace_id = p.workspace_id AND w.user_id = ?1 AND w.deleted_at IS NULL
    WHERE p.id = ?2`,
  userId, projectId,
);

/**
 * What the message looks like on the other side.
 *
 * Slack and Discord will not read our envelope: they render one field and
 * ignore everything else. So the *transport* stays the same and only the body
 * changes — which is the whole of what "a named integration" means here, and a
 * great deal less than one client library per service.
 */
function bodyFor(hook: Row, event: WebhookEvent, payload: Payload): string {
  const format = String(hook.format ?? 'kolibri');
  return JSON.stringify(format === 'kolibri'
    ? { event, at: Date.now(), instance: env.publicUrl || null, data: payload }
    : chatMessage(hook, format, event, payload));
}

/* ------------------------------------------------------------- the sending */

/**
 * How long an attempt may hold a row before anybody else may have it.
 *
 * A claim rather than a lock: `send_after` is pushed past the request's own
 * timeout, so two passes cannot send the same delivery twice, and a process
 * that dies mid-attempt leaves a row that becomes due again by itself instead
 * of one that is held forever by a worker that no longer exists.
 */
const CLAIM_MS = TIMEOUT_MS * 3;

/**
 * Take one delivery, or find that somebody else already has it.
 *
 * The `WHERE` clause is the whole of the mutual exclusion: SQLite applies the
 * update to one row or to none, and `changes` says which happened.
 */
function claim(id: string, now: number): Row | undefined {
  const taken = run(
    `UPDATE webhook_deliveries SET send_after = ?
      WHERE id = ? AND sent_at IS NULL AND failed_at IS NULL AND send_after <= ?`,
    now + CLAIM_MS, id, now,
  );
  if (Number(taken.changes ?? 0) !== 1) return undefined;
  return get<Row>(`SELECT * FROM webhook_deliveries WHERE id = ?`, id);
}

/** One delivery, if it is still there to be had. */
async function sendOne(id: string, now = Date.now()): Promise<boolean> {
  const row = claim(id, now);
  return row ? attempt(row, now) : false;
}

// Not awaited by anyone, so a rejection (a locked database) is logged here rather than ending the process.
const sendInBackground = (id: string, now?: number): void => {
  sendOne(id, now).catch((error) => console.error('[webhooks] delivery', id, 'failed:', error));
};

/**
 * One worker pass: everything that is due, `atOnce` of them side by side.
 *
 * Called by the scheduler's hourly sweep, so a process that restarted in the
 * middle of a backoff picks the retry up again. Nothing here is exclusive with
 * a delivery being sent right now — the claim above settles that.
 *
 * Everything, rather than the first fifty: the sweep comes once an hour, and
 * now that waiting calls are no longer cut to a hundred, a restart in the
 * middle of a long outage would hand the rest out over half a day.
 */
export async function flushDeliveries(now = Date.now(), atOnce = 50): Promise<{ sent: number; failed: number }> {
  const due = all<Row>(
    `SELECT id FROM webhook_deliveries
      WHERE sent_at IS NULL AND failed_at IS NULL AND send_after <= ?
      ORDER BY send_after`,
    now,
  );

  const results: boolean[] = [];
  for (let from = 0; from < due.length; from += atOnce) {
    // The hour the pass began is minutes old by the last of them, and a claim
    // made with it would have run out before it was taken.
    const at = Math.max(now, Date.now());
    results.push(...await Promise.all(due.slice(from, from + atOnce).map((row) => sendOne(String(row.id), at))));
  }
  return { sent: results.filter(Boolean).length, failed: results.filter((ok) => !ok).length };
}

/** What every call carries, the test included, so the test proves all of it: who sends, the signature, and the receiver's own key. */
const headersOf = (hook: Row, event: string, body: string): Record<string, string> => ({
  'content-type': 'application/json',
  'user-agent': 'Kolibri-Webhook/1',
  'x-kolibri-event': event,
  ...(hook.secret ? { 'x-kolibri-signature': sign(String(hook.secret), body) } : {}),
  ...keyHeader(hook),
});

/** True if it arrived. Everything a caller needs to know is on the row after. */
async function attempt(row: Row, now: number): Promise<boolean> {
  const hook = get<Row>(`SELECT * FROM webhooks WHERE id = ?`, row.webhook_id);
  // The hook was deleted or switched off while this sat in the queue. Not a
  // failure — somebody decided — so the row is closed rather than retried. The
  // word that its own project is gone still goes out: see `dispatch`.
  if (!hook || !hook.enabled || (hook.deleted_at && !(hook.project_id && row.event === 'project.deleted'))) {
    run(`UPDATE webhook_deliveries SET failed_at = ?, last_error = ? WHERE id = ?`, now, 'Hook is gone', row.id);
    return false;
  }

  const attempts = Number(row.attempts ?? 0) + 1;
  const body = String(row.body);
  try {
    // `send` rather than `fetch`: the URL on this row is somebody's typing, and
    // the address it resolves to is checked before a packet goes anywhere near
    // it. See `outbound.ts` for why that check has to happen here and not in
    // the form that saved the row.
    const response = await send(String(hook.url), {
      method: 'POST',
      headers: {
        ...headersOf(hook, String(row.event), body),
        // The id is the same across retries, so a receiver can tell a second
        // attempt from a second event and act once — the whole of what makes
        // retrying safe on their side.
        'x-kolibri-delivery': String(row.id),
        // Which run of rules this is part of. A flow that calls back with it
        // is answering, and no rule answers the same thing twice.
        ...(row.chain_id ? { 'x-kolibri-chain': String(row.chain_id) } : {}),
      },
      body,
      timeoutMs: TIMEOUT_MS,
    });

    // A redirect was followed as a GET with no body, which is the only safe
    // shape and also a 404 waiting to happen: an n8n webhook node answers POST
    // and nothing else. Nobody deduces that from "HTTP 404", so the sentence
    // says where the request ended up.
    const where = response.redirectedTo ? ` after a redirect to ${withoutKey(hook, response.redirectedTo)}` : '';
    const ok = response.status >= 200 && response.status < 300;
    if (ok) {
      run(
        `UPDATE webhook_deliveries SET attempts = ?, status = ?, last_error = NULL, sent_at = ? WHERE id = ?`,
        attempts, response.status, Date.now(), row.id,
      );
      record(hook.id, response.status, null);
      return true;
    }
    // 4xx is this request, and it will be the same request next time: a 404 is
    // an endpoint that moved and a 401 is a secret that does not match. 429 and
    // 5xx are a bad moment on the other end, which is what retrying is for.
    return giveUpOrRetry(row, hook, attempts, response.status, `HTTP ${response.status}${where}`,
      response.status !== 429 && response.status < 500);
  } catch (error) {
    // A refused *address* is said plainly and never retried: nothing about the
    // next attempt would be different, and "connection failed" would send
    // somebody hunting a firewall for a rule this instance made up. A name that
    // does not resolve is not that — see `BlockedAddress`.
    const blocked = error instanceof BlockedAddress;
    // A key that cannot be opened cannot be opened next time either.
    if (error instanceof KeyUnreadable) return giveUpOrRetry(row, hook, attempts, null, error.message, true);
    const message = blocked
      ? `Refused: ${error.message}`
      : error instanceof Error ? error.message : 'failed';
    return giveUpOrRetry(row, hook, attempts, null, message, blocked);
  }
}

function giveUpOrRetry(
  row: Row,
  hook: Row,
  attempts: number,
  status: number | null,
  message: string,
  permanent: boolean,
): boolean {
  const giveUp = permanent || attempts >= MAX_ATTEMPTS;
  const nextTry = Date.now() + backoff(attempts);
  run(
    `UPDATE webhook_deliveries SET attempts = ?, status = ?, last_error = ?, send_after = ?, failed_at = ? WHERE id = ?`,
    attempts, status, message.slice(0, 200), nextTry, giveUp ? Date.now() : null, row.id,
  );
  record(hook.id, status, message.slice(0, 200));

  // Prompt where it matters and durable where it counts: the timer covers the
  // next few minutes, and the scheduler's sweep covers a restart in the middle
  // of them. `unref` so a pending retry never holds the process open.
  if (!giveUp) setTimeout(() => sendInBackground(String(row.id)), backoff(attempts)).unref();
  return false;
}

/** The hook's own summary line, which is what the settings screen reads. */
const record = (id: unknown, status: number | null, error: string | null): void =>
  noteOnHook(id, 'last_sent_at', { last_status: status, last_error: error });

/** How stale the time on a card may be, so a busy hook is not a row sent out per call. */
const CARD_MS = 60_000;

/**
 * Write what last happened on the hook's row, and send the row out.
 *
 * With a new `seq`, because a device only pulls rows whose `seq` has moved.
 * This used to write the columns and leave the number, so the server knew and
 * the card went on saying "Never sent" until somebody edited the hook.
 *
 * The same result again within a minute is left as it is: the card says how
 * long ago in minutes, and a hook that hears every change would otherwise send
 * its own row to every open screen beside each of them.
 */
export function noteOnHook(
  id: unknown, at: 'last_sent_at' | 'last_received_at', result: Record<string, string | number | null>,
): void {
  tx(() => {
    const hook = get<Row>(`SELECT * FROM webhooks WHERE id = ?`, id);
    if (!hook) return;
    const now = Date.now();
    const names = Object.keys(result);
    if (names.every((name) => (hook[name] ?? null) === result[name]) && now - Number(hook[at] ?? 0) < CARD_MS) return;
    const seq = nextSeq();
    run(
      `UPDATE webhooks SET ${names.map((name) => `${name} = ?`).join(', ')}, ${at} = ?, seq = ? WHERE id = ?`,
      ...names.map((name) => result[name]), now, seq, id,
    );
    afterCommit(() => publish({ workspaceId: String(hook.workspace_id), seq, kind: 'webhook' }));
  });
}

/* -------------------------------------------------------------- the test */

/**
 * Send a hook one message on purpose, and say what came back.
 *
 * Every other integration on that settings screen has a button beside it that
 * actually tries the thing — a message through the relay, `getMe` against the
 * token, one question to the model. A webhook had none, so the only way to
 * find out whether a URL was right was to go and change a task.
 *
 * `ping` is deliberately not a `WEBHOOK_EVENTS` name and not a delivery row:
 * nothing happened in the workspace, and a log of real events is more useful
 * for being only that. It is signed like everything else, so it also proves
 * the receiver's signature check against the secret it has.
 */
export async function testHook(hook: Row): Promise<{ ok: boolean; status: number | null; detail: string }> {
  const body = JSON.stringify({
    event: 'ping',
    at: Date.now(),
    instance: env.publicUrl || null,
    data: { hook: hook.id, name: hook.name ?? '' },
  });

  try {
    const response = await send(String(hook.url), {
      method: 'POST',
      headers: headersOf(hook, 'ping', body),
      body,
      timeoutMs: TIMEOUT_MS,
    });
    const where = response.redirectedTo ? ` after a redirect to ${withoutKey(hook, response.redirectedTo)}` : '';
    const ok = response.status >= 200 && response.status < 300;
    // The receiver's own words, when it had any: an n8n webhook that is not
    // listening says so in its body, and that sentence is worth more than the
    // status code above it.
    const said = withoutKey(hook, response.body).trim().slice(0, 200);
    return {
      ok,
      status: response.status,
      detail: `HTTP ${response.status}${where}${!ok && said ? `: ${said}` : ''}`,
    };
  } catch (error) {
    const detail = error instanceof BlockedAddress
      ? `Refused: ${error.message}`
      : error instanceof Error ? error.message : 'failed';
    return { ok: false, status: null, detail };
  }
}

/* --------------------------------------------------------------- the log */

const DELIVERY_COLUMNS =
  'id, event, subject, about, status, attempts, last_error, send_after, sent_at, failed_at, created_at';

/** The last so many calls out, newest first. Admins only — see the route. */
export const deliveriesOf = (webhookId: string, readerId: string, limit = 20): Row[] =>
  all<Row>(
    `SELECT ${DELIVERY_COLUMNS}
       FROM webhook_deliveries WHERE webhook_id = ? ORDER BY created_at DESC LIMIT ?`,
    webhookId, Math.min(Math.max(1, limit), 100),
  ).map((row) => forReader(row, readerId));

/**
 * A line of the log as one administrator may read it.
 *
 * Running the workspace is not being in every project, and a hook hears what
 * the person who set it up may — so a colleague opening its log would read the
 * titles of a private project off it. They see that a call went out and how it
 * ended, without what it was about.
 */
function forReader(row: Row, readerId: string): Row {
  const { about, ...line } = row;
  const ids = about ? JSON.parse(String(about)) as Payload : null;
  // What a rule sent is about what the rule was told of, which is an event of another name.
  return { ...line, subject: ids && mayHear(readerId, String(ids.of ?? row.event), ids) ? row.subject : null };
}

/**
 * Send one again, on purpose.
 *
 * The stored body goes back out unchanged, which is the point: what is being
 * replayed is the event as it was, not the task as it has since become. The
 * attempt count carries on rather than resetting, so the row still says how
 * much trouble this delivery has been.
 */
export function replayDelivery(id: string, readerId: string): Row | undefined {
  if (!get(`SELECT id FROM webhook_deliveries WHERE id = ?`, id)) return undefined;
  // Due a moment ago rather than exactly now: the claim asks for `send_after <=
  // now`, and two calls to `Date.now()` a microsecond apart are not ordered the
  // way that reads.
  const now = Date.now();
  run(
    `UPDATE webhook_deliveries SET sent_at = NULL, failed_at = NULL, send_after = ?, attempts = 0 WHERE id = ?`,
    now - 1, id,
  );
  sendInBackground(id, now);
  return forReader(get<Row>(`SELECT ${DELIVERY_COLUMNS} FROM webhook_deliveries WHERE id = ?`, id)!, readerId);
}

/**
 * Keep the log a log rather than an archive.
 *
 * A busy workspace with a chatty hook writes thousands of these a week, and
 * none of them is worth keeping once somebody has had the chance to look. Two
 * weeks, or the hundred newest per hook, whichever leaves less — for a call
 * that **arrived**.
 *
 * One that failed stays the two weeks, however many came after it: it is the
 * one somebody will want to send again. And one still waiting is not a line in
 * a log at all but a call that has not been made; it is never taken here, and
 * it does not push finished ones out either. It used to be counted like the
 * rest, so a bulk edit while the receiver was down lost everything past the
 * hundredth event without a word.
 */
export function pruneDeliveries(now = Date.now(), days = 14, keepPerHook = 100): number {
  const before = now - days * 86_400_000;
  const cleared = run(
    `DELETE FROM webhook_deliveries
      WHERE (sent_at IS NOT NULL OR failed_at IS NOT NULL) AND max(created_at, coalesce(failed_at, 0)) < ?`,
    before,
  ).changes ?? 0;
  const trimmed = run(
    `DELETE FROM webhook_deliveries WHERE id IN (
       SELECT id FROM (
         SELECT id, sent_at, row_number() OVER (PARTITION BY webhook_id ORDER BY created_at DESC) AS nth
           FROM webhook_deliveries WHERE sent_at IS NOT NULL OR failed_at IS NOT NULL
       ) WHERE nth > ? AND sent_at IS NOT NULL
     )`,
    keepPerHook,
  ).changes ?? 0;
  return Number(cleared) + Number(trimmed);
}
