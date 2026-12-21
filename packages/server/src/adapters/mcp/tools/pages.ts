/**
 * The wiki: reading it, writing it, and starting from a template.
 */
import {
  addOwner, artboard, assignedLines, assignLines, findAnchor, handleFor, isBoardFormat, isPin, isSuperseded, lineText, linkGraph, makeAnchor,
  orderKey, ownableLines, pageResolver, passageOf, pathOf, removeOwner, resolveHandle, sameTitle, statusOf, textAnchor, wikiLinks, withoutCode,
  type LinkablePage, type PageFormat, type PageStatus,
} from '@kolibri/shared';
import { all, get, type Row } from '../../../kernel/platform/db/index.ts';
import { env } from '../../../kernel/platform/env.ts';
import {
  canSeeSubject, deleteEntity, serialize, workspacePeople, wouldLoop, writeEntity,
} from '../../../kernel/write-path/repo.ts';
import { lastPageOrder, listVersions, nameVersion, renameFollowers } from '../../../modules/pages/rules/pages.ts';
import { addSeriesEntry, dayFor } from '../../../modules/pages/series.ts';
import { uid } from '../../../kernel/platform/ids.ts';
import {
  findLabel, findMember, findPage, findProject, McpError, requireWrite, str, type McpCtx, type ToolDef, visiblePagesSql, workspaceOf,
  writeOpts,
} from '../kit.ts';

/**
 * Every page this person may read, as the link arithmetic wants them.
 *
 * `[[Onboarding]]` resolves by title across the whole workspace, so the answer
 * to "what links here" is only right if the whole workspace was looked at —
 * minus the pages this caller may not see, which is the same clause
 * `list_pages` applies and has to stay one sentence long for that reason.
 * Archived pages are in: a link to one still resolves, and pretending it does
 * not would report the target as unwritten.
 */
const linkablePages = (workspaceId: string, userId: string): LinkablePage[] =>
  all<Row>(
    `SELECT id, title, content, created_at FROM pages
      WHERE workspace_id = ? AND deleted_at IS NULL ${visiblePagesSql()}`,
    workspaceId, userId, userId,
  ).map((row) => ({
    id: String(row.id),
    title: String(row.title ?? ''),
    content: String(row.content ?? ''),
    created_at: Number(row.created_at ?? 0),
  }));

/**
 * The other pages a page's title already names, with where each hangs — said
 * in the answer to a create or a rename, because a `[[link]]` reaches only the
 * oldest page of a title, and an assistant that makes the second one should
 * know it made a page links cannot reach (or one that takes them away). Empty,
 * and left out of the answer, where the title is the page's own.
 */
function titleShared(row: Row): { same_title?: { id: string; path: string; links_lead_here: boolean }[] } {
  const workspaceId = String(row.workspace_id);
  const others = sameTitle(all<Row>(
    `SELECT id, title, parent_id, created_at FROM pages WHERE workspace_id = ? AND deleted_at IS NULL AND is_template = 0`, workspaceId,
  ).map((one) => ({ id: String(one.id), title: String(one.title ?? ''), parent_id: one.parent_id ? String(one.parent_id) : null, created_at: Number(one.created_at ?? 0) })),
  String(row.title ?? ''), String(row.id));
  if (!others.length) return {};
  const lookup = (id: string) => get<Row>(`SELECT title, parent_id FROM pages WHERE id = ?`, id) as { title?: string; parent_id?: string | null } | undefined;
  // Asked of the resolver the links use, so an exact-case match beats an older folded one here as there.
  const reached = pageResolver([...others, { id: String(row.id), title: String(row.title ?? ''), created_at: Number(row.created_at ?? 0) }])(String(row.title ?? ''));
  return { same_title: others.map((other) => ({ id: other.id, path: pathOf(other.id, lookup), links_lead_here: reached?.id === String(row.id) })) };
}

/**
 * A page as an assistant reads it: everything but `body`.
 *
 * `body` is the text again as a CRDT — every character with its id and its
 * author — and it was most of every answer: a 20,000-character page came back
 * as 112,000, and past the client's limit the page was not read at all.
 * `content` is the same text, as it reads.
 */
/**
 * One person of the workspace by whatever a caller has for them: a handle as
 * the page writes it (`richard`), or the id, email or name `findMember` takes.
 * The handle first, because it is what `assigned_lines` hands back.
 */
function personOf(ref: string, people: { id: string; name: string; email: string }[], workspaceId: string): string {
  return resolveHandle(people, ref.replace(/^\{?@|\}$/g, ''))?.id ?? String(findMember(ref, workspaceId).id);
}

const pageView = (row: Row): Record<string, unknown> => {
  const { body: _crdt, ...rest } = serialize('page', row) ?? {};
  return rest;
};

const PUBLIC_URL = 'Where a visitor can read this page themselves, e.g. a help centre\'s article (https://…). A support '
  + 'answer that rests on the page links its source there, and may link the address in its words.';

/**
 * A public address, or none — refused aloud where the screen would quietly
 * drop it, since a typo here is a source that links nowhere and nobody says why.
 */
function publicUrl(value: unknown): string | null {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return null;
  try {
    if (['https:', 'http:'].includes(new URL(raw).protocol) && raw.length <= 500) return raw;
  } catch {
    // Said below.
  }
  throw new McpError(`public_url is a web address starting with https://, at most 500 characters — not "${raw.slice(0, 80)}"`);
}

/** `public_knowledge` as the write path stores it. */
const marked = (value: unknown): number => (value === true || Number(value) === 1 ? 1 : 0);

const PUBLIC_KNOWLEDGE = 'Written for people outside the workspace: everything on it may be told to a visitor. Only a page marked so can be a support widget\'s knowledge (see `update_widget`).';

/**
 * Where a page lands when it is moved under another one.
 *
 * Both halves at once — the parent and a `sort_order` at the end of its new
 * siblings — for the reason `plotMove` does it on the client: they are one
 * gesture, and two writes would sync as two states, the middle of which is a
 * page briefly in the wrong place on everybody's screen. A page moved without
 * a new order keeps whatever key it had, which puts it at an arbitrary point
 * among its new siblings.
 *
 * The refusal is the one that matters: a page cannot be moved inside its own
 * subtree. Nothing stops it at the database, the walk up is over an indexed
 * column, and the branch it would detach is reachable only by URL afterwards —
 * which is a wiki quietly losing a chapter.
 */
function reparent(page: Row, ref: string, workspaceId: string, ctx: McpCtx): Record<string, unknown> {
  if (ref === 'root' || ref === '') return { parent_id: null, sort_order: lastPageOrder(workspaceId, null) };
  const parent = findPage(ref, workspaceId, ctx);
  if (parent.id === page.id) throw new McpError('A page cannot be its own parent');
  // The write path's own walk, which the task and component trees already use
  // — the question "would this make a loop" has one answer here, not one per
  // kind of tree.
  if (wouldLoop('pages', String(page.id), String(parent.id))) {
    throw new McpError(`"${page.title}" cannot be moved inside itself`);
  }
  return { parent_id: parent.id, sort_order: lastPageOrder(workspaceId, String(parent.id)) };
}

/**
 * The ladder, for saying where each page stands the way the app does.
 *
 * `list_pages` used to name the rung with a subquery on `status_id`, which
 * answered `null` for every page that never had one — 31 of 77 on the first
 * real wiki — while every screen called those same pages the draft. One
 * answer: `statusOf`, the function the screens use.
 */
const ladderOf = (workspaceId: string): PageStatus[] => all<Row>(
  `SELECT id, name, kind, color, sort_order FROM page_statuses WHERE workspace_id = ? AND deleted_at IS NULL`, workspaceId,
) as unknown as PageStatus[];

/**
 * A page type by id or name, in this workspace — or none, for `""`.
 *
 * Unresolvable is an error with the names there are, as `findStatus` does it:
 * a page silently filed under no type is the thing types exist to stop.
 */
function findType(wanted: string, workspaceId: string): string | null {
  if (!wanted.trim()) return null;
  const types = all<Row>(`SELECT id, name FROM page_types WHERE workspace_id = ? AND deleted_at IS NULL`, workspaceId);
  const want = wanted.trim().toLowerCase();
  const found = types.find((type) => String(type.id) === wanted)
    ?? types.find((type) => String(type.name).toLowerCase() === want);
  if (!found) {
    throw new McpError(`No page type here is called "${wanted}". ${types.map((type) => type.name).join(', ') || 'This workspace has none.'}`);
  }
  return String(found.id);
}

/**
 * The page that replaced another, or none for `""`.
 *
 * Through `findPage`, so a page the caller may not see cannot be named as the
 * successor of one they can — the banner would otherwise link a reader to a
 * page that answers 403.
 */
function findSuccessor(page: Row | null, ref: string, workspaceId: string, ctx: McpCtx): string | null {
  if (!ref.trim()) return null;
  const successor = findPage(ref, workspaceId, ctx);
  if (page && successor.id === page.id) throw new McpError('A page cannot be replaced by itself');
  return String(successor.id);
}

/** The organising fields `create_page` and `update_page` both take. */
const ORGANISE = {
  type: { type: 'string', description: 'What kind of document it is — a name or id from `list_page_types`. `""` clears it.' },
  pinned: { type: 'boolean', description: 'Pin it to the top of the wiki as the reference page on its subject.' },
  replaced_by: {
    type: 'string',
    description: 'The page that replaced this one (id or exact title). It is moved to the workspace\'s superseded rung and shows a "replaced by" notice. `""` clears it.',
  },
  series: { type: 'boolean', description: 'Make its sub-pages dated entries of one recurring document (minutes, a weekly scorecard). `new_series_entry` adds the next one.' },
  labels: {
    type: 'array', items: { type: 'string' },
    description: 'The whole list of its labels, by name or id — each one that may go on a page. A label named `Group: Value` (`Audience: Owner`, `Industry: Gastro`) is a property the library filters by. `[]` takes them all off.',
  },
  layout: {
    type: 'string', enum: ['chapters', 'space', ''],
    description: 'How it shows what is under it: `chapters` reads its sub-pages as chapters of it, one after another (the tree shows them as a count); `space` makes it a top of the wiki with a landing page of its sections; `""` is a page with a list of sub-pages.',
  },
} as const;

/** The organising fields a call asked for, as a patch. */
function organise(args: Record<string, unknown>, page: Row | null, workspaceId: string, ctx: McpCtx): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (args.type !== undefined) patch.type_id = findType(String(args.type ?? ''), workspaceId);
  if (args.pinned !== undefined) patch.pinned = marked(args.pinned);
  if (args.replaced_by !== undefined) patch.superseded_by = findSuccessor(page, String(args.replaced_by ?? ''), workspaceId, ctx);
  if (args.series !== undefined) patch.series = marked(args.series);
  if (args.layout !== undefined) patch.layout = args.layout === 'chapters' || args.layout === 'space' ? args.layout : null;
  if (args.labels !== undefined) {
    if (!Array.isArray(args.labels)) throw new McpError('labels is a list of label names or ids');
    // Refused by name rather than dropped: a label quietly missing is a page
    // the library's filter never finds, and nobody would know why.
    patch.labels = [...new Set(args.labels.map((ref: unknown) => {
      const label = findLabel(String(ref), workspaceId);
      if (label.applies_to === 'tasks') throw new McpError(`The label "${label.name}" is for tasks, not pages`);
      return String(label.id);
    }))];
  }
  return patch;
}

/**
 * The rung a name asks for, in this workspace's own ladder.
 *
 * By name because that is what an assistant has been told — "mark it final" —
 * and by id because that is what `list_page_statuses` hands back. Unresolvable
 * is an error rather than a silent draft: a page quietly left on the wrong rung
 * is the one failure this feature exists to prevent.
 */
function findStatus(wanted: string, workspaceId: string): Row {
  const rungs = all<Row>(
    `SELECT id, name, kind FROM page_statuses WHERE workspace_id = ? AND deleted_at IS NULL`, workspaceId,
  );
  const want = wanted.trim().toLowerCase();
  const found = rungs.find((rung) => String(rung.id) === wanted)
    ?? rungs.find((rung) => String(rung.name).toLowerCase() === want)
    // The kind as a last resort, so `final` works in a workspace that calls it
    // something else — which is the word an assistant is most likely to be given.
    ?? rungs.find((rung) => String(rung.kind) === want);
  if (!found) {
    throw new Error(`No page status here is called "${wanted}". ${rungs.map((rung) => rung.name).join(', ') || 'This workspace has none.'}`);
  }
  return found;
}


/** The four things a page may be; anything else is markdown. */
const asFormat = (raw: unknown): PageFormat => {
  const format = str(raw);
  return format === 'html' || format === 'canvas' || format === 'board' ? format : 'markdown';
};

/** What a new page shows in the tree before anybody picks an icon. */
const ICONS: Record<PageFormat, string> = { markdown: '📄', html: '📄', canvas: '🎨', board: '🖼️' };

/**
 * What a board may be, said once for every tool that writes one.
 *
 * The frame a board is drawn in reaches no network at all — that is what lets
 * it run scripts — so everything a board needs has to be inside it. Said in the
 * tool description because the assistant writing the board is the one who has
 * to know, and a board that loads Chart.js from a CDN draws a blank box.
 */
const BOARD_RULES = 'A board is one complete, self-contained HTML document (`<!doctype html>` … `</html>`): inline `<style>` and `<script>` are fine and run, but nothing is fetched — no CDN scripts, no web fonts, no remote images, no `fetch`. Use system fonts and inline SVG. For a picture, upload it with `upload_attachment` on the canvas page and use the `/files/…` url it answers as the `src`: the app hands the board the picture itself. Put the look in inline `style` attributes where you can: that is what people restyle in the editor. Make it responsive: a board page is read on phones at about 390px, where nothing may run off the side — grids of cards as `repeat(auto-fit, minmax(…, 1fr))`, rows that wrap, wide tables in a box that scrolls sideways, no fixed width wider than a phone.';

/** A board on a page this caller may see, by id. */
function findBoard(ref: string, workspaceId: string, ctx: McpCtx): { board: Row; page: Row } {
  const board = get<Row>(`SELECT * FROM artboards WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`, ref, workspaceId);
  if (!board) throw new McpError(`Board ${ref} not found`);
  // The page's own lookup, so a board is exactly as findable as its canvas.
  const page = findPage(String(board.page_id), workspaceId, ctx);
  return { board, page };
}

/** A board as a listing shows it: everything but the HTML, and how much of that there is. */
const boardSummary = (row: Row) => ({
  id: row.id, title: row.title, kind: row.kind, x: row.x, y: row.y, w: row.w, h: row.h, color: row.color,
  characters: String(row.content ?? '').length,
  text: artboard.text(String(row.content ?? '')).slice(0, 160),
});

/** Where a new board goes when the caller did not say: to the right of everything already there. */
function nextSpot(pageId: string): { x: number; y: number } {
  const edge = get<Row>(
    `SELECT MAX(x + w) AS right, MIN(y) AS top FROM artboards WHERE page_id = ? AND deleted_at IS NULL`, pageId,
  );
  return edge?.right === null || edge?.right === undefined ? { x: 0, y: 0 } : { x: Number(edge.right) + 80, y: Number(edge.top ?? 0) };
}

const finite = (value: unknown): number | undefined => (value === undefined || value === null || !Number.isFinite(Number(value)) ? undefined : Number(value));

export const pageTools: ToolDef[] = [
  {
    name: 'list_page_statuses',
    title: 'List page statuses',
    description: 'The rungs this workspace uses for how finished a page is, in its own order. `kind` is what the product reads — draft, review, final or superseded — whatever the rung is called.',
    readOnly: true,
    schema: { type: 'object', properties: { workspace_id: { type: 'string' } } },
    run: (args, ctx) => all<Row>(
      `SELECT id, name, kind, color, sort_order FROM page_statuses
        WHERE workspace_id = ? AND deleted_at IS NULL ORDER BY sort_order`,
      workspaceOf(args, ctx),
    ),
  },
  {
    name: 'list_page_types',
    title: 'List page types',
    description: 'The kinds of document this workspace files pages as — a concept, meeting notes, a runbook — in its own order and words. One per page; labels are for what a page is about.',
    readOnly: true,
    schema: { type: 'object', properties: { workspace_id: { type: 'string' } } },
    run: (args, ctx) => all<Row>(
      `SELECT id, name, icon, color, sort_order FROM page_types
        WHERE workspace_id = ? AND deleted_at IS NULL ORDER BY sort_order, created_at, id`,
      workspaceOf(args, ctx),
    ),
  },
  {
    name: 'list_pages',
    title: 'List pages',
    description: 'List wiki pages, optionally scoped to a project. Templates are left out — `list_page_templates` has those.',
    readOnly: true,
    schema: {
      type: 'object',
      properties: {
        project: { type: 'string' },
        parent: {
          type: 'string',
          description: "One page's id or exact title, for its children only. `root` for the pages with no parent.",
        },
        include_templates: { type: 'boolean', description: 'Include the pages marked as templates, flagged with `is_template`.' },
        public_knowledge: { type: 'boolean', description: `Only the pages marked as public knowledge. ${PUBLIC_KNOWLEDGE}` },
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      const project = args.project ? findProject(String(args.project), workspaceId, ctx) : null;
      /* Templates out by default, and flagged when asked for. They were mixed
         in and unmarked: a template is a starting point rather than content, so
         an assistant summarising "the pages in this project" was summarising a
         half-written form as though somebody had meant it. The interface has
         always kept them out of the tree for the same reason. */
      const templates = args.include_templates === true;
      /* The tree, one level at a time. Without this the only way to see the
         shape of a wiki over MCP was to fetch two hundred pages ordered by
         when they were touched and rebuild it from `parent_id` — which is a
         lot of tokens for a question the database answers with an index. */
      const parent = str(args.parent);
      const under = parent && parent !== 'root' ? findPage(parent, workspaceId, ctx).id : null;
      const level = parent ? (under ? 'AND parent_id = ?' : 'AND parent_id IS NULL') : '';
      const ladder = ladderOf(workspaceId);
      const types = new Map(all<Row>(
        `SELECT id, name FROM page_types WHERE workspace_id = ? AND deleted_at IS NULL`, workspaceId,
      ).map((type) => [String(type.id), String(type.name)]));
      return all<Row>(
        `SELECT id, title, icon, project_id, parent_id, sort_order, updated_at, created_by, is_template, public_knowledge,
            format, status_id, type_id, pinned, superseded_by, series FROM pages
          WHERE workspace_id = ? ${project ? 'AND project_id = ?' : ''} ${level} AND deleted_at IS NULL AND archived = 0
            ${templates ? '' : 'AND is_template = 0'} ${args.public_knowledge === true ? 'AND public_knowledge = 1' : ''}
            ${visiblePagesSql()}
          ORDER BY ${parent ? 'sort_order, created_at, id' : 'updated_at DESC'} LIMIT 200`,
        workspaceId,
        ...(project ? [project.id] : []),
        ...(under ? [under] : []),
        ctx.auth.userId, ctx.auth.userId,
      ).map(({ status_id: statusId, type_id: typeId, ...row }) => {
        const page = { status_id: (statusId as string | null) ?? null, superseded_by: (row.superseded_by as string | null) ?? null };
        return {
          ...row,
          status: statusOf(page, ladder)?.name ?? null,
          type: typeId ? types.get(String(typeId)) ?? null : null,
          superseded: isSuperseded(page, ladder),
        };
      });
    },
  },
  {
    name: 'get_page',
    title: 'Get page',
    description: 'Read a wiki page by id or exact title, including its markdown body.',
    readOnly: true,
    schema: { type: 'object', required: ['page'], properties: { page: { type: 'string' }, workspace_id: { type: 'string' } } },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      const page = findPage(String(args.page), workspaceId, ctx);
      /* The web the page sits in, alongside its text. An assistant reading a
         wiki one page at a time has the same problem a person does — it cannot
         see what a page is part of — and answering "who links here" is what
         turns a pile of documents back into a wiki. Titles rather than ids,
         because a title is what `[[…]]` and `get_page` both take. */
      const pages = linkablePages(workspaceId, ctx.auth.userId);
      const graph = linkGraph(pages);
      const resolve = pageResolver(pages);
      const byId = new Map(pages.map((one) => [one.id, one]));
      const titles = (ids: string[] | undefined) =>
        (ids ?? []).map((id) => byId.get(id)?.title).filter((title): title is string => !!title);
      return {
        ...pageView(page),
        // A canvas is its boards, and a board page is its one: listed here
        // without their HTML, which `get_artboard` reads one at a time.
        ...(isBoardFormat(page.format as PageFormat) ? {
          artboards: all<Row>(
            `SELECT * FROM artboards WHERE page_id = ? AND deleted_at IS NULL ORDER BY sort_order`, String(page.id),
          ).map(boardSummary),
        } : {}),
        links_to: titles(graph.out.get(String(page.id))),
        linked_from: titles(graph.in.get(String(page.id))),
        // What this page asks for and nobody has written. Spelled as the author
        // typed it rather than as the index folded it, because it is a title
        // somebody is about to create a page under.
        links_unwritten: [...new Set(
          wikiLinks(String(page.content ?? ''))
            .filter((link) => !resolve(link.target))
            .map((link) => link.target),
        )],
      };
    },
  },
  {
    name: 'create_page',
    title: 'Create page',
    description: `Create a wiki page from markdown, from HTML with \`format: "html"\`, an empty canvas with \`format: "canvas"\` — a page of positioned HTML boards and notes that people edit visually and comment on; add boards to it with \`add_artboard\` — or a board page with \`format: "board"\`: one board shown on its own like a page, whose HTML is \`content\`. ${BOARD_RULES}`,
    schema: {
      type: 'object',
      required: ['title'],
      properties: {
        title: { type: 'string' }, content: { type: 'string' }, project: { type: 'string' },
        parent: { type: 'string' }, icon: { type: 'string' }, workspace_id: { type: 'string' },
        format: {
          type: 'string', enum: ['markdown', 'html', 'canvas', 'board'],
          description: 'What `content` is written in. Markdown unless said otherwise; HTML is rendered through an allowlist, so a script or a style block in it is dropped rather than stored and refused. `canvas` makes a canvas instead: its content is its boards, so leave `content` out and call `add_artboard`. `board` makes a board page: `content` is the board\'s whole HTML document, kept and run as written.',
        },
        w: { type: 'number', description: 'A board page\'s width in pixels — 1280 unless said otherwise, 390 for a phone screen.' },
        h: { type: 'number', description: 'A board page\'s height in pixels — 800 unless said otherwise. Content taller than this makes the page longer.' },
        status: {
          type: 'string',
          description: "How finished it is — a rung's name, its id, or one of `draft`, `review`, `final`. Left out, it starts on the workspace's draft.",
        },
        public_knowledge: { type: 'boolean', description: PUBLIC_KNOWLEDGE },
        public_url: { type: 'string', description: PUBLIC_URL },
        ...ORGANISE,
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      /*
       * The parent by `findPage`, as `update_page` has always done it. This
       * stored `args.parent` as it arrived, so a title went into `parent_id`
       * as text: on the first real wiki a pricing page's parent was the
       * string "Product overview", and it sat at the top level pretending to be
       * a chapter of its own. An id that names nothing was kept the same way.
       */
      const parent = str(args.parent) && str(args.parent) !== 'root' ? findPage(String(args.parent), workspaceId, ctx) : null;
      // A sub-page is in its parent's project unless told otherwise — what
      // "Add a sub-page" in the app has always done.
      const project = args.project
        ? findProject(String(args.project), workspaceId, ctx)
        : (parent?.project_id ? { id: String(parent.project_id) } : null);
      const format = asFormat(args.format);
      // A board page's content is its board, not its text.
      const board = format === 'board';
      const { row } = writeEntity('page', uid(), {
        ...organise(args, null, workspaceId, ctx),
        workspace_id: workspaceId,
        project_id: project?.id ?? null,
        // No `sort_order`: the write path puts a new page after its siblings
        // whichever door it came through — see `lastPageOrder`.
        parent_id: parent ? String(parent.id) : null,
        title: String(args.title),
        icon: str(args.icon) ?? ICONS[format],
        content: board ? '' : String(args.content ?? ''),
        format,
        created_by: ctx.auth.userId,
        // Only when asked for. Left undefined, the write path's own default
        // puts it on the workspace's draft — one answer, not two.
        ...(args.status === undefined ? {} : { status_id: findStatus(String(args.status), workspaceId).id }),
        ...(args.public_knowledge === undefined ? {} : { public_knowledge: marked(args.public_knowledge) }),
        ...(args.public_url === undefined ? {} : { public_url: publicUrl(args.public_url) }),
      }, writeOpts(workspaceId, ctx));
      if (!board) return { ...pageView(row), ...titleShared(row) };
      const made = writeEntity('artboard', uid(), {
        workspace_id: workspaceId, page_id: row.id, title: String(args.title), kind: 'html',
        content: String(args.content ?? ''), x: 0, y: 0, w: finite(args.w) ?? 1280, h: finite(args.h) ?? 800,
        sort_order: orderKey(null, null),
      }, writeOpts(workspaceId, ctx));
      return { ...pageView(row), ...titleShared(row), artboard: boardSummary(made.row), url: `${env.publicUrl}/pages/${row.id}` };
    },
  },
  {
    name: 'update_page',
    title: 'Update page',
    description: 'Replace or append to a page body, rename it, or move it in the tree. The previous revision is kept in the page history, and a rename rewrites the `[[links]]` that pointed at the old title.',
    schema: {
      type: 'object',
      required: ['page'],
      properties: {
        page: { type: 'string' }, title: { type: 'string' }, content: { type: 'string' },
        append: { type: 'string', description: 'Markdown appended to the end instead of replacing' },
        icon: { type: 'string' },
        format: {
          type: 'string', enum: ['markdown', 'html', 'canvas', 'board'],
          description: 'Change what the body is read as. The text is not converted — send `content` in the new language in the same call, or the page will render its old body through the new renderer. A canvas and a board page keep their boards in rows of their own, so switching to or from them neither creates nor removes any; a canvas becomes a board page only while it has one board and no notes. To change a board page\'s HTML, use `update_artboard` on its board (listed by `get_page`).',
        },
        parent: {
          type: 'string',
          description: "Move it under this page — id or exact title. `root` takes it back to the top level.",
        },
        status: {
          type: 'string',
          description: "Move it to this rung — a name, an id, or one of `draft`, `review`, `final`.",
        },
        public_knowledge: { type: 'boolean', description: `Mark or unmark it. ${PUBLIC_KNOWLEDGE}` },
        public_url: { type: 'string', description: `${PUBLIC_URL} \`""\` clears it.` },
        ...ORGANISE,
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      // `findPage` rather than a query of its own, which is what this was: a
      // second copy of the lookup that asked about neither the project nor
      // `access`, so a colleague's private page could be rewritten by anybody
      // holding a token. Being allowed to write in a workspace is not the same
      // as being allowed to write *this*.
      const page = findPage(String(args.page), workspaceId, ctx);
      const patch: Record<string, unknown> = {};
      /* Counted before the write, because the write is what changes the answer.
         The rewriting itself belongs to the write path — see `renameFollowers`
         — so this is only the sentence the caller needs to hear about it. */
      const following = args.title !== undefined
        ? renameFollowers(String(page.id), workspaceId, String(page.title ?? ''), String(args.title)).length
        : 0;
      if (args.title !== undefined) patch.title = String(args.title);
      if (args.status !== undefined) patch.status_id = findStatus(String(args.status), workspaceId).id;
      if (args.content !== undefined) patch.content = String(args.content);
      if (args.append) patch.content = `${page.content ?? ''}\n\n${args.append}`;
      if (args.icon !== undefined) patch.icon = str(args.icon) ?? null;
      if (args.format !== undefined) patch.format = asFormat(args.format);
      if (args.parent !== undefined) Object.assign(patch, reparent(page, String(args.parent), workspaceId, ctx));
      if (args.public_knowledge !== undefined) patch.public_knowledge = marked(args.public_knowledge);
      if (args.public_url !== undefined) patch.public_url = publicUrl(args.public_url);
      Object.assign(patch, organise(args, page, workspaceId, ctx));
      const { row } = writeEntity('page', page.id, patch, writeOpts(workspaceId, ctx));
      // Said in the answer, because rewriting other people's pages is a real
      // thing to have done and the caller is the only one who can mention it.
      return { ...pageView(row), ...(following ? { links_followed: following } : {}), ...(args.title !== undefined ? titleShared(row) : {}) };
    },
  },
  /* ------------------------------------------------------- line owners --
   *
   * `{@richard}` at the end of a line of a page: that line is Richard's. The
   * owner is written into the text (see `assign.ts` in shared for why), so an
   * assistant could always have read it in `get_page` and written it with
   * `update_page`. These two are the same thing without rewriting the whole
   * body — and without having to know how a handle has to be spelt to name
   * exactly one person.
   */
  {
    name: 'assigned_lines',
    title: 'Assigned lines',
    description:
      'Lines of wiki pages that belong to somebody — written `{@handle}` at the end of the line, as a person assigns a finding in an audit. '
      + 'With `page`, every owned line on that page and who holds it; without, the lines `person` holds across the workspace (the token owner, '
      + 'when left out). `line` counts from 0 over the page body as `get_page` returns it, and is what `assign_lines` takes. '
      + '`done` is a checklist line\'s box; null for any other line.',
    readOnly: true,
    schema: {
      type: 'object',
      properties: {
        page: { type: 'string', description: 'One page, by id or exact title' },
        person: { type: 'string', description: 'Only lines this person holds — id, email, name or handle' },
        open_only: { type: 'boolean', description: 'Leave out ticked checklist lines' },
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      const people = workspacePeople(workspaceId);
      const name = new Map(people.map((one) => [one.id, one.name]));
      const who = str(args.person) ? personOf(String(args.person), people, workspaceId)
        : args.page === undefined ? ctx.auth.userId : null;
      const pages = args.page !== undefined
        ? [findPage(String(args.page), workspaceId, ctx)]
        : all<Row>(
          `SELECT id, title, content, format FROM pages
            WHERE workspace_id = ? AND deleted_at IS NULL AND archived = 0 AND is_template = 0 AND content LIKE '%{@%' ${visiblePagesSql()}
            ORDER BY updated_at DESC`,
          workspaceId, ctx.auth.userId, ctx.auth.userId,
        );
      const lines = pages
        .filter((page) => (page.format ?? 'markdown') === 'markdown')
        .flatMap((page) => assignedLines(String(page.content ?? ''), people)
          .filter((line) => (!who || line.people.includes(who)) && (!args.open_only || line.done !== true))
          .map((line) => ({
            page: { id: String(page.id), title: page.title },
            line: line.line,
            text: line.text,
            people: line.people.map((id) => ({ id, name: name.get(id) ?? null })),
            // Every handle, including one nobody answers to: that is a typo on
            // the page, and the caller is the one who can fix it.
            handles: line.handles,
            done: line.done,
          })));
      return { lines, total: lines.length };
    },
  },
  {
    name: 'assign_lines',
    title: 'Assign lines',
    description:
      'Give lines of a markdown page to people, by writing `{@handle}` at the end of each — the markers a person sets by selecting the lines '
      + 'and choosing Assign. A line may have several owners. Name the lines by number (`lines`, from 0, as `assigned_lines` and the body of '
      + '`get_page` count them) or by text (`match`: every line containing it, case ignored, code left out). Then say who: `people` (exactly these, '
      + 'replacing whoever held the lines; `[]` leaves them with nobody), `add` (these as well, keeping the others) and/or `remove` (these off). '
      + '`person` is `people` with one name, and `""` leaves the lines with nobody. A person newly given a line is notified, if they may open the page.',
    schema: {
      type: 'object',
      required: ['page'],
      properties: {
        page: { type: 'string', description: 'Id or exact title' },
        lines: { type: 'array', items: { type: 'integer' }, description: 'Line numbers, from 0' },
        match: { type: 'string', description: 'Every line containing this text — instead of, or as well as, `lines`' },
        people: { type: 'array', items: { type: 'string' }, description: 'Exactly these owners, by id, email, name or handle; `[]` for nobody' },
        add: { type: 'array', items: { type: 'string' }, description: 'Owners to add, keeping the ones the lines have' },
        remove: { type: 'array', items: { type: 'string' }, description: 'Owners to take off, keeping the others' },
        person: { type: 'string', description: 'One owner, replacing the others — or "" to leave the lines with nobody. The same as `people` with one name' },
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      const page = findPage(String(args.page), workspaceId, ctx);
      if ((page.format ?? 'markdown') !== 'markdown') {
        throw new McpError(`"${page.title}" is not a markdown page; only the lines of one can be given to somebody`);
      }
      const people = workspacePeople(workspaceId);
      const content = String(page.content ?? '');
      const wanted = new Set<number>(Array.isArray(args.lines) ? args.lines.map(Number) : []);
      const match = str(args.match)?.toLowerCase();
      if (match) {
        // Against the text with its code blanked, so a line is found by what
        // it says rather than by an example quoted in it.
        withoutCode(content).split('\n').forEach((line, at) => {
          if (line.toLowerCase().includes(match)) wanted.add(at);
        });
      }
      if (!wanted.size) throw new McpError(match ? `No line of "${page.title}" contains "${args.match}"` : 'Name the lines: `lines`, `match`, or both');

      /* Who, as people of this workspace, each with the handle that names
         exactly them. Refused by name when somebody matches nobody — a
         misspelt owner reported as a success would look like nobody wanted
         the finding. */
      const list = (value: unknown, field: string): string[] => {
        if (value === undefined) return [];
        if (!Array.isArray(value)) throw new McpError(`${field} is a list of names`);
        return value.map(String).filter((ref) => ref.trim());
      };
      const named = (refs: string[]) => refs.map((ref) => {
        const one = people.find((person) => person.id === personOf(ref, people, workspaceId))!;
        const handle = handleFor(one, people);
        if (!handle) throw new McpError(`${one.name || one.email} has neither a name nor an address that can be written as a handle`);
        return { ...one, handle };
      });
      if (args.person !== undefined && args.people !== undefined) throw new McpError('Give `person` or `people`, not both');
      const setting = args.people !== undefined ? named(list(args.people, 'people'))
        : args.person !== undefined ? named(str(args.person) ? [String(args.person)] : []) : null;
      const adding = named(list(args.add, 'add'));
      const removing = named(list(args.remove, 'remove'));
      if (!setting && !adding.length && !removing.length) throw new McpError('Say who: `people`, `add`, `remove` or `person`');

      // A fence, a blank line, a table's row of dashes or a number past the
      // end cannot hold an owner. Left alone, and said: the caller asked for
      // them by number and should hear which ones did not take.
      const usable = ownableLines(content, [...wanted]);
      const refused = [...wanted].filter((at) => !usable.includes(at)).sort((a, b) => a - b);
      if (!usable.length) throw new McpError(`None of those lines of "${page.title}" can be given to anybody: ${refused.join(', ')}`);
      // Set, then add, then take away — so `people` and `remove` in one call
      // read the way the sentence does.
      let next = setting ? assignLines(content, usable, setting.map((one) => one.handle)) : content;
      for (const one of adding) next = addOwner(next, usable, one.handle, people);
      for (const one of removing) next = removeOwner(next, usable, one.id, people);
      if (next !== content) writeEntity('page', String(page.id), { content: next }, writeOpts(workspaceId, ctx));

      const after = next.split('\n');
      const owners = new Map(assignedLines(next, people).map((line) => [line.line, line.people]));
      const name = new Map(people.map((one) => [one.id, one.name]));
      return {
        page: { id: String(page.id), title: page.title },
        lines: usable.map((at) => ({
          line: at,
          text: lineText(after[at]),
          people: (owners.get(at) ?? []).map((id) => ({ id, name: name.get(id) ?? null })),
        })),
        ...(refused.length ? { not_ownable: refused } : {}),
      };
    },
  },
  {
    name: 'list_page_versions',
    title: 'List page versions',
    description: "A page's history, newest first: every named version (\"V5\", \"as approved\", and the one cut automatically when the page reached a final rung) and the most recent automatic snapshots. `settled` marks the version the page's final rung was given for; `changed_since_settled` on the answer says whether the text has moved since.",
    readOnly: true,
    schema: { type: 'object', required: ['page'], properties: { page: { type: 'string' }, workspace_id: { type: 'string' } } },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      const page = findPage(String(args.page), workspaceId, ctx);
      return {
        page: String(page.title),
        changed_since_settled: page.settled_version_id ? Number(page.settled_drift ?? 0) === 1 : null,
        versions: listVersions(String(page.id)).map((row) => ({
          id: row.id, name: row.name ?? null, note: row.note ?? null, title: row.title,
          author_id: row.author_id ?? null, created_at: row.created_at, characters: row.size,
          settled: row.id === page.settled_version_id,
        })),
      };
    },
  },
  {
    name: 'save_page_version',
    title: 'Save a named page version',
    description: 'Keep what a page says now as a named version — "V5", "sent to the investor" — instead of copying it into a new page with a version number in its title. Links keep landing on the one page, and the named version stays in its history for good.',
    schema: {
      type: 'object',
      required: ['page', 'name'],
      properties: {
        page: { type: 'string' },
        name: { type: 'string', description: 'What the version is called, e.g. "V5" or "as approved 16.11."' },
        note: { type: 'string', description: 'Why it is worth keeping, in a sentence.' },
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      const page = findPage(String(args.page), workspaceId, ctx);
      const name = String(args.name ?? '').trim();
      if (!name) throw new McpError('A named version needs a name');
      const id = nameVersion(page, ctx.auth.userId, name.slice(0, 120), str(args.note) ?? null);
      return { id, page: String(page.title), name };
    },
  },
  {
    name: 'new_series_entry',
    title: 'New entry in a series',
    description: 'Add the next dated entry under a series page (see `series` on `update_page`): titled "<series> · YYYY-MM-DD", in the series\' project, with its type and labels. Start it from a template or give the content.',
    schema: {
      type: 'object',
      required: ['series'],
      properties: {
        series: { type: 'string', description: 'The series page, by id or exact title.' },
        day: { type: 'string', description: 'The day the entry is for, as YYYY-MM-DD. Defaults to today.' },
        template: { type: 'string', description: 'A template to start from (id or exact title, from `list_page_templates`).' },
        content: { type: 'string', description: 'Markdown body. Ignored when a template is given.' },
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      const series = findPage(String(args.series), workspaceId, ctx);
      if (!Number(series.series ?? 0)) {
        throw new McpError(`"${series.title}" is not a series — set \`series: true\` on it with update_page first`);
      }
      const asked = str(args.day);
      if (asked && !/^\d{4}-\d{2}-\d{2}$/.test(asked)) throw new McpError('`day` is YYYY-MM-DD');
      const template = str(args.template)
        ? get<Row>(
          `SELECT * FROM pages WHERE workspace_id = ? AND is_template = 1 AND deleted_at IS NULL
             AND (id = ? OR lower(title) = lower(?)) ${visiblePagesSql()}`,
          workspaceId, String(args.template), String(args.template), ctx.auth.userId, ctx.auth.userId,
        )
        : undefined;
      if (str(args.template) && !template) throw new McpError(`No page template called "${args.template}"`);
      const row = addSeriesEntry(series, {
        day: asked ?? dayFor(Date.now(), ctx.auth.userId),
        content: template ? String(template.content ?? '') : String(args.content ?? ''),
        format: template ? asFormat(template.format) : 'markdown',
        // A template's type wins over the series' only when the series has none.
        typeId: series.type_id ?? template?.type_id ?? null,
      }, writeOpts(workspaceId, ctx));
      return { id: String(row.id), title: String(row.title), url: `${env.publicUrl}/pages/${row.id}` };
    },
  },
  {
    name: 'list_page_templates',
    title: 'List page templates',
    description: 'The pages marked as templates — meeting notes, a decision record, a runbook — that `create_page_from_template` can start a new page from.',
    readOnly: true,
    schema: { type: 'object', properties: { project: { type: 'string' }, workspace_id: { type: 'string' } } },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      const project = args.project ? findProject(String(args.project), workspaceId, ctx) : null;
      return all<Row>(
        `SELECT id, title, icon, project_id, updated_at FROM pages
          WHERE workspace_id = ? AND is_template = 1 AND deleted_at IS NULL AND archived = 0
            ${visiblePagesSql()}
            ${project ? 'AND (project_id IS NULL OR project_id = ?)' : ''}
          ORDER BY title LIMIT 100`,
        ...(project
          ? [workspaceId, ctx.auth.userId, ctx.auth.userId, project.id]
          : [workspaceId, ctx.auth.userId, ctx.auth.userId]),
      ).map((row) => ({
        id: String(row.id),
        title: String(row.title),
        icon: row.icon ?? null,
        // The key people type, not the id — a template is picked by name.
        project: row.project_id
          ? (get<Row>(`SELECT key FROM projects WHERE id = ?`, row.project_id)?.key ?? null)
          : null,
      }));
    },
  },
  {
    name: 'create_page_from_template',
    title: 'New page from a template',
    description: 'Copy a template into a new page — the same thing the New from template button does. A copy, not a link: editing the new page never edits the template. A canvas or board page template gives the new page copies of its boards.',
    schema: {
      type: 'object',
      required: ['template'],
      properties: {
        template: { type: 'string', description: 'Template id or exact title, from list_page_templates' },
        title: { type: 'string', description: "The new page's title. Defaults to the template's." },
        project: { type: 'string', description: "Key or name. Defaults to the template's project, which may be none." },
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      const template = get<Row>(
        `SELECT * FROM pages WHERE workspace_id = ? AND is_template = 1 AND deleted_at IS NULL
           AND (id = ? OR lower(title) = lower(?)) ${visiblePagesSql()}`,
        workspaceId, String(args.template), String(args.template), ctx.auth.userId, ctx.auth.userId,
      );
      if (!template) throw new McpError(`No page template called "${args.template}" — list_page_templates has the ones there are`);

      const project = str(args.project)
        ? findProject(String(args.project), workspaceId, ctx)
        : (template.project_id ? findProject(String(template.project_id), workspaceId, ctx) : null);

      const { row } = writeEntity('page', uid(), {
        workspace_id: workspaceId,
        project_id: project?.id ?? null,
        title: str(args.title) ?? String(template.title),
        // The body is a CRDT elsewhere; a fresh page starts from the text and
        // grows its own history rather than inheriting the template's.
        content: String(template.content ?? ''),
        // ...and in the language the template is written in, which is the one
        // thing about a copy that must not be decided by a default.
        format: asFormat(template.format),
        icon: template.icon ?? null,
        // A template for minutes makes minutes: what kind of document it is
        // comes with the copy, as the button in the app does it.
        type_id: template.type_id ?? null,
        created_by: ctx.auth.userId,
        // Never a template itself. Copying one is how somebody ends up with
        // four almost-identical templates and no idea which is the real one.
        is_template: 0,
      }, writeOpts(workspaceId, ctx));

      // A canvas or a board page is its boards, so the copy is of them: fresh
      // rows where they stood, with none of the template's comments or history.
      const boards = isBoardFormat(row.format as PageFormat)
        ? all<Row>(`SELECT * FROM artboards WHERE page_id = ? AND deleted_at IS NULL ORDER BY sort_order`, String(template.id))
        : [];
      for (const board of boards) {
        writeEntity('artboard', uid(), {
          workspace_id: workspaceId, page_id: row.id,
          // A board page's board carries the page's title, which may be a new one.
          title: row.format === 'board' ? String(row.title) : String(board.title ?? ''),
          kind: board.kind, content: String(board.content ?? ''), color: board.color ?? null,
          x: board.x, y: board.y, w: board.w, h: board.h, sort_order: board.sort_order,
        }, writeOpts(workspaceId, ctx));
      }

      return {
        id: String(row.id),
        title: String(row.title),
        from_template: String(template.title),
        ...(boards.length ? { artboards: boards.length } : {}),
        project: project?.key ?? null,
        url: `${env.publicUrl}/pages/${row.id}`,
      };
    },
  },
  {
    name: 'get_artboard',
    title: 'Get artboard',
    description: 'Read one board on a canvas page, including its whole HTML. `get_page` lists a canvas\'s boards without it.',
    readOnly: true,
    schema: { type: 'object', required: ['artboard'], properties: { artboard: { type: 'string' }, workspace_id: { type: 'string' } } },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      const { board, page } = findBoard(String(args.artboard), workspaceId, ctx);
      const { body: _body, ...rest } = serialize('artboard', board) ?? {};
      return { ...rest, page: page.title };
    },
  },
  {
    name: 'add_artboard',
    title: 'Add artboard',
    description: `Put a board on a canvas page: a styled, optionally interactive HTML document people can then edit visually, rearrange and comment on — or, with \`kind: "note"\`, a sticky note of plain text. ${BOARD_RULES} Left without a position it goes to the right of the boards already there.`,
    schema: {
      type: 'object',
      required: ['page'],
      properties: {
        page: { type: 'string', description: 'The canvas page, by id or exact title.' },
        title: { type: 'string' },
        html: { type: 'string', description: 'The board\'s whole HTML document — or a note\'s text.' },
        kind: { type: 'string', enum: ['html', 'note'] },
        x: { type: 'number' }, y: { type: 'number' },
        w: { type: 'number', description: 'Width in pixels: 1280–1440 for a page or dashboard, 390 for a phone screen.' },
        h: { type: 'number' },
        color: { type: 'string', enum: ['yellow', 'blue', 'green', 'pink'], description: 'A note\'s colour.' },
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      const page = findPage(String(args.page), workspaceId, ctx);
      if (page.format === 'board') {
        throw new McpError(`"${page.title}" is a board page and holds one board already — change it with update_artboard (get_page lists it), or make the page a canvas with update_page and format: "canvas" to put more beside it.`);
      }
      if (page.format !== 'canvas') throw new McpError(`"${page.title}" is not a canvas. Create one with create_page and format: "canvas".`);
      const note = str(args.kind) === 'note';
      const spot = nextSpot(String(page.id));
      const last = get<Row>(`SELECT sort_order FROM artboards WHERE page_id = ? AND deleted_at IS NULL ORDER BY sort_order DESC LIMIT 1`, String(page.id));
      const { row } = writeEntity('artboard', uid(), {
        workspace_id: workspaceId,
        page_id: page.id,
        title: str(args.title) ?? '',
        kind: note ? 'note' : 'html',
        content: String(args.html ?? ''),
        x: finite(args.x) ?? spot.x,
        y: finite(args.y) ?? spot.y,
        w: finite(args.w) ?? (note ? 240 : 1280),
        h: finite(args.h) ?? (note ? 180 : 800),
        color: note ? (str(args.color) ?? 'yellow') : null,
        sort_order: orderKey((last?.sort_order as string | null) ?? null, null),
      }, writeOpts(workspaceId, ctx));
      return { ...boardSummary(row), page: page.title, url: `${env.publicUrl}/pages/${page.id}` };
    },
  },
  {
    name: 'update_artboard',
    title: 'Update artboard',
    description: `Change a board on a canvas: replace its HTML, rename it, move or resize it. ${BOARD_RULES} Sending \`html\` replaces the whole document, so read it with \`get_artboard\` first and send back the edited whole — somebody may have restyled it by hand since you wrote it.`,
    schema: {
      type: 'object',
      required: ['artboard'],
      properties: {
        artboard: { type: 'string' },
        title: { type: 'string' }, html: { type: 'string' },
        x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' },
        color: { type: 'string', enum: ['yellow', 'blue', 'green', 'pink'] },
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      const { board } = findBoard(String(args.artboard), workspaceId, ctx);
      const patch: Record<string, unknown> = {};
      if (args.title !== undefined) patch.title = String(args.title);
      if (args.html !== undefined) patch.content = String(args.html);
      if (args.color !== undefined) patch.color = str(args.color) ?? null;
      for (const field of ['x', 'y', 'w', 'h'] as const) {
        const value = finite(args[field]);
        if (value !== undefined) patch[field] = value;
      }
      const { row } = writeEntity('artboard', String(board.id), patch, writeOpts(workspaceId, ctx));
      return boardSummary(row);
    },
  },
  {
    name: 'delete_artboard',
    title: 'Delete artboard',
    description: 'Take a board off its canvas. It goes to the trash, where it can be restored from.',
    destructive: true,
    schema: { type: 'object', required: ['artboard'], properties: { artboard: { type: 'string' }, workspace_id: { type: 'string' } } },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      const { board } = findBoard(String(args.artboard), workspaceId, ctx);
      deleteEntity('artboard', String(board.id), writeOpts(workspaceId, ctx));
      return { deleted: board.id, title: board.title };
    },
  },
  {
    name: 'delete_page',
    title: 'Delete page',
    description: 'Move a page to the trash, where it can be restored from. By id — or by its exact title while no other page has '
      + 'that title: two pages of one title are told apart by id, and the refusal names them. A page with sub-pages is refused '
      + 'until they are moved or deleted. Links to it stay as written, and lead to whichever page has the title next.',
    destructive: true,
    schema: { type: 'object', required: ['page'], properties: { page: { type: 'string', description: 'Its id, or its exact title' }, workspace_id: { type: 'string' } } },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      const ref = String(args.page).trim();
      /* `findPage` takes a title as readily as an id and picks one of two
         pages that share it — fine for reading, wrong for a delete: the reason
         this tool exists is three empty pages that share their titles with the
         real ones, each of which a title would as likely have found. */
      const named = all<Row>(
        `SELECT id, parent_id FROM pages WHERE workspace_id = ? AND deleted_at IS NULL AND lower(title) = lower(?) AND id <> ?`,
        workspaceId, ref, ref,
      );
      if (named.length > 1) {
        throw new McpError(`${named.length} pages are called "${ref}"; name the one to delete by its id: `
          + named.map((row) => `${row.id}${row.parent_id ? ` (under ${row.parent_id})` : ' (top level)'}`).join(', '));
      }
      const page = findPage(ref, workspaceId, ctx);
      // Refused rather than taken along: the pages under one are rarely what
      // somebody deleting it by name had in mind, and a tool has no dialog to say how many.
      const below = Number(get<Row>(`SELECT COUNT(*) AS n FROM pages WHERE parent_id = ? AND deleted_at IS NULL`, page.id)?.n ?? 0);
      if (below) throw new McpError(`"${page.title}" has ${below} sub-page${below === 1 ? '' : 's'}; move or delete ${below === 1 ? 'it' : 'them'} first`);
      deleteEntity('page', String(page.id), writeOpts(workspaceId, ctx));
      return { deleted: page.id, title: page.title };
    },
  },
  {
    name: 'comment_page',
    title: 'Comment on a page',
    description: 'Add a markdown comment to a page\'s discussion. On a canvas, name an `artboard` to pin it there — at `x`, `y` in the board\'s own pixels, its top-left corner if left out.',
    schema: {
      type: 'object',
      required: ['page', 'body'],
      properties: {
        page: { type: 'string' }, body: { type: 'string' },
        artboard: { type: 'string', description: 'Pin the comment to this board of the canvas.' },
        x: { type: 'number' }, y: { type: 'number' },
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      // `findPage` asks whether this caller may see the page at all, which the
      // comment's own write path does not ask on a create.
      const page = findPage(String(args.page), workspaceId, ctx);
      let anchor: Record<string, unknown> | null = null;
      if (args.artboard !== undefined) {
        const { board } = findBoard(String(args.artboard), workspaceId, ctx);
        if (String(board.page_id) !== String(page.id)) throw new McpError('That board is on another page');
        anchor = { board: board.id, x: Math.round(finite(args.x) ?? 24), y: Math.round(finite(args.y) ?? 24) };
      }
      const { row } = writeEntity('comment', uid(), {
        workspace_id: workspaceId, page_id: page.id, body: String(args.body), author_id: ctx.auth.userId, anchor,
      }, writeOpts(workspaceId, ctx));
      return { id: row.id, page: page.title, created_at: row.created_at, ...(anchor ? { pinned_to: args.artboard } : {}) };
    },
  },
  {
    name: 'list_page_comments',
    title: 'List page comments',
    description: 'The discussion on a page, oldest first: who said what, what it is about — the passage quoted on a text page, the board it is pinned to on a canvas — whether it is still open, and for a suggestion what it proposes instead (`suggests`).',
    readOnly: true,
    schema: { type: 'object', required: ['page'], properties: { page: { type: 'string' }, workspace_id: { type: 'string' } } },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      const page = findPage(String(args.page), workspaceId, ctx);
      const boards = new Map(all<Row>(`SELECT id, title FROM artboards WHERE page_id = ?`, String(page.id)).map((row) => [String(row.id), String(row.title ?? '')]));
      return all<Row>(
        `SELECT c.id, c.body, c.anchor, c.created_at, c.edited_at, c.guest_name, c.suggestion, c.resolution,
                u.name AS author, r.name AS resolved_by
           FROM comments c LEFT JOIN users u ON u.id = c.author_id LEFT JOIN users r ON r.id = c.resolved_by
          WHERE c.page_id = ? AND c.deleted_at IS NULL ORDER BY c.created_at`,
        String(page.id),
      ).map((row) => {
        let anchor: unknown = null;
        try { anchor = row.anchor ? JSON.parse(String(row.anchor)) : null; } catch { anchor = null; }
        const quoted = textAnchor(anchor as never) ?? passageOf(anchor as never);
        return {
          id: row.id,
          author: row.author ?? row.guest_name ?? null,
          body: row.body,
          created_at: row.created_at,
          status: row.resolution ?? 'open',
          ...(row.resolution ? { settled_by: row.resolved_by ?? null } : {}),
          ...(quoted ? { about: quoted.quote } : {}),
          ...(row.suggestion !== null && row.suggestion !== undefined ? { suggests: row.suggestion } : {}),
          ...(isPin(anchor) ? { pinned_to: { artboard: anchor.board, title: boards.get(anchor.board) ?? null, x: anchor.x, y: anchor.y } } : {}),
        };
      });
    },
  },
  {
    name: 'suggest_page_edit',
    title: 'Suggest a page edit',
    description: 'Propose replacing a passage of a page — or of one board on a canvas — instead of changing it. It appears in the page\'s discussion with the old words struck through and the new ones beside them, and a person accepts or rejects it; accepting writes it in. Quote the passage exactly as the page has it (`get_page`, `get_artboard`); a passage that appears more than once needs a longer quote.',
    schema: {
      type: 'object',
      required: ['page', 'quote', 'replacement'],
      properties: {
        page: { type: 'string' },
        quote: { type: 'string', description: 'The exact words to replace, as they stand in the page\'s content or the board\'s HTML.' },
        replacement: { type: 'string', description: 'What they should say instead. Plain text; empty to suggest removing them.' },
        body: { type: 'string', description: 'Why — shown with the suggestion.' },
        artboard: { type: 'string', description: 'On a canvas: the board whose HTML the quote is in.' },
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      const page = findPage(String(args.page), workspaceId, ctx);
      const quote = String(args.quote ?? '');
      if (!quote.trim()) throw new McpError('Quote the words to replace');
      let text = String(page.content ?? '');
      let board: Row | null = null;
      if (args.artboard !== undefined) {
        board = findBoard(String(args.artboard), workspaceId, ctx).board;
        if (String(board.page_id) !== String(page.id)) throw new McpError('That board is on another page');
        text = String(board.content ?? '');
      }
      // Exactly once, or the person accepting it could not know which copy is
      // meant — and neither could the server, the day it writes it in.
      const first = text.indexOf(quote);
      if (first < 0) {
        const loose = findAnchor(text, { quote, prefix: '', suffix: '' });
        if (!loose) throw new McpError('Those words are not in it. Quote them exactly as they stand.');
      }
      if (first >= 0 && text.indexOf(quote, first + 1) >= 0) {
        throw new McpError('Those words appear more than once. Quote a longer passage, so it says which one.');
      }
      const found = first >= 0 ? { start: first, end: first + quote.length } : findAnchor(text, { quote, prefix: '', suffix: '' })!;
      const passage = makeAnchor(text, found.start, found.end)!;
      const anchor = board ? { board: board.id, x: 24, y: 24, ...passage } : passage;
      const { row } = writeEntity('comment', uid(), {
        workspace_id: workspaceId, page_id: page.id, body: String(args.body ?? ''), author_id: ctx.auth.userId,
        anchor, suggestion: String(args.replacement ?? ''),
      }, writeOpts(workspaceId, ctx));
      return { id: row.id, page: page.title, status: 'open', about: passage.quote, suggests: row.suggestion };
    },
  },
  {
    name: 'resolve_comment',
    title: 'Settle a comment',
    description: 'Settle a comment on a page: `resolved` closes a thread, `accepted` writes a suggestion\'s replacement into the page or board, `rejected` turns it down, `open` reopens it. Accepting is refused when the passage has changed since the suggestion was made.',
    schema: {
      type: 'object',
      required: ['comment', 'status'],
      properties: {
        comment: { type: 'string' },
        status: { type: 'string', enum: ['resolved', 'accepted', 'rejected', 'open'] },
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      const found = get<Row>(`SELECT id, page_id FROM comments WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`, String(args.comment), workspaceId);
      // Not found and not yours to see are the same answer, as for a page.
      if (!found || !canSeeSubject(ctx.auth.userId, 'comment', String(found.id))) throw new McpError(`Comment ${args.comment} not found`);
      const status = str(args.status);
      const { row } = writeEntity('comment', String(found.id), { resolution: status === 'open' ? null : status }, writeOpts(workspaceId, ctx));
      return { id: row.id, status: row.resolution ?? 'open' };
    },
  },
];
