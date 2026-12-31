/**
 * The team's side of support, beyond the rows sync already carries.
 *
 * What is not a patch on a row: the widget's secret, which is handed over on
 * request and never synced; making a task out of a conversation, which creates
 * and numbers one; giving a conversation back to the model, or a fact to answer
 * from; a note to the team; one of a widget's test questions, asked and judged;
 * and "typing", which is not stored at all.
 */
import { TEST_QUESTIONS_MAX, cleanTestQuestions, missOf, testOf, type TestResult } from '@kolibri/shared';
import { currentSeq, get, run, type Row } from '../../../kernel/platform/db/index.ts';
import { publish } from '../../../kernel/platform/bus.ts';
import { HttpError, badRequest, forbidden, notFound, readJson, type Ctx, type Router } from '../../../kernel/platform/http.ts';
import { token } from '../../../kernel/platform/ids.ts';
import { doorOf, hasRole, requireAuth, requireWorkspace } from '../../../kernel/identity/auth.ts';
import { serverClock } from '../../../kernel/write-path/bootstrap.ts';
import { isLocale, localeOf } from '../../../kernel/i18n/i18n.ts';
import { canSeeProject, serialize, writtenTask } from '../../../kernel/write-path/repo.ts';
import { env } from '../../../kernel/platform/env.ts';
import { byValue, enforce } from '../../../kernel/identity/ratelimit.ts';
import { AiError } from '../../ai-review/model.ts';
import { draftArticle } from '../article.ts';
import { answerWithFact, answersToday, draftReply, giveBack, tryAssistant, usageOf } from '../assistant.ts';
import { knowledgeByWidget, knowledgeCoverage } from '../coverage.ts';
import { addNote, conversationAsTask, sealWidgetSecret, setTyping, typingIn, widgetSecret } from '../support.ts';

/** The same allowance a task review has: a person clicking, paced like one. */
const SUGGEST_LIMIT = { burst: env.ai.burst, everySeconds: env.ai.everySeconds, deepens: false };

/**
 * A widget's test questions, each a request of its own: room for the longest
 * list twice — the run that finds an answer gone wrong, and the one after the
 * page is repaired — and the usual pace from there on.
 */
const CHECK_LIMIT = { ...SUGGEST_LIMIT, burst: 2 * TEST_QUESTIONS_MAX };

function widgetForAdmin(ctx: Ctx): Row {
  requireAuth(ctx);
  const widget = get<Row>(`SELECT * FROM widgets WHERE id = ? AND deleted_at IS NULL`, ctx.params.id);
  if (!widget) throw notFound('No such widget');
  requireWorkspace(ctx, String(widget.workspace_id), 'admin');
  return widget;
}

function conversationForMember(ctx: Ctx): Row {
  const auth = requireAuth(ctx);
  const conversation = get<Row>(`SELECT * FROM conversations WHERE id = ? AND deleted_at IS NULL`, ctx.params.id);
  if (!conversation) throw notFound('No such conversation');
  requireWorkspace(ctx, String(conversation.workspace_id), 'member');
  if (!canSeeProject(auth.userId, String(conversation.project_id))) throw forbidden('That project is private');
  return conversation;
}

/**
 * The widget's secret, to an admin whose credential may write.
 *
 * Both routes, reading included, and that is a deliberate difference from the
 * vault, whose reveal takes a read scope: a vault secret is a key to somebody
 * else's system, and this one is a key to this one. Whoever holds it signs any
 * visitor in as any customer and writes into the workspace as them — lines,
 * pictures, conversations — so a read-only token that could fetch it was a
 * read-only token that could write. Measured before this: such a token read
 * the secret, and rotated it, with a 200 each.
 */
function widgetForWriter(ctx: Ctx): Row {
  const widget = widgetForAdmin(ctx);
  if (!ctx.auth!.scopes.has('write')) throw forbidden('Token is read-only');
  return widget;
}

export function registerSupportRoutes(router: Router): void {
  /**
   * How often each knowledge page was the source of a support answer over the
   * last thirty days, and the questions the model handed over for want of a
   * page (`coverage.ts`). Admins, as for a widget's usage: the questions are
   * what visitors wrote.
   */
  router.get('/api/workspaces/:id/knowledge-coverage', (ctx: Ctx) => {
    requireAuth(ctx);
    const workspaceId = String(ctx.params.id);
    const role = requireWorkspace(ctx, workspaceId);
    if (!hasRole(role, 'admin')) throw forbidden('Admins only');
    return knowledgeCoverage(workspaceId, 30);
  });

  /**
   * Which pages each widget's assistant reads, through which page it reaches
   * them, why it leaves one out, and how often its answers rested on each.
   * Admins, as above: what a widget reads is part of its settings.
   */
  router.get('/api/workspaces/:id/knowledge-widgets', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    const workspaceId = String(ctx.params.id);
    requireWorkspace(ctx, workspaceId, 'admin');
    return knowledgeByWidget(workspaceId, auth.userId, 30);
  });

  /**
   * What a widget's model used, today and over the last thirty days, by what
   * it was asked for — as the provider counted it (`assistant_usage`). The
   * numbers `list_widgets` gives over MCP, for the widget's settings, where
   * whoever pays the key looks; admins, as for the rest of those settings.
   */
  router.get('/api/widgets/:id/usage', (ctx: Ctx) => {
    const widget = widgetForAdmin(ctx);
    const id = String(widget.id);
    return {
      today: usageOf(id, 1),
      last_30_days: usageOf(id, 30),
      answers_today: answersToday(id),
      answers_a_day: Number(widget.assistant_budget ?? 0),
    };
  });

  /** The secret a host site signs its visitors' tokens with. Admins only, and only on request. */
  router.get('/api/widgets/:id/secret', (ctx: Ctx) => ({ secret: widgetSecret(widgetForWriter(ctx)) }));

  /**
   * A new secret, for when the old one has been somewhere it should not.
   * Every token signed with the old one stops working at once — which is the point.
   */
  router.post('/api/widgets/:id/secret', (ctx: Ctx) => {
    const widget = widgetForWriter(ctx);
    const secret = token(32);
    // A plain UPDATE: the column is `secret` in the registry, which is what
    // keeps it out of every write a client can make — this route's included.
    run(`UPDATE widgets SET secret = ? WHERE id = ?`, sealWidgetSecret(secret), widget.id);
    // Said on the bus, though no row a device holds has moved: a visitor's
    // stream asks again at every change whether its session still holds, and
    // without a change to hear it would go on delivering under the old key
    // until something else in the workspace happened to be written.
    publish({ workspaceId: String(widget.workspace_id), seq: currentSeq(), kind: 'widget' });
    return { secret };
  });

  /**
   * One of the widget's test questions, by its line: asked as a visitor would,
   * with nothing written, and judged by what the line wants. Only a line that
   * is saved, because the pages, the style and the model it is asked with are
   * the saved ones too.
   */
  router.post('/api/widgets/:id/check', async (ctx: Ctx): Promise<TestResult> => {
    const widget = widgetForWriter(ctx);
    const { line } = await readJson<{ line?: string }>(ctx, 16 * 1024);
    const saved = cleanTestQuestions(serialize('widget', widget)!.test_questions);
    if (typeof line !== 'string' || !saved.includes(line)) throw notFound('That is not one of the widget\'s saved test questions');
    enforce(ctx, [byValue(CHECK_LIMIT, 'support-check', ctx.auth!.userId)]);
    const { question, wanted } = testOf(line);
    try {
      const said = await tryAssistant(widget, question);
      const why = missOf(wanted, said);
      return { ok: !why, why, answer: said.answer, sources: said.sources, handover: said.handover };
    } catch (error) {
      if (!(error instanceof AiError)) throw error;
      throw new HttpError(error.permanent ? 400 : 502, error.message, 'ai_failed');
    }
  });

  /**
   * The conversation as a task in the widget's project, its transcript as the
   * description. Once: a conversation that is already a task says which —
   * unless that task has been deleted since, which leaves nothing to open.
   */
  router.post('/api/conversations/:id/task', async (ctx: Ctx) => {
    const conversation = conversationForMember(ctx);
    const auth = ctx.auth!;
    if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
    const body = await readJson<{ title?: string; locale?: string }>(ctx).catch(() => ({}) as { title?: string; locale?: string });
    // The language the member is looking at, which is not always the one their
    // account has stored: a browser in German on an account never told is.
    const locale = isLocale(body.locale) ? body.locale : localeOf(auth.userId);
    const opts = { workspaceId: String(conversation.workspace_id), actorId: auth.userId, hlc: serverClock.now(), ...doorOf(auth) };
    const made = conversationAsTask(conversation, opts, locale, body.title);
    return { task: writtenTask(made.task, auth.userId), conversation: serialize('conversation', made.conversation) };
  });

  /**
   * A draft answer from the model, for the member to read and send — or not.
   * Nothing is written: the draft comes back and goes into the member's box.
   */
  router.post('/api/conversations/:id/suggest', async (ctx: Ctx) => {
    const conversation = conversationForMember(ctx);
    const auth = ctx.auth!;
    if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
    enforce(ctx, [byValue(SUGGEST_LIMIT, 'support-suggest', auth.userId)]);
    try {
      return await draftReply(conversation);
    } catch (error) {
      if (!(error instanceof AiError)) throw error;
      throw new HttpError(error.permanent ? 400 : 502, error.message, 'ai_failed');
    }
  });

  /**
   * A conversation somebody of the team took, given back to the widget's model:
   * it answers the visitor's next line, and the last one if nobody has.
   */
  router.post('/api/conversations/:id/give-back', (ctx: Ctx) => {
    const conversation = conversationForMember(ctx);
    const auth = ctx.auth!;
    if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
    const opts = { workspaceId: String(conversation.workspace_id), actorId: auth.userId, hlc: serverClock.now(), ...doorOf(auth) };
    return { conversation: serialize('conversation', giveBack(conversation, opts)) };
  });

  /**
   * One fact for the model to answer the open question from, in place of
   * answering oneself: it writes to the visitor and goes on with them.
   */
  router.post('/api/conversations/:id/fact', async (ctx: Ctx) => {
    const conversation = conversationForMember(ctx);
    const auth = ctx.auth!;
    if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
    enforce(ctx, [byValue(SUGGEST_LIMIT, 'support-suggest', auth.userId)]);
    const { fact } = await readJson<{ fact?: string }>(ctx, 16 * 1024);
    if (typeof fact !== 'string' || !fact.trim()) throw badRequest('Write the fact first');
    const opts = { workspaceId: String(conversation.workspace_id), actorId: auth.userId, hlc: serverClock.now(), ...doorOf(auth) };
    try {
      return { message: serialize('conversationMessage', await answerWithFact(conversation, fact.trim().slice(0, 2000), opts)) };
    } catch (error) {
      if (!(error instanceof AiError)) throw error;
      throw new HttpError(error.permanent ? 400 : 502, error.message, 'ai_failed');
    }
  });

  /**
   * An article for a question of this conversation that no page answered, as
   * the knowledge screen lists it: written once by the model from what the
   * team said, filed as a page that is not public knowledge (`article.ts`).
   * Admins, as that list is theirs.
   */
  router.post('/api/conversations/:id/article', async (ctx: Ctx) => {
    const conversation = conversationForMember(ctx);
    const auth = ctx.auth!;
    requireWorkspace(ctx, String(conversation.workspace_id), 'admin');
    if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
    const { question } = await readJson<{ question?: string }>(ctx, 16 * 1024);
    enforce(ctx, [byValue(SUGGEST_LIMIT, 'support-suggest', auth.userId)]);
    const opts = { workspaceId: String(conversation.workspace_id), actorId: auth.userId, hlc: serverClock.now(), ...doorOf(auth) };
    try {
      return { page: serialize('page', await draftArticle(conversation, String(question ?? ''), opts)) };
    } catch (error) {
      if (!(error instanceof AiError)) throw error;
      throw new HttpError(error.permanent ? 400 : 502, error.message, 'ai_failed');
    }
  });

  /** A word to the team about this conversation. The visitor never sees it. */
  router.post('/api/conversations/:id/notes', async (ctx: Ctx) => {
    const conversation = conversationForMember(ctx);
    const auth = ctx.auth!;
    if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
    const { body } = await readJson<{ body?: string }>(ctx, 32 * 1024);
    const opts = { workspaceId: String(conversation.workspace_id), actorId: auth.userId, hlc: serverClock.now(), ...doorOf(auth) };
    return { conversation: serialize('conversation', addNote(conversation, String(body ?? ''), opts)) };
  });

  /** Whether the visitor is typing — asked by the open conversation every few seconds. */
  router.get('/api/conversations/:id/typing', (ctx: Ctx) => ({ visitor: typingIn(String(conversationForMember(ctx).id)).visitor }));

  /** A member is typing, or has stopped. */
  router.post('/api/conversations/:id/typing', async (ctx: Ctx) => {
    const conversation = conversationForMember(ctx);
    const body = await readJson<{ typing?: boolean }>(ctx, 1024).catch(() => ({ typing: false }));
    setTyping(String(conversation.id), 'agent', !!body?.typing);
    return { ok: true };
  });
}
