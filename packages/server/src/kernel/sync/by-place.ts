/**
 * What a device is sent when the people who may see a thing change.
 *
 * A pull knows rows and not readers. Opening a private project, letting
 * somebody into it or taking them out moves one row, and the hundreds that hang
 * on it lie where they were: behind the cursor of whoever may see them now, and
 * in the mirror of whoever may not any more. The same goes for a task that is
 * carried into another project with everything said about it, and for a page
 * that becomes its author's alone.
 *
 * To more people: everything that hangs on it is sent out once more, by moving
 * its `seq`, as `by-role.ts` does for a role. To one person, who was let in,
 * nothing moves, because the others have it all: it is written down in
 * `opened_to`, and their pull alone brings what was there. To fewer: it is
 * written down in `closed_to`, for the people who had it or for everybody where
 * everybody did, and a pull that passes the place names to its reader what of it
 * they may not see now. So whoever never had it hears nothing, and neither does
 * whoever still does.
 *
 * Both say who and what by themselves and ask no other row, and what is true at
 * the time of the pull decides. A device may be back after somebody was taken
 * out and let in again, and after the trash was emptied in between. A project
 * that is deleted changes nothing here: its people stay on its list, and it is
 * theirs to put back.
 *
 * What hangs on what is `ABOVE`. A kind of row whose clause in `filterFor` asks
 * about another row has a line there; `by-place.test.ts` compares the device in
 * use with a new one over one of everything.
 */
import { ENTITIES, ENTITY_NAMES, GENERIC_SUBJECTS, PRODUCT_LINK_KINDS, type EntityName } from '@kolibri/shared';
import { all, beforeCommit, get, nextSeq, nextSeqs, run, type Row } from '../platform/db/index.ts';
import { parseIds, SCOPED_BY_LIST, type EntityRule } from '../write-path/repo.ts';

type Shape = { fields: readonly string[]; serverOnly?: readonly string[]; opensProject?: readonly string[] };
const has = (entity: EntityName, column: string): boolean => {
  const { fields, serverOnly = [] } = ENTITIES[entity] as Shape;
  return fields.includes(column) || serverOnly.includes(column);
};

/** What names a project and is not seen by it: the log is never mirrored, a notice is one person's, and a rate goes by role. */
const NOT_ITS: ReadonlySet<EntityName> = new Set<EntityName>(['activity', 'notification', 'rate']);
const inProject = (entity: EntityName): boolean => has(entity, 'project_id') && !NOT_ITS.has(entity);

/** The row whose readers are this row's readers, by the column that names it. A project comes with `project_id`. */
const ABOVE: Partial<Record<EntityName, Record<string, EntityName>>> = {
  comment: { task_id: 'task', page_id: 'page' },
  attachment: { task_id: 'task', page_id: 'page' },
  relation: { task_id: 'task' },
  artboard: { page_id: 'page' },
  share: { page_id: 'page' },
  budgetLine: { budget_id: 'budget' }, budgetActual: { budget_id: 'budget' }, budgetScenario: { budget_id: 'budget' },
  kpiTarget: { kpi_id: 'kpi' }, kpiReading: { kpi_id: 'kpi' },
  decisionOption: { decision_id: 'decision' }, decisionVote: { decision_id: 'decision' },
  message: { channel_id: 'channel' }, conversationMessage: { conversation_id: 'conversation' },
};

/** The kinds a row can hang on that says which by `subject_kind`. */
const SUBJECTS: Partial<Record<EntityName, readonly EntityName[]>> = { attachment: GENERIC_SUBJECTS, productLink: PRODUCT_LINK_KINDS };

const asTheirs = (table: string): string => `(${table}.access <> 'private' OR ${table}.created_by = ?2)`;

/**
 * What a thing asks of its reader, `?2`, besides the place it is in: a page can
 * be its author's alone in a project everybody can open. `filterFor` asks the
 * same. A vote has its voter in its id, and is told to nobody else where the
 * ballot is secret.
 */
export const ITS_OWN = {
  page: asTheirs,
  secret: asTheirs,
  channel: (table: string) => `(${table}.is_private = 0 OR EXISTS (SELECT 1 FROM json_each(${table}.members) WHERE json_each.value = ?2))`,
  decisionVote: (table: string) => `(${table}.voter_id = ?2 OR EXISTS (SELECT 1 FROM decisions b WHERE b.id = ${table}.decision_id AND b.visibility <> 'anonymous'))`,
} satisfies Partial<Record<EntityName, (table: string) => string>>;

/** The list of ids every condition here is about, as a parameter that may be named again and again. */
const ROOTS = 'SELECT value FROM json_each(?3)';

/** Everything there is, or without what is kept from a reader in there whether they are in it or not. */
type Which = 'all' | 'theirs';

/** That a row of this kind is one of these things of kind `root`, or hangs on one. Empty where it cannot. */
function below(which: Which, root: EntityName, entity: EntityName, table: string = ENTITIES[entity].table, depth = 0): string {
  if (entity === root) return `${table}.id IN (${ROOTS})`;
  const over = (column: string, above: EntityName, only = ''): string[] => {
    const inside = `up${depth}`;
    if (above === root) return [`(${only}${table}.${column} IN (${ROOTS}))`];
    const clause = below(which, root, above, inside, depth + 1);
    return clause ? [`(${only}${table}.${column} IN (SELECT ${inside}.id FROM ${ENTITIES[above].table} ${inside} WHERE ${clause}))`] : [];
  };
  const hangs = [
    ...(inProject(entity) ? over('project_id', 'project') : []),
    ...(root === 'project' && SCOPED_BY_LIST.has(entity) ? [`EXISTS (SELECT 1 FROM json_each(${table}.projects) WHERE json_each.value IN (${ROOTS}))`] : []),
    ...Object.entries(ABOVE[entity] ?? {}).flatMap(([column, above]) => over(column, above)),
    ...(SUBJECTS[entity] ?? []).flatMap((kind) => over('subject_id', kind, `${table}.subject_kind = '${kind}' AND `)),
  ].join(' OR ');
  return hangs && which === 'theirs' && entity in ITS_OWN ? `(${hangs}) AND ${ITS_OWN[entity as keyof typeof ITS_OWN](table)}` : hangs;
}

/** What hangs on a thing of each kind, by the kind of row: read once, because a pull asks it of every place it passes. */
const memo = new Map<string, [EntityName, string][]>();
export function hangingOn(root: EntityName, which: Which = 'all'): [EntityName, string][] {
  const known = memo.get(`${root}:${which}`);
  if (known) return known;
  const found = ENTITY_NAMES.flatMap((entity): [EntityName, string][] => {
    const clause = below(which, root, entity);
    return clause ? [[entity, clause]] : [];
  });
  memo.set(`${root}:${which}`, found);
  return found;
}

/** Move rows past every cursor, deleted ones too: a tombstone holds everything the row did. A number each, because a pull pages by it, and in the order they had. */
export function sendAgain(entity: EntityName, where: string, ...params: unknown[]): void {
  const { table } = ENTITIES[entity];
  const ids = all<Row>(`SELECT ${table}.id FROM ${table} WHERE ${where} ORDER BY ${table}.seq`, ...params).map((row) => row.id);
  if (!ids.length) return;
  run(`UPDATE ${table} SET seq = ? + again.key FROM json_each(?) again WHERE ${table}.id = again.value`, nextSeqs(ids.length), JSON.stringify(ids));
}

/** It and everything that hangs on it, once more. */
function open(root: EntityName, id: string): void {
  // The numbers are `filterFor`'s, so that the conditions fit both; the first two are not asked for here.
  for (const [entity, clause] of hangingOn(root)) sendAgain(entity, clause, null, null, JSON.stringify([id]));
}

/** How many rows of a kind a page of a pull holds, and how many of all kinds one that brings what was opened to somebody. */
export const PAGE_SIZE = 2000;

/**
 * To one person, who was let into it. The rows stay where they are, and what is
 * written after this reaches them like everybody. A line for every page of what
 * is there now, or a pull that passed the place would bring all of it at once.
 */
function openTo(userId: string, root: EntityName, id: string, workspaceId: unknown): void {
  const seqs = hangingOn(root).flatMap(([entity, clause]) => {
    const { table } = ENTITIES[entity];
    return all<Row>(`SELECT ${table}.seq FROM ${table} WHERE ${clause}`, null, null, JSON.stringify([id])).map((row) => Number(row.seq));
  }).sort((a, b) => a - b);
  // Between two numbers and never inside one, because several rows may share it.
  const ends = [...new Set(seqs.filter((_, at) => (at + 1) % PAGE_SIZE === 0 || at === seqs.length - 1))];
  run(`DELETE FROM opened_to WHERE user_id = ? AND entity = ? AND row_id = ?`, userId, root, id);
  ends.forEach((until, at) => run(
    `INSERT INTO opened_to (user_id, entity, row_id, workspace_id, after, until, seq) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    userId, root, id, workspaceId, at ? ends[at - 1] : 0, until, nextSeq(),
  ));
}

export interface Opened { entity: EntityName; id: string; after: number; until: number; seq: number }

/** What this person was let into between two cursors, a page of it to a line. */
export const openedTo = (workspaceId: string, userId: string, since: number, upto: number): Opened[] => all<Opened>(
  `SELECT entity, row_id AS id, after, until, seq FROM opened_to
    WHERE user_id = ? AND workspace_id = ? AND seq > ? AND seq <= ? ORDER BY seq`, userId, workspaceId, since, upto,
);

/** Everybody, where everybody had it. */
const EVERYBODY = '';

function close(userId: string, root: EntityName, id: string, workspaceId: unknown, seq = nextSeq()): void {
  if (!workspaceId) return;
  run(
    `INSERT INTO closed_to (user_id, entity, row_id, workspace_id, seq) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (entity, row_id, user_id) DO UPDATE SET workspace_id = excluded.workspace_id, seq = max(seq, excluded.seq)`,
    userId, root, id, workspaceId, seq,
  );
}

/** The things this person has lost sight of between two cursors, alone or with everybody. */
export function closedTo(workspaceId: string, userId: string, since: number, upto: number): Map<EntityName, string[]> {
  const out = new Map<EntityName, string[]>();
  for (const { entity, id } of all<{ entity: EntityName; id: string }>(
    `SELECT DISTINCT entity, row_id AS id FROM closed_to WHERE workspace_id = ? AND user_id IN (?, ?) AND seq > ? AND seq <= ?`,
    workspaceId, userId, EVERYBODY, since, upto,
  )) out.set(entity, [...(out.get(entity) ?? []), id]);
  return out;
}

const isPublic = (projectId: unknown): boolean => get<Row>(`SELECT visibility FROM projects WHERE id = ?`, projectId)?.visibility === 'public';

/** The columns that say who sees a row, whichever of them it has. */
const SEEN_BY = ['project_id', 'projects', 'access', 'is_private', 'members', 'visibility'] as const;

/** The projects a row is in, any of which will do. In none it is the whole workspace's. */
function placesOf(entity: EntityName, row: Row): string[] {
  const listed = SCOPED_BY_LIST.has(entity) ? parseIds(row.projects) : [];
  return listed.length ? listed : row.project_id ? [String(row.project_id)] : [];
}

/** The people a row is for besides the place it is in, where it says so: `ITS_OWN`, over a row somebody holds. */
function namedIn(entity: EntityName, row: Row): string[] | null {
  if (entity === 'mailbox') return row.access === 'workspace' ? null : parseIds(row.members);
  return row.access === 'private' ? [String(row.created_by)] : Number(row.is_private) ? parseIds(row.members) : null;
}

/** Who sees it, or null where that is everybody a role lets have such a thing. */
function readersOf(entity: EntityName, row: Row): string[] | null {
  const places = entity === 'project' ? [String(row.id)] : placesOf(entity, row);
  const isOpen = entity === 'project' ? row.visibility === 'public' : !places.length || places.some(isPublic);
  const inside = isOpen ? null : all<Row>(
    `SELECT DISTINCT user_id FROM project_members WHERE project_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL`, JSON.stringify(places),
  ).map((row) => String(row.user_id));
  const named = namedIn(entity, row);
  return named && inside ? named.filter((id) => inside.includes(id)) : named ?? inside;
}

/**
 * A thing that is not where it was, for those who have lost that place already
 * and whose device has not heard of it yet: their line names the project, and
 * what was carried out of it does not hang there any more. So it gets a line of
 * its own, as old as theirs.
 */
function handDown(entity: EntityName, before: Row): void {
  const named = namedIn(entity, before);
  for (const { user_id: who, seq } of all<Row>(
    `SELECT user_id, seq FROM closed_to WHERE entity = 'project' AND row_id IN (SELECT value FROM json_each(?))`, JSON.stringify(placesOf(entity, before)),
  )) {
    const had = !named ? [String(who)] : who === EVERYBODY ? named : named.filter((id) => id === who);
    for (const id of had) close(id, entity, String(before.id), before.workspace_id, Number(seq));
  }
}

/**
 * A project that is emptied out of the trash, for whoever had it until then.
 * What was in it goes the same way and each row says so itself. A budget that
 * covers another project as well stays, and is only that one's people's now.
 */
export function goesForGood(project: Row): void {
  for (const who of readersOf('project', project) ?? [EVERYBODY]) close(who, 'project', String(project.id), project.workspace_id);
}

export const byPlaceRules = {
  entities: ENTITY_NAMES.filter((entity) => entity === 'project' || entity === 'mailbox' || inProject(entity)),

  effects(entity, row, before, changed) {
    const id = String(row.id);
    if (entity === 'projectMember') {
      const [was, is] = [!!before && !before.deleted_at, !row.deleted_at];
      if (was && is && before!.user_id === row.user_id && before!.project_id === row.project_id) return;
      if (is && !isPublic(row.project_id)) openTo(String(row.user_id), 'project', String(row.project_id), row.workspace_id);
      if (was && !isPublic(before!.project_id)) close(String(before!.user_id), 'project', String(before!.project_id), before!.workspace_id);
      return;
    }

    // `filterFor` sends nothing that was said in one that is in the trash, so whoever came in meanwhile has the rest of it and not that.
    if (before?.deleted_at && !row.deleted_at && (entity === 'channel' || entity === 'conversation')) beforeCommit(`open:${entity}:${id}`, () => open(entity, id));

    if (!before || !SEEN_BY.some((column) => changed[column] !== undefined && before[column] !== row[column])) return;
    const [had, have] = [readersOf(entity, before), readersOf(entity, row)];
    const moved = SEEN_BY.some((column) => column !== 'members' && before[column] !== row[column]);
    // At the end of the transaction and once: a task may be carried twice in one.
    if (had && moved) beforeCommit(`open:${entity}:${id}`, () => open(entity, id));
    else if (had) for (const who of have ?? []) if (!had.includes(who)) openTo(who, entity, id, row.workspace_id);
    if (have) {
      for (const who of had ? had.filter((one) => !have.includes(one)) : [EVERYBODY]) close(who, entity, id, row.workspace_id);
      if (had) handDown(entity, before);
    }

    // A project somebody may not open is not named to them, so the rows that name this one read differently now.
    if (entity === 'project') {
      for (const name of ENTITY_NAMES) {
        for (const column of (ENTITIES[name] as Shape).opensProject ?? []) sendAgain(name, `${column} = ?`, row.id);
      }
    }
  },
} satisfies EntityRule;
