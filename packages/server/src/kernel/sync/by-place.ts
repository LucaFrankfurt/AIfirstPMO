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
 * its `seq`, as `by-role.ts` does for a role. To fewer: it is written down that
 * it happened, in `withdrawn`, and a pull that passes the place names to each
 * reader what of it they may not see. Nothing is written for each person or for
 * each row, and whoever may still see it hears nothing.
 *
 * What hangs on what is `above`. A kind of row whose clause in `filterFor` asks
 * about another row has a line there; `by-place.test.ts` compares the device in
 * use with a new one over one of everything.
 */
import { ENTITIES, ENTITY_NAMES, GENERIC_SUBJECTS, PRODUCT_LINK_KINDS, type EntityName } from '@kolibri/shared';
import { all, beforeCommit, get, nextSeq, nextSeqs, run, type Row } from '../platform/db/index.ts';
import { parseIds, type EntityRule } from '../write-path/repo.ts';

type Shape = { fields: readonly string[]; serverOnly?: readonly string[]; opensProject?: readonly string[] };
const has = (entity: EntityName, column: string): boolean => {
  const { fields, serverOnly = [] } = ENTITIES[entity] as Shape;
  return fields.includes(column) || serverOnly.includes(column);
};

/** Whose list of projects says who sees it. A point of an agenda has one too, and goes to every member. */
const LISTED: ReadonlySet<EntityName> = new Set<EntityName>(['cycle', 'module', 'field', 'budget', 'kpi']);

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

/** The list of ids every condition here is about, as a parameter that may be named again and again. */
const ROOTS = 'SELECT value FROM json_each(?3)';

/** That a row of this kind is one of these things of kind `root`, or hangs on one. Empty where it cannot. */
function below(root: EntityName, entity: EntityName, table: string = ENTITIES[entity].table, depth = 0): string {
  if (entity === root) return `${table}.id IN (${ROOTS})`;
  const over = (column: string, above: EntityName, only = ''): string[] => {
    const inside = `up${depth}`;
    if (above === root) return [`(${only}${table}.${column} IN (${ROOTS}))`];
    const clause = below(root, above, inside, depth + 1);
    return clause ? [`(${only}${table}.${column} IN (SELECT ${inside}.id FROM ${ENTITIES[above].table} ${inside} WHERE ${clause}))`] : [];
  };
  return [
    ...(inProject(entity) ? over('project_id', 'project') : []),
    ...(root === 'project' && LISTED.has(entity) ? [`EXISTS (SELECT 1 FROM json_each(${table}.projects) WHERE json_each.value IN (${ROOTS}))`] : []),
    ...Object.entries(ABOVE[entity] ?? {}).flatMap(([column, above]) => over(column, above)),
    ...(SUBJECTS[entity] ?? []).flatMap((kind) => over('subject_id', kind, `${table}.subject_kind = '${kind}' AND `)),
  ].join(' OR ');
}

/** What hangs on a thing of each kind, by the kind of row: read once, because a pull asks it of every place it passes. */
const memo = new Map<EntityName, [EntityName, string][]>();
export function hangingOn(root: EntityName): [EntityName, string][] {
  const known = memo.get(root);
  if (known) return known;
  const found = ENTITY_NAMES.flatMap((entity): [EntityName, string][] => {
    const clause = below(root, entity);
    return clause ? [[entity, clause]] : [];
  });
  memo.set(root, found);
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

function close(root: EntityName, id: string, workspaceId: unknown): void {
  if (!workspaceId) return;
  run(
    `INSERT INTO withdrawn (entity, row_id, workspace_id, seq) VALUES (?, ?, ?, ?)
     ON CONFLICT (entity, row_id) DO UPDATE SET workspace_id = excluded.workspace_id, seq = excluded.seq`,
    root, id, workspaceId, nextSeq(),
  );
}

/** The things somebody has lost sight of between two cursors: closed to them with others, or by being taken out of a project themselves. */
export function withdrawnFrom(workspaceId: string, userId: string, since: number, upto: number): Map<EntityName, string[]> {
  const out = new Map<EntityName, string[]>();
  for (const { entity, id } of all<{ entity: EntityName; id: string }>(
    `SELECT entity, row_id AS id FROM withdrawn WHERE workspace_id = ?1 AND seq > ?3 AND seq <= ?4
     UNION
     SELECT 'project', project_id FROM project_members WHERE workspace_id = ?1 AND user_id = ?2 AND deleted_at IS NOT NULL AND seq > ?3 AND seq <= ?4`,
    workspaceId, userId, since, upto,
  )) out.set(entity, [...(out.get(entity) ?? []), id]);
  return out;
}

const isPublic = (projectId: unknown): boolean => !projectId || get<Row>(`SELECT visibility FROM projects WHERE id = ?`, projectId)?.visibility === 'public';

/** The columns that say who sees a row, whichever of them it has. */
const SEEN_BY = ['project_id', 'projects', 'access', 'is_private', 'members', 'visibility'] as const;

/** Whether it goes to everybody a role lets have such a thing. */
function isOpen(entity: EntityName, row: Row): boolean {
  if (entity === 'project') return row.visibility === 'public';
  const listed = LISTED.has(entity) ? parseIds(row.projects) : [];
  if (entity === 'mailbox') return row.access === 'workspace';
  return (listed.length ? listed.some(isPublic) : isPublic(row.project_id)) && row.access !== 'private' && !Number(row.is_private);
}

/** Who is named in it, where that decides. */
const namedIn = (entity: EntityName, row: Row): string[] => (entity === 'channel' || entity === 'mailbox' ? parseIds(row.members) : []);

export const byPlaceRules = {
  entities: ENTITY_NAMES.filter((entity) => entity === 'project' || entity === 'mailbox' || inProject(entity)),

  effects(entity, row, before, changed) {
    // At the end of the transaction and once: a project that is read in lets twenty people in, and each of them is this question.
    const sendBelow = (root: EntityName, id: string) => beforeCommit(`open:${root}:${id}`, () => open(root, id));

    if (entity === 'projectMember') {
      const [was, is] = [!!before && !before.deleted_at, !row.deleted_at];
      const same = was && is && before!.user_id === row.user_id && before!.project_id === row.project_id;
      if (is && !same && !isPublic(row.project_id)) sendBelow('project', String(row.project_id));
      // Somebody taken out is asked after by their own row. One that was made over to somebody else says nothing about them.
      if (was && is && !same) close('project', String(before!.project_id), before!.workspace_id);
      return;
    }

    if (!before || !SEEN_BY.some((column) => changed[column] !== undefined && before[column] !== row[column])) return;
    const [had, have] = [namedIn(entity, before), namedIn(entity, row)];
    // Of a change to the names alone, only what it did: nobody new, or nobody gone.
    const moved = SEEN_BY.some((column) => column !== 'members' && before[column] !== row[column]);
    if (!isOpen(entity, before) && (moved || have.some((id) => !had.includes(id)))) sendBelow(entity, String(row.id));
    if (!isOpen(entity, row) && (moved || had.some((id) => !have.includes(id)))) close(entity, String(row.id), row.workspace_id);

    // A project somebody may not open is not named to them, so the rows that name this one read differently now.
    if (entity === 'project') {
      for (const name of ENTITY_NAMES) {
        for (const column of (ENTITIES[name] as Shape).opensProject ?? []) sendAgain(name, `${column} = ?`, row.id);
      }
    }
  },
} satisfies EntityRule;
