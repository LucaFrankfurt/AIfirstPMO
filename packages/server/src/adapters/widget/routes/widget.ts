/**
 * The widget's side of the wall: what a visitor's browser talks to.
 *
 * Everything here is reached from the iframe this server serves at
 * `/w/:widget`, so it is same-origin and needs no CORS — the host site only
 * ever loads `widget.js` and frames the page. Nothing here reads the app's
 * session: a visitor is identified by the token their site signed, or by
 * nothing at all on an anonymous widget, and holds a session of ours after.
 *
 * Every route asks `liveWidget` first. A widget switched off, deleted, or in a
 * workspace that turned support off answers like one that never existed.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ANSWER_RATINGS, excerpt, pickContext, type ConversationFile } from '@kolibri/shared';
import { all, get, type Row } from '../../../kernel/platform/db/index.ts';
import { env } from '../../../kernel/platform/env.ts';
import { buildCsp } from '../../../kernel/platform/csp.ts';
import { subscribe } from '../../../kernel/platform/bus.ts';
import {
  HttpError, badRequest, decodeParam, notFound, readBody, readJson, type Ctx, type Router,
} from '../../../kernel/platform/http.ts';
import { uid } from '../../../kernel/platform/ids.ts';
import { byAddress, enforce, LIMITS } from '../../../kernel/identity/ratelimit.ts';
import { contentDisposition, disposition } from '../../../kernel/files/mime.ts';
import * as storage from '../../../kernel/files/storage.ts';
import { storeFile } from '../../../kernel/files/uploads.ts';
import { displayName } from '../../../kernel/write-path/repo.ts';
import {
  actionCame, contextFieldsOf, contextOf, conversationFor, conversationsOfVisitor, keepContext, leaveAddress, liveWidget, markVisitorRead, messagesOf,
  doingIn, draftIn, newConversation, onDraft, onTyping, parseFiles, postVisitorMessage, rateAnswer, resolveByVisitor, setCanDo, setTyping, typingIn, unreadByVisitor,
  teamOf, usualReplyMinutes, visitorsOwn, widgetSecret, type Visitor,
} from '../../../modules/support/support.ts';
import { assistantReady, handOver, respondTo } from '../../../modules/support/assistant.ts';
import { snapshot } from '../../../modules/chat/presence.ts';
import { fileSignature, fileSigned, keyTag, readSession, signSession, verifyHostToken, type Session } from '../token.ts';
import { withdrawMail } from '../mail.ts';

/** The iframe page, built by Vite beside the app's own `index.html`. */
export const WIDGET_FILE = 'widget.html';

/** A signed visitor comes back with a fresh token on every page; an anonymous one has only this. */
const SIGNED_SESSION_MS = 12 * 3600_000;
const ANONYMOUS_SESSION_MS = 30 * 86_400_000;

/** What a visitor may send: pictures, which is what a support question is missing. */
const VISITOR_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const VISITOR_UPLOAD_BYTES = 8 * 1024 * 1024;

/**
 * The app's own policy, with the one thing a widget needs changed: who may
 * frame it. This instance itself, so the settings screen can show a preview,
 * and the sites the widget lists. The origins went through `cleanOrigins`, so
 * none of them can carry a space or a semicolon into the header.
 */
function widgetCsp(origins: string[]): string {
  return buildCsp(env.storage).replace("frame-ancestors 'none'", `frame-ancestors 'self' ${origins.join(' ')}`.trim());
}

const originsOf = (widget: Row): string[] => {
  try {
    const parsed = JSON.parse(String(widget.origins ?? '[]'));
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
};

/** The parts of a widget a stranger may know. Never the secret, never the agents. */
const publicView = (widget: Row) => ({
  id: widget.id,
  name: widget.name,
  greeting: widget.greeting ?? null,
  color: widget.color ?? null,
  identity: widget.identity,
  questions: listOf(widget.questions),
  hours: widget.hours ?? null,
});

/** How many of the team a start page names. */
const FACES_MAX = 3;

/**
 * Who is here, for a widget that says so — and null for one that does not.
 *
 * Asked by anybody who opens the window, before a session: so it is off unless
 * an admin switches it on, a first name and initials and no more, and only of
 * the people this widget's visitors would be answered by. "Here" is having
 * Kolibri open, which is what the team's own green dot means.
 */
const teamView = (widget: Row) => {
  if (!Number(widget.show_team)) return null;
  const people = teamOf(widget, { project_id: widget.project_id });
  const here = new Set(snapshot(new Set(people)).map((one) => one.userId));
  return {
    here: people.filter((id) => here.has(id)).slice(0, FACES_MAX).map((id) => {
      const words = displayName(id).split(/\s+/).filter(Boolean);
      return {
        name: words[0] ?? '',
        initials: [words[0], words.length > 1 ? words[words.length - 1] : ''].map((word) => [...(word ?? '')][0] ?? '').join('').toUpperCase(),
      };
    }),
    reply_minutes: usualReplyMinutes(String(widget.id)),
  };
};

/**
 * Whether a model answers this visitor first, and which of their own facts it
 * is given — said in the window before they write, because they are owed both:
 * that it is a machine (AI Act Art. 50) and what it was told about them. Labels
 * only; the values are theirs and they know them.
 */
const assistantView = (widget: Row, conversation: Row) => {
  const answers = widget.assistant === 'answer' && assistantReady(widget);
  return { answers, sees: answers ? contextOf(widget, conversation).map((fact) => fact.label) : [] };
};

const conversationView = (conversation: Row) => ({
  id: conversation.id,
  status: conversation.status,
  agent_read_at: conversation.agent_read_at ?? null,
  // What they have seen, so a window opened quietly on a later page can count what they have not.
  visitor_read_at: conversation.visitor_read_at ?? null,
  visitor_name: conversation.visitor_name ?? null,
  // Whether an answer could reach them once they have gone; the address itself is theirs and they know it.
  reachable: !!conversation.visitor_email,
  handover_at: conversation.handover_at ?? null,
  // Who asked for a person: until a `member` writes, the assistant still answers what its pages cover.
  handover_by: conversation.handover_by ?? null,
});

const isRating = (value: unknown): value is (typeof ANSWER_RATINGS)[number] => ANSWER_RATINGS.some((one) => one === value);

const listOf = (value: unknown): string[] => {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
};

/** A chat in the visitor's list of their own: when, how it ended, the last thing said, and what they have not read. */
function summaryView(conversation: Row) {
  const last = get<Row>(
    `SELECT author, author_id, body, files FROM conversation_messages WHERE conversation_id = ? AND deleted_at IS NULL
      ORDER BY created_at DESC LIMIT 1`,
    conversation.id,
  );
  const said = last ? String(last.body ?? '') || parseFiles(last.files).map((file) => file.name).join(', ') : '';
  return {
    id: conversation.id,
    status: conversation.status,
    created_at: conversation.created_at,
    last_message_at: conversation.last_message_at ?? null,
    said: said ? excerpt(said, 90) : '',
    author: last?.author ?? null,
    agent: last?.author === 'agent' ? displayName(String(last.author_id ?? '')) : null,
    unread: unreadByVisitor(conversation),
  };
}

/** A message as the visitor sees it: who answered is a name, not a user id; the model is the model. */
/**
 * Where a visitor can read each page a model's line rests on, as the page says
 * now: its public address while it is still public knowledge, or none. By id,
 * so a page renamed since still links; by the title the line was written with,
 * which is what the visitor read under it.
 */
function sourceLinks(message: Row): { title: string; url: string | null }[] {
  const titles = listOf(message.sources).map(String);
  const ids = listOf(message.source_ids).map(String);
  const pages = new Map(ids.length ? all<Row>(
    `SELECT id, public_url FROM pages
      WHERE id IN (${ids.map(() => '?').join(',')}) AND deleted_at IS NULL AND public_knowledge = 1 AND access <> 'private'`,
    ...ids,
  ).map((row) => [String(row.id), row.public_url ? String(row.public_url) : null]) : []);
  return titles.map((title, at) => ({ title, url: pages.get(ids[at] ?? '') ?? null }));
}

const messageView = (message: Row) => ({
  id: message.id,
  author: message.author,
  agent: message.author === 'agent' ? displayName(String(message.author_id ?? '')) : null,
  body: message.body,
  files: parseFiles(message.files),
  sources: listOf(message.sources),
  // Only for the model's lines: the pages it rests on, linked where they can
  // be read, and the addresses its words may link to.
  ...(message.author === 'bot' ? {
    source_links: sourceLinks(message), links: listOf(message.links), suggestions: listOf(message.suggestions), rating: message.rating ?? null,
    action: message.action ? JSON.parse(String(message.action)) : null,
    // A first name, as the start page gives it: whose word the answer rests on.
    confirmed_by: message.confirmed_by ? displayName(String(message.confirmed_by)).split(/\s+/)[0] : null,
  } : {}),
  created_at: message.created_at,
  seq: message.seq,
});

const sessionEnded = () => new HttpError(401, 'The chat session has ended', 'session_expired');

/** A session for one conversation of this widget, until `exp` — naming the key a signed visitor came in under. */
const sessionFor = (widget: Row, conversationId: string, exp: number): string =>
  signSession({
    w: String(widget.id), c: conversationId, exp,
    ...(widget.identity === 'signed' ? { k: keyTag(widgetSecret(widget)) } : {}),
  });

/**
 * Whether a session still lets its holder in, given what the widget is now.
 *
 * A session is signed once and believed until it expires, so everything that
 * should end one early is asked again on every request, and on the stream at
 * every change. Two things, each measured to have done nothing before:
 *
 * - **The widget now wants signed-in visitors**, and this one never was: an
 *   anonymous session went on writing for its thirty days after an admin had
 *   switched the widget to signed.
 * - **The secret was rotated** since this visitor signed in. That is what
 *   rotating is for, and the twelve hours a signed session lasts are twelve
 *   hours of a withdrawn key still working.
 *
 * The widget being switched off is `liveWidget`'s, asked before this.
 */
function stillHolds(widget: Row, conversation: Row, session: Session): boolean {
  if (widget.identity !== 'signed') return true;
  return !!Number(conversation.verified) && session.k === keyTag(widgetSecret(widget));
}

function widgetOf(ctx: Ctx): Row {
  const widget = liveWidget(ctx.params.widget);
  if (!widget) throw notFound('No such chat');
  return widget;
}

/**
 * The widget and the conversation this request's session opens.
 *
 * The session rides in a header, except on the stream, where `EventSource`
 * cannot set one — the reason the app's own stream reads a query too.
 */
function visitorOf(ctx: Ctx, fromQuery = false): { widget: Row; conversation: Row; expiresAt: number; session: Session } {
  const widget = widgetOf(ctx);
  const token = String(ctx.req.headers['x-widget-session'] ?? (fromQuery ? ctx.query.get('session') ?? '' : ''));
  const session = readSession(token, String(widget.id));
  if (!session) throw sessionEnded();
  const conversation = get<Row>(
    `SELECT * FROM conversations WHERE id = ? AND widget_id = ? AND deleted_at IS NULL`,
    session.c, widget.id,
  );
  if (!conversation || !stillHolds(widget, conversation, session)) throw sessionEnded();
  return { widget, conversation, expiresAt: session.exp, session };
}

const cleanText = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;

const cleanEmail = (value: unknown): string | null => {
  const email = cleanText(value, 254);
  return email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
};

/**
 * Files a visitor names must be ones this conversation's session uploaded a
 * moment before through `/w/:widget/files` — which signed each one for this
 * conversation (`fileSignature`) — and pictures, as that route only takes.
 * Being stored in the workspace was the old test, and it let a visitor attach
 * anything a member had uploaded, given its hash.
 */
function storedFiles(conversation: Row, value: unknown): ConversationFile[] {
  const conversationId = String(conversation.id);
  return parseFiles(value)
    .filter((file) => file && typeof file.hash === 'string' && /^[0-9a-f]{64}$/.test(file.hash))
    .filter((file) => fileSigned(conversationId, file.hash, (file as { sig?: unknown }).sig))
    .slice(0, 5)
    .map((file) => get<Row>(`SELECT * FROM files WHERE hash = ? AND workspace_id = ?`, file.hash, conversation.workspace_id))
    .filter((row): row is Row => !!row && VISITOR_TYPES.has(String(row.mime)))
    .map((row) => ({
      hash: String(row.hash), name: String(row.name), type: String(row.mime), size: Number(row.size),
      width: row.width ?? null, height: row.height ?? null,
    }));
}

export function registerWidgetRoutes(router: Router): void {
  /** The page inside the iframe. Framed only by the sites the widget names, and by this instance. */
  router.get('/w/:widget', (ctx: Ctx) => {
    const widget = get<Row>(`SELECT * FROM widgets WHERE id = ? AND deleted_at IS NULL`, ctx.params.widget);
    if (!widget) throw notFound('No such chat');
    const file = join(env.webDir, WIDGET_FILE);
    if (!existsSync(file)) throw notFound('This build has no chat page; run "npm run build"');
    const page = readFileSync(file);
    ctx.res.setHeader('content-security-policy', widgetCsp(originsOf(widget)));
    ctx.res.removeHeader('x-frame-options');
    ctx.res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': String(page.length),
      'cache-control': 'no-cache',
      'x-robots-tag': 'noindex, nofollow',
    });
    ctx.res.end(page);
    return undefined;
  });

  /**
   * What the window looks like, before anybody is known: the widget, who is
   * here where it says so, and whether a model answers first — which a visitor
   * is owed before their first word, and that word is now written on the start
   * page, with no conversation yet to ask.
   */
  router.get('/w/:widget/config', (ctx: Ctx) => {
    const widget = widgetOf(ctx);
    return {
      widget: publicView(widget),
      team: teamView(widget),
      assistant: { answers: widget.assistant === 'answer' && assistantReady(widget) },
    };
  });

  /**
   * Who is writing, settled once.
   *
   * A signed widget wants the host's token and believes nothing else. An
   * anonymous one asks nothing: the window opens a session with the visitor's
   * first line. A name and an address are still taken as typed — both optional,
   * both shown to the team as unverified — and a program that filled in the
   * field no person can see is refused.
   */
  router.post('/w/:widget/session', async (ctx: Ctx) => {
    enforce(ctx, byAddress(ctx, LIMITS.widgetSession, 'widget-session'));
    const widget = widgetOf(ctx);
    // Room for a token carrying two long fields (`CONTEXT_LONG_VALUE_MAX` each)
    // in a script of three bytes a character, base64url on top: refused whole
    // past this, so the limit is the worst the fields allow, not a typical one.
    const body = await readJson<{ token?: string; name?: string; email?: string; website?: string }>(ctx, 128 * 1024);
    let visitor: Visitor;
    if (widget.identity === 'anonymous') {
      if (cleanText(body.website, 200)) throw badRequest('That did not look like a person');
      visitor = { id: `anon-${uid()}`, name: cleanText(body.name, 120), email: cleanEmail(body.email), verified: false };
    } else {
      const claims = verifyHostToken(widgetSecret(widget), String(body.token ?? ''));
      const context = pickContext(claims.ctx, contextFieldsOf(widget));
      visitor = { id: claims.sub, name: claims.name, email: claims.email, verified: true, context };
    }
    const conversation = conversationFor(widget, visitor);
    const expiresAt = Date.now() + (widget.identity === 'anonymous' ? ANONYMOUS_SESSION_MS : SIGNED_SESSION_MS);
    return {
      session: sessionFor(widget, String(conversation.id), expiresAt),
      expiresAt,
      conversation: conversationView(conversation),
    };
  });

  router.get('/w/:widget/messages', (ctx: Ctx) => {
    const { widget, conversation } = visitorOf(ctx);
    return {
      conversation: conversationView(conversation),
      messages: messagesOf(String(conversation.id)).map(messageView),
      assistant: assistantView(widget, conversation),
    };
  });

  router.post('/w/:widget/messages', async (ctx: Ctx) => {
    enforce(ctx, byAddress(ctx, LIMITS.widgetMessage, 'widget-message'));
    const { widget, conversation } = visitorOf(ctx);
    const body = await readJson<{ body?: string; files?: unknown; page?: unknown; actions?: unknown }>(ctx, 64 * 1024);
    const message = postVisitorMessage(
      conversation, String(body.body ?? ''), storedFiles(conversation, body.files), { page: typeof body.page === 'string' ? body.page : '' },
    );
    // Kept in memory, so only what the widget knows, and only with a line that was taken.
    const listed = String(widget.app_actions ?? '');
    setCanDo(String(conversation.id), [...new Set(listOf(body.actions))].filter((name) => name && listed.includes(JSON.stringify(name))));
    respondTo(conversation, message);
    return { message: messageView(message) };
  });

  /**
   * The host's newest word on a signed visitor, for the conversation they are in.
   *
   * The window asked the host for a token once, when it opened, and the facts
   * in it (`ctx`) were then all the model knew for the twelve hours a session
   * lasts. A host app that moves between its own screens without reloading
   * keeps one window, so a merchant who finished a setup step and asked what
   * was left was told the list from before. The window now sends a fresh token
   * before each line, and this keeps its facts.
   *
   * Only a token for the person the conversation belongs to: a token for
   * anyone else would rewrite what the model believes about this visitor. Its
   * own limit, so a line written never waits on another's budget.
   */
  router.post('/w/:widget/context', async (ctx: Ctx) => {
    enforce(ctx, byAddress(ctx, LIMITS.widgetMessage, 'widget-context'));
    const { widget, conversation } = visitorOf(ctx);
    if (widget.identity === 'anonymous') throw badRequest('An anonymous widget takes no token');
    // Room for two long fields, as on `/session`.
    const body = await readJson<{ token?: string }>(ctx, 128 * 1024);
    const claims = verifyHostToken(widgetSecret(widget), String(body.token ?? ''));
    if (claims.sub !== String(conversation.visitor_id)) {
      throw new HttpError(403, 'The token names somebody other than this conversation\'s visitor', 'other_visitor');
    }
    const context = pickContext(claims.ctx, contextFieldsOf(widget));
    keepContext(String(conversation.id), { id: claims.sub, name: claims.name, email: claims.email, verified: true, context });
    return { ok: true };
  });

  /** The visitor has seen the thread: say so, and withdraw the email an answer was waiting behind. */
  router.post('/w/:widget/read', (ctx: Ctx) => {
    enforce(ctx, byAddress(ctx, LIMITS.widgetSignal, 'widget-signal'));
    const { conversation } = visitorOf(ctx);
    markVisitorRead(conversation);
    withdrawMail(String(conversation.id));
    return { ok: true };
  });

  /**
   * "Start a new chat": a fresh conversation for the same visitor, and a
   * session for it that ends when the old one would have.
   *
   * The one they leave is resolved on the way out. The window shows one
   * conversation, so an answer in the old one would reach the visitor only by
   * email, if at all — and an open conversation nobody will read again sits in
   * the team's list for ever.
   */
  router.post('/w/:widget/conversations', (ctx: Ctx) => {
    enforce(ctx, byAddress(ctx, LIMITS.widgetSession, 'widget-session'));
    const { widget, conversation, expiresAt } = visitorOf(ctx);
    resolveByVisitor(widget, conversation, { left: true });
    const fresh = newConversation(widget, conversation);
    return {
      session: sessionFor(widget, String(fresh.id), expiresAt),
      expiresAt,
      conversation: conversationView(fresh),
    };
  });

  /**
   * The visitor's own chats with this widget, newest first — the same widget
   * and the same visitor id as the session, so a signed visitor sees what
   * their own site's id has said and nobody else's.
   */
  router.get('/w/:widget/conversations', (ctx: Ctx) => {
    const { conversation } = visitorOf(ctx);
    return {
      conversations: conversationsOfVisitor(conversation)
        .map((row) => ({ ...summaryView(row), current: row.id === conversation.id })),
    };
  });

  /** Go back to one of those: a session for it, ending when this one would have. */
  router.post('/w/:widget/conversations/:id/open', (ctx: Ctx) => {
    enforce(ctx, byAddress(ctx, LIMITS.widgetSession, 'widget-session'));
    const { widget, conversation, expiresAt } = visitorOf(ctx);
    const other = visitorsOwn(conversation, ctx.params.id);
    if (!other) throw notFound('No such chat');
    return {
      session: sessionFor(widget, String(other.id), expiresAt),
      expiresAt,
      conversation: conversationView(other),
    };
  });

  /** The visitor says it is done. Writing again reopens it, as it does after the team resolved it. */
  router.post('/w/:widget/resolve', (ctx: Ctx) => {
    enforce(ctx, byAddress(ctx, LIMITS.widgetSignal, 'widget-signal'));
    const { widget, conversation } = visitorOf(ctx);
    resolveByVisitor(widget, conversation);
    return { ok: true };
  });

  /** What the visitor made of an answer: it helped, or what was not right about it. */
  router.post('/w/:widget/rate', async (ctx: Ctx) => {
    enforce(ctx, byAddress(ctx, LIMITS.widgetSignal, 'widget-signal'));
    const { widget, conversation } = visitorOf(ctx);
    const body = await readJson<{ message?: string; rating?: string }>(ctx, 4096);
    if (!isRating(body.rating)) throw badRequest(`"rating" is one of ${ANSWER_RATINGS.join(', ')}`);
    if (!rateAnswer(widget, conversation, String(body.message ?? ''), body.rating)) throw notFound('No such answer');
    return { ok: true };
  });

  /** An action the visitor pressed was carried out by their own page, or was not. It is that page's word. */
  router.post('/w/:widget/action', async (ctx: Ctx) => {
    enforce(ctx, byAddress(ctx, LIMITS.widgetSignal, 'widget-signal'));
    const { widget, conversation } = visitorOf(ctx);
    const body = await readJson<{ message?: string; outcome?: string }>(ctx, 4096);
    if (body.outcome !== 'done' && body.outcome !== 'failed') throw badRequest('"outcome" is done or failed');
    if (!actionCame(widget, conversation, String(body.message ?? ''), body.outcome)) throw notFound('No such action');
    return { ok: true };
  });

  /**
   * "I would like a person": the team is told now, and of every line the
   * visitor writes until one of them answers. The model answers on meanwhile
   * (`modelMayAnswer`) — knowing a person is coming.
   */
  router.post('/w/:widget/handover', (ctx: Ctx) => {
    enforce(ctx, byAddress(ctx, LIMITS.widgetSignal, 'widget-signal'));
    const { widget, conversation } = visitorOf(ctx);
    handOver(conversation, widget, 'visitor');
    return { ok: true };
  });

  /**
   * "Where should the answer go?" — asked after the question, once somebody has
   * to wait for a person, instead of on a form before it. A signed visitor's
   * address is their own site's to say, not theirs to type.
   */
  router.post('/w/:widget/contact', async (ctx: Ctx) => {
    enforce(ctx, byAddress(ctx, LIMITS.widgetSignal, 'widget-signal'));
    const { widget, conversation } = visitorOf(ctx);
    if (widget.identity !== 'anonymous') throw badRequest('A signed-in visitor\'s address comes from their own site');
    const body = await readJson<{ email?: string; name?: string }>(ctx, 4096);
    const email = cleanEmail(body.email);
    if (!email) throw badRequest('That is not an email address');
    leaveAddress(widget, conversation, email, cleanText(body.name, 120));
    return { ok: true };
  });

  router.post('/w/:widget/typing', async (ctx: Ctx) => {
    enforce(ctx, byAddress(ctx, LIMITS.widgetSignal, 'widget-signal'));
    const { conversation } = visitorOf(ctx);
    const body = await readJson<{ typing?: boolean }>(ctx, 1024).catch(() => ({ typing: false }));
    setTyping(String(conversation.id), 'visitor', !!body?.typing);
    return { ok: true };
  });

  /**
   * New messages in this one conversation, as they are written.
   *
   * It listens to the workspace's change feed and asks one indexed question
   * per change, rather than trusting the event's `kind`: the bus coalesces a
   * burst into one event and keeps the first kind, so a task written in the
   * same forty milliseconds as an answer would hide the answer.
   *
   * And one more: whether the team answered in another of this visitor's chats
   * with the widget. That is only `elsewhere`, without the words — the window
   * asks for its list again and shows the dot, so an answer in a chat the
   * visitor moved on from is seen while they are still there, not only by email.
   */
  router.get('/w/:widget/stream', (ctx: Ctx) => {
    const { conversation, session } = visitorOf(ctx, true);
    const id = String(conversation.id);
    let after = Number(ctx.query.get('after') ?? 0) || 0;
    let read = Number(conversation.agent_read_at ?? 0);
    let handedOver = Number(conversation.handover_at ?? 0);
    let handedBy = String(conversation.handover_by ?? '');
    let status = String(conversation.status);
    const newestElsewhere = () => Number(get<Row>(
      `SELECT MAX(m.seq) AS seq FROM conversations c
         JOIN conversation_messages m ON m.conversation_id = c.id
        WHERE c.widget_id = ? AND c.visitor_id = ? AND c.id <> ? AND c.deleted_at IS NULL
          AND m.author <> 'visitor' AND m.deleted_at IS NULL`,
      conversation.widget_id, conversation.visitor_id, id,
    )?.seq ?? 0);
    let elsewhere = newestElsewhere();

    ctx.res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    ctx.res.write('retry: 3000\n\n');
    const send = (event: string, data: unknown) => ctx.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

    let stopped = false;
    const catchUp = () => {
      if (stopped) return;
      for (const message of all<Row>(
        `SELECT * FROM conversation_messages WHERE conversation_id = ? AND seq > ? ORDER BY seq`, id, after,
      )) {
        after = Math.max(after, Number(message.seq));
        if (message.deleted_at) send('gone', { id: message.id });
        else send('message', messageView(message));
      }
      // Asked first, and of the widget as it is now: a stream opened before
      // the widget was switched off — or switched to signed visitors, or its
      // key rotated — went on delivering the team's answers to a window that
      // could no longer write back. Measured.
      //
      // Two different endings. `closed` is the widget gone quiet, which may
      // be for an afternoon: the window says the chat is unavailable and
      // keeps its session, so the visitor finds their conversation again when
      // it is back. `end` is this session being over — the conversation
      // deleted, or a session the widget no longer accepts — and the window
      // asks for a new one, which is refused or granted as for anybody.
      const now = get<Row>(`SELECT * FROM conversations WHERE id = ?`, id);
      const widget = liveWidget(String(conversation.widget_id));
      if (!widget) {
        send('closed', {});
        stop();
        return;
      }
      if (!now || now.deleted_at || !stillHolds(widget, now, session)) {
        send('end', {});
        stop();
        return;
      }
      if (Number(now.agent_read_at ?? 0) !== read) {
        read = Number(now.agent_read_at ?? 0);
        send('read', { agent_read_at: read });
      }
      // Resolved by the team, or reopened: the visitor is told, not left
      // writing into a conversation they cannot see has been closed.
      if (String(now.status) !== status) {
        status = String(now.status);
        send('status', { status });
      }
      if (Number(now.handover_at ?? 0) !== handedOver || String(now.handover_by ?? '') !== handedBy) {
        handedOver = Number(now.handover_at ?? 0);
        handedBy = String(now.handover_by ?? '');
        send('handover', { handover_at: handedOver || null, handover_by: handedBy || null });
      }
      const newest = newestElsewhere();
      if (newest > elsewhere) {
        elsewhere = newest;
        send('elsewhere', {});
      }
    };

    const unsubscribe = subscribe(String(conversation.workspace_id), catchUp);
    /*
     * "Typing", and what the model has written so far. Said when the stream
     * opens as well as when it changes: a visitor's first line opens their
     * session, and by the time this stream is there the model is at work —
     * their first question was the one that showed nothing at all.
     *
     * Ended only after whatever has been written has gone out. The line comes
     * by the change feed, a moment later than the word that nobody is writing,
     * and a window would be empty for that moment.
     */
    let agentWas = false;
    const sayTyping = () => {
      const { agent } = typingIn(id);
      if (agentWas && !agent) catchUp();
      if (stopped || (!agent && !agentWas)) return;
      agentWas = agent;
      send('typing', { agent, doing: agent ? doingIn(id) : null });
    };
    // Only what is new of it: `from` is how much of what was sent still stands.
    let drawn = { id: '', text: '' };
    const sayDraft = () => {
      const draft = draftIn(id);
      if (!draft) {
        if (!drawn.id) return;
        catchUp();
        if (stopped) return;
        drawn = { id: '', text: '' };
        send('draft', { id: null });
        return;
      }
      let from = 0;
      if (draft.id === drawn.id) while (from < drawn.text.length && drawn.text[from] === draft.text[from]) from += 1;
      if (draft.id === drawn.id && from === draft.text.length && from === drawn.text.length) return;
      drawn = { ...draft };
      send('draft', { id: draft.id, from, text: draft.text.slice(from) });
    };
    const unwatch = [
      onTyping((changed) => { if (changed === id) sayTyping(); }),
      onDraft((changed) => { if (changed === id) sayDraft(); }),
    ];
    const keepAlive = setInterval(() => ctx.res.write(': ping\n\n'), 25_000);
    function stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(keepAlive);
      unsubscribe();
      for (const off of unwatch) off();
      ctx.res.end();
    }
    ctx.req.on('close', stop);
    ctx.req.on('error', stop);
    catchUp();
    if (!stopped) {
      sayTyping();
      sayDraft();
    }
    return undefined;
  });

  /** A picture from the visitor. Raw body, like the app's own uploads; images only. */
  router.post('/w/:widget/files', async (ctx: Ctx) => {
    enforce(ctx, byAddress(ctx, LIMITS.widgetUpload, 'widget-upload'));
    const { widget, conversation } = visitorOf(ctx);
    const mime = String(ctx.req.headers['content-type'] ?? '').split(';')[0].trim();
    if (!VISITOR_TYPES.has(mime)) throw badRequest('Only pictures can be sent here');
    const name = decodeParam(String(ctx.req.headers['x-filename'] ?? 'screenshot'), 'x-filename');
    const body = await readBody(ctx.req, VISITOR_UPLOAD_BYTES);
    if (!body.length) throw badRequest('Empty upload');
    const stored = await storeFile({
      workspaceId: String(conversation.workspace_id),
      userId: String(widget.created_by ?? ''),
      name, mime, body,
    });
    return {
      file: {
        hash: stored.hash, name: stored.name, type: mime, size: body.length,
        width: stored.width ?? null, height: stored.height ?? null,
        // Sent back with the message that carries it; never stored on the line.
        sig: fileSignature(String(conversation.id), String(stored.hash)),
      },
    };
  });

  /**
   * A file in this conversation, and only one in it.
   *
   * The hash alone is not enough: it has to appear in a message of the
   * conversation the session opens, so a visitor cannot use this window to
   * read anything else the workspace has stored.
   */
  router.get('/w/:widget/files/:hash', async (ctx: Ctx) => {
    const { conversation } = visitorOf(ctx);
    const hash = ctx.params.hash;
    if (!/^[0-9a-f]{64}$/.test(hash)) throw notFound('No such file');
    const used = get(
      `SELECT 1 FROM conversation_messages WHERE conversation_id = ? AND deleted_at IS NULL AND files LIKE ?`,
      conversation.id, `%"${hash}"%`,
    );
    const file = used && get<Row>(`SELECT * FROM files WHERE hash = ? AND workspace_id = ?`, hash, conversation.workspace_id);
    if (!file) throw notFound('No such file');
    const result = await storage.read(storage.keyFor(String(file.hash), String(file.mime)), (file.storage ?? 'disk') as storage.StorageKind);
    if (!result) throw notFound('File contents are missing from storage');
    const { inline, type } = disposition(String(file.mime));
    ctx.res.writeHead(200, {
      'content-type': type,
      ...(result.size ? { 'content-length': String(result.size) } : {}),
      'content-disposition': contentDisposition(inline ? 'inline' : 'attachment', String(file.name)),
      'cache-control': 'private, max-age=3600',
      'x-content-type-options': 'nosniff',
    });
    result.stream.pipe(ctx.res);
    result.stream.on('error', () => ctx.res.destroy());
    return undefined;
  });
}
