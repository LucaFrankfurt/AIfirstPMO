/**
 * The rules a chat widget lives by, in the one place both sides can read them.
 *
 * The server decides with these and the settings screen previews with them, so
 * a site the screen accepts is a site the server will let frame the widget.
 */
import type { Conversation, WidgetAppAction, WidgetAppScreen, WidgetAssistant, WidgetContextField, WidgetIdentity, WidgetTerms } from '../../kernel/registry/types.ts';

export const WIDGET_IDENTITIES = ['signed', 'anonymous'] as const satisfies readonly WidgetIdentity[];

export const isWidgetIdentity = (value: unknown): value is WidgetIdentity =>
  (WIDGET_IDENTITIES as readonly unknown[]).includes(value);

export const WIDGET_ASSISTANTS = ['off', 'suggest', 'answer'] as const satisfies readonly WidgetAssistant[];

export const isWidgetAssistant = (value: unknown): value is WidgetAssistant =>
  (WIDGET_ASSISTANTS as readonly unknown[]).includes(value);

/**
 * The facts about a visitor a widget may take from the host's token.
 *
 * Few and short on purpose: they are a plan, a status, a date — what a model
 * needs to answer "which plan am I on" — not a record. A value longer than
 * this is dropped rather than cut, because half an address is a wrong one.
 *
 * A field an admin marks long is the one exception: a summary the host wrote
 * for the model — an account's last weeks, its open orders — which a model can
 * answer "how did my month go" from and no 200 characters can hold. Up to one
 * knowledge page's length, and two of them at most, so that what a token adds
 * to the prompt stays smaller than the knowledge it sits beside.
 */
export const CONTEXT_FIELDS_MAX = 20;
export const CONTEXT_VALUE_MAX = 200;
export const CONTEXT_LONG_VALUE_MAX = 8_000;
export const CONTEXT_LONG_FIELDS_MAX = 2;
const CONTEXT_KEY = /^[a-z][a-z0-9_]{0,39}$/;
/** How a line of the settings form marks a field long: `briefing: Briefing [long]`. */
const LONG_MARK = /\s*\[long\]\s*$/i;

/**
 * A widget's allowed fields, from what an admin typed or a tool sent.
 *
 * Either a list of `{ key, label, long? }` or lines of `key: Label`, with
 * `[long]` at the end of a line for a long one — the form is a text box, like
 * the allowed sites. A key the token can carry is lowercase letters, digits and
 * underscores; a line that is not one is dropped, and so is a key named twice
 * and a long field past the second.
 */
export function cleanContextFields(value: unknown): WidgetContextField[] {
  const entries: unknown[] = typeof value === 'string' ? value.split('\n') : Array.isArray(value) ? value : [];
  const out: WidgetContextField[] = [];
  for (const entry of entries) {
    let key = '';
    let label = '';
    let long = false;
    if (typeof entry === 'string') {
      long = LONG_MARK.test(entry);
      const [head, ...rest] = entry.replace(LONG_MARK, '').split(':');
      key = head.trim();
      label = rest.join(':').trim();
    } else if (entry && typeof entry === 'object') {
      key = String((entry as Record<string, unknown>).key ?? '').trim();
      label = String((entry as Record<string, unknown>).label ?? '').trim();
      long = (entry as Record<string, unknown>).long === true;
    }
    if (!CONTEXT_KEY.test(key) || out.some((field) => field.key === key)) continue;
    if (long && out.filter((field) => field.long).length === CONTEXT_LONG_FIELDS_MAX) continue;
    // `long` only where it is true, so a short field is stored as it always was.
    out.push({ key, label: (label || key).slice(0, 60), ...(long ? { long: true } : {}) });
    if (out.length === CONTEXT_FIELDS_MAX) break;
  }
  return out;
}

/**
 * The screens of the host's own app a widget's model may send a visitor to:
 * `Name: /path` a line in the form, `{ name, path }` over MCP.
 *
 * A path, not an address: it is where the host's page goes when the visitor
 * clicks it, on the host's own origin, and only where the host said the chat
 * may move it (`navigate` in the loader's options). So it starts with one `/`,
 * holds no space or backslash, and is at most 200 characters; a line that is
 * no such path is dropped. Sixty at most — a map of an app, not of every state
 * it has.
 *
 * A name is kept once, the first time it is given, whatever its case; a path
 * may stand under several names. It once went the other way — a path named
 * twice was dropped — and an app that calls one screen by different names for
 * different kinds of user lost every name after the first: the model was told
 * one of them, wrote the other as plain bold words, and the visitor who knew
 * the screen by the second name got no link to it.
 */
export const APP_SCREENS_MAX = 60;

/**
 * How much of one knowledge page a widget's model reads. Here rather than in
 * the server's `knowledge.ts` because a widget's page picker says it beside
 * each page, and one number in two places is one that drifts.
 */
export const KNOWLEDGE_PAGE_CHARS = 8_000;
export const isAppPath = (value: unknown): value is string =>
  typeof value === 'string' && /^\/(?!\/)[^\s\\]{0,199}$/.test(value);

export function cleanAppScreens(value: unknown): WidgetAppScreen[] {
  const entries: unknown[] = typeof value === 'string' ? value.split('\n') : Array.isArray(value) ? value : [];
  const out: WidgetAppScreen[] = [];
  for (const entry of entries) {
    let name = '';
    let path = '';
    if (typeof entry === 'string') {
      // The last colon before the path: a name may hold one of its own.
      const match = /^(.*?)\s*:\s*(\/\S*)\s*$/.exec(entry.trim());
      name = match?.[1]?.trim() ?? '';
      path = match?.[2] ?? '';
    } else if (entry && typeof entry === 'object') {
      name = String((entry as Record<string, unknown>).name ?? '').trim();
      path = String((entry as Record<string, unknown>).path ?? '').trim();
    }
    name = name.slice(0, 80);
    const key = name.toLowerCase();
    if (!name || !isAppPath(path) || out.some((screen) => screen.name.toLowerCase() === key)) continue;
    out.push({ name, path });
    if (out.length === APP_SCREENS_MAX) break;
  }
  return out;
}

/** How many actions a widget may offer, and how many values one may take: a handful, each chosen. */
export const APP_ACTIONS_MAX = 20;
const ACTION_FIELDS_MAX = 8;
const ACTION_NAME = /^[a-z][\w-]{0,39}$/i;

/**
 * What the host's app can do, one a line: `campaign: Create a campaign (text:
 * Message, channel: Channel)`. A `!` after the name says that it changes
 * something at once, where the others open a form the visitor saves
 * themselves. A list of objects comes the same way over MCP.
 */
export function cleanAppActions(value: unknown): WidgetAppAction[] {
  const entries: unknown[] = typeof value === 'string' ? value.split('\n') : Array.isArray(value) ? value : [];
  const out: WidgetAppAction[] = [];
  for (const entry of entries) {
    let one: Record<string, unknown> = {};
    if (typeof entry === 'string') {
      const match = /^([\w-]+)(!?)\s*:\s*([^()]+?)\s*(?:\(([^()]*)\)\s*)?$/.exec(entry.trim());
      if (!match) continue;
      one = {
        name: match[1], saves: !!match[2], label: match[3],
        fields: (match[4] ?? '').split(',').map((field) => field.split(':')).map(([key, ...label]) => ({ key, label: label.join(':') || key })),
      };
    } else if (entry && typeof entry === 'object') one = entry as Record<string, unknown>;
    const name = String(one.name ?? '').trim();
    const label = String(one.label ?? '').trim().slice(0, 80);
    if (!ACTION_NAME.test(name) || !label || out.some((action) => action.name === name)) continue;
    const fields = (Array.isArray(one.fields) ? one.fields : [])
      .map((field) => ({ key: String(field?.key ?? '').trim(), label: String(field?.label ?? field?.key ?? '').trim().slice(0, 60) }))
      .filter((field, at, all) => ACTION_NAME.test(field.key) && field.label && all.findIndex((other) => other.key === field.key) === at)
      .slice(0, ACTION_FIELDS_MAX);
    out.push({ name, label, saves: one.saves === true, fields });
    if (out.length === APP_ACTIONS_MAX) break;
  }
  return out;
}

/** The actions as the settings form shows them. */
export const appActionsText = (actions: WidgetAppAction[] | undefined): string =>
  (actions ?? []).map((action) => `${action.name}${action.saves ? '!' : ''}: ${action.label}${
    action.fields.length ? ` (${action.fields.map((field) => `${field.key}: ${field.label}`).join(', ')})` : ''}`).join('\n');

/** The screens as the settings form shows them: one `Name: /path` a line. */
export const appScreensText = (screens: WidgetAppScreen[] | undefined): string =>
  (screens ?? []).map((screen) => `${screen.name}: ${screen.path}`).join('\n');

/**
 * The languages Kolibri can tell a visitor writes in (the server's
 * `writtenLanguage`): the app's three, and the few more the model is told of.
 * Here because a widget's terms are kept per language, and the form that
 * edits them and the server that reads them have to agree which ones exist.
 */
export const WRITTEN_LANGUAGES = ['en', 'de', 'fr', 'tr', 'es', 'it', 'pl', 'nl', 'pt', 'th'] as const;
export type WrittenLanguage = typeof WRITTEN_LANGUAGES[number];
export const isWrittenLanguage = (value: unknown): value is WrittenLanguage =>
  (WRITTEN_LANGUAGES as readonly unknown[]).includes(value);

/**
 * A widget's terms: what the host's app calls, in the visitor's language, a
 * name its knowledge writes in another.
 *
 * The rule has always been that a name on the screen is written exactly as
 * the knowledge writes it, never translated — a model translating on its own
 * turned "Staff card" into "Karte der Person", which no screen says. That holds
 * as long as the knowledge is in the language of the screen. A help centre
 * written in English for an app the visitor uses in German sent them looking
 * for **Add Staff** where their screen says **Mitarbeiter hinzufügen**:
 * measured on a live instance on 5 December 2026, both "how do I add a member
 * of staff" and "start a campaign" were answered right and with every name in
 * English. The app has the German words; these are them, given to the model
 * as facts rather than left to its guess.
 *
 * Bounded because a widget is synced: 2,000 names in all, 60 characters a
 * side — a screen's labels, not its sentences.
 */
export const TERMS_MAX = 2_000;
export const TERM_CHARS = 60;
/** How many terms one answer is given at most: those its pages use, bold ones and longer ones first. */
export const TERMS_PER_ANSWER = 150;

/** Terms as they may arrive — an object per language, or the form's text — kept to what is allowed. */
export function cleanTerms(value: unknown): WidgetTerms {
  const raw: Record<string, unknown> = typeof value === 'string' ? termsFromText(value) : value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const out: WidgetTerms = {};
  let count = 0;
  for (const language of WRITTEN_LANGUAGES) {
    const given = raw[language];
    if (!given || typeof given !== 'object' || Array.isArray(given)) continue;
    const kept: Record<string, string> = {};
    for (const [from, to] of Object.entries(given as Record<string, unknown>)) {
      const source = String(from ?? '').replace(/\s+/g, ' ').trim();
      const target = String(to ?? '').replace(/\s+/g, ' ').trim();
      if (!source || !target || source === target || source.length > TERM_CHARS || target.length > TERM_CHARS) continue;
      if (Object.hasOwn(kept, source)) continue;
      if (count === TERMS_MAX) break;
      kept[source] = target;
      count += 1;
    }
    if (Object.keys(kept).length) out[language] = kept;
  }
  return out;
}

/** The form's text: a `[de]` line opens a language, then one `name = what the screen says` a line. */
function termsFromText(text: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  let language = '';
  for (const line of text.split('\n')) {
    const header = /^\s*\[([a-z]{2})\]\s*$/i.exec(line);
    if (header) {
      language = header[1].toLowerCase();
      out[language] ??= {};
      continue;
    }
    const pair = /^(.*?)\s=\s(.*)$/.exec(line);
    if (!language || !pair) continue;
    const source = pair[1].trim();
    if (source && !Object.hasOwn(out[language], source)) out[language][source] = pair[2].trim();
  }
  return out;
}

/** The terms as the settings form shows them: `[de]`, then one `name = what the screen says` a line. */
export const termsText = (terms: WidgetTerms | undefined): string =>
  Object.entries(terms ?? {}).map(([language, names]) =>
    [`[${language}]`, ...Object.entries(names).map(([from, to]) => `${from} = ${to}`)].join('\n')).join('\n\n');

/** How many names each language has, for a list that should not carry them all. */
export const termCounts = (terms: WidgetTerms | undefined): Record<string, number> =>
  Object.fromEntries(Object.entries(terms ?? {}).map(([language, names]) => [language, Object.keys(names).length]));

const wordEdge = (name: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'giu');

/**
 * The terms an answer from these pages needs: the names the pages write, each
 * as a whole word, with what the screen says instead.
 *
 * A name written bold is a name on a screen (the knowledge's own convention,
 * and the one the model is told to keep), so those come first; then the
 * longer before the shorter, because "Add Staff" says more than "Staff". At
 * most `max`, so a widget with every label of its app adds a short list to an
 * answer, not the app.
 *
 * Found whatever the letter case, and given in the spelling the page uses. A
 * help centre writes **All Staff** on one page and **All staff** on another;
 * a list that wants both needs two names that differ only in case, and a
 * client that refuses such keys — one MCP connector does, even inside a
 * string — could not send them: the first real list lost 22 names that way,
 * and the answers kept exactly those in English. One name now covers every
 * spelling, and the model is shown the one it reads. Where the list itself
 * holds two spellings, the one that matches the page exactly wins.
 */
export function termsFor(text: string, names: Record<string, string> | undefined, max = TERMS_PER_ANSWER): [string, string][] {
  const lower = text.toLowerCase();
  const spellings = new Map<string, { to: string; exact: boolean }>();
  for (const [name, to] of Object.entries(names ?? {})) {
    if (!lower.includes(name.toLowerCase())) continue;
    for (const [spelling] of text.matchAll(wordEdge(name))) {
      const exact = spelling === name;
      const had = spellings.get(spelling);
      if (!had || (exact && !had.exact)) spellings.set(spelling, { to, exact });
    }
  }
  const found = [...spellings].map(([from, { to }]) => ({ from, to, bold: text.includes(`**${from}**`) }));
  found.sort((a, b) => Number(b.bold) - Number(a.bold) || b.from.length - a.from.length || a.from.localeCompare(b.from));
  return found.slice(0, max).map((term) => [term.from, term.to]);
}

/** The fields as the settings form shows them: one `key: Label` a line, `[long]` after a long one. */
export const contextFieldsText = (fields: WidgetContextField[] | undefined): string =>
  (fields ?? []).map((field) =>
    `${field.label === field.key ? field.key : `${field.key}: ${field.label}`}${field.long ? ' [long]' : ''}`).join('\n');

/**
 * What a signed token's `ctx` claim says about the visitor, kept to the
 * widget's fields: a string, a number or a yes/no each, nothing nested.
 *
 * Everything else is dropped without a word. The host chooses what to send and
 * the admin what to keep; a claim nobody allowed is the host sending more than
 * this widget was set up for, and keeping it would put it in front of a model.
 */
export function pickContext(raw: unknown, fields: WidgetContextField[]): Record<string, string | number | boolean> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string | number | boolean> = {};
  for (const { key, long } of fields) {
    const value = (raw as Record<string, unknown>)[key];
    const max = long ? CONTEXT_LONG_VALUE_MAX : CONTEXT_VALUE_MAX;
    if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) out[key] = value;
    if (typeof value === 'string' && value.trim() && value.trim().length <= max) out[key] = value.trim();
  }
  return out;
}

/** Long enough for a stack trace pasted by a customer, short enough to refuse a novel. */
export const SUPPORT_MESSAGE_MAX = 4000;

/**
 * How long a widget's own writing rules may be. They are sent with every
 * answer — cached with the rules, but read — and a page of them would be a
 * knowledge page by another name.
 */
export const ASSISTANT_STYLE_MAX = 2000;

/** How long a "typing" signal lasts without being repeated. */
export const SUPPORT_TYPING_MS = 6000;

/** A site as people type it: an optional scheme, a host (perhaps `*.` and a domain), an optional port, and anything after. */
const SITE = /^(?:(https?):\/\/)?((?:\*\.)?[a-z0-9.-]+)(?::(\d{1,5}))?(?:[/?#].*)?$/;

/**
 * The origin a typed site means, or null when it means none.
 *
 * People paste `example.com`, `https://example.com/` and
 * `https://example.com/shop?x=1` for the same thing; `frame-ancestors` wants
 * the origin. `http` only for a machine on the desk, because a widget on a
 * plain-http production site would send its visitors' session over the wire in
 * the clear.
 *
 * One kind of pattern: `*.example.com`, every subdomain of a domain, for a
 * platform whose customers each have one. `frame-ancestors` reads it the same
 * way — any depth of subdomain, never the domain itself, so `example.com` is
 * listed on its own if it is meant too. `https` only, and never `*.localhost`
 * or a bare `*.com`: a pattern is a decision about sites nobody has looked at
 * yet, and the narrowest one that says what is meant is the one to keep.
 */
export function siteOrigin(typed: string): string | null {
  const raw = typed.trim().toLowerCase();
  if (!raw) return null;
  const match = SITE.exec(raw);
  if (!match) return null;
  const [, scheme = 'https', host, port] = match;
  const wild = host.startsWith('*.');
  const name = wild ? host.slice(2) : host;
  const local = name === 'localhost' || name === '127.0.0.1';
  if (scheme === 'http' && (!local || wild)) return null;
  if (wild && local) return null;
  if (!local && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(name)) return null;
  const usual = scheme === 'https' ? '443' : '80';
  return `${scheme}://${host}${port && port !== usual ? `:${port}` : ''}`;
}

/** A list of typed sites as the distinct origins they mean, dropping what means nothing. */
export function cleanOrigins(value: unknown): string[] {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[\s,]+/) : [];
  const out: string[] = [];
  for (const item of list) {
    const origin = typeof item === 'string' ? siteOrigin(item) : null;
    if (origin && !out.includes(origin)) out.push(origin);
  }
  return out;
}

/** What a window's start page offers to ask, and how long one may be: a row on a phone, not a paragraph. */
export const WIDGET_QUESTIONS_MAX = 5;
export const WIDGET_QUESTION_CHARS = 90;
/** "Mon–Fri, 9:00–17:00": one line under the greeting. */
export const WIDGET_HOURS_CHARS = 80;

/**
 * The questions a widget's start page offers, one per line or as a list.
 *
 * Kept as they are typed, less the blanks: a visitor sends one by pressing it,
 * so it has to read as something they would have written. The same question
 * twice is one row.
 */
export function cleanQuestions(value: unknown): string[] {
  const rows = typeof value === 'string' ? value.split('\n') : Array.isArray(value) ? value : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (typeof row !== 'string') continue;
    const question = row.replace(/\s+/g, ' ').trim().slice(0, WIDGET_QUESTION_CHARS).trim();
    const key = question.toLowerCase();
    if (!question || seen.has(key)) continue;
    seen.add(key);
    out.push(question);
    if (out.length === WIDGET_QUESTIONS_MAX) break;
  }
  return out;
}

/** `#rrggbb` and nothing else: it ends up inside a style attribute on somebody else's site. */
export const isWidgetColor = (value: unknown): value is string =>
  typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

/** What to call a visitor when they gave no name. */
export function visitorLabel(conversation: Pick<Conversation, 'visitor_name' | 'visitor_email' | 'visitor_id'>): string {
  return conversation.visitor_name?.trim()
    || conversation.visitor_email?.trim()
    || `#${conversation.visitor_id.slice(0, 6)}`;
}

/**
 * Whether somebody is waiting for a person: the visitor wrote last and nobody
 * has answered — or a person was asked for and none has written since.
 *
 * The second is new with the model answering on after it handed over. Before,
 * an answer from it after a hand-over left the visitor's earlier question
 * looking answered: measured on the live instance, a question handed over on
 * 27 November was followed by two more the model could have taken, and the
 * conversation was resolved with nobody having replied to the first.
 */
export const awaitsReply = (conversation: Pick<Conversation, 'status' | 'last_author'> & { handover_by?: string | null }): boolean =>
  conversation.status === 'open'
  && (conversation.last_author === 'visitor' || conversation.handover_by === 'model' || conversation.handover_by === 'visitor');

/**
 * How long a question may be on its way to a model's answer. A choice of pages
 * and an answer, each asked again once at most, are over well before this; a
 * question older than it is one the model never took up — the server stopped
 * while it was thinking, or the assistant was switched on after it was asked.
 */
const ANSWERING_MS = 5 * 60_000;

/**
 * Whether a conversation is one of the team's to answer, for the inbox's list
 * and for the reminder: `awaitsReply`, less a question the model is answering
 * this moment. `modelAnswers` is whether a model answers first in it now.
 */
export const waitsForTeam = (
  conversation: Pick<Conversation, 'status' | 'last_author' | 'last_message_at'> & { handover_by?: string | null }, modelAnswers: boolean, now = Date.now(),
): boolean =>
  awaitsReply(conversation) && (
    conversation.handover_by === 'model' || conversation.handover_by === 'visitor'
    || !modelAnswers || now - (conversation.last_message_at ?? 0) > ANSWERING_MS
  );

/**
 * Since when it has waited: the visitor's first line nobody has answered, or
 * the moment they asked for a person. Not their newest line, or every "Hello?"
 * would start the wait again. A conversation from before `waiting_since` is
 * read by the times it has.
 */
export const waitingSince = (
  conversation: Pick<Conversation, 'last_message_at' | 'created_at' | 'handover_at' | 'waiting_since'> & { handover_by?: string | null },
): number =>
  conversation.waiting_since
    ?? (conversation.handover_by === 'model' || conversation.handover_by === 'visitor' ? conversation.handover_at : null)
    ?? conversation.last_message_at ?? conversation.created_at;

/** What a visitor can say of an answer. `again` is not theirs to say: the model notices it. */
export const ANSWER_RATINGS = ['helped', 'wrong', 'incomplete', 'beside'] as const;

/** Past this a wait nobody ended is a matter for the inbox's list, and the visitor's next line begins a new one. */
export const WAIT_FORGOTTEN_MS = 7 * 86_400_000;

/**
 * Whether the model may still answer in a conversation: until somebody from
 * the team has written in it.
 *
 * A person asked for — by the model, unsure of one question, or by the visitor
 * — has been told, and comes when they come; until then the visitor's next
 * line is answered where the pages answer it, and told that the team has it
 * where they do not. It used to end at the visitor's asking: the model went
 * quiet, and a visitor who asked a second question while they waited, however
 * plainly the pages answered it, looked at it unanswered until a person came —
 * the window doing nothing at all, which is the one thing a chat must not do.
 *
 * A conversation handed over before `handover_by` existed reads as the quiet
 * it was: nobody can say any more whether a person wrote in it.
 */
export const modelMayAnswer = (conversation: { handover_at?: unknown; handover_by?: unknown }): boolean =>
  !conversation.handover_at || conversation.handover_by === 'model' || conversation.handover_by === 'visitor';

/**
 * Whether the team has not yet seen the newest message.
 *
 * The visitor's — or anything in an open one since a person was asked for. The model says that
 * one will come, so the last line of exactly the conversations that need
 * somebody was the assistant's, and the inbox showed them as read.
 */
export const unreadByTeam = (
  conversation: Pick<Conversation, 'status' | 'last_message_at' | 'last_author' | 'agent_read_at'> & { handover_by?: string | null },
): boolean =>
  (conversation.last_author === 'visitor'
    || (conversation.status === 'open' && (conversation.handover_by === 'model' || conversation.handover_by === 'visitor')))
  && !!conversation.last_message_at
  && (conversation.agent_read_at ?? 0) < conversation.last_message_at;

/**
 * The snippet a site owner pastes, for the settings screen and the docs.
 *
 * The widget and the token are read on the first click, not when the script
 * loads; the token function is called then too, so a signed widget nobody
 * opens costs the host's server nothing.
 */
export function widgetSnippet(publicUrl: string, widgetId: string, identity: WidgetIdentity, color?: string | null): string {
  const base = publicUrl.replace(/\/+$/, '');
  // The button is drawn before anything is asked of the instance, so the
  // widget's colour has to be in the page already — or the button is Kolibri's
  // own petrol under a window in the site's red.
  const tint = color && isWidgetColor(color) ? `\n    color: '${color}',` : '';
  const config = identity === 'signed'
    ? `window.kolibriChat = {\n    widget: '${widgetId}',${tint}\n    // Ask your own server for a token signed with this widget's secret.\n    token: () => fetch('/api/support-chat-token').then((r) => r.text()),\n  };`
    : tint ? `window.kolibriChat = {\n    widget: '${widgetId}',${tint}\n  };` : `window.kolibriChat = { widget: '${widgetId}' };`;
  return `<script>\n  ${config}\n</script>\n<script src="${base}/widget.js" async></script>`;
}
