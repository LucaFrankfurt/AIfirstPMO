/**
 * What happens in a support conversation, apart from how it arrives.
 *
 * The widget adapter speaks HTTP to a stranger's browser; this is what it asks
 * for once it knows who that stranger is. The same calls serve a signed-in
 * customer and an anonymous visitor — the difference between them is settled
 * at the door, not in here.
 */
import {
  SUPPORT_MESSAGE_MAX, SUPPORT_TYPING_MS, cleanContextFields, excerpt, pickContext, visitorLabel,
  type AnswerRating, type Conversation, type ConversationFile, type WidgetContextField,
} from '@kolibri/shared';
import { all, get, nextSeq, run, type Row } from '../../kernel/platform/db/index.ts';
import { seal, unseal } from '../../kernel/platform/seal.ts';
import { hasFeature } from '../../kernel/platform/features.ts';
import { badRequest } from '../../kernel/platform/http.ts';
import { uid } from '../../kernel/platform/ids.ts';
import { translate, translatorFor, type Locale } from '../../kernel/i18n/i18n.ts';
import { serverClock } from '../../kernel/write-path/bootstrap.ts';
import { canSeeProject, displayName, findMentions, parseIds, quote, writeEntity, type WriteOpts } from '../../kernel/write-path/repo.ts';
import { createNotification } from '../notifications/notify.ts';

/** The widget's maker acts for the visitor: a stranger is nobody's user id. */
const asWidget = (widget: Row): WriteOpts => ({
  workspaceId: String(widget.workspace_id),
  actorId: String(widget.created_by ?? ''),
  hlc: serverClock.now(),
  system: true,
  // Somebody outside did it: news to whoever waits for a chat, and never "you did this yourself".
  cause: { door: 'visitor' },
});

/**
 * A widget somebody may talk to right now.
 *
 * Switched off, deleted, or in a workspace that turned support off: all three
 * read as "no such widget", because a visitor has no use for the difference.
 */
export function liveWidget(id: string): Row | undefined {
  const widget = get<Row>(`SELECT * FROM widgets WHERE id = ? AND deleted_at IS NULL`, id);
  if (!widget || !Number(widget.enabled) || !hasFeature(String(widget.workspace_id), 'support')) return undefined;
  return widget;
}

export interface Visitor {
  id: string;
  name: string | null;
  email: string | null;
  verified: boolean;
  /** What the host's token said about them, kept to the widget's fields. Signed visitors only. */
  context?: Record<string, string | number | boolean>;
}

/* ------------------------------------------------------- the widget secret */

const WIDGET_SECRET = 'widget';

/** A host's signing key as the database keeps it. */
export const sealWidgetSecret = (plain: string): string => seal(WIDGET_SECRET, plain);

/**
 * The key a host signs with, opened — or '' when it cannot be.
 *
 * '' is what a restore without the instance's `.secret` file leaves: every
 * token is then refused as unsigned, and *New secret* on the widget's card is
 * the way out. A key stored before sealing existed is read as it is, for the
 * one boot between the upgrade and `sealWidgetSecrets`.
 */
export function widgetSecret(widget: Row): string {
  const stored = String(widget.secret ?? '');
  return stored.startsWith('v1.') ? unseal(WIDGET_SECRET, stored) ?? '' : stored;
}

/**
 * Widgets made before their key was sealed, sealed once.
 *
 * With context claims a widget's key signs in a customer *and* says what plan
 * they are on, so a leaked database copy should not be a leaked key. A
 * minted key is base64url and never starts with `v1.`, which is how a sealed
 * one is told from one that is not.
 */
export function sealWidgetSecrets(): void {
  for (const row of all<Row>(`SELECT id, secret FROM widgets WHERE secret <> '' AND secret NOT LIKE 'v1.%'`)) {
    run(`UPDATE widgets SET secret = ? WHERE id = ?`, sealWidgetSecret(String(row.secret)), row.id);
  }
}

/* ------------------------------------------------------- what the host said */

/**
 * Kept beside the conversation, never on a device: the column is a `secret`
 * one, written here with a plain UPDATE, so no `seq` moves and no pull carries
 * it. Overwritten by every token, because the host is the authority on it —
 * the one that opens a session, and the fresh one the window sends before a
 * line (`POST /w/:widget/context`).
 */
export function keepContext(conversationId: string, visitor: Visitor): void {
  const context = visitor.verified && visitor.context && Object.keys(visitor.context).length
    ? JSON.stringify(visitor.context)
    : null;
  run(`UPDATE conversations SET visitor_context = ? WHERE id = ?`, context, conversationId);
}

/**
 * What the model may be told about the visitor of a conversation, by label.
 *
 * Kept to the widget's fields as they are *now*, so a field an admin removes
 * stops reaching the model at once, not when the visitor's next token comes.
 * Nothing at all for a visitor nobody vouched for.
 */
export function contextOf(widget: Row, conversation: Row): { label: string; value: string | number | boolean }[] {
  if (widget.identity !== 'signed' || !Number(conversation.verified) || !conversation.visitor_context) return [];
  let stored: unknown;
  try {
    stored = JSON.parse(String(conversation.visitor_context));
  } catch {
    return [];
  }
  const fields = contextFieldsOf(widget);
  const picked = pickContext(stored, fields);
  return fields.filter((field) => field.key in picked).map((field) => ({ label: field.label, value: picked[field.key] }));
}

/** A widget's allowed fields, from the JSON the row keeps them in. */
export function contextFieldsOf(widget: Row): WidgetContextField[] {
  try {
    const stored = typeof widget.context_fields === 'string' ? JSON.parse(widget.context_fields) : widget.context_fields;
    return cleanContextFields(Array.isArray(stored) ? stored : []);
  } catch {
    return [];
  }
}

/** A new conversation for this visitor, in this widget. */
function openConversation(widget: Row, visitor: Visitor): Row {
  const id = uid();
  writeEntity('conversation', id, {
    workspace_id: widget.workspace_id,
    project_id: widget.project_id,
    widget_id: widget.id,
    visitor_id: visitor.id,
    visitor_name: visitor.name,
    visitor_email: visitor.email,
    verified: visitor.verified ? 1 : 0,
    status: 'open',
  }, asWidget(widget));
  keepContext(id, visitor);
  return get<Row>(`SELECT * FROM conversations WHERE id = ?`, id)!;
}

/**
 * How old an empty conversation may be and still be handed out again.
 *
 * Well inside `EMPTY_KEPT_MS`, and that margin is the point: a session is
 * handed out on a conversation and lasts at most thirty days, and an empty
 * conversation is pruned at thirty-one. Handing out one already a month old
 * would let the sweep delete it under a session still open on it — the
 * visitor's next line refused, measured by reading the two together.
 */
const REUSE_EMPTY_MS = 7 * 86_400_000;

const hasLines = (conversationId: unknown): boolean =>
  !!get(`SELECT 1 FROM conversation_messages WHERE conversation_id = ? LIMIT 1`, conversationId);

/**
 * The visitor's newest conversation with this widget, opened if there is none.
 *
 * Newest, not open: a visitor whose chat the team resolved comes back to it,
 * sees that it was resolved, and writes on (which reopens it) or starts a new
 * one. A deleted conversation is not theirs to come back to.
 *
 * A signed visitor's name and address are refreshed from every token, because
 * the host site is the authority on them and people do change their email.
 */
export function conversationFor(widget: Row, visitor: Visitor): Row {
  const found = get<Row>(
    `SELECT * FROM conversations WHERE widget_id = ? AND visitor_id = ? AND deleted_at IS NULL
      ORDER BY created_at DESC LIMIT 1`,
    widget.id, visitor.id,
  );
  // An old empty one is left for the sweep, not handed out again: see `REUSE_EMPTY_MS`.
  if (!found || (Number(found.created_at) < Date.now() - REUSE_EMPTY_MS && !hasLines(found.id))) {
    return openConversation(widget, visitor);
  }
  const patch: Record<string, unknown> = {};
  if (visitor.verified && visitor.name !== found.visitor_name) patch.visitor_name = visitor.name;
  if (visitor.verified && visitor.email !== found.visitor_email) patch.visitor_email = visitor.email;
  if (Object.keys(patch).length) writeEntity('conversation', String(found.id), patch, asWidget(widget));
  keepContext(String(found.id), visitor);
  return get<Row>(`SELECT * FROM conversations WHERE id = ?`, found.id)!;
}

/**
 * "Start a new chat": a fresh conversation for the same visitor, who they are
 * taken from the one they are in.
 *
 * An open chat of theirs with nothing in it yet is that fresh conversation
 * already — a second click, or "new chat" pressed again from an older one —
 * so it is handed back rather than joined by another empty one.
 */
export function newConversation(widget: Row, from: Row): Row {
  const empty = get<Row>(
    `SELECT * FROM conversations c
      WHERE c.widget_id = ? AND c.visitor_id = ? AND c.id <> ? AND c.status = 'open' AND c.deleted_at IS NULL
        AND c.created_at >= ?
        AND NOT EXISTS (SELECT 1 FROM conversation_messages m WHERE m.conversation_id = c.id)
      ORDER BY c.created_at DESC LIMIT 1`,
    widget.id, from.visitor_id, from.id, Date.now() - REUSE_EMPTY_MS,
  );
  if (empty) return empty;
  return openConversation(widget, {
    id: String(from.visitor_id),
    name: from.visitor_name ?? null,
    email: from.visitor_email ?? null,
    verified: !!Number(from.verified),
    context: storedContext(from),
  });
}

/** The context a conversation was given, carried into the visitor's next one. */
function storedContext(conversation: Row): Record<string, string | number | boolean> | undefined {
  try {
    const parsed = conversation.visitor_context ? JSON.parse(String(conversation.visitor_context)) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * How long a conversation nobody wrote in is kept: past the longest session a
 * visitor can hold, so nobody is still looking at one when it goes — which
 * holds because none older than `REUSE_EMPTY_MS` is ever handed out again.
 */
const EMPTY_KEPT_MS = 31 * 86_400_000;

/**
 * Conversations nobody ever wrote in, removed once no session can still open
 * them. Returns how many.
 *
 * Every session opens one before a word is said — a signed widget does it on
 * the first click of the launcher — and an anonymous visitor gets a new one on
 * every visit their storage does not survive. They are kept out of the team's
 * sight already (the pull, the inbox, `list_conversations` skip a conversation
 * with no line in it); this is the table not growing for ever underneath.
 *
 * Removed outright, with a `purge` marker in place of each, the way emptying
 * the trash does it: a device that pulled one before they were hidden drops
 * its copy when the marker arrives.
 */
export function pruneEmptyConversations(now = Date.now()): number {
  const doomed = all<Row>(
    `SELECT id, workspace_id FROM conversations c
      WHERE c.created_at < ?
        AND NOT EXISTS (SELECT 1 FROM conversation_messages m WHERE m.conversation_id = c.id)`,
    now - EMPTY_KEPT_MS,
  );
  for (const row of doomed) {
    run(`DELETE FROM conversations WHERE id = ?`, row.id);
    run(
      `INSERT INTO purges (id, workspace_id, entity, row_id, reason, created_at, updated_at, seq, clocks)
       VALUES (?, ?, 'conversation', ?, 'retention', ?, ?, ?, '{}')`,
      uid(), row.workspace_id, row.id, now, now, nextSeq(),
    );
  }
  return doomed.length;
}

/**
 * The visitor's chats with this widget, newest first: what the window lists as
 * earlier chats. An empty one other than the chat they are in has nothing to
 * go back to, and an old one could be pruned under the session that opened it.
 */
export const conversationsOfVisitor = (conversation: Row, limit = 20): Row[] =>
  all<Row>(
    `SELECT * FROM conversations c WHERE widget_id = ? AND visitor_id = ? AND deleted_at IS NULL
        AND (c.id = ? OR EXISTS (SELECT 1 FROM conversation_messages m WHERE m.conversation_id = c.id))
      ORDER BY created_at DESC LIMIT ?`,
    conversation.widget_id, conversation.visitor_id, conversation.id, limit,
  );

/**
 * One of the visitor's own chats with this widget, by id: never somebody
 * else's, never a deleted one, and — as the list above — never an empty one.
 */
export const visitorsOwn = (conversation: Row, id: string): Row | undefined =>
  get<Row>(
    `SELECT * FROM conversations c WHERE id = ? AND widget_id = ? AND visitor_id = ? AND deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM conversation_messages m WHERE m.conversation_id = c.id)`,
    id, conversation.widget_id, conversation.visitor_id,
  );

/** How many lines the team (or the model) wrote in a conversation since its visitor last looked. */
export const unreadByVisitor = (conversation: Row): number =>
  Number(get<Row>(
    `SELECT COUNT(*) AS n FROM conversation_messages
      WHERE conversation_id = ? AND author <> 'visitor' AND deleted_at IS NULL AND created_at > ?`,
    conversation.id, Number(conversation.visitor_read_at ?? 0),
  )?.n ?? 0);

/**
 * The visitor says it is done. The team is not woken for it: nothing is waiting
 * on them. `left` where they only began another chat: that closes this one and
 * says nothing of whether it was solved, as silence does not.
 */
export function resolveByVisitor(widget: Row, conversation: Row, { left = false } = {}): void {
  if (conversation.status === 'resolved') return;
  writeEntity('conversation', String(conversation.id), { status: 'resolved', resolved_by: left ? 'silence' : 'visitor' }, asWidget(widget));
}

/** How much of a screen's name is kept: the name, not a sentence. */
const PAGE_CHARS = 80;

/** What came of an action the visitor pressed, as the host's page said. False where no line of theirs offered one. */
export function actionCame(widget: Row, conversation: Row, messageId: string, outcome: 'done' | 'failed'): boolean {
  const line = get<Row>(
    `SELECT id, action FROM conversation_messages WHERE id = ? AND conversation_id = ? AND action IS NOT NULL AND deleted_at IS NULL`,
    messageId, conversation.id,
  );
  if (line) writeEntity('conversationMessage', messageId, { action: { ...JSON.parse(String(line.action)), outcome } }, asWidget(widget));
  return !!line;
}

/** How long nobody writes before a chat nobody waits in is closed. Chosen, not measured. */
const SILENT_MS = 3 * 86_400_000;

/**
 * Chats that were answered and have been quiet since, closed without a word.
 * Returns how many.
 *
 * They stayed open until somebody pressed: twenty-five of them on the live
 * instance in December 2026, most answered weeks before. Only the assistant's:
 * a member who asked something back, or promised to write, holds a chat until
 * they close it, and one that went to the team waits. `resolved_by` says that it was silence: it is no "that helped".
 * Whoever writes on opens it again.
 */
export function closeQuiet(now = Date.now()): number {
  const quiet = all<Row>(
    `SELECT c.id, c.widget_id FROM conversations c
      WHERE c.status = 'open' AND c.deleted_at IS NULL AND c.last_author = 'bot' AND c.last_message_at < ? AND c.handover_at IS NULL`,
    now - SILENT_MS,
  );
  for (const row of quiet) {
    const widget = get<Row>(`SELECT * FROM widgets WHERE id = ?`, row.widget_id);
    // Nobody did it, so nobody is told and no rule is started by it.
    if (widget) writeEntity('conversation', String(row.id), { status: 'resolved', resolved_by: 'silence' }, { ...asWidget(widget), cause: undefined });
  }
  return quiet.length;
}

/** The longest thing the team says to itself at once. */
const NOTE_CHARS = 4000;

/**
 * A word to the team about a conversation, which its visitor never sees.
 * Whoever it names with an `@` hears of it, where they may see the project.
 */
export function addNote(conversation: Row, body: string, opts: WriteOpts): Row {
  const text = body.trim().slice(0, NOTE_CHARS);
  if (!text) throw badRequest('Write something first');
  const now = get<Row>(`SELECT * FROM conversations WHERE id = ?`, conversation.id)!;
  const notes = [...JSON.parse(String(now.notes ?? '[]')), { by: opts.actorId, at: Date.now(), body: text }];
  const { row } = writeEntity('conversation', String(conversation.id), { notes }, { ...opts, system: true });
  for (const userId of findMentions(opts.workspaceId, text)) {
    if (userId === opts.actorId || !canSeeProject(userId, String(conversation.project_id))) continue;
    createNotification({
      workspaceId: opts.workspaceId, userId, kind: 'mention', actorId: opts.actorId,
      title: translatorFor(userId)('notify.mentionedIn', { context: visitorLabel(conversation as Conversation) }),
      body: excerpt(text, 280), projectId: String(conversation.project_id), conversationId: String(conversation.id),
    });
  }
  return row;
}

/** What the visitor made of one of the model's answers in this conversation. False where there is no such line. */
export function rateAnswer(widget: Row, conversation: Row, messageId: string, rating: AnswerRating): boolean {
  const line = get<Row>(
    `SELECT id FROM conversation_messages WHERE id = ? AND conversation_id = ? AND author = 'bot' AND deleted_at IS NULL`,
    messageId, conversation.id,
  );
  if (line) writeEntity('conversationMessage', messageId, { rating }, asWidget(widget));
  return !!line;
}

/** The thread, oldest first. Deleted messages are left out; the visitor never saw a tombstone. */
export const messagesOf = (conversationId: string, limit = 200): Row[] =>
  all<Row>(
    // The order they were written in when the clock cannot tell: a question
    // and the model's answer to it land in one millisecond on a fast machine,
    // and sorted by time alone the answer came back first.
    `SELECT * FROM (
       SELECT *, rowid AS written FROM conversation_messages
        WHERE conversation_id = ? AND deleted_at IS NULL
        ORDER BY created_at DESC, rowid DESC LIMIT ?
     ) ORDER BY created_at ASC, written ASC`,
    conversationId, limit,
  );

/**
 * What a visitor sends: words, files, or both — never neither.
 *
 * Who hears about it is not decided here: the model may answer it first, or
 * the team is told. That is `respondTo` in `assistant.ts`, which every caller
 * hands the line to next — the widget's route and the email poller.
 *
 * Written in the window of a resolved conversation, it starts afresh as well as
 * reopening it: whoever of the team had taken it was done with it, so the
 * visitor begins where any visitor does, with the model where one answers
 * first. Not by email (`byMail`): that answers what a person wrote to them, and
 * is that person's to read.
 */
export function postVisitorMessage(
  conversation: Row, body: string, files: ConversationFile[] = [], { byMail = false, page = '' }: { byMail?: boolean; page?: string } = {},
): Row {
  const text = String(body ?? '').trim().slice(0, SUPPORT_MESSAGE_MAX);
  if (!text && !files.length) throw badRequest('Write something first');
  const widget = get<Row>(`SELECT * FROM widgets WHERE id = ?`, conversation.widget_id)!;
  if (!byMail && get(`SELECT 1 FROM conversations WHERE id = ? AND status = 'resolved' AND handover_at IS NOT NULL`, conversation.id)) {
    writeEntity('conversation', String(conversation.id), { handover_at: null, handover_by: null }, asWidget(widget));
    // And what waited then is over, answered or not: it would be waited for again with the next question.
    run(`UPDATE conversation_messages SET answered_at = ? WHERE conversation_id = ? AND author = 'visitor' AND handover IS NOT NULL AND answered_at IS NULL`, Date.now(), conversation.id);
  }
  const { row } = writeEntity('conversationMessage', uid(), {
    workspace_id: conversation.workspace_id,
    conversation_id: conversation.id,
    author: 'visitor',
    author_id: null,
    body: text,
    files,
    page: page.replace(/\s+/g, ' ').trim().slice(0, PAGE_CHARS) || null,
  }, asWidget(widget));
  setTyping(String(conversation.id), 'visitor', false);
  return row;
}

/** The visitor has seen everything up to now. */
export function markVisitorRead(conversation: Row): void {
  const widget = get<Row>(`SELECT * FROM widgets WHERE id = ?`, conversation.widget_id)!;
  writeEntity('conversation', String(conversation.id), { visitor_read_at: Date.now() }, asWidget(widget));
}

/**
 * Who hears about a visitor's message.
 *
 * Whoever it is assigned to; otherwise the widget's agents; otherwise the
 * workspace's owners and admins, so that a widget nobody configured still
 * reaches somebody who can configure it. Never anybody who cannot see the
 * project, whatever the list says — and when that leaves a step with nobody
 * on it, the next step is asked rather than nobody being told. An assignee who
 * lost access to the project, or an agents list of people who left, used to
 * mean a visitor's line reached no one.
 */
export function teamOf(widget: Row, conversation: Row): string[] {
  const canSee = (userId: string) => canSeeProject(userId, String(conversation.project_id));
  const steps: (() => string[])[] = [
    () => (conversation.assignee_id ? [String(conversation.assignee_id)] : []),
    () => parseIds(widget.agents),
    () => all<Row>(
      `SELECT user_id FROM workspace_members
        WHERE workspace_id = ? AND role IN ('owner', 'admin') AND deleted_at IS NULL`,
      widget.workspace_id,
    ).map((member) => String(member.user_id)),
  ];
  for (const step of steps) {
    const people = [...new Set(step())].filter(canSee);
    if (people.length) return people;
  }
  return [];
}

/** How far back the usual answer time looks, and how many answers it takes before there is a "usual". */
const REPLY_WINDOW_MS = 30 * 86_400_000;
const REPLY_SAMPLES_MIN = 5;
/** Past this the honest thing to say is nothing: "usually answers in 40 hours" helps nobody. */
const REPLY_SAY_MAX_MS = 24 * 3600_000;
const REPLY_CACHE_MS = 10 * 60_000;
const replyTimes = new Map<string, { at: number; minutes: number | null }>();

/**
 * How many minutes a visitor of this widget usually waits for a person, or
 * null where there is nothing honest to say.
 *
 * Measured, never typed in: from the visitor's first line — or, where a model
 * answered first, from the moment a person was asked for — to a member's first
 * answer, the middle one of the last thirty days. The middle and not the
 * average, because one question left over a weekend would otherwise speak for
 * all of them. Fewer than five answers is not a habit yet.
 *
 * Kept for ten minutes: every window that opens asks, and the answer moves by
 * the day.
 */
export function usualReplyMinutes(widgetId: string, now = Date.now()): number | null {
  const kept = replyTimes.get(widgetId);
  if (kept && now - kept.at < REPLY_CACHE_MS) return kept.minutes;
  const waits = all<Row>(
    `SELECT c.handover_at,
            (SELECT MIN(m.created_at) FROM conversation_messages m
              WHERE m.conversation_id = c.id AND m.author = 'bot' AND m.deleted_at IS NULL) AS model,
            (SELECT MIN(m.created_at) FROM conversation_messages m
              WHERE m.conversation_id = c.id AND m.author = 'bot' AND m.handover IS NOT NULL AND m.deleted_at IS NULL) AS handed,
            (SELECT MIN(m.created_at) FROM conversation_messages m
              WHERE m.conversation_id = c.id AND m.author = 'visitor' AND m.deleted_at IS NULL) AS asked,
            (SELECT MIN(m.created_at) FROM conversation_messages m
              WHERE m.conversation_id = c.id AND m.author = 'agent' AND m.deleted_at IS NULL) AS answered
       FROM conversations c
      WHERE c.widget_id = ? AND c.deleted_at IS NULL AND c.created_at >= ?
      ORDER BY c.created_at DESC LIMIT 200`,
    widgetId, now - REPLY_WINDOW_MS,
  ).filter((row) => row.asked && row.answered)
    .map((row) => {
      const before = (at: unknown) => !!at && Number(at) < Number(row.answered);
      if (before(row.handover_at)) return Number(row.answered) - Number(row.handover_at);
      // A member who steps in unasked is the takeover itself: the wait before it began with the question.
      if (Number(row.handover_at) === Number(row.answered) && !before(row.handed)) return Number(row.answered) - Number(row.asked);
      // Given back or reopened since, which takes `handover_at` away or puts a
      // later one there: the line that handed over still says when. Where a
      // person was asked for by the button there is none, and a wait counted
      // from the first question would be hours with the model told to every
      // visitor as hours without an answer.
      if (before(row.handed)) return Number(row.answered) - Number(row.handed);
      if (before(row.model)) return -1;
      return Number(row.answered) - Number(row.asked);
    })
    .filter((wait) => wait >= 0)
    .sort((a, b) => a - b);
  const middle = waits[Math.floor(waits.length / 2)];
  const minutes = waits.length < REPLY_SAMPLES_MIN || middle > REPLY_SAY_MAX_MS ? null : Math.max(1, Math.round(middle / 60_000));
  replyTimes.set(widgetId, { at: now, minutes });
  return minutes;
}

/**
 * Where an answer should go when nobody is there to give it now: typed into the
 * window after the question, where it was asked for before it.
 */
export function leaveAddress(widget: Row, conversation: Row, email: string, name: string | null): void {
  writeEntity('conversation', String(conversation.id), {
    visitor_email: email,
    ...(name && !conversation.visitor_name ? { visitor_name: name } : {}),
  }, asWidget(widget));
}

/**
 * How long a visitor's burst of messages counts as one.
 *
 * People write a support message the way they write a chat message: three
 * lines in a row. A notification for each is a phone buzzing three times about
 * one question, which teaches the team to mute it.
 */
const BURST_MS = 5 * 60_000;

/**
 * Tell the team about a visitor's line — once per burst, unless `now`.
 *
 * A system write tells no listeners (see `afterWrite`), so this is called
 * directly, the way an intake form tells. `now` is the hand-over: the model has
 * been answering, and this line is the one a person has to pick up.
 */
export function tellTeam(widget: Row, conversation: Row, message: Row, now = false): void {
  const previous = get<Row>(
    `SELECT author, created_at FROM conversation_messages
      WHERE conversation_id = ? AND id <> ? AND deleted_at IS NULL
      ORDER BY created_at DESC LIMIT 1`,
    conversation.id, message.id,
  );
  if (!now && previous?.author === 'visitor' && Number(message.created_at) - Number(previous.created_at) < BURST_MS) return;
  const files = parseFiles(message.files);
  const body = String(message.body ?? '') ? excerpt(String(message.body), 280) : files.map((file) => file.name).join(', ');
  for (const userId of teamOf(widget, conversation)) {
    createNotification({
      workspaceId: String(conversation.workspace_id),
      userId,
      kind: 'support',
      title: translatorFor(userId)('notify.support', { name: visitorLabel(conversation as Conversation), widget: String(widget.name) }),
      body,
      projectId: String(conversation.project_id),
      conversationId: String(conversation.id),
    });
  }
}

export function parseFiles(value: unknown): ConversationFile[] {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/* ----------------------------------------------------------------- typing */

/**
 * Who is typing in which conversation, in memory and nowhere else.
 *
 * A signal that is stale in six seconds has no business in a table, a sync
 * feed or a backup. It is lost on a restart, which costs one dot.
 */
const typing = new Map<string, { visitor: number; agent: number }>();
const typingListeners = new Set<(conversationId: string) => void>();

export function setTyping(conversationId: string, who: 'visitor' | 'agent', on: boolean): void {
  const entry = typing.get(conversationId) ?? { visitor: 0, agent: 0 };
  const until = on ? Date.now() + SUPPORT_TYPING_MS : 0;
  if (entry[who] === until) return;
  entry[who] = until;
  if (!entry.visitor && !entry.agent) typing.delete(conversationId);
  else typing.set(conversationId, entry);
  for (const listener of typingListeners) listener(conversationId);
}

export function typingIn(conversationId: string): { visitor: boolean; agent: boolean } {
  const entry = typing.get(conversationId);
  const now = Date.now();
  return { visitor: (entry?.visitor ?? 0) > now, agent: (entry?.agent ?? 0) > now };
}

export function onTyping(listener: (conversationId: string) => void): () => void {
  typingListeners.add(listener);
  return () => typingListeners.delete(listener);
}

/** What the model is at while it is "typing": looking for the pages, or reading them. */
export interface Doing { step: 'search' | 'read'; pages?: string[] }
const doings = new Map<string, Doing>();

/** Said with the next "typing", which is also what takes it back. */
export function setDoing(conversationId: string, doing: Doing | null): void {
  if (doing) doings.set(conversationId, doing);
  else doings.delete(conversationId);
  if (doing) for (const listener of typingListeners) listener(conversationId);
}

export const doingIn = (conversationId: string): Doing | null => doings.get(conversationId) ?? null;

/**
 * What the page a visitor is on has said it can do, by conversation: a form it
 * did not register is a button the answer promises and nobody finds. As fleeting
 * as the page, so in memory: a line by email says none, and a restart leaves none.
 */
const canDo = new Map<string, string[]>();
export function setCanDo(conversationId: string, actions: string[]): void {
  if (actions.length) canDo.set(conversationId, actions);
  else canDo.delete(conversationId);
}
export const canDoIn = (conversationId: string): string[] => canDo.get(conversationId) ?? [];

/**
 * What the model has written of an answer that is not out yet, by
 * conversation. In memory beside "typing", and for the same reason: it is not
 * a line of the conversation until it is finished, checked and written, and
 * then it is that line — under the id it carries here, so a window that was
 * drawing the one goes on with the other.
 */
export interface Draft { id: string; text: string }
const drafts = new Map<string, Draft>();
const draftListeners = new Set<(conversationId: string) => void>();

export function setDraft(conversationId: string, draft: Draft | null): void {
  if (!draft && !drafts.has(conversationId)) return;
  if (draft) drafts.set(conversationId, draft);
  else drafts.delete(conversationId);
  for (const listener of draftListeners) listener(conversationId);
}

export const draftIn = (conversationId: string): Draft | null => drafts.get(conversationId) ?? null;

export function onDraft(listener: (conversationId: string) => void): () => void {
  draftListeners.add(listener);
  return () => draftListeners.delete(listener);
}

/* ------------------------------------------------------------ into a task */

/**
 * A conversation as a task description: where it came from, then who said
 * what, oldest first.
 *
 * The first line links back to the conversation, so whoever works the task can
 * answer the person who asked. Pictures go in as pictures, through the same
 * `/files` route the inbox shows them with — which also keeps them out of the
 * trash for as long as the task shows them. The visitor's name is prose, not a
 * user — the same as an intake reporter.
 */
export function transcript(conversation: Row, names: (userId: string) => string, from: string, assistant: string): string {
  const visitor = visitorLabel(conversation as Conversation);
  const lines = messagesOf(String(conversation.id), 100).map((message) => {
    // The model's lines have no author id, and asking for the name of nobody
    // answered "Somebody" — a task that said a person wrote what a model did.
    const who = message.author === 'visitor' ? visitor
      : message.author === 'bot' ? assistant
        : names(String(message.author_id ?? ''));
    const at = new Date(Number(message.created_at)).toISOString().slice(0, 16).replace('T', ' ');
    const files = parseFiles(message.files)
      .map((file) => `![${file.name.replace(/[[\]]/g, '')}](/files/${file.hash}/${encodeURIComponent(file.name)})`)
      .join(' ');
    return `**${who}** · ${at}\n\n${[String(message.body ?? ''), files].filter(Boolean).join('\n\n')}`;
  });
  return [`[${from}](/support/${conversation.id})`, ...lines].join('\n\n---\n\n');
}

/** A title from the visitor's first words, or their name when they sent only a picture. */
export function taskTitle(conversation: Row): string {
  const first = get<Row>(
    `SELECT body FROM conversation_messages
      WHERE conversation_id = ? AND author = 'visitor' AND deleted_at IS NULL AND body <> ''
      ORDER BY created_at ASC LIMIT 1`,
    conversation.id,
  );
  const words = first ? excerpt(String(first.body), 80) : '';
  return words || `Support: ${visitorLabel(conversation as Conversation)}`;
}

/**
 * The conversation as a task in the widget's project: the visitor's first
 * words as its title, a link back and the transcript as its description.
 *
 * Once: a conversation that is already a task says so — unless that task has
 * been deleted since, which leaves nothing to open. The inbox's button and the
 * MCP tool both come here, so the two cannot drift apart.
 */
export function conversationAsTask(conversation: Row, opts: WriteOpts, locale: Locale, title?: string): { task: Row; conversation: Row } {
  if (conversation.task_id && get(`SELECT 1 FROM tasks WHERE id = ? AND deleted_at IS NULL`, conversation.task_id)) {
    throw badRequest('This conversation is already a task');
  }
  const widget = get<Row>(`SELECT name FROM widgets WHERE id = ?`, conversation.widget_id);
  const { row: task } = writeEntity('task', uid(), {
    workspace_id: conversation.workspace_id,
    project_id: conversation.project_id,
    title: String(title ?? '').trim() || taskTitle(conversation),
    // What was said to a visitor, and by one, calls nobody here to the task.
    description: quote(opts.workspaceId, transcript(conversation, displayName, translate(locale, 'support.taskFrom', {
      name: visitorLabel(conversation as Conversation),
      widget: String(widget?.name ?? ''),
    }), translate(locale, 'support.assistant'))),
    created_by: opts.actorId,
  }, opts);
  writeEntity('conversation', String(conversation.id), { task_id: task.id }, { ...opts, system: true });
  return { task, conversation: get<Row>(`SELECT * FROM conversations WHERE id = ?`, conversation.id)! };
}
