/**
 * Support: the conversations visitors open through a chat widget, as the
 * inbox shows them.
 *
 * Who sees one is whoever can see the widget's project — the inbox's rule and
 * the pull's, asked again here because a token reaches every row a query can.
 * An answer written here is a member's line like any other, because it goes
 * through the same write: the visitor hears it live, it follows them by email
 * when they have left, it reopens a resolved conversation, and it takes over
 * from the model.
 *
 * The widgets too, because the assistant's answers are only as good as the
 * pages it reads, and whoever writes those pages needs to see which ones it
 * reads, how much of each, and what it says with them — without opening a
 * stranger's conversation on the website to find out.
 */
import {
  APP_ACTIONS_MAX, APP_SCREENS_MAX, ASSISTANT_STYLE_MAX, CONTEXT_FIELDS_MAX, CONTEXT_LONG_FIELDS_MAX, CONTEXT_LONG_VALUE_MAX, CONTEXT_VALUE_MAX, SUPPORT_MESSAGE_MAX,
  TERMS_MAX, TERM_CHARS, WIDGET_ASSISTANTS, WIDGET_HOURS_CHARS, WIDGET_IDENTITIES, WIDGET_QUESTIONS_MAX, WIDGET_QUESTION_CHARS, WRITTEN_LANGUAGES, cleanAppActions, cleanAppScreens, cleanContextFields, cleanOrigins,
  TEST_QUESTIONS_MAX, TEST_QUESTION_CHARS, cleanQuestions, cleanTerms, cleanTestQuestions, isAppPath, isWrittenLanguage, modelMayAnswer, termCounts,
  excerpt, unreadByTeam, visitorLabel, waitingSince, waitsForTeam, widgetSnippet, type Conversation, type WidgetIdentity,
} from '@kolibri/shared';
import { all, get, type Row } from '../../../kernel/platform/db/index.ts';
import { env } from '../../../kernel/platform/env.ts';
import { byValue, enforce } from '../../../kernel/identity/ratelimit.ts';
import { hasFeature } from '../../../kernel/platform/features.ts';
import { uid } from '../../../kernel/platform/ids.ts';
import { isLocale, localeOf } from '../../../kernel/i18n/i18n.ts';
import { canSeeProject, displayName, parseIds, serialize, writeEntity } from '../../../kernel/write-path/repo.ts';
import { SUGGEST_LIMIT, answerWithFact, answersFirst, answersToday, canGiveBack, giveBack, tryAssistant, usageOf } from '../../../modules/support/assistant.ts';
import { draftArticle } from '../../../modules/support/article.ts';
import { knowledgeCoverage } from '../../../modules/support/coverage.ts';
import type { Earlier } from '../../../modules/support/said.ts';
import { knowledgeOf, visibleOf, type KnowledgePage } from '../../../modules/support/knowledge.ts';
import { modelFor } from '../../../modules/ai-review/model.ts';
import { contextFieldsOf, conversationAsTask, messagesOf, parseFiles } from '../../../modules/support/support.ts';
import {
  findMember, findPage, findProject, McpError, requireFeature, requireWrite, str, writtenView, type McpCtx, type ToolDef, workspaceOf, writeOpts,
} from '../kit.ts';

const STATUS = ['open', 'resolved'] as const;
/** As much of a fact as the button's own route takes. */
const FACT_MAX = 2000;

/** The gate every tool here starts with: the switch, then — for a write — who is asking. */
function enter(args: Record<string, any>, ctx: McpCtx, writing = false): string {
  const workspaceId = workspaceOf(args, ctx);
  requireFeature(workspaceId, 'support');
  if (writing) requireWrite(ctx, workspaceId);
  return workspaceId;
}

/** A conversation this caller may see, or the same "no such" a conversation that does not exist gets. */
function findConversation(ref: string, workspaceId: string, ctx: McpCtx): Row {
  const row = get<Row>(
    `SELECT * FROM conversations WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`, ref, workspaceId,
  );
  if (!row || !canSeeProject(ctx.auth.userId, String(row.project_id))) {
    throw new McpError(`No conversation "${ref}" in this workspace`);
  }
  return row;
}

const asConversation = (row: Row): Conversation => serialize('conversation', row) as unknown as Conversation;

const widgetNames = (workspaceId: string): Map<string, string> =>
  new Map(all<Row>(`SELECT id, name FROM widgets WHERE workspace_id = ?`, workspaceId)
    .map((widget) => [String(widget.id), String(widget.name)]));

/** The task a conversation became, while it still exists. */
const taskOf = (row: Row): string | null =>
  row.task_id
    ? String(get<Row>(`SELECT identifier FROM tasks WHERE id = ? AND deleted_at IS NULL`, row.task_id)?.identifier ?? '') || null
    : null;

/** A conversation as the inbox's list shows it: who, where, and what was said last. */
function summary(row: Row, widgets: Map<string, string>) {
  const conversation = asConversation(row);
  const last = get<Row>(
    `SELECT body, files, author FROM conversation_messages WHERE conversation_id = ? AND deleted_at IS NULL
      ORDER BY created_at DESC LIMIT 1`,
    row.id,
  );
  const said = last ? String(last.body ?? '') || parseFiles(last.files).map((file) => file.name).join(', ') : '';
  // The inbox's own rule, so that *Waiting* there and here are one list: a
  // question the model is answering this moment is nobody's to pick up.
  const waits = waitsForTeam(conversation, answersFirst(get<Row>(`SELECT * FROM widgets WHERE id = ? AND deleted_at IS NULL`, row.widget_id), row));
  return {
    id: row.id,
    visitor: visitorLabel(conversation),
    email: row.visitor_email ?? null,
    verified: !!Number(row.verified),
    widget: widgets.get(String(row.widget_id)) ?? null,
    status: row.status,
    assignee: row.assignee_id ? displayName(String(row.assignee_id)) : null,
    unread: unreadByTeam(conversation),
    awaiting_reply: waits,
    ...(waits ? { waiting_since: new Date(waitingSince(conversation)).toISOString() } : {}),
    last_message_at: row.last_message_at ? new Date(Number(row.last_message_at)).toISOString() : null,
    last_from: last?.author ?? null,
    last: said ? excerpt(said, 140) : '',
    task: taskOf(row),
  };
}

/** A widget this caller may see, by id or by name. */
function findWidget(ref: string, workspaceId: string, ctx: McpCtx): Row {
  const row = get<Row>(
    `SELECT * FROM widgets WHERE workspace_id = ? AND deleted_at IS NULL AND (id = ? OR lower(name) = lower(?)) LIMIT 1`,
    workspaceId, ref, ref,
  );
  if (!row || !canSeeProject(ctx.auth.userId, String(row.project_id))) {
    throw new McpError(`No widget "${ref}" in this workspace`);
  }
  return row;
}

/** A widget is an admin's: it decides who outside the workspace may write in, and what the model reads. So is what its pages are missing. */
function requireWidgetAdmin(ctx: McpCtx, workspaceId: string, why = 'Widgets are set up by an owner or an admin of the workspace'): void {
  const role = ctx.auth.memberships.get(workspaceId);
  if (role !== 'owner' && role !== 'admin') throw new McpError(why, -32000);
}

const GAPS = 'What the knowledge base is missing is an owner\'s or an admin\'s to see';

/**
 * One knowledge page as the caller needs to judge it: read or not, how much,
 * and through which named page. `titles` holds the ones they may open: that a
 * page is there is said of the others too, and what it is called is not.
 */
const knowledgeView = (titles: Map<string, string>) => (page: KnowledgePage) => ({
  id: page.id,
  title: titles.get(page.id) ?? null,
  read: !page.skipped,
  chars: page.chars,
  chars_read: page.text.length,
  ...(page.via ? { sub_page_of: titles.get(page.via) ?? page.via } : {}),
  ...(page.skipped ? { skipped: page.skipped } : {}),
});

/** The titles of a widget's knowledge pages this caller may open, by id. */
function titlesFor(row: Row, pages: KnowledgePage[], ctx: McpCtx): Map<string, string> {
  const visible = visibleOf(ctx.auth.userId, String(row.workspace_id), pages);
  return new Map(pages.filter((page) => visible.has(page.id)).map((page) => [page.id, page.title]));
}

/** A widget as its settings show it, minus the signing secret, plus what the model reads. */
function widgetView(row: Row, ctx: McpCtx) {
  const widget = serialize('widget', row) as Record<string, any>;
  const knowledge = knowledgeOf(row);
  const project = get<Row>(`SELECT name FROM projects WHERE id = ?`, row.project_id);
  return {
    id: row.id,
    name: row.name,
    project: project?.name ?? null,
    who_may_write: row.identity,
    sites: widget.origins ?? [],
    greeting: row.greeting ?? null,
    questions: widget.questions ?? [],
    hours: row.hours ?? null,
    show_team: !!Number(row.show_team),
    live: !!Number(row.enabled),
    assistant: row.assistant ?? 'off',
    model_ready: env.aiEnabled && hasFeature(String(row.workspace_id), 'ai'),
    // The model this widget's assistant asks: the support chat's own, or the
    // server's. Null while there is none — the name of a model nobody calls
    // would read as one that answers.
    model: env.aiEnabled ? (env.ai.supportModel || modelFor(env.aiProvider)?.model || null) : null,
    answers_today: answersToday(String(row.id)),
    answers_a_day: Number(row.assistant_budget ?? 0),
    style: row.assistant_style ?? null,
    app_screens: widget.app_screens ?? [],
    app_actions: widget.app_actions ?? [],
    test_questions: widget.test_questions ?? [],
    // How many, not which: a widget may carry an app's every label, and a
    // listing of widgets is no place for two thousand of them.
    terms: termCounts(widget.terms),
    // What the model used, as the provider counted it: today, and the thirty
    // days the instance keeps. By kind, so test questions do not read as
    // visitors' answers.
    usage_today: usageOf(String(row.id), 1),
    usage_30_days: usageOf(String(row.id), 30),
    include_subpages: !!Number(row.knowledge_subpages),
    // Whole while the pages fit, chosen per question once they do not.
    knowledge_mode: knowledge.mode,
    knowledge: knowledge.pages.map(knowledgeView(titlesFor(row, knowledge.pages, ctx))),
    customer_fields: row.identity === 'signed' ? contextFieldsOf(row) : [],
    // The two script tags for the host's page. Never the secret: that is the
    // one thing here that signs a visitor in as anybody, and a tool's answer
    // ends up in a transcript. Null where the instance does not know its own
    // address, because a snippet pointing nowhere would be pasted all the same.
    snippet: env.publicUrl
      ? widgetSnippet(env.publicUrl, String(row.id), row.identity as WidgetIdentity, (row.color as string | null) ?? null)
      : null,
  };
}

/**
 * The widget's terms once the given languages replace their lists.
 *
 * A language at a time, because a host uploads the labels of one translation
 * of its app at a time, and having to send every other language along to keep
 * it is how one gets lost. Refused aloud where a name could never be used —
 * empty, or longer than a screen's label — so that a typo is not a term that
 * silently never applies; a name the screen writes the same way is dropped,
 * there being nothing to tell the model.
 */
function termsPatch(given: unknown, current: Row | null): Record<string, Record<string, string>> {
  if (!given || typeof given !== 'object' || Array.isArray(given)) throw new McpError('terms is an object of languages, each an object of name → what the screen says');
  const languages = Object.keys(given);
  const unknown = languages.filter((language) => !isWrittenLanguage(language));
  if (unknown.length) throw new McpError(`Not a language terms are kept for: ${unknown.join(', ')} — one of ${WRITTEN_LANGUAGES.join(', ')}`);
  const odd: string[] = [];
  for (const [language, names] of Object.entries(given as Record<string, unknown>)) {
    if (!names || typeof names !== 'object' || Array.isArray(names)) throw new McpError(`terms.${language} is an object of name → what the screen says`);
    for (const [from, to] of Object.entries(names as Record<string, unknown>)) {
      const a = String(from).trim();
      const b = typeof to === 'string' ? to.trim() : '';
      if (!a || !b || a.length > TERM_CHARS || b.length > TERM_CHARS) odd.push(`${language}: ${JSON.stringify(from)}`);
    }
  }
  if (odd.length) {
    throw new McpError(`Each name and what the screen says are text of 1 to ${TERM_CHARS} characters — not ${odd.slice(0, 5).join(', ')}${odd.length > 5 ? ` and ${odd.length - 5} more` : ''}`);
  }
  const kept = cleanTerms(current ? (serialize('widget', current) as Record<string, any>).terms : {});
  const wanted: Record<string, Record<string, unknown>> = { ...kept, ...(given as Record<string, Record<string, unknown>>) };
  const count = Object.values(wanted)
    .reduce((sum, names) => sum + Object.entries(names).filter(([from, to]) => from.trim() !== String(to).trim()).length, 0);
  // Said rather than cut: which two thousand of more would be kept is not the server's to choose.
  if (count > TERMS_MAX) throw new McpError(`At most ${TERMS_MAX.toLocaleString('en')} names in all; this would be ${count.toLocaleString('en')}`);
  return cleanTerms(wanted);
}

/** The settings both `create_widget` and `update_widget` take, as one argument list. */
const WIDGET_SETTINGS = {
  name: { type: 'string' },
  who_may_write: {
    type: 'string', enum: [...WIDGET_IDENTITIES],
    description: '`signed`: only visitors the host site signs in, with a token signed with the widget\'s secret; `anonymous`: anyone, with an unverified name and email',
  },
  sites: { type: 'array', items: { type: 'string' }, description: 'The whole list of sites the widget may be embedded on, e.g. https://app.example.com' },
  live: { type: 'boolean', description: 'false switches the widget off: the window says so and no visitor can write' },
  greeting: { type: 'string', description: 'The first line a visitor reads; "" for none. A short one is the start page\'s heading' },
  questions: {
    type: 'array',
    items: { type: 'string' },
    description: `The whole list of questions the window's start page offers, sent as they stand when a visitor presses one; at most ${WIDGET_QUESTIONS_MAX}, ${WIDGET_QUESTION_CHARS} characters each; [] for none`,
  },
  hours: { type: 'string', description: `When the team is there, in your words — "Mon–Fri, 9:00–17:00", at most ${WIDGET_HOURS_CHARS} characters; "" for none` },
  show_team: {
    type: 'boolean',
    description: 'true lets the start page say who of the team is here (first names) and how long an answer usually takes, to anybody who opens the window. Off by default',
  },
  assistant: { type: 'string', enum: [...WIDGET_ASSISTANTS] },
  knowledge: { type: 'array', items: { type: 'string' }, description: 'Page ids or exact titles, in order' },
  include_subpages: {
    type: 'boolean',
    description: 'Read the pages under each listed page too, as far as they are marked as public knowledge — one page at the top of a knowledge base brings all of it',
  },
  answers_a_day: { type: 'number', description: 'Calls to the model a day, hand-overs included; past it, every conversation goes to a person' },
  app_screens: {
    type: 'array',
    description: 'The whole list of screens of the host\'s app the model may link a visitor to — {name, path}, path on the host\'s own '
      + 'site starting with /, e.g. {"name": "Staff", "path": "/dashboard/staff"}; each name once, several names may share a path; [] for none. The host page has to allow it too: '
      + '`navigate` in the snippet\'s options',
    items: { type: 'object', properties: { name: { type: 'string' }, path: { type: 'string' } }, required: ['name', 'path'] },
  },
  app_actions: {
    type: 'array',
    description: 'The whole list of what the host\'s app can do when the visitor presses the button the model offers — {name, label, saves, fields: [{key, label}]}: '
      + '`saves` true where it changes something at once, false where it opens a form they save themselves; [] for none. The host page has to register a function '
      + `under each name (\`actions\` in the snippet's options). At most ${APP_ACTIONS_MAX}`,
    items: {
      type: 'object', required: ['name', 'label'],
      properties: {
        name: { type: 'string' }, label: { type: 'string' }, saves: { type: 'boolean' },
        fields: { type: 'array', items: { type: 'object', properties: { key: { type: 'string' }, label: { type: 'string' } }, required: ['key'] } },
      },
    },
  },
  test_questions: {
    type: 'array',
    items: { type: 'string' },
    description: 'The whole list of questions that show whether the answers still hold, each with what its answer has to be: '
      + '"How much is the Team plan? = 49" (it has to say 49), "Is there parking? = ?" (it has to go to the team), "How do I cancel?" (the pages have to answer it). '
      + `No visitor sees them; an admin runs them in the widget's settings. At most ${TEST_QUESTIONS_MAX}, ${TEST_QUESTION_CHARS} characters each; [] for none`,
  },
  terms: {
    type: 'object',
    description: `What the visitor's screen says for a name the knowledge writes, per language the visitor writes in (${WRITTEN_LANGUAGES.join(', ')}): `
      + '{"de": {"Add Staff": "Mitarbeiter hinzufügen"}}. Each language given replaces that language\'s list, {} removes it, a language not given is kept. '
      + `The model is given only the names the pages it answers from use. At most ${TERMS_MAX.toLocaleString('en')} names in all, ${TERM_CHARS} characters a side`,
    additionalProperties: { type: 'object', additionalProperties: { type: 'string' } },
  },
  style: {
    type: 'string',
    description: `How the model writes for this business, in your words — the form of address, names it keeps untranslated. `
      + `Below Kolibri's own rules, which it cannot change; at most ${ASSISTANT_STYLE_MAX} characters; "" for none`,
  },
  customer_fields: {
    type: 'array',
    description: 'The whole list; [] for none',
    items: {
      type: 'object',
      properties: {
        key: { type: 'string' },
        label: { type: 'string' },
        long: { type: 'boolean', description: `true for a summary the host writes for the model: up to ${CONTEXT_LONG_VALUE_MAX} characters instead of ${CONTEXT_VALUE_MAX}, at most ${CONTEXT_LONG_FIELDS_MAX} such fields` },
      },
      required: ['key'],
    },
  },
} as const;

/**
 * The widget's settings from a tool's arguments, refused aloud where the
 * screen would quietly drop them.
 *
 * One function for creating and changing, because the rules are the same and
 * two copies of them are two chances to disagree. `identity` is what the widget
 * will be once this is written, which decides whether customer fields mean
 * anything.
 */
function widgetPatch(args: Record<string, any>, workspaceId: string, ctx: McpCtx, identity: unknown, current: Row | null = null): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (args.name !== undefined) {
    if (!str(args.name)) throw new McpError('A widget needs a name');
    patch.name = str(args.name);
  }
  if (args.who_may_write !== undefined) {
    if (!(WIDGET_IDENTITIES as readonly unknown[]).includes(args.who_may_write)) {
      throw new McpError('who_may_write is signed or anonymous');
    }
    patch.identity = args.who_may_write;
  }
  if (args.sites !== undefined) {
    if (!Array.isArray(args.sites)) throw new McpError('sites is a list of addresses');
    // Each one said back if it means no site: a typo here is a widget that
    // refuses its own page, and nothing else would ever say why.
    const unreadable = args.sites.filter((site: unknown) => !cleanOrigins([site]).length);
    if (unreadable.length) throw new McpError(`Not a site: ${unreadable.map((site: unknown) => `"${String(site)}"`).join(', ')}`);
    patch.origins = cleanOrigins(args.sites);
  }
  if (args.live !== undefined) {
    if (typeof args.live !== 'boolean') throw new McpError('live is true or false');
    patch.enabled = args.live ? 1 : 0;
  }
  if (args.greeting !== undefined) patch.greeting = str(args.greeting) ?? null;
  if (args.questions !== undefined) {
    if (!Array.isArray(args.questions)) throw new McpError('questions is a list of lines');
    const questions = cleanQuestions(args.questions);
    // Said rather than cut: half a question is worse on a start page than none.
    const long = args.questions.filter((one: unknown) => String(one ?? '').trim().length > WIDGET_QUESTION_CHARS);
    if (long.length) throw new McpError(`A question is at most ${WIDGET_QUESTION_CHARS} characters — not ${long.map((one: unknown) => JSON.stringify(one)).join(', ')}`);
    if (questions.length !== args.questions.length) throw new McpError(`At most ${WIDGET_QUESTIONS_MAX} questions, none empty and none twice`);
    patch.questions = questions;
  }
  if (args.hours !== undefined) {
    const hours = str(args.hours) ?? '';
    if (hours.length > WIDGET_HOURS_CHARS) throw new McpError(`hours is at most ${WIDGET_HOURS_CHARS} characters; this is ${hours.length}`);
    patch.hours = hours || null;
  }
  if (args.show_team !== undefined) {
    if (typeof args.show_team !== 'boolean') throw new McpError('show_team is true or false');
    patch.show_team = args.show_team ? 1 : 0;
  }
  if (args.assistant !== undefined) {
    if (!(WIDGET_ASSISTANTS as readonly unknown[]).includes(args.assistant)) {
      throw new McpError('assistant is off, suggest or answer');
    }
    patch.assistant = args.assistant;
  }
  if (args.answers_a_day !== undefined) patch.assistant_budget = Number(args.answers_a_day);
  if (args.include_subpages !== undefined) {
    if (typeof args.include_subpages !== 'boolean') throw new McpError('include_subpages is true or false');
    patch.knowledge_subpages = args.include_subpages ? 1 : 0;
  }
  if (args.app_screens !== undefined) {
    if (!Array.isArray(args.app_screens)) throw new McpError('app_screens is a list of {name, path}');
    if (args.app_screens.length > APP_SCREENS_MAX) throw new McpError(`At most ${APP_SCREENS_MAX} screens`);
    // Said rather than dropped: a path the window would never open is a link
    // that quietly is not one.
    const odd = args.app_screens.filter((screen: any) => !screen?.name || !isAppPath(String(screen?.path ?? '').trim()));
    if (odd.length) {
      throw new McpError(`Each screen has a name and a path on the host's own site starting with / — not ${odd.map((screen: any) => JSON.stringify(screen)).join(', ')}`);
    }
    // A name twice is two answers to "where is it?"; the form keeps the first,
    // a caller with a list is told which.
    const names = args.app_screens.map((screen: any) => String(screen.name).trim().toLowerCase());
    const twice = [...new Set(names.filter((name: string, at: number) => names.indexOf(name) !== at))];
    if (twice.length) throw new McpError(`A screen's name is given once — not ${twice.map((name) => JSON.stringify(name)).join(', ')} again`);
    patch.app_screens = cleanAppScreens(args.app_screens);
  }
  if (args.app_actions !== undefined) {
    if (!Array.isArray(args.app_actions)) throw new McpError('app_actions is a list of {name, label, saves, fields}');
    const actions = cleanAppActions(args.app_actions);
    patch.app_actions = actions;
    if (actions.length !== args.app_actions.length) {
      throw new McpError(`Each action has a label and a name of its own, letters, digits, - and _ — and at most ${APP_ACTIONS_MAX} of them`);
    }
  }
  if (args.test_questions !== undefined) {
    const tests = cleanTestQuestions(args.test_questions);
    if (tests.length !== args.test_questions.length) {
      throw new McpError(`At most ${TEST_QUESTIONS_MAX} test questions of ${TEST_QUESTION_CHARS} characters, none empty and none twice`);
    }
    patch.test_questions = tests;
  }
  if (args.terms !== undefined) patch.terms = termsPatch(args.terms, current);
  if (args.style !== undefined) {
    const style = str(args.style) ?? '';
    // Said rather than cut: the end of a rule is where its exception usually is.
    if (style.length > ASSISTANT_STYLE_MAX) throw new McpError(`style is at most ${ASSISTANT_STYLE_MAX} characters; this is ${style.length}`);
    patch.assistant_style = style || null;
  }
  if (args.customer_fields !== undefined) {
    if (!Array.isArray(args.customer_fields)) throw new McpError('customer_fields is a list of {key, label, long}');
    if (args.customer_fields.length > CONTEXT_FIELDS_MAX) throw new McpError(`At most ${CONTEXT_FIELDS_MAX} fields`);
    const fields = cleanContextFields(args.customer_fields);
    // Said rather than dropped: a key the token can never carry is a typo
    // the caller would otherwise only find when the model knows nothing.
    if (fields.length !== args.customer_fields.length) {
      throw new McpError(`Each key is lowercase letters, digits and underscores, starts with a letter, and appears once; at most ${CONTEXT_LONG_FIELDS_MAX} fields are long`);
    }
    if ((patch.identity ?? identity) !== 'signed' && fields.length) {
      throw new McpError('This widget takes anyone; customer data comes only from a signed-in visitor');
    }
    patch.context_fields = fields;
  }
  if (args.knowledge !== undefined) {
    if (!Array.isArray(args.knowledge)) throw new McpError('knowledge is a list of pages');
    if (args.knowledge.length > 20) throw new McpError('At most 20 pages');
    const pages = args.knowledge.map((ref: unknown) => findPage(String(ref), workspaceId, ctx));
    // Refused rather than stored and skipped: the caller asked for the model
    // to read this page, and the answer to that is no, said now.
    const unfit = pages.filter((page: Row) => Number(page.public_knowledge) !== 1 || page.access === 'private');
    if (unfit.length) {
      throw new McpError(`Not marked as public knowledge${unfit.some((page: Row) => page.access === 'private') ? ', or private' : ''}: `
        + `${unfit.map((page: Row) => `"${page.title}"`).join(', ')}. Mark a page with update_page and public_knowledge: true once it is fit to be told to a visitor.`);
    }
    patch.knowledge = parseIds(pages.map((page: Row) => String(page.id)));
  }
  return patch;
}

const NO_SECRET = 'The signing secret a host site needs for a signed widget is never given here — it signs any visitor in as anybody, '
  + 'and an answer here ends up in a transcript. An admin copies it from Settings → Widgets.';

const KNOWLEDGE_RULES = 'The model reads a page only while it is marked as public knowledge, not private and not replaced by a newer page; '
  + 'with `include_subpages`, the pages under each listed page are reached too (`sub_page_of`), and read on the same terms. '
  + 'Of each page it reads the first 8,000 characters (`chars_read` below `chars` means the end is never read). '
  + '`knowledge_mode` `whole`: every page fits in 24,000 characters and is read for every question. `chosen`: they do not, '
  + 'so for each question the model first picks up to 4 pages from a list of all of them — title, first line, a `Keywords:` '
  + 'line, section headings — and answers from those. `skipped` says why a page is not read: `deleted`, `private`, '
  + '`not_public_knowledge` or `superseded`. A page you may not open is listed without its name: `title` is null, and `sub_page_of` its id.';

/** Who said a line, as a person reading the thread would name them. */
const speaker = (message: Row, visitor: string): { from: string; name: string } => {
  if (message.author === 'visitor') return { from: 'visitor', name: visitor };
  if (message.author === 'bot') return { from: 'assistant', name: 'Assistant' };
  return { from: 'member', name: displayName(String(message.author_id ?? '')) };
};

/** The lines before a test question, as given: one that says nothing, or not who said it, is refused rather than guessed. */
function earlierOf(value: unknown): Earlier[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new McpError('`earlier` is a list of { from, text }');
  return value.map((line) => {
    const text = str(line?.text);
    if (!text || !['visitor', 'assistant', 'team'].includes(line.from)) {
      throw new McpError('Each line of `earlier` has `from` (visitor, assistant or team) and `text`');
    }
    return { from: line.from, text, handed_over: line.from === 'assistant' && line.handed_over === true };
  });
}

/** The page titles an answer rests on, stored as JSON. */
function parseSources(value: unknown): string[] {
  try {
    const list = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(list) ? list.filter((one): one is string => typeof one === 'string') : [];
  } catch {
    return [];
  }
}

export const supportTools: ToolDef[] = [
  {
    name: 'list_conversations',
    title: 'List support conversations',
    description:
      'The support inbox: conversations visitors opened through a chat widget, newest first. '
      + '`unread` means the team has not seen the newest line; `awaiting_reply` that the visitor '
      + 'wrote last and nobody has answered, the assistant included, or that a person was asked for and none has written since — '
      + '`waiting_since` says from when. `awaiting: true` lists only those, the longest waiting first. '
      + 'Only conversations in projects you can see.',
    readOnly: true,
    schema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: [...STATUS], description: 'Default open' },
        widget: { type: 'string', description: 'A widget\'s id or name' },
        unread: { type: 'boolean', description: 'Only conversations the team has not read' },
        awaiting: { type: 'boolean', description: 'Only conversations that wait for somebody of the team, the longest waiting first' },
        limit: { type: 'number', description: 'Default 50, at most 200' },
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = enter(args, ctx);
      const widgets = widgetNames(workspaceId);
      const wantedWidget = str(args.widget)?.toLowerCase();
      const widgetId = wantedWidget
        ? [...widgets].find(([id, name]) => id === args.widget || name.toLowerCase() === wantedWidget)?.[0]
        : undefined;
      if (wantedWidget && !widgetId) throw new McpError(`No widget "${args.widget}" in this workspace`);
      const status = STATUS.includes(args.status) ? args.status : 'open';
      const limit = Math.min(200, Math.max(1, Math.round(Number(args.limit) || 50)));
      const rows = all<Row>(
        // A conversation nobody has written in is not one yet — see the pull.
        `SELECT * FROM conversations WHERE workspace_id = ? AND deleted_at IS NULL AND status = ?
            AND last_message_at IS NOT NULL
          ${widgetId ? 'AND widget_id = ?' : ''}
          ORDER BY COALESCE(last_message_at, created_at) DESC`,
        ...[workspaceId, status, ...(widgetId ? [widgetId] : [])],
      ).filter((row) => canSeeProject(ctx.auth.userId, String(row.project_id)));
      const listed = rows.map((row) => summary(row, widgets))
        .filter((row) => (!args.unread || row.unread) && (!args.awaiting || row.awaiting_reply));
      if (args.awaiting) listed.sort((a, b) => String(a.waiting_since).localeCompare(String(b.waiting_since)));
      return { conversations: listed.slice(0, limit), total: listed.length };
    },
  },
  {
    name: 'get_conversation',
    title: 'One support conversation',
    description:
      'A conversation with its thread, oldest first: who said each line (`visitor`, `member` or '
      + '`assistant`), when, and the names of any pictures. An assistant\'s line names the knowledge '
      + 'pages it rests on in `sources`, as the visitor saw them. `assistant_answering` is true while the '
      + 'widget\'s model is still answering it; a member answering takes over. `handed_over_by` says who asked for a person: '
      + '`model` (it was unsure of a question; that one waits for you, and it still answers what its pages cover until '
      + 'somebody writes), `visitor` (by the button, in words, or upset) or `member`. On what went to the team — the '
      + 'visitor\'s question and the assistant\'s line — `handover` says why: `unsure` (no page answers it), `asked` (the visitor wants a person, or had asked for one by then), `budget` (the day\'s '
      + 'answers were spent) or `failed` (the model did not answer). `rating` is what became of an answer: `helped`, `wrong`, '
      + '`incomplete` or `beside` (not what was asked) as the visitor said, `again` where they had to ask once more. '
      + '`page` is the screen of the site a line was written on, `action` what an answer offered to do in the host\'s app. '
      + '`resolved_by` says who closed it, `silence` where nobody wrote any more. `handover_note` is what the visitor wants and what was tried; '
      + '`notes` are the team\'s own, which the visitor never sees.',
    readOnly: true,
    schema: {
      type: 'object',
      properties: {
        conversation: { type: 'string', description: 'Its id' },
        limit: { type: 'number', description: 'The newest lines to return; default 100, at most 200' },
        workspace_id: { type: 'string' },
      },
      required: ['conversation'],
    },
    run: (args, ctx) => {
      const workspaceId = enter(args, ctx);
      const row = findConversation(String(args.conversation), workspaceId, ctx);
      const visitor = visitorLabel(asConversation(row));
      const widget = get<Row>(`SELECT assistant FROM widgets WHERE id = ?`, row.widget_id);
      const limit = Math.min(200, Math.max(1, Math.round(Number(args.limit) || 100)));
      return {
        ...summary(row, widgetNames(workspaceId)),
        assistant_answering: widget?.assistant === 'answer' && modelMayAnswer(row),
        // Who asked for a person: `model` (unsure; it still answers what its pages
        // cover until a person writes), `visitor`, `member`, or null for nobody.
        handed_over_by: row.handover_at ? (row.handover_by ?? 'member') : null,
        ...(row.resolved_by ? { resolved_by: row.resolved_by } : {}),
        ...(row.handover_note ? { handover_note: row.handover_note } : {}),
        notes: (JSON.parse(String(row.notes ?? '[]')) as { by: string; at: number; body: string }[])
          .map((note) => ({ by: displayName(note.by), at: new Date(note.at).toISOString(), body: note.body })),
        messages: messagesOf(String(row.id), limit).map((message) => ({
          ...speaker(message, visitor),
          body: message.body ?? '',
          pictures: parseFiles(message.files).map((file) => file.name),
          ...(message.author === 'bot' ? { sources: parseSources(message.sources) } : {}),
          ...(message.handover ? { handover: message.handover } : {}),
          ...(message.rating ? { rating: message.rating } : {}),
          ...(message.page ? { page: message.page } : {}),
          ...(message.action ? { action: JSON.parse(String(message.action)) } : {}),
          at: new Date(Number(message.created_at)).toISOString(),
        })),
      };
    },
  },
  {
    name: 'reply_to_conversation',
    title: 'Answer a support conversation',
    description:
      'Write a line to the visitor, as you. They see it live in the widget, and by email after a '
      + 'few minutes if they have left. It reopens a resolved conversation and takes over from the '
      + 'model. Markdown is drawn in the widget: bold, lists, tables, a ```chart block, and links — https, http '
      + 'and mailto, opening outside the window; a picture is not. The email is the same words as plain text, '
      + 'a link with its address in brackets.',
    schema: {
      type: 'object',
      properties: {
        conversation: { type: 'string', description: 'Its id' },
        body: { type: 'string' },
        workspace_id: { type: 'string' },
      },
      required: ['conversation', 'body'],
    },
    run: (args, ctx) => {
      const workspaceId = enter(args, ctx, true);
      const row = findConversation(String(args.conversation), workspaceId, ctx);
      const body = str(args.body);
      if (!body) throw new McpError('Write something first');
      if (body.length > SUPPORT_MESSAGE_MAX) throw new McpError(`At most ${SUPPORT_MESSAGE_MAX} characters`);
      const { row: message } = writeEntity('conversationMessage', uid(), {
        conversation_id: row.id,
        body,
        files: [],
      }, writeOpts(workspaceId, ctx));
      const now = get<Row>(`SELECT status FROM conversations WHERE id = ?`, row.id);
      return { message: message.id, status: now?.status ?? row.status };
    },
  },
  {
    name: 'answer_with_fact',
    title: 'Have the assistant answer from a fact',
    description:
      'Give the widget\'s model the one fact it was missing, and it answers the visitor with it — **at once**: this writes '
      + 'to the visitor, live in the widget and by email if they have left, under your name as who confirmed it. There is no '
      + 'draft to look at first. Only a fact somebody of the team has decided: the model repeats it as true. `fact` is a plain '
      + 'sentence such as "No, always 14 days."; the model writes the answer in the visitor\'s language and goes on with the '
      + 'conversation. One fact answers one question: where several wait, `awaiting_reply` stays true and the next fact is '
      + 'given the same way. Refused where no question waits, and in a conversation a member has taken over — give that back first (`update_conversation`). '
      + 'To write to the visitor yourself, `reply_to_conversation`.',
    schema: {
      type: 'object',
      properties: {
        conversation: { type: 'string', description: 'Its id' },
        fact: { type: 'string', description: `What was missing, at most ${FACT_MAX} characters. The visitor is told it, so nothing internal` },
        workspace_id: { type: 'string' },
      },
      required: ['conversation', 'fact'],
    },
    run: async (args, ctx) => {
      const workspaceId = enter(args, ctx, true);
      const row = findConversation(String(args.conversation), workspaceId, ctx);
      const fact = str(args.fact)?.trim();
      if (!fact) throw new McpError('Write the fact first');
      // Said rather than cut: the end of a fact is where its exception usually is.
      if (fact.length > FACT_MAX) throw new McpError(`fact is at most ${FACT_MAX} characters; this is ${fact.length}`);
      enforce(null, [byValue(SUGGEST_LIMIT, 'support-suggest', ctx.auth.userId)]);
      const line = await answerWithFact(row, fact, writeOpts(workspaceId, ctx));
      const now = get<Row>(`SELECT * FROM conversations WHERE id = ?`, row.id)!;
      return { message: line.id, answer: line.body, ...summary(now, widgetNames(workspaceId)) };
    },
  },
  {
    name: 'update_conversation',
    title: 'Assign or resolve a support conversation',
    description:
      'Resolve or reopen a conversation, or give it to somebody. The visitor\'s window says so at '
      + 'once when it is resolved. `assignee` is an id, an email or a name of a member; an empty '
      + 'string unassigns. `assistant_answering: true` gives a conversation somebody of the team took back to '
      + 'the widget\'s model, which answers the visitor\'s last line at once if nobody has.',
    schema: {
      type: 'object',
      properties: {
        conversation: { type: 'string', description: 'Its id' },
        status: { type: 'string', enum: [...STATUS] },
        assignee: { type: 'string', description: 'A member, or "" to unassign' },
        assistant_answering: { type: 'boolean', description: 'true gives it back to the assistant; writing in it is what takes it over' },
        workspace_id: { type: 'string' },
      },
      required: ['conversation'],
    },
    run: (args, ctx) => {
      const workspaceId = enter(args, ctx, true);
      const row = findConversation(String(args.conversation), workspaceId, ctx);
      const patch: Record<string, unknown> = {};
      if (args.status !== undefined) {
        if (!STATUS.includes(args.status)) throw new McpError('status is open or resolved');
        patch.status = args.status;
      }
      if (args.assignee !== undefined) {
        const who = String(args.assignee).trim();
        if (who) {
          const member = findMember(who, workspaceId);
          if (!canSeeProject(String(member.id), String(row.project_id))) {
            throw new McpError(`${member.name} cannot see this conversation's project`);
          }
          patch.assignee_id = member.id;
        } else {
          patch.assignee_id = null;
        }
      }
      if (args.assistant_answering === false) throw new McpError('A conversation is taken over by writing in it (reply_to_conversation)');
      const back = args.assistant_answering === true;
      if (!Object.keys(patch).length && !back) throw new McpError('Nothing to change: give a status, an assignee or assistant_answering');
      let updated = row;
      // Asked before anything is written: a call that fails has changed nothing.
      if (back) canGiveBack(row);
      if (Object.keys(patch).length) updated = writeEntity('conversation', String(row.id), patch, writeOpts(workspaceId, ctx)).row;
      if (back) updated = giveBack(updated, writeOpts(workspaceId, ctx));
      return summary(updated, widgetNames(workspaceId));
    },
  },
  {
    name: 'create_task_from_conversation',
    title: 'Make a task of a support conversation',
    description:
      'A task in the widget\'s project, as the inbox\'s button makes it: the visitor\'s first words '
      + 'as its title unless one is given, a link back to the conversation and the transcript as its '
      + 'description. Once — unless the task it became has been deleted since.',
    schema: {
      type: 'object',
      properties: {
        conversation: { type: 'string', description: 'Its id' },
        title: { type: 'string' },
        locale: { type: 'string', enum: ['en', 'de', 'fr'], description: 'The language of the link back; default yours' },
        workspace_id: { type: 'string' },
      },
      required: ['conversation'],
    },
    run: (args, ctx) => {
      const workspaceId = enter(args, ctx, true);
      const row = findConversation(String(args.conversation), workspaceId, ctx);
      const locale = isLocale(args.locale) ? args.locale : localeOf(ctx.auth.userId);
      const { task } = conversationAsTask(row, writeOpts(workspaceId, ctx), locale, str(args.title));
      return { task: writtenView(task, ctx), conversation: row.id };
    },
  },
  {
    name: 'list_unanswered_questions',
    title: 'List what the knowledge base is missing',
    description:
      'The questions visitors asked over the last thirty days that no knowledge page answered, so that the assistant handed '
      + 'them to the team — newest first, at most 50, each with its conversation. The knowledge screen\'s "Asked, and handed over". '
      + 'One stays listed for those thirty days whatever became of it — answered, drafted, a page published since — so look for a '
      + 'page or a draft about it first (`search`). To answer a visitor who waits, `list_conversations` with `awaiting: true` says who does. '
      + '`can_draft` says whether `draft_article_from_conversation` can write one. Only from projects you can see. Owners and admins only.',
    readOnly: true,
    schema: { type: 'object', properties: { workspace_id: { type: 'string' } } },
    run: (args, ctx) => {
      const workspaceId = enter(args, ctx);
      requireWidgetAdmin(ctx, workspaceId, GAPS);
      const { days, unanswered, can_draft: canDraft } = knowledgeCoverage(workspaceId, ctx.auth.userId);
      return {
        days, can_draft: canDraft,
        questions: unanswered.map((one) => ({ conversation: one.conversation_id, question: one.question, asked_at: new Date(one.at).toISOString() })),
      };
    },
  },
  {
    name: 'draft_article_from_conversation',
    title: 'Draft a help article from an open question',
    description:
      'Have the model write the page a question was missing, from what the team answered in that conversation: a wiki page by you, '
      + '**not** public knowledge, so no visitor is told any of it until a person has read it and marked it '
      + '(`update_page` with `public_knowledge: true`). What nobody said stands in square brackets, '
      + '`[missing: how long this takes]`; read it for what held only for that one visitor. '
      + '`question` is one of `list_unanswered_questions`, word for word. One model call on the instance\'s key. Owners and admins only.',
    schema: {
      type: 'object',
      properties: {
        conversation: { type: 'string', description: 'Its id' },
        question: { type: 'string', description: 'As `list_unanswered_questions` gives it' },
        workspace_id: { type: 'string' },
      },
      required: ['conversation', 'question'],
    },
    run: async (args, ctx) => {
      const workspaceId = enter(args, ctx, true);
      requireWidgetAdmin(ctx, workspaceId, GAPS);
      const row = findConversation(String(args.conversation), workspaceId, ctx);
      enforce(null, [byValue(SUGGEST_LIMIT, 'support-suggest', ctx.auth.userId)]);
      const page = await draftArticle(row, String(args.question ?? '').trim(), writeOpts(workspaceId, ctx));
      return { page: page.id, title: page.title, content: page.content, public_knowledge: false, url: `${env.publicUrl}/pages/${page.id}` };
    },
  },
  {
    name: 'list_widgets',
    title: 'List support widgets',
    description:
      'The chat widgets on your websites: who may write in, on which sites, whether the model answers '
      + `(\`assistant\`: off, suggest or answer), and the knowledge pages it reads. ${KNOWLEDGE_RULES} `
      + '`model_ready` is false while no model is configured on the server or AI assistance is off for the workspace. '
      + '`answers_today` counts the times the model was asked today, a hand-over included, against `answers_a_day`. '
      + '`usage_today` and `usage_30_days` are the tokens the provider counted, by what the model was asked for '
      + '(`answer` to a visitor, `draft` for a member, `try` a test question): full-rate input, input read from and '
      + 'written to the cache, output, `cache_read_share` of all input, and `cost_usd` summed over the `priced_calls` '
      + 'whose provider said a price (OpenRouter does; Anthropic and Google do not). '
      + '`model` is the model the assistant asks: `KOLIBRI_AI_SUPPORT_MODEL` when the server sets one, otherwise the server\'s model. '
      + '`customer_fields` are the facts a signed-in visitor\'s token may carry in its `ctx` claim for the model.',
    readOnly: true,
    schema: { type: 'object', properties: { workspace_id: { type: 'string' } } },
    run: (args, ctx) => {
      const workspaceId = enter(args, ctx);
      const rows = all<Row>(
        `SELECT * FROM widgets WHERE workspace_id = ? AND deleted_at IS NULL ORDER BY created_at`, workspaceId,
      ).filter((row) => canSeeProject(ctx.auth.userId, String(row.project_id)));
      return { widgets: rows.map((row) => widgetView(row, ctx)) };
    },
  },
  {
    name: 'create_widget',
    title: 'Create a support widget',
    description:
      'A new chat widget for a website, in a project: the project is whose inbox its conversations land in. '
      + '`who_may_write` is `signed` (the default: only visitors the host site signs in, with a token signed with '
      + 'the widget\'s secret, and only those can carry `customer_fields` for the model) or `anonymous` (anyone). '
      + '`sites` are the addresses it may be embedded on. Everything else is as in `update_widget`. '
      + `Answers with the widget and its \`snippet\`, the script tags for the host's page. ${NO_SECRET} Owners and admins only.`,
    schema: {
      type: 'object',
      required: ['name', 'project'],
      properties: {
        project: { type: 'string', description: 'Its key, name or id' },
        ...WIDGET_SETTINGS,
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = enter(args, ctx, true);
      requireWidgetAdmin(ctx, workspaceId);
      const project = findProject(String(args.project ?? ''), workspaceId, ctx);
      if (!str(args.name)) throw new McpError('A widget needs a name');
      const taken = get<Row>(
        `SELECT 1 FROM widgets WHERE workspace_id = ? AND deleted_at IS NULL AND lower(name) = lower(?)`, workspaceId, str(args.name),
      );
      // The other tools find a widget by its name, so two of one name would be
      // a coin toss for every call after this one.
      if (taken) throw new McpError(`There is already a widget called "${str(args.name)}"`);
      const patch = widgetPatch(args, workspaceId, ctx, args.who_may_write ?? 'signed');
      const { row } = writeEntity('widget', uid(), {
        workspace_id: workspaceId, project_id: project.id, identity: 'signed', origins: [], ...patch,
      }, writeOpts(workspaceId, ctx));
      return widgetView(row, ctx);
    },
  },
  {
    name: 'update_widget',
    title: 'Set up a widget',
    description:
      'Rename a widget, change who may write in (`who_may_write`: `signed` or `anonymous` — changing it ends every open visitor session), '
      + 'the `sites` it may be embedded on (the whole list), switch it off or on (`live`), change its greeting, the `questions` its start page offers, its `hours` and whether it says who is here (`show_team`), switch its model (`off`, `suggest` drafts replies for the team, '
      + '`answer` answers visitors first and hands over when unsure), set how many times a day the model may be asked (a hand-over counts), '
      + 'or replace the pages it reads. `knowledge` is the whole list, in the order to read them — page ids or '
      + 'exact titles, at most 20 — and every page must be marked as public knowledge first (`update_page` '
      + 'with `public_knowledge: true`). The name is what the model calls the business, and the window\'s '
      + 'title. `customer_fields` replaces the facts a signed-in visitor\'s token may carry in `ctx` — '
      + '`{key, label, long}`, key lowercase letters, digits and underscores, at most 20; a value up to '
      + `${CONTEXT_VALUE_MAX} characters, or ${CONTEXT_LONG_VALUE_MAX} for a \`long\` field (at most ${CONTEXT_LONG_FIELDS_MAX}); the model is given them `
      + `only for a visitor the host signed in. \`style\` is how the model writes for this business, in your words — `
      + 'the form of address, names it keeps untranslated — below Kolibri\'s own rules, which it cannot change. '
      + '`app_screens` are the screens of the host\'s app the model may link a visitor to ({name, path}, the whole list); '
      + 'a click moves the host page only where its snippet allows it (`navigate`). '
      + '`terms` say, per language, what the visitor\'s screen calls a name the knowledge writes — for knowledge written in another language than the app. '
      + '`test_questions` are what an admin asks the assistant again after a change, each with what its answer has to be. '
      + `${NO_SECRET} Owners and admins only.`,
    schema: {
      type: 'object',
      required: ['widget'],
      properties: {
        widget: { type: 'string', description: 'Its id or name' },
        ...WIDGET_SETTINGS,
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = enter(args, ctx, true);
      requireWidgetAdmin(ctx, workspaceId);
      const row = findWidget(String(args.widget), workspaceId, ctx);
      if (args.name !== undefined && str(args.name)) {
        const taken = get<Row>(
          `SELECT 1 FROM widgets WHERE workspace_id = ? AND deleted_at IS NULL AND lower(name) = lower(?) AND id <> ?`,
          workspaceId, str(args.name), row.id,
        );
        if (taken) throw new McpError(`There is already a widget called "${str(args.name)}"`);
      }
      const patch = widgetPatch(args, workspaceId, ctx, row.identity, row);
      if (!Object.keys(patch).length) throw new McpError('Nothing to change');
      const { row: updated } = writeEntity('widget', String(row.id), patch, writeOpts(workspaceId, ctx));
      return widgetView(updated, ctx);
    },
  },
  {
    name: 'try_assistant',
    title: 'Ask a widget\'s assistant a test question',
    description:
      'What the widget\'s model would answer a visitor who wrote this, from the pages it reads now — and '
      + 'nothing is written: no conversation, no line in the inbox, nothing counted against the day\'s answers. '
      + 'Works whatever the widget\'s own setting, so pages can be tried before visitors meet the model. '
      + '`handover: true` means it would hand the visitor to a person, and `answer` is then the line it would '
      + 'say. `customer_data` is a sample `ctx` claim for a signed-in visitor, kept to the widget\'s '
      + '`customer_fields` as a real token is. `earlier` are the lines said before the question, oldest first, for a follow-up '
      + 'or a question after one the assistant handed over. `model` asks another model of the same provider instead of the '
      + 'configured one, to compare them before choosing — an administrator of the instance only, since it spends '
      + 'the instance\'s key on a model nobody configured. `usage` is what the call used, as the provider counted it, '
      + 'and is added to the widget\'s `try` usage — both calls, where the pages were chosen. `pages_read` are the pages '
      + 'the answer was given: all of them while they fit (`knowledge_mode` `whole`), the ones chosen for this question '
      + 'once they do not (`chosen`); null for one you may not open. `links` are the addresses the answer links to: only ones the pages it was given '
      + 'hold, or where a page can be read (its `public_url`); any other link the model wrote is shown as its words. '
      + '`pictures`, where there are any, are the ones of those pages it would show under the answer. One model call on the instance\'s key. Owners and admins only.',
    readOnly: true,
    schema: {
      type: 'object',
      required: ['widget', 'question'],
      properties: {
        widget: { type: 'string', description: 'Its id or name' },
        question: { type: 'string', description: 'As a visitor would write it' },
        earlier: {
          type: 'array',
          maxItems: 11,
          description: 'What was said before the question, oldest first',
          items: {
            type: 'object',
            required: ['from', 'text'],
            properties: {
              from: { type: 'string', enum: ['visitor', 'assistant', 'team'] },
              text: { type: 'string' },
              handed_over: { type: 'boolean', description: 'The assistant\'s line handed over instead of answering' },
            },
          },
        },
        customer_data: { type: 'object', description: 'A sample `ctx` claim, e.g. {"plan": "Pro"}' },
        model: { type: 'string', description: 'Another model of the same provider, e.g. claude-haiku-5-5; the instance\'s administrators only' },
        workspace_id: { type: 'string' },
      },
    },
    run: async (args, ctx) => {
      const workspaceId = enter(args, ctx);
      requireWidgetAdmin(ctx, workspaceId);
      const row = findWidget(String(args.widget), workspaceId, ctx);
      const question = str(args.question);
      if (!question) throw new McpError('Ask something');
      const model = str(args.model);
      // The configured model is the operator's choice; any other is a cost the
      // operator has not agreed to, so only they may name one.
      if (model && !ctx.auth.isAdmin) {
        throw new McpError('Only an administrator of this instance may ask another model', -32000);
      }
      const known = new Set(titlesFor(row, knowledgeOf(row).pages, ctx).values());
      try {
        const { usage, mode, pages, pictures, sourceIds: _ids, why: _why, ...answer } = await tryAssistant(row, question, args.customer_data, model, earlierOf(args.earlier));
        return {
          // `links`: the addresses the answer keeps as links — every one held by a page it was given.
          ...answer,
          ...(pictures ? { pictures: pictures.map((file) => file.name) } : {}),
          // What this question was given: every page while they fit, the chosen ones once they do not.
          pages_read: pages.map((title) => (known.has(title) ? title : null)),
          knowledge_mode: mode,
          model: model || env.ai.supportModel || modelFor(env.aiProvider)?.model || null,
          // This one call, as the provider counted it; null where it gave no count.
          usage: usage && {
            input_tokens: usage.input,
            cache_read_tokens: usage.cacheRead,
            cache_write_tokens: usage.cacheWrite,
            output_tokens: usage.output,
            cost_usd: usage.costUsd,
          },
        };
      } catch (error) {
        throw new McpError(error instanceof Error ? error.message : 'The model did not answer');
      }
    },
  },
];
