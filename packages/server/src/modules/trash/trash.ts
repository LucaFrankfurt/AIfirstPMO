/**
 * Emptying the trash, on purpose or on a clock.
 *
 * The awkward part is that a delete here *is* a tombstone: the row keeps its
 * `deleted_at` and keeps syncing, which is the only way two devices ever agree
 * that something is gone. Simply dropping the row would leave every device that
 * already has it showing the thing in its own trash, with a button offering to
 * put it back — the deletion would come undone from the outside.
 *
 * So a purge does two things: it removes the row on the server, and it writes a
 * `purge` marker in its place. The marker syncs like everything else, and a
 * client that receives one deletes its copy of the row the marker names. The
 * markers are tiny and are kept, because they are the only remaining record
 * that the thing was ever here.
 *
 * What this cannot fix, and does not pretend to: a device that has been offline
 * since before the purge still has its copy. It will drop it the moment it
 * syncs. Until then, the bytes are on that device — which is true of anything
 * anybody has ever had a copy of.
 */
import { ENTITIES, ENTITY_NAMES, type EntityName } from '@kolibri/shared';
import { all, get, nextSeq, run, tx, type Row } from '../../kernel/platform/db/index.ts';
import { env } from '../../kernel/platform/env.ts';
import { uid } from '../../kernel/platform/ids.ts';
import { keyFor, remove as removeBlob } from '../../kernel/files/storage.ts';
import { goesForGood, hangingOn } from '../../kernel/sync/by-place.ts';
import { SCOPED_BY_LIST, unindexForSearch } from '../../kernel/write-path/repo.ts';

/**
 * What can be emptied.
 *
 * Not `purge` itself, for the obvious reason, and not `user` — a person is not
 * a workspace's to erase, and their row is what every `created_by` on every
 * remaining task points at.
 */
const PURGEABLE: EntityName[] = ENTITY_NAMES.filter((name) => name !== 'purge' && name !== 'user');

export interface Counts {
  /** Tombstones old enough to go, by entity. */
  entries: { entity: EntityName; count: number }[];
  total: number;
  /** Uploaded bytes that would be freed. */
  bytes: number;
}

const cutoffFor = (days: number, now: number): number => now - days * 86_400_000;

/** How much is waiting to go, at a given age. */
export function purgeable(workspaceId: string, before: number): Counts {
  const entries: { entity: EntityName; count: number }[] = [];
  let total = 0;
  for (const entity of PURGEABLE) {
    const table = ENTITIES[entity].table;
    const count = Number(get<Row>(
      `SELECT COUNT(*) AS n FROM ${table} WHERE workspace_id = ? AND deleted_at IS NOT NULL AND deleted_at <= ?`,
      workspaceId, before,
    )?.n ?? 0);
    if (count) entries.push({ entity, count });
    total += count;
  }
  // What the *attachments* going hold, which is an upper bound rather than a
  // promise: uploads are content-addressed, so a blob two tasks share survives
  // one of them being purged. Overstating what will be freed is the safer of
  // the two ways to be wrong about a number in a confirmation dialog.
  const bytes = Number(get<Row>(
    `SELECT COALESCE(SUM(size), 0) AS n FROM attachments
      WHERE workspace_id = ? AND deleted_at IS NOT NULL AND deleted_at <= ?`,
    workspaceId, before,
  )?.n ?? 0);
  return { entries, total, bytes };
}

/**
 * The trail a purged row leaves elsewhere.
 *
 * The audit log records that somebody deleted a thing, and it quotes the thing
 * by name. Once the thing is destroyed on purpose, that quotation is the last
 * surviving copy of it — and a button whose whole promise is "gone" cannot
 * leave the title sitting in a list every admin can read. The verb, the actor
 * and the time are what an audit log is *for*, but they are worth less than the
 * promise, so the entries go with the row.
 *
 * Notifications go for the plainer reason that they are links: one pointing at
 * a task that no longer exists is an inbox row that opens on nothing.
 */
function forgetTrail(entity: EntityName, id: string, named: Set<string>): void {
  // Earlier versions carry the text itself, so they go with the row, and the pictures they showed are candidates too.
  const versions = entity === 'page' ? ['page_versions', 'page_id'] : entity === 'artboard' ? ['artboard_versions', 'artboard_id'] : null;
  if (versions) {
    for (const version of all<Row>(`SELECT content FROM ${versions[0]} WHERE ${versions[1]} = ?`, id)) hashesIn(version, named);
    run(`DELETE FROM ${versions[0]} WHERE ${versions[1]} = ?`, id);
  }
  // A support notification opens its conversation now, so it is a link to it
  // like any other, and goes when the conversation does.
  if (entity === 'conversation') run(`DELETE FROM notifications WHERE conversation_id = ?`, id);
  const column = entity === 'task' ? 'task_id' : entity === 'page' ? 'page_id' : entity === 'project' ? 'project_id' : null;
  if (!column) return;
  run(`DELETE FROM activities WHERE ${column} = ?`, id);
  if (column !== 'project_id') run(`DELETE FROM notifications WHERE ${column} = ?`, id);
}

/**
 * The name of a private project's rule or connection, before its row goes.
 *
 * A trail names what was behind a change to whoever may open its project
 * (`knowsCause`), and once the row is gone nobody can tell whose it was. The
 * name of one that was everybody's to read stays in the trail.
 */
function forgetName(entity: EntityName, id: string): void {
  if (entity !== 'automation' && entity !== 'webhook') return;
  run(
    `UPDATE activities SET cause_name = NULL WHERE cause_id = ?1 AND EXISTS (
       SELECT 1 FROM ${ENTITIES[entity].table} r LEFT JOIN projects p ON p.id = r.project_id
        WHERE r.id = ?1 AND r.project_id IS NOT NULL AND coalesce(p.visibility, 'private') <> 'public')`, id,
  );
}

export interface Emptied {
  purged: number;
  blobs: number;
  bytes: number;
}

/**
 * Every column a `/files/<hash>` URL can end up in.
 *
 * Written out rather than discovered, because guessing wrong in the direction
 * of "nothing points at this" deletes a picture somebody is still looking at.
 * A blob is only removed when *none* of these mention its hash, which means a
 * new place to paste an image is a line that has to be added here — that is the
 * intended cost.
 */
const REFERENCES: [table: string, column: string][] = [
  ['attachments', 'url'],
  ['attachments', 'thumb_url'],
  ['tasks', 'description'],
  ['pages', 'content'],
  ['projects', 'description'],
  ['cycles', 'description'],
  ['modules', 'description'],
  ['comments', 'body'],
  // A screenshot pasted into a conversation. Missing this line meant emptying
  // the trash took the picture while the message went on showing it — exactly
  // the failure the paragraph above warns about, in the first new paste target
  // added after it was written.
  ['messages', 'body'],
  ['templates', 'description'],
  ['users', 'avatar_url'],
  // What is written in a meeting is written like a page: a screenshot of the
  // dashboard everybody was looking at belongs in the notes of the point it
  // was looked at for.
  ['meetings', 'description'],
  ['agenda_items', 'description'],
  ['agenda_items', 'notes'],
  // A board cannot load a file from this server today — its frame reaches no
  // network — but a board's HTML is the kind of text that will name one the
  // day it can, and a blob emptied out from under it then is a broken picture
  // nobody can trace back to a trash run.
  ['artboards', 'content'],
  ['pages', 'cover_url'],
  ['workspaces', 'logo_url'],
  ['decisions', 'description'],
  // The screenshot of the error and the graph from the minute it fell over,
  // pasted into the description or into an update during the outage.
  ['incidents', 'description'],
  ['incidents', 'resolution'],
  ['incidents', 'root_cause'],
  ['incident_updates', 'body'],
  ['kpis', 'description'],
  ['budgets', 'description'],
  ['products', 'description'],
  // A version can be restored, and its pictures with it.
  ['page_versions', 'content'],
  ['artboard_versions', 'content'],
];

/**
 * Every file a row names, in any column.
 *
 * Two spellings. Text names a file by its URL, `/files/<hash>`. A support
 * message names its pictures as a list of `{"hash": …}` — it serves them
 * through the widget's own route, not `/files`, so there is no URL to write.
 * Missing the second spelling meant a deleted conversation's pictures were
 * never reclaimed, and were not counted as used while it was alive.
 */
function hashesIn(row: Row | undefined, into: Set<string>): void {
  for (const value of Object.values(row ?? {})) {
    if (typeof value !== 'string') continue;
    if (value.includes('/files/')) for (const match of value.matchAll(/\/files\/([0-9a-f]{64})/g)) into.add(match[1]);
    if (value.includes('"hash"')) for (const match of value.matchAll(/"hash":"([0-9a-f]{64})"/g)) into.add(match[1]);
  }
}

/** Columns that name a file as `{"hash": …}` in a JSON list rather than by URL. See `hashesIn`. */
const LISTED: [table: string, column: string][] = [
  ['conversation_messages', 'files'],
];

/**
 * Delete the bytes nothing points at any more.
 *
 * Uploads are content-addressed, so one blob can be an attachment on two tasks
 * and an inline image in a page at the same time. Deleting one because *an*
 * attachment row went would take the picture out of the page as well, so the
 * question asked is the stricter one: does anything at all still name this
 * hash.
 * Only blobs named by purged rows are candidates (DAT-01).
 */
export function reclaimFiles(workspaceId: string, hashes: Iterable<string>): { blobs: number; bytes: number } {
  let blobs = 0;
  let bytes = 0;

  for (const hash of hashes) {
    const file = get<Row>(`SELECT hash, mime, size, storage FROM files WHERE workspace_id = ? AND hash = ?`, workspaceId, hash);
    if (!file) continue;
    const needle = `%/files/${file.hash}%`;
    const listed = `%"hash":"${file.hash}"%`;
    const referenced = REFERENCES.some(([table, column]) =>
      !!get<Row>(`SELECT 1 AS found FROM ${table} WHERE ${column} LIKE ? LIMIT 1`, needle))
      || LISTED.some(([table, column]) =>
        !!get<Row>(`SELECT 1 AS found FROM ${table} WHERE ${column} LIKE ? LIMIT 1`, listed));
    if (referenced) continue;

    run(`DELETE FROM files WHERE hash = ? AND workspace_id = ?`, file.hash, workspaceId);
    // The blob is shared, so it only goes when the last row naming it does.
    if (get<Row>(`SELECT 1 FROM files WHERE hash = ? LIMIT 1`, file.hash)) continue;
    // Outside any transaction and never fatal: a blob that will not delete
    // leaves a file nobody points at, which `kolibri doctor` already counts.
    // Losing the row because a bucket was briefly unreachable is the worse
    // trade of the two.
    void removeBlob(keyFor(String(file.hash), String(file.mime ?? 'application/octet-stream')),
      String(file.storage ?? '') === 's3' ? 's3' : 'disk')
      .catch((error) => console.error('[trash] could not remove', file.hash, error));
    blobs++;
    bytes += Number(file.size ?? 0);
  }
  return { blobs, bytes };
}

/** What is in a project and in no other, the list of its people among it. A budget may name several. */
const IN_PROJECT = PURGEABLE.filter((name) => name !== 'activity' && !SCOPED_BY_LIST.has(name) && (ENTITIES[name].fields as readonly string[]).includes('project_id'));

/**
 * What nobody deleted and nobody can reach once this is done: the people of a
 * project, a page somebody edited while its project was in the trash, what was
 * said in a conversation and under a page. It hangs on a row that goes for good,
 * so it goes with it, from every device that has it.
 */
function takeAlong(workspaceId: string, before: number): void {
  for (const root of PURGEABLE) {
    const doomed = all<Row>(
      `SELECT id FROM ${ENTITIES[root].table} WHERE workspace_id = ? AND deleted_at IS NOT NULL AND deleted_at <= ?`, workspaceId, before,
    ).map((row) => row.id);
    if (!doomed.length) continue;
    const hanging = root === 'project'
      ? IN_PROJECT.map((entity) => [entity, `${ENTITIES[entity].table}.project_id IN (SELECT value FROM json_each(?3))`] as const)
      : hangingOn(root).filter(([entity]) => entity !== root);
    for (const [entity, clause] of hanging) {
      const { table } = ENTITIES[entity];
      run(`UPDATE ${table} SET deleted_at = ?4 WHERE ${table}.deleted_at IS NULL AND ${table}.workspace_id = ?1 AND (${clause})`, workspaceId, null, JSON.stringify(doomed), before);
    }
  }
}

/**
 * Remove every tombstone older than `before`, and leave a marker for each.
 *
 * One transaction: half an emptied trash is a workspace where some devices
 * forgot a thing and others did not.
 */
export function emptyTrash(
  workspaceId: string,
  reason: 'manual' | 'retention',
  before: number,
): Emptied {
  const now = Date.now();
  const named = new Set<string>();
  const purged = tx(() => {
    let count = 0;
    takeAlong(workspaceId, before);
    for (const entity of PURGEABLE) {
      const table = ENTITIES[entity].table;
      const doomed = all<Row>(
        `SELECT id FROM ${table} WHERE workspace_id = ? AND deleted_at IS NOT NULL AND deleted_at <= ?`,
        workspaceId, before,
      );
      for (const row of doomed) {
        const gone = get<Row>(`SELECT * FROM ${table} WHERE id = ?`, row.id);
        hashesIn(gone, named);
        forgetName(entity, String(row.id));
        if (entity === 'project') goesForGood(gone!);
        run(`DELETE FROM ${table} WHERE id = ?`, row.id);
        unindexForSearch(entity, String(row.id));
        forgetTrail(entity, String(row.id), named);
        run(
          `INSERT INTO purges (id, workspace_id, entity, row_id, reason, created_at, updated_at, seq, clocks)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}')`,
          uid(), workspaceId, entity, String(row.id), reason, now, now, nextSeq(),
        );
        count++;
      }
    }
    return count;
  });

  // The bytes afterwards, once the rows that referred to them are actually gone.
  const { blobs, bytes } = reclaimFiles(workspaceId, named);
  return { purged, blobs, bytes };
}

/**
 * The clock's half: every workspace, once a day, if a retention window is set.
 *
 * Off by default. A default that quietly destroyed things after a month would
 * be a policy this project has no business choosing for somebody else's data.
 */
export function applyRetention(now = Date.now()): number {
  const days = env.trashDays;
  if (!days) return 0;
  const before = cutoffFor(days, now);
  let purged = 0;
  for (const workspace of all<Row>(`SELECT id FROM workspaces WHERE deleted_at IS NULL`)) {
    purged += emptyTrash(String(workspace.id), 'retention', before).purged;
  }
  return purged;
}
