/**
 * A project as a document, and back again.
 *
 * This is the format for moving work between instances — and for reading it
 * with your own eyes, which is the part a database file cannot do. It is
 * deliberately *not* the backup format: `kolibri backup` copies the database
 * because a backup has to be exact, while this is a portable description that
 * survives a schema that has moved on.
 *
 * Importing never trusts an id. Everything is written under a fresh id and the
 * references between rows are rewritten as they go, so a document can be
 * imported twice into the same workspace and produce two independent projects
 * rather than one corrupted one.
 */
import { createHash } from 'node:crypto';
import {
  COLLECTIONS, definitionOf, ENTITIES, isPin, labelApplies, maySetColumnRoles, nameKey, refsOf, remapFilters,
  type EntityName, type Filters, type Label, type RefKind, type Remap, type RuleStep,
} from '@kolibri/shared';
import { all, get, run, tx, type Row } from '../../kernel/platform/db/index.ts';
import { badRequest, forbidden, notFound } from '../../kernel/platform/http.ts';
import { uid } from '../../kernel/platform/ids.ts';
import { createProject, serverClock } from '../../kernel/write-path/bootstrap.ts';
import { canSeeProject, coversProjectSql, isWorkspaceAdmin, pageIsVisible, writeEntity } from '../../kernel/write-path/repo.ts';
import { activeKind as activeStorageKind } from '../../kernel/files/storage.ts';
import { carryRules, type LeftOff } from '../../modules/automation/carry.ts';
import { settleWork } from '../../modules/automation/clock.ts';

export const FORMAT = 'kolibri.project/1';

export interface ProjectDoc {
  format: string;
  exported_at: string;
  /** What the instance called itself, for the person reading the file. */
  source?: { workspace?: string; url?: string };
  project: Record<string, unknown>;
  states: Record<string, unknown>[];
  /**
   * Work item types, which no longer exist. Read out of files exported before
   * they were removed and ignored — the format version has not changed, so an
   * older export still imports, minus a field nothing can hold any more.
   */
  types?: Record<string, unknown>[];
  labels: Record<string, unknown>[];
  fields: Record<string, unknown>[];
  cycles: Record<string, unknown>[];
  modules: Record<string, unknown>[];
  tasks: Record<string, unknown>[];
  field_values: Record<string, unknown>[];
  relations: Record<string, unknown>[];
  comments: Record<string, unknown>[];
  pages: Record<string, unknown>[];
  /**
   * The boards on this project's canvas pages. Optional, because a file
   * exported before there were canvases has none and still imports.
   */
  artboards?: Record<string, unknown>[];
  /** Its own, and — in a project on its own — the workspace's that its rules file. */
  templates: Record<string, unknown>[];
  /** Rules and buttons. */
  automations: Record<string, unknown>[];
  /** The saved views everybody here shares. Optional: a file from before they travelled has none. */
  views?: Record<string, unknown>[];
  /** What its rules call things that are not in the file, so an import can say what it misses. */
  names?: Record<string, string>;
  time_entries: Record<string, unknown>[];
  /**
   * The plan as it was promised, which is the half of a Gantt chart that is
   * not recoverable from the tasks: they carry the dates they have now.
   */
  baselines?: Record<string, unknown>[];
  /**
   * What is attached, and to what.
   *
   * The rows only; the bytes live beside the document — in the archive when
   * the export is a `.zip`, and nowhere at all when it is bare JSON. An
   * attachment whose bytes this instance cannot find is dropped on import and
   * named in the report, because a paperclip that opens onto a 404 is worse
   * than an honest line saying the file did not come with the file.
   */
  attachments?: Record<string, unknown>[];
  /**
   * Every blob the document refers to — attached, inlined in a description or
   * a page, or sitting behind a cover image. Content-addressed, so this is a
   * set: the same picture pasted into forty tasks is listed once.
   */
  files?: FileRef[];
  /** Who was on the project, so a private one arrives private to the same people. */
  members?: Record<string, unknown>[];
  /**
   * Conversations tied to this project, and what was said in them.
   *
   * A **private** channel is left out on purpose: a project export is a
   * document somebody emails, and a private room's whole point is that being
   * able to see the project is not enough to be in it. Only the open ones
   * travel — see `docs/chat.md`.
   */
  channels?: Record<string, unknown>[];
  messages?: Record<string, unknown>[];
  /** Names for the ids that point outside the document, so an import can try. */
  people: { id: string; name: string; email: string }[];
}

/** Columns that mean nothing outside the instance they came from. */
const DROP = new Set(['seq', 'clocks', 'workspace_id', 'created_at', 'updated_at', 'deleted_at', 'next_number']);

const clean = (row: Row): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (DROP.has(key)) continue;
    out[key] = value;
  }
  // `created_at` is kept as a date rather than a millisecond count: a document
  // somebody may open in a text editor should not be full of epoch numbers.
  if (row.created_at) out.created_at_iso = new Date(Number(row.created_at)).toISOString();
  return out;
};

/**
 * A comment's anchor, with a pin pointed at the board's id in this instance.
 *
 * A quote on a text page means the same thing anywhere and goes across as it
 * is. A pin names a board by id, and every row an import writes gets a new
 * one — so a pin carried across unchanged points at a board that is not here,
 * and the comment quietly loses the thing it was about. One whose board did
 * not come across is kept as an ordinary comment rather than dropped.
 */
export function repin(raw: unknown, to: (id: unknown) => string | null | undefined): unknown {
  let anchor = raw;
  if (typeof raw === 'string') {
    try { anchor = JSON.parse(raw); } catch { return raw; }
  }
  if (!isPin(anchor)) return raw;
  const board = to(anchor.board);
  return board ? { ...anchor, board } : null;
}

/** A rule without who wrote it and how it fared: those are this instance's. `saved_at` stays, as the version a private project let in. */
export const cleanRule = (row: Row): Record<string, unknown> => {
  const { created_by: _by, saved_by: _saved, saved_role: _role, failures: _failures, last_run_day: _day, ...rest } = clean(row);
  return rest;
};

/**
 * A template and a rule as one reader may take them along: not into which
 * project one files that they cannot open. Nothing is lost by it: that project
 * is not in the file, and a template that is read in files where it is then.
 */
const templateFor = (row: Row, readerId?: string): Record<string, unknown> =>
  clean(readerId && !canSeeProject(readerId, row.target_project_id as string | null) ? { ...row, target_project_id: null } : row);
function ruleFor(row: Row, readerId?: string): Record<string, unknown> {
  const definition = definitionOf(row);
  const closed = (step: RuleStep): boolean => step.do === 'file' && !!readerId && !canSeeProject(readerId, step.target);
  if (!row.definition || !definition?.then.some(closed)) return cleanRule(row);
  return cleanRule({ ...row, definition: JSON.stringify({ ...definition, then: definition.then.map((step) => (closed(step) ? { ...step, target: undefined } : step)) }) });
}

const live = (table: string, where: string, ...params: unknown[]): Row[] =>
  all<Row>(`SELECT * FROM ${table} WHERE (${where}) AND deleted_at IS NULL`, ...params);

/** Those of these that belong to the whole workspace. */
const byIds = (table: string, ids: readonly string[]): Row[] =>
  live(table, `project_id IS NULL AND id IN (SELECT value FROM json_each(?))`, JSON.stringify([...new Set(ids)]));

export function filtersOf(raw: unknown): Filters {
  if (raw && typeof raw === 'object') return raw as Filters;
  try { return (JSON.parse(String(raw ?? '{}')) ?? {}) as Filters; } catch { return {}; }
}

/* ---------------------------------------------------------------- the blobs */

/** One stored file, as the document describes it. The bytes are elsewhere. */
export interface FileRef {
  hash: string;
  name: string;
  mime: string;
  size: number;
  width?: number | null;
  height?: number | null;
}

/**
 * Every `/files/<hash>/<name>` in a string.
 *
 * An attachment is the obvious case and the smaller one. Most of the pictures
 * in a workspace are *inline* — pasted into a description, dropped into a page,
 * set as a cover — and they are ordinary markdown links to the same store. An
 * export that carried only the attachments would produce a project whose pages
 * are full of broken images, which is the kind of half-move somebody discovers
 * three weeks later.
 */
export function hashesIn(value: unknown): string[] {
  if (typeof value !== 'string' || !value.includes('/files/')) return [];
  return [...value.matchAll(/\/files\/([0-9a-f]{64})/g)].map((match) => match[1]);
}

/** The columns worth scanning: anything a person can paste a picture into. */
const TEXTUAL = ['description', 'content', 'body', 'url', 'thumb_url', 'cover_url', 'logo_url', 'avatar_url'];

export function collectHashes(rows: Iterable<Record<string, unknown>>, into = new Set<string>()): Set<string> {
  for (const row of rows) {
    for (const column of TEXTUAL) {
      for (const hash of hashesIn(row[column])) into.add(hash);
    }
  }
  return into;
}

/**
 * What this instance knows about those blobs.
 *
 * Read from `files` rather than from the attachment rows because that is where
 * the size and the dimensions are true — an attachment row records what was
 * uploaded, and the same bytes may have been uploaded twice under two names.
 */
export function describeFiles(hashes: Iterable<string>): FileRef[] {
  const out: FileRef[] = [];
  const seen = new Set<string>();
  for (const hash of hashes) {
    if (seen.has(hash)) continue;
    seen.add(hash);
    const row = get<Row>(
      `SELECT hash, name, mime, size, width, height FROM files WHERE hash = ? ORDER BY created_at LIMIT 1`,
      hash,
    );
    if (!row) continue; // a link to bytes this instance never had
    out.push({
      hash: String(row.hash),
      name: String(row.name),
      mime: String(row.mime),
      size: Number(row.size ?? 0),
      width: row.width === null ? null : Number(row.width),
      height: row.height === null ? null : Number(row.height),
    });
  }
  return out;
}

/**
 * What to call the things a rule names that are not in the file with it.
 *
 * Only what every member may read: a rule can move work into a private
 * project, and the file is one somebody emails.
 */
export function namesBeside(rules: readonly Record<string, unknown>[], has: (kind: RefKind, id: string) => boolean): Record<string, string> {
  const names: Record<string, string> = {};
  for (const row of rules) {
    const definition = definitionOf(row);
    if (!definition) continue;
    for (const { kind, id } of refsOf(definition)) {
      if (kind === 'user' || names[id] || has(kind, id)) continue;
      const found = get<Row>(`SELECT * FROM ${ENTITIES[kind].table} WHERE id = ?`, id);
      const projectId = kind === 'project' ? id : (found?.project_id as string | null) ?? null;
      const open = !projectId || !!get(`SELECT 1 FROM projects WHERE id = ? AND visibility = 'public'`, projectId);
      if (found?.name && open) names[id] = String(found.name);
    }
  }
  return names;
}

export interface ExportOptions {
  /**
   * Include the cycles and modules this project *shares* with others.
   *
   * True for a project on its own: without them a shared fortnight is missing
   * from the file and every task in it arrives with no cycle. False for a
   * project inside a workspace export, where the shared ones are carried once
   * at the top rather than copied into every project that runs them.
   */
  shared?: boolean;
  /**
   * Whoever asked for the file. A page somebody else keeps to themselves stays
   * out of it, with its boards, its discussion and its files. Left out for the
   * export of a whole workspace, which is its administrator's and holds it all.
   */
  readerId?: string;
}

export function exportProject(workspaceId: string, projectId: string, options: ExportOptions = {}): ProjectDoc {
  const shared = options.shared !== false;
  const project = get<Row>(`SELECT * FROM projects WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`, projectId, workspaceId);
  if (!project) throw notFound('Project not found');

  const tasks = live('tasks', 'project_id = ?', projectId);
  const taskIds = new Set(tasks.map((task) => String(task.id)));
  // Open channels only. A private room travels with nobody in it or with a
  // membership list that means nothing on the other instance, and either way
  // exporting it hands its contents to whoever opens the file.
  const channels = live('channels', 'project_id = ? AND is_private = 0', projectId);
  const workspace = get<Row>(`SELECT name FROM workspaces WHERE id = ?`, workspaceId);

  const { readerId } = options;
  const everyPage = live('pages', 'project_id = ?', projectId);
  const pages = readerId ? everyPage.filter((page) => pageIsVisible(readerId, page)) : everyPage;
  const kept = new Set(pages.map((page) => String(page.id)));
  const closed = new Set(everyPage.map((page) => String(page.id)).filter((id) => !kept.has(id)));
  const rules = live('automations', 'project_id = ?', projectId);
  const refs = rules.flatMap((row) => { const definition = definitionOf(row); return definition ? refsOf(definition) : []; });
  // Not somebody's own: the file goes to other people.
  const views = shared ? live('views', 'project_id = ? AND shared = 1', projectId) : [];
  const templates = [
    ...live('templates', 'project_id = ?', projectId),
    ...(shared ? byIds('templates', refs.filter((ref) => ref.kind === 'template').map((ref) => ref.id)) : []),
  ];
  /* The labels of the whole workspace that anything in here wears or names.
     Without them a project whose labels were merged into the workspace's would
     leave with none on its tasks. */
  const worn = new Set([
    ...[...tasks, ...pages, ...templates].flatMap((row) => list(row.labels)),
    ...refs.filter((ref) => ref.kind === 'label').map((ref) => ref.id),
    ...views.flatMap((view) => { const { label, not } = filtersOf(view.filters); return [...label ?? [], ...not?.label ?? []]; }),
  ]);
  const labels = [...live('labels', 'project_id = ?', projectId), ...(shared ? byIds('labels', [...worn]) : [])];

  const people = all<Row>(
    `SELECT u.id, u.name, u.email FROM users u
      JOIN workspace_members m ON m.user_id = u.id
     WHERE m.workspace_id = ? AND m.deleted_at IS NULL AND u.deleted_at IS NULL`,
    workspaceId,
  ).map((user) => ({ id: String(user.id), name: String(user.name), email: String(user.email) }));

  /* Everything hung off this project's tasks, pages and comments — and off the
     project, its cycles and its modules, which are the other rows this document
     carries. Written as `IN` over indexed sub-queries so it stays sane on a
     project with thirty thousand tasks in it.

     Deliberately *not* every subject a file may hang on. A decision, a budget
     and a KPI are in no project document, so an attachment naming one would
     import as a paperclip onto a row that is not in the file — which is the
     thing the `attachments` docblock above says is worse than an honest
     omission. When those rows learn to travel, this clause follows them. */
  const allComments = live('comments', 'task_id IN (SELECT id FROM tasks WHERE project_id = ?) OR page_id IN (SELECT id FROM pages WHERE project_id = ?)', projectId, projectId);
  const comments = allComments.filter((comment) => !closed.has(String(comment.page_id)));
  const closedTalk = new Set(allComments.filter((comment) => closed.has(String(comment.page_id))).map((comment) => String(comment.id)));
  const attachments = live(
    'attachments',
    `(task_id IN (SELECT id FROM tasks WHERE project_id = ?1)
      OR page_id IN (SELECT id FROM pages WHERE project_id = ?1)
      OR comment_id IN (SELECT c.id FROM comments c
                         WHERE c.task_id IN (SELECT id FROM tasks WHERE project_id = ?1)
                            OR c.page_id IN (SELECT id FROM pages WHERE project_id = ?1))
      OR (subject_kind = 'project' AND subject_id = ?1)
      OR (subject_kind = 'cycle' AND subject_id IN (SELECT id FROM cycles WHERE project_id = ?1))
      OR (subject_kind = 'module' AND subject_id IN (SELECT id FROM modules WHERE project_id = ?1)))`,
    projectId,
  ).filter((file) => !closed.has(String(file.page_id)) && !closedTalk.has(String(file.comment_id)));

  const doc: ProjectDoc = {
    format: FORMAT,
    exported_at: new Date().toISOString(),
    source: { workspace: String(workspace?.name ?? '') },
    project: clean(project),
    states: live('states', 'project_id = ?', projectId).map(clean),
    labels: labels.map(clean),
    /* Its own fields, plus every shared one it asks (KOL-15) — or its tasks'
       answers to those would import pointing at nothing. Like a shared cycle,
       a shared field lands as the imported project's own: the other projects
       that asked it are not in this file. `write` clears the list on the way
       in, and a workspace export carries the shared ones once instead. */
    fields: [
      ...live('custom_fields', 'project_id = ?', projectId),
      // The workspace too: a field with no owner and no list is every
      // project's — in its own workspace, not in every one on the instance.
      ...(shared ? live(
        'custom_fields',
        `workspace_id = ? AND project_id IS NULL AND ${coversProjectSql('custom_fields')}`,
        workspaceId, projectId, projectId,
      ) : []),
    ].map(clean),
    /* This project's own cycles, plus any shared cycle that covers it or that
       its tasks are in. Without the second half a shared fortnight is dropped
       from the file and every task in it arrives at the far end with no cycle
       — silently, because a missing id maps to null rather than failing. A
       shared cycle lands as an ordinary cycle of the imported project, which
       is the truth there: the other projects that shared it are not in this
       file. `write` clears the list on the way in for the same reason. */
    cycles: [
      ...live('cycles', 'project_id = ?', projectId),
      ...(shared ? live(
        'cycles',
        `project_id IS NULL
           AND (EXISTS (SELECT 1 FROM json_each(cycles.projects) WHERE json_each.value = ?1)
                OR id IN (SELECT DISTINCT cycle_id FROM tasks WHERE project_id = ?1 AND cycle_id IS NOT NULL))`,
        projectId,
      ) : []),
    ].map(clean),
    /* Its own modules, plus any shared one that covers it or that its tasks
       are in — the same two halves as the cycles above, and dropped for the
       same silent reason if the second is missing. */
    modules: [
      ...live('modules', 'project_id = ?', projectId),
      ...(shared ? live(
        'modules',
        `project_id IS NULL
           AND (EXISTS (SELECT 1 FROM json_each(modules.projects) WHERE json_each.value = ?1)
                OR id IN (SELECT DISTINCT module_id FROM tasks WHERE project_id = ?1 AND module_id IS NOT NULL))`,
        projectId,
      ) : []),
    ].map(clean),
    tasks: tasks.map(clean),
    field_values: live('field_values', 'project_id = ?', projectId).map(clean),
    relations: live('task_relations', 'task_id IN (SELECT id FROM tasks WHERE project_id = ?)', projectId)
      .filter((relation) => taskIds.has(String(relation.related_task_id)))
      .map(clean),
    comments: comments.map(clean),
    pages: pages.map(clean),
    artboards: live('artboards', 'page_id IN (SELECT id FROM pages WHERE project_id = ?)', projectId).filter((board) => kept.has(String(board.page_id))).map(clean),
    templates: templates.map((row) => templateFor(row, readerId)),
    automations: rules.map((row) => ruleFor(row, readerId)),
    views: views.map(clean),
    time_entries: live('time_entries', 'project_id = ?', projectId).map(clean),
    baselines: live('baselines', 'project_id = ?', projectId).map(clean),
    channels: channels.map(clean),
    messages: channels.length
      ? live('messages', `channel_id IN (${channels.map(() => '?').join(', ')})`, ...channels.map((c) => c.id)).map(clean)
      : [],
    attachments: attachments.map(clean),
    members: live('project_members', 'project_id = ?', projectId).map(clean),
    people,
  };

  const inside = new Set([projectId, ...[doc.states, doc.labels, doc.fields, doc.cycles, doc.modules, doc.templates].flat().map((row) => String(row.id))]);
  doc.names = namesBeside(rules, (_, id) => inside.has(id));

  /* The blobs last, because the answer is "every file any of the above links
     to" and that is only knowable once the above exists. */
  const hashes = new Set<string>();
  collectHashes([doc.project], hashes);
  for (const section of [doc.tasks, doc.pages, doc.artboards ?? [], doc.comments, doc.templates, doc.messages ?? [], doc.attachments ?? []]) {
    collectHashes(section, hashes);
  }
  doc.files = describeFiles(hashes);
  return doc;
}

export interface ImportOptions {
  /** Override the name in the document. */
  name?: string;
  key?: string;
  /** Match people by email and keep the assignment; otherwise nobody is assigned. */
  matchPeople?: boolean;
  /**
   * Merge into a project that already exists instead of making a new one.
   *
   * The two are genuinely different operations and the difference is worth
   * spelling out. A new project is a clean rewrite: nothing here can be
   * damaged by a bad file. A merge writes into work people are doing, so it
   * *reuses* rather than overwrites — a state, label, field, cycle or module
   * whose name is already in the project is the one the incoming rows land on,
   * with its own colour and order left exactly as the team set them.
   *
   * Tasks are matched on the identifier the document carries (`WEB-12`), which
   * is what makes re-importing an export of this project an update rather than
   * a second copy of it. A file from another tool has no such identifier, so
   * everything in it is added — importing it twice adds it twice, and that is
   * the honest behaviour rather than a guess at which two titles are the same
   * task.
   *
   * What hangs off them is added where it is not there already, word for word
   * and in the same place: reading a file a second time leaves one of each
   * comment and one of each hour, and no page anybody has written here is
   * taken for the one in the file.
   */
  intoProjectId?: string;
  /**
   * Hashes whose bytes are already in the store, from an archive unpacked
   * before this ran. Anything not here is looked up in `files` instead, so a
   * plain JSON import still keeps the attachments this instance happens to
   * hold — the same picture, uploaded once, is one blob for everybody.
   */
  restored?: Set<string>;
  /**
   * Ids the caller has already written, so this document can point at them.
   *
   * The workspace importer creates the shared cycles and modules once, before
   * any project, and hands the mapping down. Without it every project in the
   * file would create its own copy of the fortnight they all run.
   */
  seed?: Map<string, string>;
  /**
   * Leave the rules and saved views to the caller. The workspace importer
   * reads them once every project is there: a rule may file into one that
   * comes later in the file.
   */
  rulesLater?: boolean;
}

export interface ImportReport {
  project: Row;
  counts: Record<string, number>;
  /** Names from the document that no account here matched. */
  unmatched: string[];
  /** Tasks that landed on one already in the project rather than adding one. */
  updated: number;
  /** Tasks and pages that were left out, because the one the file means has gone to another project since. */
  elsewhere: number;
  /** Files the document refers to whose bytes are nowhere on this instance. */
  missingFiles: string[];
  /** Rules that arrived switched off, and what each one misses here. */
  off: LeftOff[];
  /**
   * Document id → the id it was written under. The workspace importer needs
   * it to reconnect what spans two projects and so belongs in neither
   * document: the project tree, a shared cycle, a task blocking one next door.
   */
  map: Map<string, string>;
}

/** A file's lists, checked to be lists of rows before anything is written: a 400 rather than a 500 halfway. */
export function requireRows(doc: object, sections: readonly string[]): void {
  for (const section of sections) {
    const rows = (doc as Record<string, unknown>)[section];
    if (rows == null) continue;
    if (!Array.isArray(rows) || rows.some((row) => !row || typeof row !== 'object' || Array.isArray(row))) {
      throw badRequest(`The file's ${section} is not a list of rows`);
    }
  }
}

/**
 * Read a document into this workspace as a new project — or into one that is
 * already there, when `intoProjectId` says so.
 *
 * Every row gets a fresh id. People are matched by email address, which is the
 * only identifier that means the same thing on two instances; anybody not found
 * is simply dropped from assignees and named in the report, because a task
 * assigned to somebody who does not exist here is a task nobody will do.
 */
export function importProject(workspaceId: string, actorId: string, doc: ProjectDoc, options: ImportOptions = {}): ImportReport {
  if (!doc || typeof doc !== 'object') throw badRequest('That is not a Kolibri project file');
  if (typeof doc.format !== 'string' || !doc.format.startsWith('kolibri.project/')) {
    throw badRequest('That file is not a Kolibri project export');
  }
  if (!doc.project || typeof doc.project !== 'object') throw badRequest('The file has no project in it');
  requireRows(doc, [
    'people', 'states', 'labels', 'fields', 'cycles', 'modules', 'tasks', 'pages', 'artboards', 'relations',
    'field_values', 'comments', 'templates', 'automations', 'views', 'time_entries', 'channels', 'messages', 'baselines',
    'members', 'attachments', 'files',
  ]);

  return tx(() => {
    const hlc = () => serverClock.now();
    const opts = () => ({ workspaceId, actorId, hlc: hlc(), system: true });
    const counts: Record<string, number> = {};
    const bump = (what: string, by = 1) => { counts[what] = (counts[what] ?? 0) + by; };

    /* ------------------------------------------------------------ people */

    const here = new Map(
      all<Row>(
        `SELECT u.id, lower(u.email) AS email FROM users u
          JOIN workspace_members m ON m.user_id = u.id
         WHERE m.workspace_id = ? AND m.deleted_at IS NULL`,
        workspaceId,
      ).map((user) => [String(user.email), String(user.id)]),
    );
    const person = new Map<string, string>();
    const unmatched: string[] = [];
    for (const entry of doc.people ?? []) {
      const match = options.matchPeople === false ? undefined : here.get(String(entry.email ?? '').toLowerCase());
      if (match) person.set(entry.id, match);
      else unmatched.push(entry.name || entry.email);
    }
    /** Ids that are people, mapped to whoever here is the same person. */
    const who = (id: unknown): string | null => (id ? person.get(String(id)) ?? null : null);
    const whoList = (raw: unknown): string[] => list(raw).map(who).filter(Boolean) as string[];

    /* ------------------------------------------------------- the project */

    const target = options.intoProjectId
      ? get<Row>(`SELECT * FROM projects WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`, options.intoProjectId, workspaceId)
      : null;
    if (options.intoProjectId && !target) throw notFound('Project not found');
    if (target && !canSeeProject(actorId, String(target.id))) throw forbidden('That project is private');
    const merging = !!target;

    const project = target ?? createProject(workspaceId, actorId, {
      name: String(options.name || doc.project.name || 'Imported project'),
      key: options.key || String(doc.project.key ?? ''),
      description: (doc.project.description as string) ?? undefined,
      icon: (doc.project.icon as string) ?? undefined,
      color: (doc.project.color as string) ?? undefined,
      visibility: doc.project.visibility === 'private' ? 'private' : 'public',
      withDefaults: false,
    });
    const projectId = String(project.id);

    const map = new Map<string, string>(options.seed ?? []);
    // The project itself is in the map, which the rows it contains rely on as
    // much as anything else does: a template targeting this project, and the
    // workspace importer putting the project tree back afterwards, both ask
    // the map what the document's project id became.
    if (doc.project.id) map.set(String(doc.project.id), projectId);
    const to = (id: unknown): string | null => (id ? map.get(String(id)) ?? null : null);
    /**
     * The same for a task that is here already. What the file names and does
     * not bring has nothing to say about it, and is not "none": a column that
     * has gone since would leave the task on no board.
     */
    const kept = (id: unknown): string | null | undefined => (id === null ? null : to(id) ?? undefined);
    const keptList = (raw: unknown, read: string[]): string[] | undefined => (read.length || !list(raw).length ? read : undefined);

    /** Write one row from the document under a fresh id. */
    const write = (entity: EntityName, row: Record<string, unknown>, extra: Record<string, unknown>, id = uid()): string => {
      if (row.id) map.set(String(row.id), id);
      const { id: _drop, created_at_iso: _iso, ...rest } = row;
      const patch: Record<string, unknown> = { ...rest, ...extra, workspace_id: workspaceId, project_id: projectId };
      // `undefined` in an override means "let the server decide" — an identifier
      // belongs to the project allocating it, not to the file it came from.
      for (const [key, value] of Object.entries(patch)) if (value === undefined) delete patch[key];
      writeEntity(entity, id, patch, opts());
      bump(COLLECTIONS[entity]);
      return id;
    };

    /** The file's own id for a row, where this very project wrote the file. One another project of the workspace wrote is read to have its work here as well. */
    const ownIds = (row: Record<string, unknown>): string[] => (merging && row.id && doc.project.id === projectId ? [String(row.id)] : []);
    /** Whether a row the file means has been carried into another project of this workspace. It is that project's now, and this file is not about it. */
    const wentAway = (table: 'tasks' | 'pages', ids: string[]): boolean =>
      ids.some((id) => !!get(`SELECT 1 FROM ${table} WHERE id = ? AND workspace_id = ? AND project_id IS NOT ?`, id, workspaceId, projectId));

    /** What a merge has found in one place, by its id and by what it says. Each is one row of the file's at most. */
    const places = new Map<string, Map<string, string[]>>();
    const taken = new Set<string>();
    /**
     * Write one unless the project has it already.
     *
     * `place` is the column that says where it hangs, `words` the ones that
     * say what it is. A row that is still here under the file's own id is that
     * row, whatever somebody has made of it since, and otherwise the one that
     * says the same. One for one: two hours booked alike are two. The rest is
     * added, so nothing in a file is passed over because something here only
     * looks like it. A page this project wrote into the file, and that has gone
     * to another one since, is that one's.
     */
    const elsewhere = new Set<string>();
    const add = (entity: EntityName, row: Record<string, unknown>, extra: Record<string, unknown>, place: string, words: string[]): void => {
      if (!merging) return void write(entity, row, extra);
      const said = (from: Record<string, unknown>): string => JSON.stringify(words.map((column) => String(from[column] ?? '')));
      const patch: Record<string, unknown> = { ...row, ...extra, project_id: projectId };
      const { table } = ENTITIES[entity];
      const key = `${table}.${place}.${String(patch[place])}`;
      if (!places.has(key)) {
        const found = new Map<string, string[]>();
        for (const one of live(table, `${place} = ?`, patch[place])) {
          // A page somebody keeps to themselves is not one the reader has.
          if (entity === 'page' && !pageIsVisible(actorId, one)) continue;
          for (const by of [String(one.id), said(one)]) found.set(by, [...found.get(by) ?? [], String(one.id)]);
        }
        places.set(key, found);
      }
      const there = places.get(key)!;
      const match = [...there.get(String(row.id)) ?? [], ...there.get(said(patch)) ?? []].find((id) => !taken.has(id));
      if (match) {
        taken.add(match);
        if (row.id) map.set(String(row.id), match);
      } else if (entity === 'page' && wentAway('pages', ownIds(row))) {
        elsewhere.add(String(row.id));
      } else write(entity, row, extra);
    };

    /**
     * And on a merge a row whose name is already in the project is *adopted*
     * rather than duplicated.
     *
     * Adopted, not overwritten: somebody merging a file into a live project
     * wants its tasks, not its opinion about what colour "In Progress" is.
     *
     * What several projects share is in this one too, after its own: a second
     * "Sprint 12" for this project alone would take its tasks out of the one
     * everybody runs.
     */
    const byName = (table: string, shared: Row[] = []): Map<string, string> =>
      merging
        ? new Map([...shared, ...live(table, 'project_id = ?', projectId)].map((row) => [nameKey(row.name as string), String(row.id)]))
        : new Map();
    const covering = (table: string, or = '0'): Row[] =>
      live(table, `workspace_id = ? AND project_id IS NULL AND (${coversProjectSql(table)} OR ${or})`, workspaceId, projectId, projectId);
    const holding = (column: string): string => `id IN (SELECT ${column} FROM tasks WHERE project_id = '${projectId}')`;

    const writeNamed = (entity: EntityName, existing: Map<string, string>, row: Record<string, unknown>, extra: Record<string, unknown>): string => {
      const match = existing.get(nameKey(String(row.name ?? '')));
      if (match) {
        if (row.id) map.set(String(row.id), match);
        return match;
      }
      const id = write(entity, row, extra);
      existing.set(nameKey(String(row.name ?? '')), id);
      return id;
    };

    /* ------------------------------------------------------------- rows */

    // A column the file brings into somebody else's project comes without the
    // roles it named and the things it asks for: who and what a column lets in
    // is the lead's and the admins' to say, and these writes are the server's own, so nothing below asks. A
    // project made here is the importer's.
    const setsRoles = maySetColumnRoles((project.lead_id as string) ?? null, actorId, isWorkspaceAdmin(workspaceId, actorId));
    const states = byName('states');
    for (const row of doc.states ?? []) writeNamed('state', states, row, setsRoles ? {} : { allowed_roles: [], needs: [] });
    // The project's own before the workspace's, where both have the word — and
    // the workspace's before a new one, merging or not: a "Bug" for this one
    // project beside everybody's is what merging them was for.
    const labels = new Map([
      ...live('labels', 'workspace_id = ? AND project_id IS NULL', workspaceId).filter((label) => labelApplies(label as unknown as Label, 'task'))
        .map((label) => [nameKey(String(label.name)), String(label.id)] as const),
      ...byName('labels'),
    ]);
    for (const row of doc.labels ?? []) writeNamed('label', labels, row, {});
    // `projects` cleared for the same reason the cycles' is, below.
    const fields = byName('custom_fields', covering('custom_fields'));
    for (const row of doc.fields ?? []) writeNamed('field', fields, row, { projects: [] });
    // `projects` is cleared: a cycle arriving into one project is that
    // project's, and carrying a list of ids from another instance would name
    // projects that do not exist here. The workspace importer puts the shared
    // ones back afterwards, once every project in the file exists.
    const cycles = byName('cycles', covering('cycles', holding('cycle_id')));
    for (const row of doc.cycles ?? []) writeNamed('cycle', cycles, row, { projects: [] });
    // `projects` cleared for the same reason the cycles' is.
    const modules = byName('modules', covering('modules', holding('module_id')));
    for (const row of doc.modules ?? []) writeNamed('module', modules, row, { lead_id: who(row.lead_id), projects: [] });

    // Only on a fresh project. A merge that repointed the target's default
    // state, or the column its arrivals go to, would change where every
    // *future* task lands, which is not something importing a file should
    // quietly decide.
    if (!merging && (doc.project.default_state_id || doc.project.arrival_state_id || doc.project.rule_channels)) {
      writeEntity('project', projectId, {
        default_state_id: to(doc.project.default_state_id), arrival_state_id: to(doc.project.arrival_state_id),
        rule_channels: doc.project.rule_channels ?? null,
      }, opts());
    }

    /* -------------------------------------------------------------- tasks */

    /** On a merge: what the project already has, by the identifier it carries. */
    const knownTasks = new Map((merging ? live('tasks', 'project_id = ?', projectId) : [])
      .filter((row) => row.identifier)
      .map((row) => [String(row.identifier).toLowerCase(), row]));
    /**
     * The id a task of the file has in this project.
     *
     * Made out of the two, so that reading the file again finds the task the
     * first reading made. The identifier cannot say so: a project gives its
     * own numbers, in its own order, and where one was missing in the file
     * every task after it is called what the one before it was.
     */
    const idHere = (row: Record<string, unknown>): string => {
      const hex = createHash('sha256').update(`${projectId}\n${String(row.id)}`).digest('hex');
      return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-');
    };
    const there = (id: unknown): Row | undefined => (merging && id ? live('tasks', 'id = ? AND project_id = ?', String(id), projectId)[0] : undefined);
    const known = (row: Record<string, unknown>): Row | undefined => {
      const same = there(row.id) ?? there(row.id && idHere(row));
      if (same || !row.identifier) return same;
      const called = knownTasks.get(String(row.identifier).toLowerCase());
      // A key and a number are said by any two projects. With another title it is another task, and is not written over.
      return called && !taken.has(String(called.id)) && nameKey(String(called.title ?? '')) === nameKey(String(row.title ?? '')) ? called : undefined;
    };
    let updated = 0;

    // Parents before children, so a sub-task's new parent id already exists.
    for (const row of inTreeOrder(doc.tasks ?? [])) {
      const patch: Record<string, unknown> = {
        state_id: to(row.state_id),
        parent_id: to(row.parent_id),
        cycle_id: to(row.cycle_id),
        module_id: to(row.module_id),
        labels: list(row.labels).map(to).filter(Boolean),
        assignees: whoList(row.assignees),
        // A document from before tasks had one says nothing about it, rather than "nobody".
        reviewer_id: row.reviewer_id === undefined ? undefined : who(row.reviewer_id),
        subscribers: whoList(row.subscribers),
        created_by: who(row.created_by) ?? actorId,
        // The meeting a task came out of is not in a project document, so the
        // id names an agenda point somewhere else — on this instance, in
        // another workspace, and every meeting there would then list a task
        // from here. Left as it was on a merge, absent on a new row.
        agenda_item_id: undefined,
        // Named after the round before it once every task has its new id, below.
        recurred_from: undefined,
        // The identifier is this project's to allocate; the number comes with it.
        number: undefined,
        identifier: undefined,
      };
      const match = known(row);
      if (match) {
        taken.add(String(match.id));
        // An update, so the row keeps its identifier, its number and its place
        // in whatever cycle the team has since put it in unless the file says
        // otherwise. Only what the document actually carries is written — and
        // where the task is, is not in there: the project and the workspace
        // the file names are the ones it was written in.
        const { id: _drop, created_at_iso: _iso, workspace_id: _ws, project_id: _p, ...rest } = row;
        const merged: Record<string, unknown> = {
          ...rest, ...patch,
          state_id: to(row.state_id) ?? undefined,
          parent_id: kept(row.parent_id), cycle_id: kept(row.cycle_id), module_id: kept(row.module_id),
          assignees: keptList(row.assignees, patch.assignees as string[]),
          reviewer_id: row.reviewer_id === null ? null : who(row.reviewer_id) ?? undefined,
          subscribers: keptList(row.subscribers, patch.subscribers as string[]),
          // Who wrote it down here, and since when it lies where it lies, is
          // not the file's to say.
          created_by: undefined, rule_id: undefined, state_since: undefined, touched_at: undefined,
        };
        // When it was finished goes with the column it is finished in.
        if (!merged.state_id || merged.state_id === match.state_id) delete merged.completed_at;
        for (const [key, value] of Object.entries(merged)) if (value === undefined) delete merged[key];
        writeEntity('task', String(match.id), merged, opts());
        map.set(String(row.id), String(match.id));
        updated++;
        continue;
      }
      // What was said about it and booked on it is left out with it, below.
      if (merging && wentAway('tasks', [...(row.id ? [idHere(row)] : []), ...ownIds(row)])) {
        elsewhere.add(String(row.id));
        continue;
      }
      // One that was deleted here comes back as itself.
      const id = write('task', row, patch, row.id ? idHere(row) : undefined);
      if (row.identifier) knownTasks.set(String(row.identifier).toLowerCase(), { id, title: row.title });
    }
    // A finished task that repeats and has no next one is given one within the
    // hour, so the next one that came along has to say that it is the next one.
    for (const row of doc.tasks ?? []) {
      const task = to(row.id);
      const round = to(row.recurred_from);
      if (task && round) writeEntity('task', task, { recurred_from: round }, opts());
    }

    /** Pages that were here already. They stay as somebody has left them. */
    const pagesHere = new Set(merging ? live('pages', 'project_id = ?', projectId).map((row) => String(row.id)) : []);
    for (const row of inTreeOrder(doc.pages ?? [])) {
      add('page', row, {
        parent_id: to(row.parent_id),
        created_by: who(row.created_by) ?? actorId,
        watchers: whoList(row.watchers),
        labels: list(row.labels).map(to).filter(Boolean),
        // The type the workspace import mapped by name, or the id as it was —
        // right for a project imported into the workspace it came from, and
        // folded to none by the write path for one that names another's.
        type_id: to(row.type_id) ?? row.type_id ?? null,
        // Named after the page it replaced once that page has a new id, below.
        superseded_by: null,
        // The version "Final" was said about stays behind: versions are not
        // carried, so the id would name another page's history.
        settled_version_id: null,
        settled_drift: 0,
      }, 'project_id', ['title', 'content']);
    }
    // A successor may come later in the tree than the page it replaced, so the
    // pointer is written once every page has its new id.
    for (const row of doc.pages ?? []) {
      const page = to(row.id);
      const successor = to(row.superseded_by);
      if (page && successor && !pagesHere.has(page)) writeEntity('page', page, { superseded_by: successor }, opts());
    }

    // After the pages they stand on, and before the comments that may be
    // pinned to them — a pin names its board by id, and that id is new here.
    for (const row of doc.artboards ?? []) {
      const page = to(row.page_id);
      if (!page) continue;
      add('artboard', row, { page_id: page, created_by: who(row.created_by) ?? actorId }, 'page_id', ['title', 'content']);
    }

    for (const row of doc.relations ?? []) {
      const from = to(row.task_id);
      const target_ = to(row.related_task_id);
      if (!from || !target_) continue;
      add('relation', row, { task_id: from, related_task_id: target_ }, 'task_id', ['related_task_id', 'kind']);
    }

    const asksForPeople = new Set((doc.fields ?? []).filter((field) => field.kind === 'person').map((field) => String(field.id)));
    for (const row of doc.field_values ?? []) {
      const task = to(row.task_id);
      const field = to(row.field_id);
      // An answer that is a person is matched as an assignee is.
      const value = row.value && asksForPeople.has(String(row.field_id)) ? who(row.value) : row.value;
      if (!task || !field || (row.value && !value)) continue;
      writeEntity('fieldValue', `${task}.${field}`, {
        workspace_id: workspaceId, project_id: projectId, task_id: task, field_id: field, value,
      }, opts());
      bump('field-values');
    }

    for (const row of doc.comments ?? []) {
      const task = to(row.task_id);
      const page = to(row.page_id);
      if (!task && !page) continue;
      add('comment', row, {
        task_id: task,
        page_id: page,
        parent_id: to(row.parent_id),
        anchor: repin(row.anchor, to),
        // Said by whoever imported it: a file cannot make somebody here say anything.
        author_id: actorId,
        // Who reacted is a set of ids from another instance; the emoji survive,
        // the attribution does not.
        reactions: {},
      }, task ? 'task_id' : 'page_id', ['body', 'parent_id']);
    }

    // On a merge the template that is there by that name is the one meant, as
    // for a state: reading a project's own export again is not a second copy.
    const templates = byName('templates', live('templates', 'workspace_id = ? AND project_id IS NULL', workspaceId));
    for (const row of doc.templates ?? []) {
      writeNamed('template', templates, row, {
        assignees: whoList(row.assignees),
        labels: list(row.labels).map(to).filter(Boolean),
        target_project_id: to(row.target_project_id),
        created_by: actorId,
      });
    }
    for (const row of doc.time_entries ?? []) {
      const user = who(row.user_id);
      if (elsewhere.has(String(row.task_id))) continue;
      if (!user) continue; // time belonging to nobody here is not time this instance can report on
      add('timeEntry', row, { task_id: to(row.task_id), user_id: user }, 'project_id', ['task_id', 'user_id', 'spent_on', 'minutes', 'note']);
    }

    // Conversations, and what was said in them. Only open channels are ever in
    // the document, so there is no membership to translate — which is just as
    // well: a member list from another instance names people who may not exist
    // here, and guessing would be inventing a room's guest list.
    for (const row of doc.channels ?? []) {
      // The one by that name that holds some of what was said in it. By the
      // name alone, another team's old conversation would be read out in the
      // room this one is talking in.
      const lines = (doc.messages ?? []).filter((message) => message.channel_id === row.id).map((message) => String(message.body ?? ''));
      const same = !merging ? undefined : live('channels', `project_id = ? AND kind = 'channel' AND is_private = 0 AND name = ?`, projectId, String(row.name ?? ''))
        .find((one) => one.id === row.id || !lines.length || live('messages', 'channel_id = ? AND body IN (SELECT value FROM json_each(?))', one.id, JSON.stringify(lines)).length > 0);
      if (same) {
        map.set(String(row.id), String(same.id));
        continue;
      }
      write('channel', row, {
        kind: 'channel',
        is_private: 0,
        members: [],
        created_by: who(row.created_by) ?? actorId,
        archived_at: undefined,
      });
    }
    for (const row of doc.messages ?? []) {
      const channel = to(row.channel_id);
      if (!channel) continue;
      add('message', row, {
        channel_id: channel,
        reply_to: to(row.reply_to),
        // The importer, as for comments; who reacted does not survive either.
        author_id: actorId,
        reactions: {},
      }, 'channel_id', ['body', 'reply_to']);
    }

    /* The plan as promised. Its `entries` are keyed by task id, so the keys
       are rewritten the way every other reference is; an entry for a task not
       in the file is dropped rather than left pointing at nothing. */
    for (const row of doc.baselines ?? []) {
      add('baseline', row, { entries: remapKeys(row.entries, to) }, 'project_id', ['name', 'taken_at']);
    }

    /* -------------------------------------------------------- who is on it */

    // A private project that arrived with nobody on it is a project its own
    // team cannot open. Only people this instance knows, for the same reason
    // assignees are: a membership row for a stranger grants nothing to anybody.
    for (const row of doc.members ?? []) {
      const user = who(row.user_id);
      if (!user) continue;
      if (get(`SELECT id FROM project_members WHERE project_id = ? AND user_id = ?`, projectId, user)) continue;
      write('projectMember', row, { user_id: user });
    }

    /* ----------------------------------------------- the rules and views */

    // Once everything one can name is here, and whoever is on a private
    // project is on it.
    let off: LeftOff[] = [];
    if (!options.rulesLater) {
      const remap = remapOf(to, who);
      const views = byName('views');
      for (const row of doc.views ?? []) {
        writeNamed('view', views, row, {
          team_id: to(row.team_id), owner_id: who(row.owner_id) ?? actorId, filters: remapFilters(filtersOf(row.filters), remap).value,
        });
      }
      if (!merging && to(doc.project.default_view_id)) {
        writeEntity('project', projectId, { default_view_id: to(doc.project.default_view_id) }, opts());
      }
      const carried = carryRules(doc.automations ?? [], {
        workspaceId, userId: actorId, projectId, remap, nameOf: calledIn(doc), skipSame: merging,
      });
      if (carried.count) bump('automations', carried.count);
      ({ off } = carried);
    }
    // Old work arriving. The rules that were here before it are asked now, so
    // that none of them announces it an hour later as work that is late.
    settleWork(projectId, { tasks: (doc.tasks ?? []).flatMap((row) => to(row.id) ?? []) });

    /* ---------------------------------------------------------- the files */

    const missingFiles = linkFiles(workspaceId, actorId, doc, options.restored);

    for (const row of doc.attachments ?? []) {
      const task = to(row.task_id);
      const page = to(row.page_id);
      const comment = to(row.comment_id);
      // The generic subject is remapped the same way and dropped the same way:
      // its id came from another instance, so without a new one it would point
      // at nothing. `to` answers `undefined` for a row the document did not
      // bring, which is why "no subject at all" is the test below rather than
      // "no `subject_id` in the file".
      const subject = to(row.subject_id);
      if (!task && !page && !comment && !subject) continue;
      // The hash is the identity of the bytes, so a surviving attachment keeps
      // the same URL it had on the instance it came from. One that did not
      // survive is left out rather than written as a paperclip onto a 404.
      const [hash] = hashesIn(row.url);
      if (!hash || missingFiles.includes(hash)) continue;
      add('attachment', row, {
        task_id: task, page_id: page, comment_id: comment,
        subject_kind: subject ? row.subject_kind : null, subject_id: subject ?? null,
        uploaded_by: who(row.uploaded_by) ?? actorId,
        // A thumbnail whose bytes did not come is dropped on its own; the
        // attachment is still there and still opens.
        thumb_url: hashesIn(row.thumb_url).every((one) => !missingFiles.includes(one)) ? row.thumb_url : null,
      }, task ? 'task_id' : page ? 'page_id' : comment ? 'comment_id' : 'subject_id', ['url', 'name']);
    }

    return {
      project: get<Row>(`SELECT * FROM projects WHERE id = ?`, projectId)!,
      counts,
      unmatched,
      updated,
      elsewhere: elsewhere.size,
      missingFiles: describeMissing(doc, missingFiles),
      off,
      map,
    };
  });
}

/**
 * Give this workspace a row for every blob the document refers to that it
 * already has or that arrived with the import, and report the rest.
 *
 * Storage is content-addressed, so "importing" a file that is already here is
 * a row, not a copy: the same picture in two workspaces is one blob and two
 * rows, which is what makes the permission check on `/files/:hash` — *is this
 * one of yours* — answerable at all.
 */
export function adoptFiles(
  workspaceId: string,
  actorId: string,
  wanted: Set<string>,
  described: Map<string, FileRef>,
  restored?: Set<string>,
): string[] {
  const missing: string[] = [];

  for (const hash of wanted) {
    if (get(`SELECT hash FROM files WHERE hash = ? AND workspace_id = ?`, hash, workspaceId)) continue;
    const said = described.get(hash);
    // Only bytes this request delivered: naming another workspace's hash must not hand its blob over.
    const arrived = restored?.has(hash) ?? false;
    if (!arrived) { missing.push(hash); continue; }
    const elsewhere = get<Row>(`SELECT * FROM files WHERE hash = ? LIMIT 1`, hash);
    run(
      `INSERT INTO files (hash, workspace_id, name, mime, size, width, height, storage, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      hash, workspaceId,
      // The document's name where it has one — the same bytes may have been
      // uploaded here under a name that means nothing to whoever sent the file.
      String(said?.name ?? elsewhere?.name ?? hash.slice(0, 12)),
      String(said?.mime ?? elsewhere?.mime ?? 'application/octet-stream'),
      Number(elsewhere?.size ?? said?.size ?? 0),
      elsewhere?.width ?? said?.width ?? null,
      elsewhere?.height ?? said?.height ?? null,
      String(elsewhere?.storage ?? activeStorageKind), actorId, Date.now(),
    );
  }
  return missing;
}

/** Everything a project document links to, however it links to it. */
export function hashesOf(doc: ProjectDoc): Set<string> {
  const wanted = new Set<string>((doc.files ?? []).map((file) => file.hash));
  collectHashes([doc.project], wanted);
  for (const section of [doc.tasks, doc.pages, doc.artboards ?? [], doc.comments, doc.templates, doc.messages ?? [], doc.attachments ?? []]) {
    collectHashes(section ?? [], wanted);
  }
  return wanted;
}

function linkFiles(workspaceId: string, actorId: string, doc: ProjectDoc, restored?: Set<string>): string[] {
  const wanted = hashesOf(doc);
  // A blob that arrived in the archive but that nothing in the document points
  // at is still this workspace's: it is what an inline image in a field this
  // version does not know about looks like.
  if (restored) for (const hash of restored) wanted.add(hash);
  return adoptFiles(workspaceId, actorId, wanted, new Map((doc.files ?? []).map((file) => [file.hash, file])), restored);
}

/** Missing hashes, as the names a person would recognise them by. */
function describeMissing(doc: ProjectDoc, hashes: string[]): string[] {
  const named = new Map((doc.files ?? []).map((file) => [file.hash, file.name]));
  return hashes.map((hash) => named.get(hash) ?? hash.slice(0, 12));
}

const list = (raw: unknown): string[] => {
  if (Array.isArray(raw)) return raw.map(String);
  try {
    const parsed = JSON.parse(String(raw ?? '[]'));
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
};

/**
 * What an id in the file means here: the row it was written as, or the person
 * it was matched to. Anything else has no counterpart, even an id that happens
 * to name something here — a file is never trusted with one.
 */
export const remapOf = (to: (id: unknown) => string | null, who: (id: unknown) => string | null): Remap =>
  (kind, id) => (kind === 'user' ? who(id) : to(id));

/** What the file says something outside it is called. */
export const calledIn = (doc: { people?: { id: string; name: string; email: string }[]; names?: Record<string, string> }) =>
  (kind: RefKind, id: string): string | undefined => {
    const name = kind === 'user' ? doc.people?.find((person) => person.id === id)?.name : doc.names?.[id];
    return typeof name === 'string' ? name.slice(0, 120) : undefined;
  };

/** A `{ id: value }` map whose *keys* are ids, rewritten to the new ones. */
function remapKeys(raw: unknown, to: (id: unknown) => string | null): Record<string, unknown> {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw); } catch { return {}; }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    const mapped = to(key);
    if (mapped) out[mapped] = value;
  }
  return out;
}

/** Rows sorted so that every parent comes before its children. */
export function inTreeOrder<T extends Record<string, unknown>>(rows: T[]): T[] {
  const known = new Set(rows.map((row) => String(row.id)));
  const byParent = new Map<string | null, T[]>();
  for (const row of rows) {
    const parent = row.parent_id && known.has(String(row.parent_id)) ? String(row.parent_id) : null;
    if (!byParent.has(parent)) byParent.set(parent, []);
    byParent.get(parent)!.push(row);
  }
  const out: T[] = [];
  const placed = new Set<T>();
  const walk = (parent: string | null): void => {
    for (const row of byParent.get(parent) ?? []) {
      if (placed.has(row)) continue;
      placed.add(row);
      out.push(row);
      walk(String(row.id));
    }
  };
  walk(null);
  // A parent cycle has no root: its rows come last, and the first of each arrives without its parent.
  for (const row of rows) {
    if (placed.has(row)) continue;
    placed.add(row);
    out.push(row);
    walk(String(row.id));
  }
  return out;
}
