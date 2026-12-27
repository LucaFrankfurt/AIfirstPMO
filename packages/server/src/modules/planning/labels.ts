/**
 * One label where there were ten.
 *
 * Every project brought its own "Bug", "Feature", "Improvement" and
 * "Documentation". Ten projects in, a filter offers "Bug" ten times and finds
 * one project's bugs with each, a rule about a label has to be written ten
 * times, and a report counts ten words. So labels of the same name can become
 * one for the whole workspace, and everything that wore one wears that.
 *
 * It is written quietly. Nobody did anything to those tasks: no message, no
 * rule, no line in their history, and they do not count as changed today.
 * What was changed is kept, so that all of it can be taken back.
 *
 * What a *rule* says about a label is not this module's to read, so the route
 * hands in how that is done. See `routes/labels.ts`.
 */
import { labelApplies, nameKey, type Label, type LabelScope } from '@kolibri/shared';
import { all, get, run, tx, type Row } from '../../kernel/platform/db/index.ts';
import { badRequest, forbidden, notFound } from '../../kernel/platform/http.ts';
import { uid } from '../../kernel/platform/ids.ts';
import { serverClock } from '../../kernel/write-path/bootstrap.ts';
import {
  canSeeProject, deleteEntity, isWorkspaceAdmin, pageIsVisible, parseIds, writeEntity, type WriteOpts,
} from '../../kernel/write-path/repo.ts';

/** What a rule, a saved view or a template held, before and after. */
export interface RefChange {
  entity: 'automation' | 'view' | 'template';
  id: string;
  before: unknown;
  after: unknown;
}

/** Everything that names a label and is not a task or a page, handed in by whoever may read it. */
export interface LabelRefs {
  replace: (to: (label: string) => string, opts: QuietWrite) => RefChange[];
  /** The way it was; or, where somebody has changed or written it since, only the label put back. */
  putBack: (changes: RefChange[], apart: { label: string; own: (projectId: string) => string; parts: string[]; open: string[]; made: boolean }, opts: QuietWrite) => void;
  names: (label: string) => boolean;
  /** Each with the labels it names. */
  all: () => { entity: RefChange['entity']; row: Row; ids: string[] }[];
}
type QuietWrite = Omit<WriteOpts, 'hlc' | 'workspaceId'>;

export interface LabelGroup {
  /** The name without case and accents: what the caller hands back to say which. */
  key: string;
  name: string;
  color: string;
  /** Every label that becomes this one. */
  labels: string[];
  /** Whether the whole workspace has one by this name already. */
  shared: boolean;
  projects: { id: string; name: string }[];
  tasks: number;
  pages: number;
  /** Rules and buttons. A label only one of these names is in use as well. */
  rules: number;
  views: number;
  templates: number;
}

const HISTORY = 30 * 86_400_000;
const WEARERS = [['task', 'tasks'], ['page', 'pages']] as const;

/** Rows of this workspace wearing any label at all, the ones in the trash included: they come back with it. */
const wearers = (table: 'tasks' | 'pages', workspaceId: string): Row[] => all<Row>(
  `SELECT id, project_id, labels, updated_at, deleted_at FROM ${table} WHERE workspace_id = ? AND labels <> '[]' AND labels <> ''`, workspaceId,
);

/**
 * The labels one person may merge, by name.
 *
 * Those of the projects they can open. A private project's stay as they are
 * until somebody inside it asks, and nothing here says that there is one.
 */
function groupsFor(workspaceId: string, userId: string, refs: LabelRefs): { group: LabelGroup; rows: Row[]; uses: Map<string, number> }[] {
  const names = new Map<string, string | null>();
  const open = (projectId: string): boolean => {
    if (!names.has(projectId)) {
      const project = get<Row>(`SELECT name FROM projects WHERE id = ? AND deleted_at IS NULL`, projectId);
      names.set(projectId, project && canSeeProject(userId, projectId) ? String(project.name) : null);
    }
    return names.get(projectId) !== null;
  };
  const byName = new Map<string, Row[]>();
  for (const row of all<Row>(`SELECT * FROM labels WHERE workspace_id = ? AND deleted_at IS NULL ORDER BY created_at, id`, workspaceId)) {
    const key = nameKey(String(row.name));
    if (!key || (row.project_id && !open(String(row.project_id)))) continue;
    byName.set(key, [...(byName.get(key) ?? []), row]);
  }

  const worn = { tasks: new Map<string, Set<string>>(), pages: new Map<string, Set<string>>() };
  for (const [, table] of WEARERS) {
    for (const row of wearers(table, workspaceId)) {
      // Counted for whoever asks: one more page than they can find is somebody's own.
      if (row.deleted_at || (row.project_id && !open(String(row.project_id))) || (table === 'pages' && !pageIsVisible(userId, get<Row>(`SELECT * FROM pages WHERE id = ?`, row.id)!))) continue;
      for (const id of parseIds(row.labels)) worn[table].set(id, (worn[table].get(id) ?? new Set()).add(String(row.id)));
    }
  }
  // The same goes for a rule of a project they cannot open, and for a view somebody keeps to themselves.
  const named = refs.all().filter(({ entity, row }) => (!row.project_id || open(String(row.project_id)))
    && !(entity === 'template' && row.archived) && !(entity === 'view' && !row.shared && row.owner_id !== userId));
  const naming = (entity: RefChange['entity'], rows: Row[]): number =>
    named.filter((ref) => ref.entity === entity && rows.some((row) => ref.ids.includes(String(row.id)))).length;
  const count = (table: 'tasks' | 'pages', rows: Row[]): number => new Set(rows.flatMap((row) => [...worn[table].get(String(row.id)) ?? []])).size;

  return [...byName].filter(([, rows]) => rows.length > 1).map(([key, rows]) => {
    const uses = new Map(rows.map((row) => [String(row.id), count('tasks', [row]) + count('pages', [row])]));
    const shared = rows.filter((row) => !row.project_id);
    return {
      rows, uses,
      group: {
        key,
        // The workspace's own word for it where it has one, otherwise the one most used.
        name: String(mostUsed(shared.length ? shared : rows, uses).name),
        color: commonest(rows, uses),
        labels: rows.map((row) => String(row.id)),
        shared: shared.length > 0,
        projects: [...new Set(rows.flatMap((row) => (row.project_id ? [String(row.project_id)] : [])))].map((id) => ({ id, name: names.get(id)! })),
        tasks: count('tasks', rows),
        pages: count('pages', rows),
        rules: naming('automation', rows),
        views: naming('view', rows),
        templates: naming('template', rows),
      },
    };
  }).sort((a, b) => b.group.labels.length - a.group.labels.length || (a.group.key < b.group.key ? -1 : 1));
}

const mostUsed = (rows: Row[], uses: Map<string, number>): Row =>
  rows.reduce((best, row) => (uses.get(String(row.id))! > uses.get(String(best.id))! ? row : best));

/** The colour most of the work already shows, or most of the labels where nothing wears any. */
function commonest(rows: Row[], uses: Map<string, number>): string {
  const votes = new Map<string, number>();
  for (const row of rows) votes.set(String(row.color), (votes.get(String(row.color)) ?? 0) + (uses.get(String(row.id)) ?? 0) + 0.001);
  return [...votes].reduce((best, entry) => (entry[1] > best[1] ? entry : best))[0];
}

/** Offered on everything any of them was offered on: a merge takes a label away from nobody. */
function scopeOfAll(rows: Row[]): LabelScope {
  const on = (what: 'task' | 'page') => rows.some((row) => labelApplies(row as unknown as Label, what));
  return on('task') && on('page') ? 'all' : on('task') ? 'tasks' : 'pages';
}

export const labelGroups = (workspaceId: string, userId: string, refs: LabelRefs): LabelGroup[] => groupsFor(workspaceId, userId, refs).map(({ group }) => group);

/* ----------------------------------------------------------------- merging */

type Worn = Record<string, string[]>;

interface Merged {
  into: string;
  /** Made by the merge, and so gone again with it. */
  made: boolean;
  /** What the merge had an existing label of the workspace say, and what it said before. */
  was: Record<string, unknown> | null;
  says: Record<string, unknown>;
  from: string[];
  tasks: Worn;
  pages: Worn;
  refs: RefChange[];
}

export interface MergeResult {
  id: string;
  /** How many labels went, and into how many. */
  labels: number;
  into: number;
  tasks: number;
  pages: number;
}

export function mergeLabels(workspaceId: string, userId: string, wanted: { names?: string[]; ids?: string[] }, refs: LabelRefs): MergeResult {
  const keys = new Set((wanted.names ?? []).map(nameKey));
  const ids = new Set(wanted.ids ?? []);
  if (!keys.size && !ids.size) throw badRequest('Say which labels to merge, by `names` or by `ids`');
  return tx(() => {
    const quiet: QuietWrite = { actorId: userId, system: true, silent: true, cause: { door: 'cascade' } };
    const opts = (): WriteOpts => ({ ...quiet, workspaceId, hlc: serverClock.now() });
    const chosen = groupsFor(workspaceId, userId, refs).filter(({ group }) => keys.has(group.key) || group.labels.some((id) => ids.has(id)));
    if (!chosen.length) throw notFound('There are no labels of the same name to merge');

    const merged = chosen.map(({ group, rows, uses }): Merged => {
      const shared = rows.filter((row) => !row.project_id);
      const kept = shared.length ? mostUsed(shared, uses) : null;
      const into = kept ? String(kept.id) : uid();
      const says = {
        color: group.color,
        applies_to: scopeOfAll(rows),
        description: rows.map((row) => row.description).find(Boolean) ?? null,
      };
      writeEntity('label', into, kept ? says : { workspace_id: workspaceId, project_id: null, name: group.name, ...says }, { ...opts(), silent: false });
      const from = group.labels.filter((id) => id !== into);
      const gone = new Set(from);
      const to = (id: string): string => (gone.has(id) ? into : id);
      const out: Merged = {
        into, made: !kept, from, says, tasks: {}, pages: {},
        was: kept && Object.fromEntries(Object.keys(says).map((field) => [field, kept[field] ?? null])),
        refs: refs.replace(to, quiet),
      };
      for (const [entity, table] of WEARERS) {
        for (const row of wearers(table, workspaceId)) {
          const before = parseIds(row.labels);
          if (!before.some((id) => gone.has(id))) continue;
          wear(entity, table, row, [...new Set(before.map(to))], opts());
          out[table][String(row.id)] = before;
        }
      }
      for (const id of from) deleteEntity('label', id, { ...opts(), silent: false });
      return out;
    });

    const id = uid();
    run(`DELETE FROM label_merges WHERE workspace_id = ? AND created_at < ?`, workspaceId, Date.now() - HISTORY);
    run(
      `INSERT INTO label_merges (id, workspace_id, actor_id, snapshot, created_at) VALUES (?, ?, ?, ?, ?)`,
      id, workspaceId, userId, JSON.stringify(merged), Date.now(),
    );
    // The numbers of the preview, and not of everything it touched: the difference would be what they may not open.
    const total = (what: 'tasks' | 'pages') => chosen.reduce((sum, { group }) => sum + group[what], 0);
    return { id, labels: merged.reduce((sum, one) => sum + one.from.length, 0), into: merged.length, tasks: total('tasks'), pages: total('pages') };
  });
}

/**
 * Give a row other labels without anybody having touched it.
 *
 * Through the write path, so every device hears of it, and with `updated_at`
 * put back: a list sorted by "changed lately" is not to begin with two hundred
 * tasks nobody opened. One in the trash is written directly, because the write
 * path reads any write to a deleted row as bringing it back.
 */
function wear(entity: 'task' | 'page', table: 'tasks' | 'pages', row: Row, labels: string[], opts: WriteOpts): void {
  if (row.deleted_at) {
    run(`UPDATE ${table} SET labels = ? WHERE id = ?`, JSON.stringify(labels), row.id);
    return;
  }
  writeEntity(entity, String(row.id), { labels }, opts);
  run(`UPDATE ${table} SET updated_at = ? WHERE id = ?`, row.updated_at, row.id);
}

/* ----------------------------------------------------------------- undoing */

const mergeFor = (workspaceId: string, userId: string, id?: string): Row | undefined => all<Row>(
  `SELECT * FROM label_merges WHERE workspace_id = ? AND undone_at IS NULL AND created_at > ? ORDER BY created_at DESC, rowid DESC`, workspaceId, Date.now() - HISTORY,
).filter((row) => row.actor_id === userId || isWorkspaceAdmin(workspaceId, userId)).find((row) => !id || row.id === id);

/** The latest merge this person may still take back. */
export function lastMerge(workspaceId: string, userId: string): { id: string; at: number; labels: number } | null {
  const row = mergeFor(workspaceId, userId);
  if (!row) return null;
  const merged = JSON.parse(String(row.snapshot)) as Merged[];
  return { id: String(row.id), at: Number(row.created_at), labels: merged.reduce((sum, one) => sum + one.from.length, 0) };
}

/**
 * Take a merge back.
 *
 * Not "write back what each task held": people go on labelling, and that is
 * theirs. Wherever the one label is worn now, the project's own takes its
 * place again — the one the task had, or for a task labelled since, the one
 * its project has by that name. The one label goes when nothing is left
 * wearing it, and stays when something is: a task in a project that never had
 * one of its own.
 */
export function undoMerge(workspaceId: string, userId: string, id: string, refs: LabelRefs): { labels: number; left: string[] } {
  return tx(() => {
    const row = mergeFor(workspaceId, userId, id);
    if (!row) {
      if (get(`SELECT 1 FROM label_merges WHERE id = ? AND workspace_id = ? AND undone_at IS NULL`, id, workspaceId)) {
        throw forbidden('Only whoever merged them or an administrator can take it back');
      }
      throw notFound('There is no such merge to take back');
    }
    const quiet: QuietWrite = { actorId: userId, system: true, silent: true, cause: { door: 'cascade' } };
    const opts = (): WriteOpts => ({ ...quiet, workspaceId, hlc: serverClock.now() });
    const left: string[] = [];
    let labels = 0;
    // Backwards, in case one name was merged by the same press twice over.
    for (const one of (JSON.parse(String(row.snapshot)) as Merged[]).reverse()) {
      const back = new Map<string, Row>();
      for (const from of one.from) {
        const label = get<Row>(`SELECT * FROM labels WHERE id = ?`, from);
        // The trash was emptied since: what wore it goes on with the one there is.
        if (!label) continue;
        writeEntity('label', from, { name: label.name }, { ...opts(), silent: false });
        back.set(from, label);
        labels++;
      }
      const own = (projectId: string): string => [...back].find(([, label]) => label.project_id === projectId)?.[0] ?? one.into;
      const fits = (label: string, projectId: unknown): boolean => {
        const its = back.get(label);
        return label === one.into ? !one.made : !!its && (!its.project_id || its.project_id === projectId);
      };
      for (const [entity, table] of WEARERS) {
        for (const wearer of wearers(table, workspaceId)) {
          const now = parseIds(wearer.labels);
          const before = one[table][String(wearer.id)];
          if (!now.includes(one.into) || (!before && !one.made)) continue;
          const had = (before ?? []).filter((label) => fits(label, wearer.project_id));
          const next = [...new Set(now.flatMap((label) => (label !== one.into ? [label] : had.length ? had : [own(String(wearer.project_id ?? ''))])))];
          if (next.join() !== now.join()) wear(entity, table, wearer, next, opts());
        }
      }
      const worn = WEARERS.some(([, table]) => wearers(table, workspaceId).some((wearer) => !wearer.deleted_at && parseIds(wearer.labels).includes(one.into)));
      // What is about no project in particular asks after all of them, but never
      // names one of a private project to people who cannot open it.
      const known = [...back].filter(([, label]) => !label.project_id
        || get(`SELECT 1 FROM projects WHERE id = ? AND visibility = 'public'`, label.project_id)).map(([from]) => from);
      refs.putBack(one.refs, {
        label: one.into, own, parts: [...back.keys()], open: worn || !known.length ? [one.into, ...known] : known, made: one.made,
      }, quiet);

      const kept = get<Row>(`SELECT * FROM labels WHERE id = ? AND deleted_at IS NULL`, one.into);
      if (!kept) continue;
      if (!one.made) {
        // A colour somebody has chosen since is theirs, not the merge's.
        const still = Object.entries(one.was ?? {}).filter(([field]) => (kept[field] ?? null) === one.says[field]);
        if (still.length) writeEntity('label', one.into, Object.fromEntries(still), { ...opts(), silent: false });
        continue;
      }
      if (worn || refs.names(one.into)) left.push(String(kept.name));
      else deleteEntity('label', one.into, { ...opts(), silent: false });
    }
    run(`UPDATE label_merges SET undone_at = ? WHERE id = ?`, Date.now(), id);
    return { labels, left };
  });
}
