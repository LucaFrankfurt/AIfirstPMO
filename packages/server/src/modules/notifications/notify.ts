/**
 * Writing a notification, in one place.
 *
 * A notification is not just a row: it is a row plus every channel that has to
 * hear about it. There were four copies of that INSERT and each one had to
 * remember to wake the subscribed devices afterwards — which is a thing that
 * gets forgotten exactly once, quietly, by whoever adds the fifth.
 *
 * So the delivery lives with the write. Register a channel and every kind of
 * notification gets it, including the ones written next year.
 *
 * Registered, not called by name: a browser subscription and a chat bot are two
 * adapters, and *which* channels exist is not this module's business. It knows
 * one row was written, for this person, and says so.
 */
import { publish } from '../../kernel/platform/bus.ts';
import { afterCommit, nextSeq, run, type Row } from '../../kernel/platform/db/index.ts';
import { uid } from '../../kernel/platform/ids.ts';


export interface NewNotification {
  /** Null for something that happened outside any workspace — a direct message. */
  workspaceId: string | null;
  userId: string;
  kind: string;
  /** Already rendered in the recipient's language — see `i18n.ts`. */
  title: string;
  body?: string | null;
  taskId?: string | null;
  pageId?: string | null;
  projectId?: string | null;
  channelId?: string | null;
  decisionId?: string | null;
  meetingId?: string | null;
  conversationId?: string | null;
  incidentId?: string | null;
  productId?: string | null;
  /** A path in the app, for what has no column of its own here: a KPI, a budget, a mail. */
  link?: string | null;
  actorId?: string | null;
  /** The only channels it may be carried on, when whoever sends it decided. Unset: each person's own settings. */
  channels?: string[] | null;
}

/**
 * Somewhere a notification is carried to.
 *
 * Deliberately given the id and the recipient and nothing else: a channel that
 * needs the title reads the row it has just been told about, which keeps one
 * copy of what a notification says.
 */
export type Delivery = (notification: { id: string; userId: string; channels: string[] | null }) => void;

const carriers: Delivery[] = [];

/** @port a channel a notification is carried on */
export function onNotification(deliver: Delivery): void {
  if (!carriers.includes(deliver)) carriers.push(deliver);
}

/**
 * Whether whoever sent this one chose the channel for it.
 *
 * True or false where they did, and null where they left it to the person:
 * then the carrier's own question — is this important enough for you — is the
 * one to ask. Somebody's own "none" is asked before either.
 */
export function chosenFor(row: Row, channel: string): boolean | null {
  if (!row.channels) return null;
  try {
    return (JSON.parse(String(row.channels)) as string[]).includes(channel);
  } catch {
    return null;
  }
}

/** For a test that wants the row written and nothing carried. */
export function clearDeliveries(): void {
  carriers.length = 0;
}

/** Write one, and tell everything that carries it. Returns the row's id. */
export function createNotification(input: NewNotification): string {
  const id = uid();
  const now = Date.now();
  const seq = nextSeq();
  run(
    `INSERT INTO notifications
       (id, workspace_id, user_id, kind, title, body, task_id, page_id, project_id, channel_id,
        decision_id, meeting_id, conversation_id, incident_id, product_id, link, actor_id, channels, created_at, updated_at, seq, clocks)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')`,
    id, input.workspaceId, input.userId, input.kind, input.title, input.body ?? null,
    input.taskId ?? null, input.pageId ?? null, input.projectId ?? null, input.channelId ?? null,
    input.decisionId ?? null, input.meetingId ?? null, input.conversationId ?? null, input.incidentId ?? null,
    input.productId ?? null, input.link ?? null, input.actorId ?? null, input.channels ? JSON.stringify(input.channels) : null,
    now, now, seq,
  );

  // Straight to whoever it is for. An edit is published by its own write and
  // took this along, but a reminder, a rule on a clock and a call from outside
  // have none beside them, and the bell stayed quiet until the next edit.
  afterCommit(() => publish({ workspaceId: input.workspaceId ?? '', seq, kind: 'notification', users: [input.userId] }));

  // None of them may sit in the path of somebody's edit — see each carrier for
  // how it makes sure of that. And none may go out for a row that is then taken
  // back: a phone that rang about it cannot be un-rung.
  const channels = input.channels ?? null;
  for (const carry of carriers) afterCommit(() => carry({ id, userId: input.userId, channels }));

  return id;
}

/** As much of somebody's words as a notice of them repeats, which is also how the notice of a comment is found again. */
export const asShown = (text: unknown): string => String(text ?? '').slice(0, 280);

/** Take one back that is about nothing any more. A tombstone, because the devices that have the row are told by nothing else. */
export function withdrawNotification(row: Row): void {
  const [seq, now] = [nextSeq(), Date.now()];
  run(`UPDATE notifications SET deleted_at = ?, updated_at = ?, seq = ? WHERE id = ?`, now, now, seq, row.id);
  afterCommit(() => publish({ workspaceId: String(row.workspace_id ?? ''), seq, kind: 'notification', users: [String(row.user_id)] }));
}
