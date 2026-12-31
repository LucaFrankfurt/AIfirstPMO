/**
 * What a support widget's model may read, and how much of it at once.
 *
 * A widget names pages — and, where it says so, everything under them. Of
 * those it reads only the ones marked as public knowledge (`knowledgeOf`).
 * Then one of two things:
 *
 * - **Whole**, while they fit: every page, up to 8,000 characters of each and
 *   24,000 in all, the same for every visitor and cached. This is how it has
 *   always been, and for a handful of pages it is still the best there is.
 * - **Chosen**, once they do not: a numbered list of every page — its title,
 *   what it is about, its keywords — and, for each question, the few pages a
 *   first call picks from that list (`assistant.ts`).
 *
 * Why the second exists, measured on the first real instance on 30 November
 * 2026: its knowledge base had 77 pages marked as public knowledge, and its
 * widget could read 6 of them before the budget ran out — "what happens when
 * an appointment is cancelled" and "how do I add a massage" were handed to a
 * person while pages called *Appointments*, *Booking rules* and *Services*
 * sat in the base, unread. Before this, past the budget a page was simply not
 * read (`over_budget`), in the order the admin listed them.
 *
 * Chosen by a model rather than by words, because the visitors write German
 * and the pages are English: "Termin stornieren" shares no word with "Cancel
 * an appointment", and a word count would have chosen nothing.
 */
import { KNOWLEDGE_PAGE_CHARS, compareOrder, excerpt, htmlText, type ConversationFile } from '@kolibri/shared';
import { INLINE_TYPES } from '../../kernel/files/mime.ts';
import { all, type Row } from '../../kernel/platform/db/index.ts';
import { pageIsVisible, parseIds } from '../../kernel/write-path/repo.ts';

/** How much of one page the model reads, and of all of them. A handbook, not a library. */
export const PAGE_CHARS = KNOWLEDGE_PAGE_CHARS;
export const KNOWLEDGE_CHARS = 24_000;
/** How many pages one question is given, once they do not all fit. */
export const CHOSEN_PAGES = 4;
/** How many pages a widget reaches at most, its sub-pages included. */
export const KNOWLEDGE_PAGES_MAX = 200;
/** How deep under a named page its sub-pages are looked for. */
const DEPTH = 8;

/**
 * Why a page a widget reaches is not read: gone, private, not marked, or
 * replaced by a newer page. There was a fifth, `over_budget` — read whole in
 * the admin's order, the last pages left out — and there is no such page any
 * more: pages that do not fit are chosen among instead.
 */
export type KnowledgeSkip = 'deleted' | 'private' | 'not_public_knowledge' | 'superseded';

/** One page a widget reaches, what the model reads of it, and what the list of pages says about it. */
export interface KnowledgePage {
  id: string;
  title: string;
  /** What it reads when it is given this page — the start of it, up to what the budget leaves. */
  text: string;
  /** How long the page is, as text; more than `text` means the end is never read. */
  chars: number;
  skipped: KnowledgeSkip | null;
  /** The named page it was reached through, for a sub-page; null for a page the widget names itself. */
  via: string | null;
  /** The page right above it on the way here, so that the way can be drawn; null for a named one that nothing before it had brought. */
  under: string | null;
  /** Its first line of prose, for the list of pages. */
  summary: string;
  /** What the page says visitors call its subject (`Keywords:` and its kin), for the list of pages. */
  keywords: string;
  /** Its section headings, for the list of pages. */
  sections: string[];
  /** Where a visitor can read the page themselves, if somebody said so: an address the answer may link. */
  url: string | null;
}

/** Read whole while the pages fit, chosen per question once they do not. */
export type KnowledgeMode = 'whole' | 'chosen';

export interface Knowledge {
  mode: KnowledgeMode;
  /** Every page the widget reaches, in reading order, the skipped ones included and said why. */
  pages: KnowledgePage[];
}

/**
 * A page as text the model can read. Markdown is read as written; an HTML page
 * or a board as its words — the tags, the styles and the scripts of one are
 * thousands of characters that say nothing to anybody. A canvas keeps its
 * words on its boards, not here, and reads as nothing.
 */
function textOf(row: Row): string {
  const content = String(row.content ?? '');
  return withoutRelated(row.format === 'html' || row.format === 'board' ? htmlText(content) : row.format === 'canvas' ? '' : shortPictures(content));
}

/**
 * A page's pictures without the file name behind each address, where words say
 * what they show: the hash alone finds the file, and the name is most often
 * those words once more, percent-encoded.
 */
const shortPictures = (text: string): string =>
  text.replace(/(!\[([^\]\n]*)\]\(\/files\/[0-9a-f]{64})\/(?:\([^()\s]*\)|[^)\s])*(?=\)|\s+")/g, (whole, kept: string, words: string) => (words.trim() ? kept : whole));

/** The headings under which a page lists other pages. */
const RELATED = /^(?:related|related pages|see also|siehe auch|verwandte seiten|voir aussi)$/i;

/**
 * A page without its list of other pages — `## Related`, `See also` — down to
 * the next heading of the same level or above.
 *
 * Such a list is titles in `[[brackets]]`: the model cannot open them, may not
 * write them (its rules say so), and an answer rests on what a page says, not
 * on what it points at. It was read all the same, on every question a page was
 * given to — on the live knowledge base, every page of its template ends with
 * one. Left out here, it is left out of `chars` too, so a page is measured as
 * it is read.
 */
export function withoutRelated(text: string): string {
  const out: string[] = [];
  let skipping = 0;
  for (const line of text.split('\n')) {
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      if (skipping && level <= skipping) skipping = 0;
      if (!skipping && RELATED.test(heading[2])) {
        skipping = level;
        continue;
      }
    }
    if (!skipping) out.push(line);
  }
  return out.join('\n').trimEnd();
}

/** The line a page says its subject is called by, in the words a visitor uses. */
const KEYWORDS = /^\s*(?:keywords|stichworte|suchbegriffe|schlagworte|mots[- ]cl[ée]s)\s*:\s*(.+)$/im;

/**
 * The first line of a page that says something: past its title, its tables
 * and its rules — the line a well-kept page opens with, "> Who sees and does
 * what in the dashboard". Then made plain, and short.
 */
function summaryOf(text: string): string {
  const line = text.split('\n').map((one) => one.trim()).find((one) => one
    && !/^#{1,6}\s/.test(one) && !one.startsWith('|') && !/^[-*_]{3,}$/.test(one) && !KEYWORDS.test(one)
    && !/^```/.test(one)) ?? '';
  return excerpt(line, 160);
}

const sectionsOf = (text: string): string[] =>
  [...text.matchAll(/^##\s+(.+?)\s*#*$/gm)].map((match) => excerpt(match[1], 60)).slice(0, 12);

/**
 * Every page the widget's named pages bring, in order: a named page, then —
 * where the widget reads sub-pages — what is under it, depth first, each
 * level in the tree's own order. A page reached twice is read once, where it
 * is reached first. Deleted, archived and template pages are not reached.
 */
function reach(widget: Row, named: string[]): { id: string; via: string | null; under: string | null }[] {
  const out: { id: string; via: string | null; under: string | null }[] = [];
  const seen = new Set<string>();
  const add = (id: string, via: string | null, under: string | null) => {
    if (seen.has(id) || out.length >= KNOWLEDGE_PAGES_MAX) return;
    seen.add(id);
    out.push({ id, via, under });
  };
  if (!Number(widget.knowledge_subpages)) {
    for (const id of named) add(id, null, null);
    return out;
  }
  // The tree under the named pages, a level at a time: one query a level
  // rather than one a page, and never deeper than DEPTH.
  const children = new Map<string, Row[]>();
  const asked = new Set<string>();
  let level = named;
  for (let depth = 0; depth < DEPTH && level.length; depth++) {
    for (const id of level) asked.add(id);
    const rows = all<Row>(
      `SELECT id, parent_id, sort_order, created_at FROM pages
        WHERE parent_id IN (${level.map(() => '?').join(',')}) AND workspace_id = ?
          AND deleted_at IS NULL AND archived = 0 AND is_template = 0`,
      ...level, widget.workspace_id,
    );
    for (const row of rows) {
      const list = children.get(String(row.parent_id)) ?? [];
      list.push(row);
      children.set(String(row.parent_id), list);
    }
    // A page whose children were asked for already is not asked again: a
    // tree written by hand over years can hold a loop.
    level = [...new Set(rows.map((row) => String(row.id)))].filter((id) => !asked.has(id));
  }
  const walk = (id: string, via: string | null, over: string | null) => {
    add(id, via, over);
    const under = (children.get(id) ?? [])
      .sort((a, b) => compareOrder(String(a.sort_order), String(b.sort_order)) || Number(a.created_at) - Number(b.created_at));
    for (const row of under) if (!seen.has(String(row.id))) walk(String(row.id), via ?? id, id);
  };
  for (const id of named) walk(id, null, null);
  return out;
}

/**
 * Every page the widget reaches, with what the model reads of each, and
 * whether it reads them whole or chooses among them.
 *
 * A page is read only when it is marked as public knowledge. The mark is the
 * one place somebody says "a visitor may be told this", and it sits on the page
 * where the next person editing it sees it — a choice in a widget's settings
 * is invisible from the page, which is how an internal proposal was quoted to
 * a customer as a price. Reaching a page through its parent does not change
 * that: a sub-page nobody marked is listed, and not read.
 */
export function knowledgeOf(widget: Row): Knowledge {
  const named = parseIds(widget.knowledge);
  if (!named.length) return { mode: 'whole', pages: [] };
  const reached = reach(widget, named);
  const ids = reached.map((one) => one.id);
  const rows = new Map(all<Row>(
    `SELECT p.id, p.title, p.content, p.format, p.access, p.public_knowledge, p.public_url, p.deleted_at, p.superseded_by,
            (SELECT kind FROM page_statuses s WHERE s.id = p.status_id AND s.deleted_at IS NULL) AS kind
       FROM pages p
      WHERE p.id IN (${ids.map(() => '?').join(',')}) AND p.workspace_id = ?`,
    ...ids, widget.workspace_id,
  ).map((row) => [String(row.id), row]));
  const pages: KnowledgePage[] = reached.map(({ id, via, under }) => {
    const row = rows.get(id);
    const text = row ? textOf(row) : '';
    const page = {
      id, title: String(row?.title ?? ''), text: '', chars: text.length, via, under,
      summary: summaryOf(text), keywords: excerpt(KEYWORDS.exec(text)?.[1] ?? '', 160), sections: sectionsOf(text),
      url: row?.public_url ? String(row.public_url) : null,
    };
    const skipped: KnowledgeSkip | null = !row || row.deleted_at ? 'deleted'
      : row.access === 'private' ? 'private'
        : Number(row.public_knowledge) !== 1 ? 'not_public_knowledge'
          // A page somebody replaced is still marked as fit for a visitor — it
          // was, once — and is exactly the page a customer must not be quoted:
          // last quarter's prices, said with today's confidence.
          : row.superseded_by || row.kind === 'superseded' ? 'superseded'
            : null;
    return { ...page, skipped, text: skipped ? '' : text.slice(0, PAGE_CHARS) };
  });
  // Whole while every readable page fits as far as it is read at all — a page
  // past 8,000 characters is cut there either way. Read whole past that, the
  // last pages would be cut at the budget or not read at all; chosen, any of
  // them may be given to a question.
  const readable = pages.filter((page) => !page.skipped);
  const fits = readable.reduce((sum, page) => sum + page.text.length, 0) <= KNOWLEDGE_CHARS;
  return { mode: fits ? 'whole' : 'chosen', pages };
}

/**
 * Which of these pages somebody may open, by id. Asked of the row, deleted or
 * not, and not read off `skipped`: a page in a project closed to this admin is
 * read by the model all the same, and what it is called is not theirs to know.
 */
export function visibleOf(userId: string, workspaceId: string, pages: { id: string }[]): Set<string> {
  return new Set(all<Row>(
    `SELECT id, project_id, access, created_by FROM pages WHERE workspace_id = ? AND id IN (${pages.map(() => '?').join(',')})`,
    workspaceId, ...pages.map((page) => page.id),
  ).filter((row) => pageIsVisible(userId, row)).map((row) => String(row.id)));
}

/**
 * The pages one question is given, as far as the budget goes: whole, every
 * readable page; chosen, the ones picked, in the order of the list of pages
 * (not of the picking), so two questions about the same pages send the same
 * text — which is what lets a provider's cache serve the second.
 */
export function given(knowledge: Knowledge, chosen?: Set<string>): KnowledgePage[] {
  let budget = KNOWLEDGE_CHARS;
  const out: KnowledgePage[] = [];
  for (const page of knowledge.pages) {
    if (page.skipped || budget <= 0) continue;
    if (knowledge.mode === 'chosen' && !chosen?.has(page.id)) continue;
    const text = page.text.slice(0, budget);
    budget -= text.length;
    out.push({ ...page, text });
  }
  return out;
}

/** The pages that may be given to a question, numbered from one as the list of pages numbers them. */
export const listed = (knowledge: Knowledge): KnowledgePage[] => knowledge.pages.filter((page) => !page.skipped);

/**
 * The list of pages: one line each — its number, its title, what it is about,
 * what visitors call it, its sections. The same for every visitor of the
 * widget, so it is the part of a prompt a provider caches.
 *
 * A section most pages have is left out. A knowledge base written to a
 * template gives every page the same headings — the live one's were `Layout ·
 * Actions · Rules · States · Mobile · Gastro · Related` on page after page —
 * and a heading every page has says nothing about which page to read, while
 * it is paid for on every line, and written to the cache again after every
 * quiet spell. A heading on more than a quarter of the pages, and on at least
 * four, is the template's.
 */
export function indexText(knowledge: Knowledge): string {
  const pages = listed(knowledge);
  const shared = sharedSections(pages);
  const lines = pages.map((page, at) => {
    const sections = page.sections.filter((section) => !shared.has(section.toLowerCase()));
    return [
      `[${at + 1}] ${page.title}`,
      ...(page.summary ? [` — ${page.summary}`] : []),
      ...(page.keywords ? [` | Keywords: ${page.keywords}`] : []),
      ...(sections.length ? [` | Sections: ${sections.join(' · ')}`] : []),
    ].join('');
  });
  return `PAGES — every page of the knowledge, one a line:\n${lines.join('\n')}`;
}

/** The headings so many of these pages have that they are the template's, not a page's subject. */
function sharedSections(pages: KnowledgePage[]): Set<string> {
  const counts = new Map<string, number>();
  for (const page of pages) {
    for (const section of new Set(page.sections.map((one) => one.toLowerCase()))) counts.set(section, (counts.get(section) ?? 0) + 1);
  }
  return new Set([...counts].filter(([, count]) => count >= 4 && count * 4 > pages.length).map(([section]) => section));
}

/**
 * The pages given to a question, as the model reads them — each with the
 * address a visitor can read it at, where it has one, so an answer may send
 * them there.
 */
export function knowledgeText(pages: KnowledgePage[]): string {
  if (!pages.length) return 'KNOWLEDGE: (none)';
  return `KNOWLEDGE:\n${pages.map((page) =>
    `### ${page.title}\n${page.url ? `(A visitor can read this page at ${page.url})\n` : ''}${page.text}`).join('\n\n')}`;
}

/** A web address as written in prose: up to the first space or bracket, without the punctuation that ends a sentence. */
const WEB = /https?:\/\/[^\s<>()[\]"'`]+/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const trimmed = (url: string): string => url.replace(/[.,;:!?]+$/, '');

/**
 * Every address the pages given to a question hold — written in them, or
 * where one can be read — as a link would carry it: a web address as it is,
 * an email address as `mailto:`. What an answer may link to, and nothing else.
 */
export function addressesOf(pages: KnowledgePage[]): Set<string> {
  const out = new Set<string>();
  for (const page of pages) {
    for (const match of page.text.matchAll(WEB)) out.add(trimmed(match[0]));
    for (const match of page.text.matchAll(EMAIL)) out.add(`mailto:${match[0]}`);
    if (page.url) out.add(page.url);
  }
  return out;
}

/** A picture on a page that this instance keeps: what the page says it shows, and the file's hash. */
const PICTURE = /!\[([^\]\n]*)\]\(\/files\/([0-9a-f]{64})[^)\n]*\)/g;

/**
 * The pictures on the pages given to a question, by hash: what an answer may
 * show, and nothing else. Read off the text the model is given, so one past the
 * end of what it reads is not among them, nor one on a page no visitor may see.
 *
 * Only what the window can draw (`INLINE_TYPES`). Called by the page's own words
 * where it has some: they stand in for the picture where it cannot be seen.
 */
export function picturesOn(pages: KnowledgePage[], workspaceId: unknown): Map<string, ConversationFile> {
  const words = new Map<string, string>();
  for (const page of pages) {
    for (const [, alt, hash] of page.text.matchAll(PICTURE)) if (!words.get(hash)) words.set(hash, alt.trim());
  }
  if (!words.size) return new Map();
  return new Map(all<Row>(
    `SELECT * FROM files WHERE workspace_id = ? AND hash IN (${[...words].map(() => '?').join(',')})`, workspaceId, ...words.keys(),
  ).filter((row) => String(row.mime).startsWith('image/') && INLINE_TYPES.has(String(row.mime))).map((row) => [String(row.hash), {
    hash: String(row.hash), name: words.get(String(row.hash)) || String(row.name), type: String(row.mime), size: Number(row.size),
    width: row.width ?? null, height: row.height ?? null,
  }]));
}

/**
 * A model's line with only the links it may have: each `[words](address)`
 * kept where the address is one the pages hold, and written as its words
 * where it is not; a page link `[[Title]]` written as the title; a picture as
 * its words. `links` is every address the line keeps — markdown links and
 * bare addresses alike — which is what the window will draw as a link, and
 * nothing more.
 *
 * Why a list kept beside the line rather than a check where it is drawn: the
 * window and the inbox draw it, and neither knows which pages the answer was
 * given. A line written before this has no list and links nowhere, as it
 * never did.
 */
export function checkLinks(text: string, allowed: Set<string>): { body: string; links: string[] } {
  const links = new Set<string>();
  const may = (address: string) => allowed.has(address) || allowed.has(address.replace(/\/$/, '')) || allowed.has(`${address}/`);
  const body = text
    .replace(/!\[([^\]]*)\]\(([^)\s]*)[^)]*\)/g, (_, words: string) => words)
    .replace(/\[\[([^[\]|\n]+)(?:\|([^[\]\n]*))?\]\]/g, (_, title: string, alias: string | undefined) => (alias?.trim() || title.trim()))
    .replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_, words: string, href: string) => {
      if (!may(href)) return words;
      links.add(href);
      return `[${words}](${href})`;
    });
  // A bare address the pages hold is a link too, where the window draws one.
  for (const match of body.matchAll(WEB)) if (may(trimmed(match[0]))) links.add(trimmed(match[0]));
  return { body, links: [...links] };
}
