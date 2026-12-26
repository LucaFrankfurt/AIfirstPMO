/**
 * Public share links.
 *
 * A share is rendered by the *server*, as one small HTML document, rather than
 * handed to the app. Three reasons, in order: somebody outside the workspace
 * has no session and the app is built around having one; a link that opens as a
 * document works in any browser on any connection; and the smaller the surface
 * an anonymous request can reach, the easier it is to be sure of it.
 *
 * The token in the URL is the whole of the authorisation, so this file is
 * deliberately narrow: it reads one row, renders it, and offers nothing else.
 */
import { escapeHtml, htmlOutline, isBoardFormat, isDoneGroup, pageResolver, renderMarkdown, sanitizeHtml, type PageFormat } from '@kolibri/shared';
import { all, get, nextSeq, run, type Row } from '../../../kernel/platform/db/index.ts';
import { defaultLocale, isLocale, translate, translatorFor, type Locale, type ServerKey } from '../../../kernel/i18n/i18n.ts';
import { raise } from '../../../kernel/write-path/moments.ts';
import { createNotification } from '../../../modules/notifications/notify.ts';
import { uid } from '../../../kernel/platform/ids.ts';
import { byAddress, enforce, LIMITS } from '../../../kernel/identity/ratelimit.ts';
import { readBody, type Ctx, type Router } from '../../../kernel/platform/http.ts';
import { readFilters, tasksMatching } from '../../../modules/work/viewquery.ts';
import { buildFrameCsp } from '../../../kernel/platform/csp.ts';
import { canSeeProject, pageIsVisible } from '../../../kernel/write-path/repo.ts';
import { boardDocument, sharedBoard, sharedBoards } from '../boards.ts';

/** The policy a shared board is served under: the board frame's, opening its links itself. */
const SHARE_FRAME_CSP = buildFrameCsp({ popups: true });

/** The shared rule, taking whatever a `Row` column turns out to hold. */
const escape = (text: unknown): string => escapeHtml(String(text ?? ''));

/**
 * The page a share renders into.
 *
 * Styles are inline and small on purpose: this document has to stand on its own
 * without the app's stylesheet, and a stranger's browser should not be asked to
 * download a bundle to read a paragraph.
 */
function document_(title: string, body: string, workspace: string, writable = false, locale: Locale = 'en'): string {
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, nofollow" />
<title>${escape(title)}</title>
<style>
  :root { color-scheme: light dark; --fg: #14161a; --muted: #6b7280; --line: #e5e7eb; --bg: #fff; --accent: #076171; }
  /* Three more, for the one piece of markup whose colour carries meaning: a
     progress bar the author marked ok, warn or danger. Same values as the
     app's tokens, written out because this document deliberately loads nothing. */
  :root { --ok: #097756; --warn: #9a580d; --danger: #ca2525; }
  @media (prefers-color-scheme: dark) {
    :root { --fg: #e7e9ee; --muted: #9aa1ad; --line: #2a2e37; --bg: #14161a; --accent: #6ec7db; }
    :root { --ok: #26a27c; --warn: #d97706; --danger: #e06d6e; }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 32px 20px 64px; background: var(--bg); color: var(--fg);
    font: 15px/1.65 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  }
  main { max-width: 720px; margin: 0 auto; }
  h1 { font-size: 26px; line-height: 1.25; margin: 0 0 6px; letter-spacing: -0.02em; }
  h2 { font-size: 20px; margin: 28px 0 8px; }
  h3 { font-size: 16px; margin: 22px 0 6px; }
  p, ul, ol, blockquote, pre, table { margin: 0 0 14px; }
  a { color: var(--accent); }
  code { font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; background: color-mix(in srgb, var(--fg) 8%, transparent); padding: 1px 4px; border-radius: 4px; }
  pre { background: color-mix(in srgb, var(--fg) 6%, transparent); padding: 12px 14px; border-radius: 8px; overflow-x: auto; }
  pre code { background: none; padding: 0; }
  img { max-width: 100%; height: auto; border-radius: 8px; }
  blockquote { border-inline-start: 3px solid var(--line); padding-inline-start: 12px; color: var(--muted); }
  table { border-collapse: collapse; display: block; width: max-content; max-width: 100%; overflow-x: auto; }
  th, td { border-bottom: 1px solid var(--line); padding: 7px 10px; text-align: start; vertical-align: top; }
  th { font-size: 12.5px; color: var(--muted); font-weight: 600; }
  .meta { color: var(--muted); font-size: 13px; margin: 0 0 26px; }
  /* A page that is not finished says so to the stranger holding the link. The
     same shape as the blockquote above, because it is the same gesture and every
     colour this document uses is one it sets a few lines up — one invented here
     would be a variable nothing sets. */
  .status-notice { border-inline-start: 3px solid var(--line); padding-inline-start: 12px;
    margin: 0 0 22px; font-size: 13px; color: var(--muted); }
  /* A progress bar, {48%} in the page's markdown. Repeated here rather than
     shared with the app's stylesheet, which this document is the one page in
     Kolibri that never loads — and a bar whose track has no styles at all is an
     invisible nothing beside a number, on the one screen a stranger sees. */
  .md-bar { display: inline-flex; align-items: center; gap: 7px; vertical-align: -1px; }
  .md-bar-track { display: inline-block; width: 88px; height: 7px; border-radius: 99px;
    background: color-mix(in srgb, var(--fg) 12%, transparent); overflow: hidden; }
  .md-bar-fill { display: block; height: 100%; border-radius: 99px; background: var(--accent); }
  .md-bar-value { font-size: 12.5px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .md-bar-ok .md-bar-fill { background: var(--ok); }
  .md-bar-warn .md-bar-fill { background: var(--warn); }
  .md-bar-danger .md-bar-fill { background: var(--danger); }
  .foot { color: var(--muted); font-size: 12.5px; margin-top: 40px; border-top: 1px solid var(--line); padding-top: 14px; }
  .done td:first-child { text-decoration: line-through; color: var(--muted); }
  .pill { display: inline-block; font-size: 11.5px; color: var(--muted); border: 1px solid var(--line); border-radius: 999px; padding: 0 7px; }
  .warn { color: #b3261e; }
  .intake label { display: block; font-size: 13px; font-weight: 600; margin: 18px 0 5px; }
  .intake .req { font-weight: 400; color: var(--muted); }
  .intake input, .intake textarea {
    width: 100%; font: inherit; color: inherit; background: var(--bg);
    border: 1px solid var(--line); border-radius: 8px; padding: 9px 11px;
  }
  .intake textarea { resize: vertical; }
  .intake .two { display: grid; gap: 14px; grid-template-columns: 1fr 1fr; }
  @media (max-width: 520px) { .intake .two { grid-template-columns: 1fr; } }
  .intake .why { color: var(--muted); font-size: 13px; margin: 8px 0 0; }
  .intake .trap { position: absolute; left: -9999px; width: 1px; height: 1px; overflow: hidden; }
  .intake button {
    margin-top: 22px; font: inherit; font-weight: 600; color: var(--bg); background: var(--accent);
    border: 0; border-radius: 8px; padding: 10px 18px; cursor: pointer;
  }
  /* Boards: each one framed, as wide as the document allows — which is wider
     than prose, because a board was designed at a width — and reflowing below
     it on a phone, as its author's own styles say. */
  main:has(.board) { max-width: 1280px; }
  .board { margin: 0 0 22px; }
  .board figcaption { font-size: 13px; color: var(--muted); margin: 0 0 6px; }
  .board iframe { display: block; width: 100%; max-height: 85vh; border: 1px solid var(--line); border-radius: 10px; background: #fff; }
  .board.single iframe { height: 85vh; }
  .board-note { margin: 0 0 22px; padding: 12px 14px; border-radius: 8px; white-space: pre-wrap;
    background: color-mix(in srgb, var(--warn) 12%, var(--bg)); }
  @media print { .board iframe { max-height: none; break-inside: avoid; } }
  .note-box { margin-top: 40px; border-top: 1px solid var(--line); padding-top: 8px; }
  .note-box h2 { font-size: 17px; }
  /* A note box is for writing in, not for printing. */
  @media print { .note-box { display: none; } }
  /* A shared link is also the thing somebody prints, so it prints properly. */
  @media print {
    @page { margin: 18mm 16mm; }
    body { padding: 0; color: #000; background: #fff; }
    h1, h2, h3 { break-after: avoid; }
    p, ul, ol, pre, blockquote, table, tr { break-inside: avoid; }
    pre { white-space: pre-wrap; }
    .foot { border-color: #ddd; }
    /* A bar is a filled box and nothing else, so the one thing a printer drops
       by default is the whole of it. */
    .md-bar-track, .md-bar-fill { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
  }
</style>
</head>
<body><main>
${body}
<p class="foot">${escape(workspace)} · ${writable ? translate(locale, 'form.foot') : 'shared read-only from Kolibri'}</p>
</main></body>
</html>`;
}

const gone = (message: string): string =>
  document_('Not available', `<h1>Not available</h1><p class="meta">${escape(message)}</p>`, 'Kolibri');

function html(ctx: Ctx, body: string, status = 200): undefined {
  ctx.res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    // A shared link is not a page to keep: a stale copy of a document somebody
    // has since unshared is exactly what nobody wants cached.
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-robots-tag': 'noindex, nofollow',
  });
  ctx.res.end(body);
  return undefined;
}

/** The page a share points at, with its children — a shared page brings its tree. */
function pageBody(share: Row, notice?: 'sent' | 'problem'): string {
  const page = get<Row>(`SELECT * FROM pages WHERE id = ? AND deleted_at IS NULL`, share.page_id);
  // A link shows what its maker may read today, not what they could when they made it.
  const maker = String(share.created_by ?? '');
  if (!page || !pageIsVisible(maker, page)) return '';
  // Scoped to the shared page's own workspace as well as its parentage. The
  // write path refuses a cross-workspace `parent_id` now, but this query is
  // what *publishes* a child to strangers, and a published page is the wrong
  // place to be relying on a check made somewhere else.
  const children = all<Row>(
    `SELECT * FROM pages
      WHERE parent_id = ? AND workspace_id = ? AND deleted_at IS NULL AND archived = 0
      ORDER BY sort_order`,
    page.id, page.workspace_id,
  ).filter((child) => pageIsVisible(maker, child));
  // A page whose body already opens with its own title does not get a second
  // one bolted on top — which is most pages people actually write. Asked of
  // both formats: an imported page opening with `<h1>Spec</h1>` repeats itself
  // exactly as a markdown one opening with `# Spec` does.
  const ownTitle = (row: Row): boolean => {
    const title = String(row.title ?? '').trim();
    if (!title) return false;
    if (row.format === 'html') return htmlOutline(String(row.content ?? ''))[0]?.text.trim() === title;
    return new RegExp(`^\\s*#\\s+${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm')
      .test(String(row.content ?? '').split('\n', 3).join('\n'));
  };

  /*
   * `[[Onboarding]]`, for a reader with no workspace to link into.
   *
   * A shared page brings its tree, so a link to a page that came with it is a
   * link *within this document* and resolves to the section further down.
   * Everything else stays as the author typed it — brackets and all — because
   * the alternative is a link to `/pages/…` that asks a stranger to sign in,
   * and a dead-end dressed as a link is worse than visible syntax. That is the
   * same rule `keys` follows here: this renderer links what the reader can
   * actually reach, and nothing else.
   */
  const inDocument = pageResolver([page, ...children].map((row) => ({
    id: String(row.id),
    title: String(row.title ?? ''),
    created_at: Number(row.created_at ?? 0),
  })));
  const refs = {
    pageHref: (target: string) => {
      const found = inDocument(target);
      return found ? { href: `#page-${found.id}` } : undefined;
    },
  };

  /*
   * The id a link within the document points at. On the heading where there is
   * one, and on an empty span where the page wrote its own — an empty heading
   * would be read out as a heading with nothing in it, which is worse than the
   * extra element.
   */
  const target = (row: Row, level: number): string =>
    (ownTitle(row)
      ? `<span id="page-${escape(String(row.id))}"></span>`
      : `<h${level} id="page-${escape(String(row.id))}">${escape(row.icon ?? '')} ${escape(row.title)}</h${level}>`);

  /*
   * A page in whichever of the two languages it is written in.
   *
   * `sanitizeHtml` is the same function the client renders an HTML page
   * through, which is the whole argument for having written it in `shared`: the
   * reader here is a stranger holding a URL, and a page cannot be safe on one
   * side of the wire and not on the other.
   *
   * The document keeps its own ids for the `[[…]]` links between sections, so a
   * page's own ids are prefixed rather than dropped: two of them called
   * `summary` would otherwise be one anchor, and either could be the one that
   * shadows a `page-…` target.
   */
  const written = (row: Row): string =>
    // A canvas or a board page is its boards, framed — never its text, which is empty.
    (isBoardFormat(row.format as PageFormat) ? sharedBoards(String(share.token), row)
      : row.format === 'html'
      // `refs.pageHref` here too, so a `[[…]]` written inside an HTML page
      // resolves to the section further down exactly as one in a markdown page
      // does — the rule is about the syntax, not about the format around it.
      ? sanitizeHtml(String(row.content ?? ''), { idPrefix: `u-${row.id}-`, pageHref: refs.pageHref })
      : renderMarkdown(String(row.content ?? ''), refs));

  const section = (row: Row, level: number): string => target(row, level) + written(row);

  /*
   * What an unfinished page tells the stranger reading it.
   *
   * This is the destination the whole status feature is most for: inside the
   * workspace a draft is surrounded by context, and on a link somebody was sent
   * it is just a document — one that gets quoted back as though it were settled.
   * The kind is read, never the name, so a workspace that renamed its rungs
   * keeps the notice.
   *
   * In English like the `Updated` line above it. This document has no reader to
   * ask for a language and never has had; translating one sentence of it would
   * make the page half-German and settle nothing.
   */
  const rung = page.status_id
    ? get<Row>(`SELECT name, kind FROM page_statuses WHERE id = ? AND deleted_at IS NULL`, page.status_id)
    : null;
  // A replaced page says so before anything else: on a link somebody was sent,
  // "this is not the current one" matters more than how finished it ever got.
  const replaced = rung?.kind === 'superseded' || page.superseded_by;
  // The rung's own word only when it is the superseded one: a page pointed at
  // its successor while still on "Final" read "Final — this text has been
  // replaced", which says two opposite things at once.
  const unfinished = replaced
    ? `<p class="status-notice">${escape(rung?.kind === 'superseded' ? String(rung.name) : 'Superseded')} — this ${isBoardFormat(page.format as PageFormat) ? 'page' : 'text'} has been replaced by a newer one.</p>`
    : rung && rung.kind !== 'final'
      ? `<p class="status-notice">${escape(String(rung.name))} — this ${isBoardFormat(page.format as PageFormat) ? 'page' : 'text'} has not been signed off.</p>`
      : '';

  return [
    target(page, 1),
    `<p class="meta">Updated ${new Date(Number(page.updated_at)).toISOString().slice(0, 10)}</p>`,
    unfinished,
    written(page),
    ...children.map((child) => section(child, 2)),
    noteBox(share, notice),
  ].filter(Boolean).join('\n');
}

/**
 * A box for a stranger to leave a note, when the link says they may.
 *
 * Deliberately a *box* and not a thread: the note goes into the page's comments
 * where the team reads it, and nothing of the existing conversation comes back
 * out. A page's thread is usually internal, and a tickbox called "allow
 * comments" is nobody's idea of consent to publishing what colleagues have
 * already said about the document.
 */
function noteBox(share: Row, notice?: 'sent' | 'problem'): string {
  if (!share.allow_comments) return '';
  if (notice === 'sent') {
    return `<div class="note-box"><h2>Thank you</h2>
<p class="meta">Your note is with the people who wrote this. It is not shown on this page.</p></div>`;
  }
  return `<div class="note-box">
<h2>Leave a note</h2>
<p class="meta">It goes to the people who wrote this. Nothing here is shown on this page — not your
note, and not anything anybody else has said.</p>
${notice === 'problem' ? '<p class="warn">That did not go through. A note needs some words in it, and there is a limit on how often this box can be used.</p>' : ''}
<form method="post" class="intake">
  <label for="note">Your note</label>
  <textarea id="note" name="note" rows="5" maxlength="4000" required></textarea>
  <label for="who">Your name</label>
  <input id="who" name="who" maxlength="120" autocomplete="name" />
  <div class="trap" aria-hidden="true"><label for="company">Company</label><input id="company" name="company" tabindex="-1" autocomplete="off" /></div>
  <button type="submit">Send it</button>
</form></div>`;
}

/**
 * The tasks a shared view resolves to, as a table.
 *
 * Read with the eyes of whoever made the link, as a shared page is: the
 * projects they may open today, and their day. "Overdue" is a question about a
 * day and a stranger's is not known here — this is rendered on the server for
 * whoever holds the URL — so it is the day of the person who chose what the
 * link shows, by the time zone in their profile. Two people opening one link
 * on one day then read one list.
 */
function tasksBody(share: Row): string {
  const view = share.view_id
    ? get<Row>(`SELECT * FROM views WHERE id = ? AND deleted_at IS NULL`, share.view_id)
    : undefined;
  // A link made from a view is a link to that view. Without it there is nothing
  // left saying which tasks were meant, and "all of them" is not a default.
  if (share.view_id && !view) return '';
  // The same for a view that belongs to another project than the link does.
  const projectId = share.project_id ?? view?.project_id ?? null;
  if (view?.project_id && view.project_id !== projectId) return '';

  const tasks = tasksMatching({
    workspaceId: String(share.workspace_id),
    reader: String(share.created_by ?? ''),
    projectId: projectId ? String(projectId) : null,
    filters: readFilters(view?.filters),
    includeDone: !!share.include_done,
  });

  const people = new Map(
    all<Row>(`SELECT id, name FROM users`).map((user) => [String(user.id), String(user.name)]),
  );

  const rows = tasks.map((task) => {
    const done = isDoneGroup(String(task.group_key ?? ''));
    const assignees = safeList(task.assignees).map((id) => people.get(id) ?? '').filter(Boolean).join(', ');
    return `<tr${done ? ' class="done"' : ''}>
      <td>${escape(task.title)}</td>
      <td><span class="pill">${escape(task.state_name ?? '')}</span></td>
      <td>${escape(assignees)}</td>
      <td>${escape(task.due_date ?? '')}</td>
    </tr>`;
  }).join('\n');

  const name = share.name || view?.name || 'Tasks';
  return `<h1>${escape(name)}</h1>
<p class="meta">${tasks.length} task${tasks.length === 1 ? '' : 's'}</p>
<table>
  <thead><tr><th>Task</th><th>State</th><th>Assignees</th><th>Due</th></tr></thead>
  <tbody>${rows || '<tr><td colspan="4">Nothing here yet.</td></tr>'}</tbody>
</table>`;
}

/* ------------------------------------------------------------------ intake */

/**
 * The language a stranger reads the form in: the first of theirs that Kolibri
 * speaks, or else the instance's.
 *
 * Kept with the report as well, because it is the one thing known about the
 * reporter's language, and whoever answers them should not have to guess it.
 */
function formLanguage(ctx: Ctx): Locale {
  for (const part of String(ctx.req.headers['accept-language'] ?? '').split(',')) {
    const wanted = part.trim().slice(0, 2).toLowerCase();
    if (isLocale(wanted)) return wanted;
  }
  return defaultLocale();
}

/**
 * The form a stranger fills in.
 *
 * Plain HTML that posts to itself. No JavaScript at all: somebody reporting a
 * problem with your product is exactly the person whose browser might be doing
 * something unusual, and a form that needs a bundle to work is a report you
 * never receive.
 */
function intakeBody(share: Row, locale: Locale, notice?: 'sent' | 'problem'): string {
  const project = get<Row>(`SELECT name FROM projects WHERE id = ? AND deleted_at IS NULL`, share.project_id);
  if (!project) return '';
  const t = (key: ServerKey) => escape(translate(locale, key, { project: String(project.name) }));

  if (notice === 'sent') {
    return `<h1>${t('form.thanks')}</h1>
<p>${t('form.arrived')}</p>
<p class="meta">${t('form.mayHear')}</p>`;
  }

  return `<h1>${share.name ? escape(share.name) : t('form.title')}</h1>
<p class="meta">${t('form.goesTo')}</p>
${notice === 'problem' ? `<p class="warn">${t('form.problem')}</p>` : ''}
<form method="post" class="intake">
  <label for="title">${t('form.what')}<span class="req"> (${t('form.required')})</span></label>
  <input id="title" name="title" maxlength="200" required autofocus placeholder="${t('form.oneLine')}" />

  <label for="body">${t('form.more')}</label>
  <textarea id="body" name="body" rows="7" maxlength="8000" placeholder="${t('form.moreHint')}"></textarea>

  <div class="two">
    <div>
      <label for="reporter">${t('form.name')}</label>
      <input id="reporter" name="reporter" maxlength="120" autocomplete="name" />
    </div>
    <div>
      <label for="email">${t('form.email')}</label>
      <input id="email" name="email" type="email" maxlength="200" autocomplete="email" aria-describedby="email-why" />
    </div>
  </div>
  <p class="why" id="email-why">${t('form.emailWhy')}</p>
  <input type="hidden" name="lang" value="${locale}" />

  <!-- Left empty by people and filled in by the sort of program that fills in
       every field it finds. Hidden from assistive technology too, so nobody is
       asked to leave a box blank they were never meant to see. -->
  <div class="trap" aria-hidden="true"><label for="company">Company</label><input id="company" name="company" tabindex="-1" autocomplete="off" /></div>

  <button type="submit">${t('form.send')}</button>
</form>`;
}

/**
 * A stranger's note on a shared page.
 *
 * It becomes an ordinary comment — the team should read it where they read
 * everything else — with `guest_name` instead of an author, which is what makes
 * every screen able to say the name is unverified. The people told are the ones
 * a page comment always tells: whoever wrote it and whoever has spoken on it.
 */
function leaveNote(share: Row, body: string, who: string): void {
  const page = get<Row>(`SELECT id, workspace_id, title, created_by FROM pages WHERE id = ? AND deleted_at IS NULL`, share.page_id);
  if (!page) return;

  const now = Date.now();
  run(
    `INSERT INTO comments (id, workspace_id, page_id, body, author_id, guest_name, created_at, updated_at, seq, clocks)
     VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, '{}')`,
    uid(), page.workspace_id, page.id, body, who || null, now, now, nextSeq(),
  );

  const audience = new Set<string>();
  if (page.created_by) audience.add(String(page.created_by));
  for (const row of all<Row>(
    `SELECT DISTINCT author_id FROM comments WHERE page_id = ? AND author_id IS NOT NULL AND deleted_at IS NULL`,
    page.id,
  )) audience.add(String(row.author_id));

  for (const userId of audience) {
    const t = translatorFor(userId);
    createNotification({
      workspaceId: String(page.workspace_id),
      userId,
      kind: 'comment',
      title: t('notify.sharedNote', { title: String(page.title ?? '') }),
      body: body.slice(0, 200),
      pageId: String(page.id),
    });
  }
}

/** `a=b&c=d` from a form post. */
function formFields(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of new URLSearchParams(body)) out[key] = value;
  return out;
}

const safeList = (raw: unknown): string[] => {
  try {
    const parsed = JSON.parse(String(raw ?? '[]'));
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
};

export function registerShareRoutes(router: Router): void {
  router.get('/s/:token', (ctx: Ctx) => {
    // Rate limited by address: the token is guessable only in theory, and a
    // theory is not a reason to let somebody try a million times.
    enforce(ctx, byAddress(ctx, LIMITS.invite, 'share'));

    const share = get<Row>(`SELECT * FROM shares WHERE token = ? AND deleted_at IS NULL`, ctx.params.token);
    // A page rather than a JSON 404: whoever followed this link is a person
    // with a browser, not a program with an error handler.
    if (!share) return html(ctx, gone('That link does not exist, or it was turned off.'), 404);
    if (share.expires_at && Number(share.expires_at) < Date.now()) {
      return html(ctx, gone('That link has expired.'), 410);
    }

    const workspace = get<Row>(`SELECT name FROM workspaces WHERE id = ?`, share.workspace_id);
    const sent = ctx.query.get('sent') === '1' ? 'sent' as const : undefined;
    // The form speaks the reader's language. A page and a list are the team's
    // own words, and what stands around them is still in English.
    const language = share.kind === 'intake' ? formLanguage(ctx) : 'en';
    const body = share.kind === 'tasks' ? tasksBody(share)
      : share.kind === 'intake' ? intakeBody(share, language, sent)
        : pageBody(share, sent);
    if (!body) return html(ctx, gone('The thing this link pointed at is gone.'), 404);

    // Counted rather than logged: how often a link is opened is useful, by whom
    // is not this instance's business and not something a share should collect.
    run(`UPDATE shares SET views = views + 1, last_seen_at = ? WHERE id = ?`, Date.now(), share.id);

    return html(ctx, document_(String(share.name || workspace?.name || 'Kolibri'), body, String(workspace?.name ?? 'Kolibri'), share.kind === 'intake', language));
  });

  /**
   * One board of a shared page, served on its own for the share document to frame.
   *
   * Under the board frame's policy rather than the app's — `sandbox`, an opaque
   * origin, no network — and framed only by this origin. A stranger who opens
   * the URL directly gets the same sandbox in a tab of its own.
   */
  router.get('/s/:token/boards/:board', async (ctx: Ctx) => {
    // Its own bucket: a canvas of eight boards is nine requests per reader,
    // and those should not use up the allowance for opening the link at all.
    enforce(ctx, byAddress(ctx, LIMITS.shareFrame, 'share-board'));
    const share = get<Row>(`SELECT * FROM shares WHERE token = ? AND deleted_at IS NULL AND kind = 'page'`, ctx.params.token);
    if (!share || (share.expires_at && Number(share.expires_at) < Date.now())) {
      return html(ctx, gone('That link does not exist, or it was turned off.'), 404);
    }
    const board = sharedBoard(share, ctx.params.board);
    if (!board) return html(ctx, gone('That board is not part of this link.'), 404);
    const body = await boardDocument(board);
    ctx.res.setHeader('content-security-policy', SHARE_FRAME_CSP);
    ctx.res.removeHeader('x-frame-options');
    ctx.res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-robots-tag': 'noindex, nofollow',
      'x-content-type-options': 'nosniff',
    });
    ctx.res.end(body);
    return undefined;
  });

  /**
   * A report, from somebody with no account.
   *
   * The only unauthenticated write in the app, so it is narrow on purpose: a
   * tight bucket per address, a honeypot field, hard length caps, and — the
   * part that actually matters — what it writes is an `intake` row rather than
   * a task. Spam never reaches the board, because nothing reaches the board
   * until a member says so.
   */
  router.post('/s/:token', async (ctx: Ctx) => {
    // Caught rather than thrown on: whoever hit the limit is a person looking
    // at a form they just filled in, and a JSON error object is not an answer
    // to that. `enforce` still sets `retry-after` on the way past.
    let allowed = true;
    try {
      enforce(ctx, byAddress(ctx, LIMITS.intake, 'intake'));
    } catch {
      allowed = false;
    }

    const share = get<Row>(`SELECT * FROM shares WHERE token = ? AND deleted_at IS NULL`, ctx.params.token);
    const takesWriting = share && (share.kind === 'intake' || (share.kind === 'page' && share.allow_comments));
    if (!share || !takesWriting) return html(ctx, gone('That link does not take anything.'), 404);
    if (share.expires_at && Number(share.expires_at) < Date.now()) {
      return html(ctx, gone('That link has expired.'), 410);
    }
    const workspace = get<Row>(`SELECT name FROM workspaces WHERE id = ?`, share.workspace_id);
    const render = (notice: 'sent' | 'problem') =>
      (share.kind === 'intake' ? intakeBody(share, language, notice) : pageBody(share, notice));
    let language: Locale = share.kind === 'intake' ? formLanguage(ctx) : 'en';
    const back = (notice: 'sent' | 'problem', status = 200) => html(
      ctx,
      document_(String(share.name || 'Kolibri'), render(notice), String(workspace?.name ?? 'Kolibri'), true, language),
      status,
    );

    // 16 KiB: a bug report is prose, and anything larger is not one.
    const fields = formFields((await readBody(ctx.req, 16 * 1024)).toString('utf8'));

    // What the form said it was in, over what the browser says now.
    if (share.kind === 'intake' && isLocale(fields.lang)) language = fields.lang;

    // A filled honeypot is answered as though it worked. Telling a robot it was
    // caught only teaches whoever wrote it to stop filling that field in.
    if (fields.company) return back('sent');

    if (share.kind === 'page') {
      const note = String(fields.note ?? '').trim().slice(0, 4000);
      if (!allowed || !note) return back('problem', allowed ? 400 : 429);
      leaveNote(share, note, String(fields.who ?? '').trim().slice(0, 120));
      ctx.res.writeHead(303, { location: `/s/${encodeURIComponent(String(share.token))}?sent=1`, 'cache-control': 'no-store' });
      ctx.res.end();
      return undefined;
    }

    const title = String(fields.title ?? '').trim().slice(0, 200);
    if (!allowed || !title) return back('problem', allowed ? 400 : 429);

    const id = uid();
    const now = Date.now();
    run(
      `INSERT INTO intakes (id, workspace_id, project_id, share_id, reporter, email, title, body,
                            status, locale, created_at, updated_at, seq, clocks)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, ?, '{}')`,
      id, share.workspace_id, share.project_id, share.id,
      String(fields.reporter ?? '').trim().slice(0, 120) || null,
      String(fields.email ?? '').trim().slice(0, 200) || null,
      title,
      String(fields.body ?? '').trim().slice(0, 8000) || null,
      language, now, now, nextSeq(),
    );
    tellSomebody(share, title);
    // The one thing here that starts outside the app. An intake row is written
    // here rather than through `writeEntity` — there is no account behind it —
    // so it is said here too, or a form submission would be the only thing that
    // happens in Kolibri without a rule or a webhook being able to hear it. The
    // reporter's email address is not in it: nobody filing a report needs it, and
    // it was given to this instance rather than to whoever runs the hook.
    raise('report_arrived', {
      workspaceId: String(share.workspace_id), projectId: String(share.project_id), actorId: '',
      actorName: String(fields.reporter ?? '').trim().slice(0, 120), cause: { door: 'form', name: String(share.name ?? '') || null },
      title, url: `/projects/${share.project_id}?tab=intake`, details: String(fields.body ?? '').trim().slice(0, 8000),
      subject: { id, workspace_id: share.workspace_id, project_id: share.project_id, share_id: share.id }, seenBy: readsReports(share),
    });

    // Redirect rather than render, so a refresh does not send it twice.
    ctx.res.writeHead(303, { location: `/s/${encodeURIComponent(String(share.token))}?sent=1`, 'cache-control': 'no-store' });
    ctx.res.end();
    return undefined;
  });
}

/**
 * Whether somebody may read what the form sends in.
 *
 * It promises that only the team does. So not a guest, who is sent no report
 * by the pull and gets none over REST, and nobody the project is closed to, an
 * administrator included.
 */
const readsReports = (share: Row) => (userId: string): boolean => canSeeProject(userId, String(share.project_id)) && !!get(
  `SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND role <> 'guest' AND deleted_at IS NULL`, share.workspace_id, userId,
);

/**
 * Tell the people who would want to know, of those who may.
 *
 * The project lead, or the workspace's owners and admins if it has none who
 * may read it, or else the project's own members. A queue nobody is told about
 * is a queue nobody reads, and the whole point of intake is that a report from
 * outside does not sit unseen.
 */
function tellSomebody(share: Row, title: string): void {
  const who = (sql: string, ...params: unknown[]): string[] => all<Row>(sql, ...params).map((row) => String(row.user_id)).filter(readsReports(share));
  const lead = who(`SELECT lead_id AS user_id FROM projects WHERE id = ? AND lead_id IS NOT NULL`, share.project_id);
  const admins = () => who(
    `SELECT user_id FROM workspace_members WHERE workspace_id = ? AND role IN ('owner', 'admin') AND deleted_at IS NULL`, share.workspace_id,
  );
  const members = () => who(`SELECT user_id FROM project_members WHERE project_id = ? AND deleted_at IS NULL`, share.project_id);
  const people = lead.length ? lead : [admins(), members()].find((found) => found.length) ?? [];

  for (const userId of new Set(people)) {
    const t = translatorFor(userId);
    createNotification({
      workspaceId: String(share.workspace_id),
      userId,
      kind: 'intake',
      title: t('notify.intake'),
      body: title.slice(0, 200),
      projectId: share.project_id ? String(share.project_id) : null,
    });
  }
}
