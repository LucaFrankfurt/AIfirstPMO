/**
 * Keeping the copy up to date, and the one thing this module will not do.
 *
 * It will not open a socket. `modules/mail` is a capability and an IMAP client
 * is an adapter, so this declares the shape of a fetcher and `adapters/imap`
 * registers one through `wiring.ts` — the same arrangement `storage` has with
 * `s3`, and the reason rule 5 exists: a capability that reached for the
 * transport would make "swap IMAP for JMAP" a change to the product rather than
 * a change to an adapter.
 *
 * What is here instead is the schedule and the bookkeeping, which is the part
 * with the decisions in it:
 *
 * **Polling, not IDLE.** IMAP can hold a connection open and be told about new
 * mail the moment it arrives, and this does not: it asks every few minutes. The
 * reason is the same one that made Telegram long-poll rather than take a
 * webhook — a self-hosted instance behind NAT with a laptop lid that closes
 * cannot keep four TLS connections alive for a week, and a feature that works
 * only on a server with an uptime is not the feature this product ships. Mail
 * two minutes late is mail.
 *
 * **One mailbox at a time.** Four inboxes on one provider polled in parallel is
 * four simultaneous logins from one address, which is what a rate limiter is
 * for and what an account lock looks like from the other side. They go round
 * one after another; the whole cycle is measured in seconds either way.
 *
 * **A failure backs off and stays visible.** `last_error` and `last_status` are
 * on the mailbox row and the settings screen shows them, because the failure
 * this feature actually has is a password that changed three weeks ago and a
 * search that has quietly been answering from a stale copy since.
 */
import { all, get, run, type Row } from '../../kernel/platform/db/index.ts';
import { env } from '../../kernel/platform/env.ts';
import { onRecall, raise, type Moment } from '../../kernel/write-path/moments.ts';
import type { MailboxConfig } from '../../kernel/mail/mailbox.ts';
import { credentialsFor, foldersOf, scopeOf } from './mailboxes.ts';
import { countMessages, highestUid, storeMessage, type FetchedMessage } from './store.ts';

/** What a transport has to be able to do. Read-only, and deliberately small. */
export interface MailFetcher {
  /**
   * Everything in `folder` above `sinceUid`, oldest first, at most `limit`.
   *
   * `sinceUid` of 0 means the first pass, which `sinceDays` bounds instead —
   * a ten-year mailbox fetched in full on a first connection is a long night
   * and, more to the point, one that cannot be interrupted usefully.
   */
  fetch(config: MailboxConfig, folder: string, options: {
    sinceUid: number;
    sinceDays: number;
    limit: number;
  }): Promise<FetchedMessage[]>;
  /** The bytes of one attachment, fetched on demand rather than stored. */
  fetchPart(config: MailboxConfig, folder: string, uid: number, part: string): Promise<Buffer>;
  /** Sign in and hang up, for the Test button. Throws with a sentence if it cannot. */
  check(config: MailboxConfig): Promise<void>;
}

let fetcher: MailFetcher | null = null;

/** @port a transport that can read a mailbox */
export function registerMailFetcher(transport: MailFetcher): void {
  fetcher = transport;
}

/**
 * The registered transport, or a refusal that names the wiring.
 *
 * Throwing rather than quietly doing nothing, for the reason `storage` throws:
 * a mailbox configured, enabled, and silently never polled is a feature that
 * looks switched on and is not, and the person who notices is the one who went
 * looking for an invoice that was never fetched.
 */
export function mailFetcher(): MailFetcher {
  if (!fetcher) throw new Error('mail: no transport registered — see wiring.ts');
  return fetcher;
}

export const hasMailFetcher = (): boolean => fetcher !== null;

/**
 * How many messages one folder may contribute to one pass.
 *
 * A first pass over a decade of `info@` is a hundred thousand messages, and
 * doing it in one go means a transaction that never commits and a restart that
 * throws all of it away. Five hundred at a time means the first pass takes
 * several rounds and every round is durable — the mailbox fills up visibly,
 * and an interruption costs one batch.
 */
const BATCH = 500;

/** How often a healthy mailbox is asked. */
const INTERVAL_MS = 5 * 60_000;

/**
 * How long a failing one waits, by consecutive failure.
 *
 * Capped at an hour rather than growing without bound: the common failure is a
 * password that needs changing, and a mailbox that has backed off to once a day
 * stays broken for a day after somebody fixes it — which reads as "the fix did
 * not work" and gets fixed again.
 */
const BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];

/**
 * Somebody who wants to know a message has just arrived in one of a workspace's
 * mailboxes. Answers true when it was theirs — a visitor's reply that is a line
 * in their chat by now — and it is nobody else's news then.
 */
export type MailArrival = (workspaceId: string, message: FetchedMessage) => boolean | void;

const arrivals: MailArrival[] = [];

/**
 * Hear about every message the first time it is stored — never on a re-scan.
 *
 * The support widget is the listener: a visitor answering a support email
 * lands in a connected inbox, and from there in their conversation.
 */
/** @port somebody told when a message first arrives in a connected mailbox */
export function onMailArrival(listener: MailArrival): void {
  if (!arrivals.includes(listener)) arrivals.push(listener);
}

export interface PollResult {
  mailbox: string;
  fetched: number;
  error?: string;
}

/**
 * One mailbox, one pass over each of its folders.
 *
 * Exported and not only called by the timer, because it is also what the "Sync
 * now" button and the tests call — and a scheduled job that cannot be run by
 * hand is a job nobody can debug.
 */
export async function pollMailbox(row: Row): Promise<PollResult> {
  const address = String(row.address);
  // Inside the try that follows in spirit, but not in it: a refusal to renew an
  // OAuth token is a *different* failure from a fetch that went wrong, and it
  // is the one that needs a person. Reported with the provider's own words.
  let config;
  try {
    config = await credentialsFor(row);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fail(row, message);
    return { mailbox: address, fetched: 0, error: message };
  }
  if (!config) {
    fail(row, 'No credential stored for this mailbox');
    return { mailbox: address, fetched: 0, error: 'No credential stored for this mailbox' };
  }

  let fetched = 0;
  const arrived: Fresh[] = [];
  const folders = foldersOf(row);
  const since = newsSince(row, folders);
  try {
    for (const folder of folders) {
      const messages = await mailFetcher().fetch(config, folder, {
        sinceUid: highestUid(String(row.id), folder),
        sinceDays: Number(row.sync_days ?? 365),
        limit: BATCH,
      });
      for (const message of messages) {
        if (!storeMessage(String(row.workspace_id), String(row.id), folder, message)) continue;
        fetched += 1;
        let taken = false;
        for (const listener of arrivals) {
          // A listener's failure is its own: the message is stored, and the
          // next one in the batch still is.
          try {
            if (listener(String(row.workspace_id), message) === true) taken = true;
          } catch (error) {
            console.error('[mail] a listener failed on an arriving message', error);
          }
        }
        if (!taken && message.sentAt >= since[folder]) arrived.push({ folder, message });
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fail(row, message);
    return { mailbox: address, fetched, error: message };
  } finally {
    // Also after a folder that could not be read: what the ones before it
    // brought is stored, and no later poll brings it again.
    announce(row, arrived);
  }

  run(
    `UPDATE mailboxes SET last_sync_at = ?, last_error = NULL, last_status = 'ok', message_count = ?, updated_at = ? WHERE id = ?`,
    Date.now(), countMessages(String(row.id)), Date.now(), row.id,
  );
  return { mailbox: address, fetched };
}

/**
 * From when on a message in each folder is news, and not the past being read in.
 *
 * The day the mailbox was connected, for the folders it was connected with. A
 * folder somebody adds later has been filling all the while, so for that one it
 * is the last time the mailbox was read without it. Settled once, before the
 * folder's first pass, and kept: a long folder arrives in batches, and a mail
 * may be under way for a while, so "since the last poll" would answer both
 * wrongly.
 *
 * Only for the folders that are read now: one that is taken off and put back is
 * a folder that was added. And a mailbox from before this was kept has nothing
 * written down; a folder of its that holds something has been read all along.
 */
function newsSince(mailbox: Row, folders: string[]): Record<string, number> {
  const row = get<Row>(`SELECT created_at, last_sync_at, folders_since FROM mailboxes WHERE id = ?`, mailbox.id)!;
  const kept = row.folders_since ? JSON.parse(String(row.folders_since)) as Record<string, number> : null;
  const connected = Number(row.created_at);
  const since = Object.fromEntries(folders.map((folder) => [folder, kept?.[folder]
    ?? (!kept && highestUid(String(mailbox.id), folder) > 0 ? connected : Number(row.last_sync_at ?? connected))]));
  const settled = JSON.stringify(since);
  if (settled !== row.folders_since) run(`UPDATE mailboxes SET folders_since = ? WHERE id = ?`, settled, mailbox.id);
  return since;
}

/** A message one pass has just stored, and where. */
interface Fresh { folder: string; message: FetchedMessage }

/**
 * Tell the rules, once every folder has been read.
 *
 * Not one by one as they are stored: INBOX comes before Sent, and a customer's
 * answer was looked at while the mail it answers was still on the server.
 */
function announce(mailbox: Row, arrived: Fresh[]): void {
  if (scopeOf(mailbox).access !== 'workspace') return;
  const news = arrived.sort((a, b) => a.message.sentAt - b.message.sentAt).flatMap(({ folder, message }) => {
    // Gone again where somebody disconnected the mailbox while it was being read.
    const stored = get<Row>(`SELECT * FROM mail_messages WHERE mailbox_id = ? AND folder = ? AND uid = ?`, mailbox.id, folder, message.uid);
    return stored ? [{ message, stored }] : [];
  });
  const later = new Set(news.map(({ stored }) => String(stored.id)));
  for (const { message, stored } of news) {
    later.delete(String(stored.id));
    announceMail(mailbox, message, stored, later);
  }
}

/**
 * A new conversation has begun in a shared mailbox — for the rules that wait
 * for one.
 *
 * What is stored is mostly not that. A first poll brings in a year of mail that
 * arrived long before anybody connected the mailbox, a folder of sent mail is
 * the team's own, and an answer to a thread that is already here is the thread
 * going on. This server's own notices are left out by name: a rule that tells
 * somebody by mail, at an address that is one of these mailboxes, would hear
 * itself and go on for ever. And so would one whose message is answered by a
 * machine: an out-of-office reply is nobody writing, and neither is a bounce.
 *
 * Only from a mailbox every member may read. A rule says what it found in front
 * of whoever it was told to tell, and files it where anybody can see it.
 *
 * `later` are the ones of the same pass that come after this one: that they
 * answer it does not make it old.
 */
function announceMail(mailbox: Row, message: FetchedMessage, stored: Row, later: ReadonlySet<string>): void {
  if (message.automatic || !message.fromAddress || /^mailer-daemon@/i.test(message.fromAddress)) return;
  const workspaceId = String(mailbox.workspace_id);
  const from = message.fromAddress.toLowerCase();
  if (from === env.mail.from.toLowerCase()) return;
  if (get(`SELECT 1 FROM mailboxes WHERE workspace_id = ? AND lower(address) = ? AND deleted_at IS NULL`, workspaceId, from)) return;

  // The thread, and the message itself in a second mailbox: `info@` in Cc is
  // one mail that arrived, not two. Only as far as the mailboxes everybody may
  // read go: a copy in somebody's own was announced to nobody.
  const known = [...message.references, message.messageId].filter(Boolean);
  if (known.length && all<Row>(
    `SELECT m.id, m.message_id FROM mail_messages m JOIN mailboxes b ON b.id = m.mailbox_id AND b.access = 'workspace' AND b.deleted_at IS NULL
      WHERE m.workspace_id = ? AND m.id <> ? AND (m.thread_key IN (${known.map(() => '?').join(', ')}) OR m.message_id IN (${known.map(() => '?').join(', ')}))`,
    workspaceId, stored.id, ...known, ...known,
  ).some((one) => !later.has(String(one.id)) || message.references.includes(String(one.message_id)))) return;

  raise('mail_arrived', arrivalOf(stored));
}

/** A mail that began a conversation, as the rules hear of it. */
function arrivalOf(mail: Row): Moment {
  const workspaceId = String(mail.workspace_id);
  return {
    workspaceId, projectId: null, cause: { door: 'visitor' }, actorId: '', actorName: String(mail.from_name || mail.from_address || ''),
    title: String(mail.subject || '–'), url: `/mail?open=${mail.id}`, details: mail.body as string | null, subject: mail,
    seenBy: (userId) => !!get(
      `SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND role <> 'guest' AND deleted_at IS NULL`, workspaceId, userId,
    ),
  };
}

/** For a rule that could not take them all at once. Not from a mailbox that has been taken away, or is one person's by now. */
export const installMailRecall = (): void => onRecall('mail_arrived', (id) => {
  const mail = get<Row>(
    `SELECT m.* FROM mail_messages m JOIN mailboxes b ON b.id = m.mailbox_id AND b.access = 'workspace' AND b.deleted_at IS NULL WHERE m.id = ?`, id,
  );
  return mail ? arrivalOf(mail) : null;
});

/**
 * Record a failure on the row, where the screen can see it.
 *
 * `last_sync_at` is deliberately *not* touched. It means "when this copy was
 * last known good", and a failing mailbox whose timestamp keeps advancing is
 * one that looks fresh while going stale — which is the exact confusion this
 * whole column exists to prevent.
 */
function fail(row: Row, message: string): void {
  run(
    `UPDATE mailboxes SET last_error = ?, last_status = 'failing', updated_at = ? WHERE id = ?`,
    message.slice(0, 500), Date.now(), row.id,
  );
}

/* ------------------------------------------------------------------ worker */

let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;
/** Consecutive failures per mailbox, for the backoff. Memory only: a restart is a retry. */
const failures = new Map<string, number>();

/** Which mailboxes are due, cheapest question first. */
function due(): Row[] {
  const now = Date.now();
  return all<Row>(`SELECT * FROM mailboxes WHERE deleted_at IS NULL AND enabled = 1`).filter((row) => {
    const last = Number(row.last_sync_at ?? 0);
    const misses = failures.get(String(row.id)) ?? 0;
    const wait = misses ? BACKOFF_MS[Math.min(misses - 1, BACKOFF_MS.length - 1)] : INTERVAL_MS;
    // A mailbox that has failed and never succeeded has `last_sync_at` of null,
    // so `last` is 0 and it is due immediately on the first pass — after which
    // the backoff has a count to work from. The alternative, treating null as
    // "just polled", would leave a freshly added mailbox idle for five minutes
    // and make the Add dialog look broken.
    return now - last >= wait;
  });
}

async function sweep(): Promise<void> {
  if (running) return;
  running = true;
  try {
    for (const row of due()) {
      const result = await pollMailbox(row);
      if (result.error) failures.set(String(row.id), (failures.get(String(row.id)) ?? 0) + 1);
      else failures.delete(String(row.id));
    }
  } finally {
    running = false;
  }
}

/**
 * Start asking. Idempotent, and a no-op when no transport is registered.
 *
 * The no-op matters for the seed script and the tests, which boot the same
 * wiring without an IMAP client and should not spend their run throwing.
 */
export function startMailPoller(everyMs = 60_000): void {
  if (timer || !hasMailFetcher()) return;
  // Every minute, deciding per mailbox — rather than a timer per mailbox, which
  // is four timers to cancel and four to keep in step with a row somebody just
  // edited. The frequent tick is cheap: `due()` is one indexed read.
  timer = setInterval(() => { sweep().catch((error) => console.error('[mail] poll failed:', error)); }, everyMs);
  timer.unref?.();
}

export function stopMailPoller(): void {
  if (timer) clearInterval(timer);
  timer = null;
  failures.clear();
}

/** For a test that wants one pass and no timer. */
export const pollOnce = sweep;

/** The one mailbox a "Sync now" press names, if it is there and enabled. */
export function pollById(id: string): Promise<PollResult> {
  const row = get<Row>(`SELECT * FROM mailboxes WHERE id = ? AND deleted_at IS NULL`, id);
  if (!row) throw new Error('No such mailbox');
  failures.delete(id);
  return pollMailbox(row);
}
