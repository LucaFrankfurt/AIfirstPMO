/**
 * The client-side cache.
 *
 * Every screen reads from these maps, never from the network directly — that is
 * what makes the app instant and what makes offline behave exactly like online.
 * The sync engine is the only thing that writes to them.
 */
import { useCallback, useSyncExternalStore } from 'react';
import { ENTITY_NAMES, crdt, entityDef, type ChangeSet, type EntityMap, type EntityName } from '@kolibri/shared';
import { now } from './clock';

type Tables = { [K in EntityName]: Map<string, any> };

export const tables: Tables = Object.fromEntries(ENTITY_NAMES.map((name) => [name, new Map()])) as Tables;

/** Fields looked up once per rendered row; indexed so the lookup costs the matches, not the table. */
const INDEXED: Partial<Record<EntityName, readonly string[]>> = { task: ['parent_id'], message: ['channel_id'] };

type Index = { field: string; ids: Map<unknown, Set<string>> };

const indexes: Partial<Record<EntityName, Index[]>> = Object.fromEntries(
  Object.entries(INDEXED).map(([entity, fields]) => [entity, fields.map((field) => ({ field, ids: new Map() }))]),
);

function moveIndexed(index: Index, id: string, from: unknown, to: unknown): void {
  if (from !== null && from !== undefined) {
    const ids = index.ids.get(from);
    ids?.delete(id);
    if (ids && !ids.size) index.ids.delete(from);
  }
  if (to === null || to === undefined) return;
  const ids = index.ids.get(to);
  if (ids) ids.add(id);
  else index.ids.set(to, new Set([id]));
}

/** Every write to a table goes through here or `drop`, so the indexes stay true. */
function put(entity: EntityName, row: any): void {
  const table = tables[entity];
  const fields = indexes[entity];
  if (fields) {
    const before = table.get(row.id);
    for (let i = 0; i < fields.length; i++) {
      const { field } = fields[i];
      if (!before || before[field] !== row[field]) moveIndexed(fields[i], row.id, before?.[field], row[field]);
    }
  }
  table.set(row.id, row);
}

function drop(entity: EntityName, id: string): boolean {
  const before = tables[entity].get(id);
  const fields = indexes[entity];
  if (before && fields) for (const index of fields) moveIndexed(index, id, before[index.field], null);
  return tables[entity].delete(id);
}

/**
 * A counter per table, not one for the whole cache.
 *
 * There was one, and it meant every selector on screen re-ran on every write:
 * typing a task title made the board re-scan the labels, the states, the
 * cycles, the vendors and everything else, and hand each of its callers a
 * freshly allocated array — which then invalidated every `useMemo` downstream
 * that was keyed on it. The counters are per table so a selector can be told
 * apart from a write it does not read.
 */
const versions: Record<EntityName, number> = Object.fromEntries(
  ENTITY_NAMES.map((name) => [name, 0]),
) as Record<EntityName, number>;

/** Bumped by any write at all — what the subscription below re-renders on. */
let revision = 0;

const listeners = new Set<() => void>();

/** Record that a table changed. Notify separately, once, per batch of writes. */
function bump(entity: EntityName): void {
  versions[entity] += 1;
  revision += 1;
}

const tell = (): void => { for (const listener of listeners) listener(); };

let holding = 0;
const owed = new Set<() => void>();

/**
 * Several writes that are one act: the screen hears of them once.
 *
 * Forty tasks changed by one tap were forty rounds of asking every row on
 * screen whether it is still the same — and with five thousand of them the
 * page stood still for twenty seconds, over writes that take a tenth of one.
 * The writes themselves are not held back: each one can be read right after it.
 */
export function together<T>(work: () => T): T {
  holding += 1;
  try {
    return work();
  } finally {
    holding -= 1;
    if (!holding) {
      const due = [...owed];
      owed.clear();
      for (const one of due) one();
    }
  }
}

/** Do this when the act is over, and once however often it was asked for. Right away where nothing is held together. */
export function afterwards(once: () => void): void {
  if (holding) owed.add(once);
  else once();
}

const emit = (): void => afterwards(tell);

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const getRevision = () => revision;

/** Re-renders whenever anything in the cache changes. */
const useRevision = (): number => useSyncExternalStore(subscribe, getRevision, getRevision);

/* ----------------------------------------------------------- what was read */

/**
 * The tables the selector currently running has touched.
 *
 * Observed rather than declared, which is the whole point: a caller that had to
 * list the tables its selector reads would eventually list too few, and the
 * screen would quietly stop updating. `list` and `byId` are the only ways into
 * the cache, so recording them catches every read, including the ones a helper
 * three calls deep makes.
 */
let recording: Set<EntityName> | null = null;

const stampOf = (reads: Set<EntityName> | undefined): number => {
  if (!reads) return -1;
  let sum = 0;
  for (const entity of reads) sum += versions[entity];
  return sum;
};

interface Cached { deps: unknown[]; reads: Set<EntityName>; stamp: number; value: unknown }

const memo = new WeakMap<() => unknown, Cached>();

/**
 * A selector's value, recomputed only when one of the tables it read has moved.
 *
 * The identity of the result matters as much as the result: handing back the
 * same array means the `useMemo` that sorts it and the `React.memo` that
 * renders it both stand down too, which is most of the saving.
 *
 * Outside React this is usable directly, and then `select` has to be a stable
 * reference — the memo is keyed on it. `useQuery` gets that from `useCallback`.
 */
export function query<T>(select: () => T, deps: unknown[] = []): T {
  const cached = memo.get(select);
  if (cached && sameDeps(cached.deps, deps) && stampOf(cached.reads) === cached.stamp) return cached.value as T;

  const reads = new Set<EntityName>();
  const outer = recording;
  recording = reads;
  let value: T;
  try {
    value = select();
  } finally {
    // A nested selector's reads belong to the one around it as well, or the
    // outer memo would hold a set smaller than what it actually depends on.
    if (outer) for (const entity of reads) outer.add(entity);
    recording = outer;
  }
  memo.set(select, { deps, reads, stamp: stampOf(reads), value });
  return value;
}

/**
 * A memoised view over the cache.
 *
 * The component still re-renders on every write — 89 places read the cache
 * straight from a render body rather than through here, and they have nothing
 * else to tell them a row changed. What this stops is the *recomputation*: the
 * body re-runs, the selector does not, and it hands back the array it handed
 * back last time.
 */
export function useQuery<T>(select: () => T, deps: unknown[] = []): T {
  useRevision();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const compute = useCallback(select, deps);
  return query(compute, deps);
}

const sameDeps = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((x, i) => Object.is(x, b[i]));

/* ------------------------------------------------------------------ access */

export function list<K extends EntityName>(entity: K, predicate?: (row: EntityMap[K]) => boolean): EntityMap[K][] {
  recording?.add(entity);
  const out: EntityMap[K][] = [];
  for (const row of tables[entity].values()) {
    if (row.deleted_at) continue;
    if (predicate && !predicate(row)) continue;
    out.push(row);
  }
  return out;
}

/** `list` narrowed to rows whose `field` is `value`; through an index where `INDEXED` names the field. */
export function listBy<K extends EntityName>(entity: K, field: keyof EntityMap[K] & string, value: unknown): EntityMap[K][] {
  const index = indexes[entity]?.find((one) => one.field === field);
  if (!index) return list(entity, (row) => row[field] === value);
  recording?.add(entity);
  const out: EntityMap[K][] = [];
  for (const id of index.ids.get(value) ?? []) {
    const row = tables[entity].get(id);
    if (row && !row.deleted_at && row[field] === value) out.push(row);
  }
  return out;
}

export function byId<K extends EntityName>(entity: K, id: string | null | undefined): EntityMap[K] | undefined {
  recording?.add(entity);
  if (!id) return undefined;
  const row = tables[entity].get(id);
  return row && !row.deleted_at ? row : undefined;
}

/**
 * Every row in a table, tombstones and archived rows included.
 *
 * `list` hides the deleted ones, which is right everywhere except the screen
 * whose subject they are. That screen used to reach into `tables` itself, and
 * a read that goes around `list` and `byId` is a read `query` cannot see — so
 * it would have kept its first answer for ever once the memo above arrived.
 */
export function listAll<K extends EntityName>(entity: K): EntityMap[K][] {
  recording?.add(entity);
  return [...tables[entity].values()];
}

export const useList = <K extends EntityName>(entity: K, predicate?: (row: EntityMap[K]) => boolean, deps: unknown[] = []) =>
  useQuery(() => list(entity, predicate), [entity, ...deps]);

export const useRow = <K extends EntityName>(entity: K, id: string | null | undefined) =>
  useQuery(() => byId(entity, id), [entity, id]);

/* ------------------------------------------------------------------ writes */

/**
 * The changes this device is still holding for a row that the server has not
 * seen, oldest first. `sync.ts` answers it from the outbox; the default is
 * none, which is what a changeset applied outside the engine — a test, a
 * hand-fed row — means.
 */
export type Unsent = (entity: EntityName, id: string) => readonly { op: string; patch: Record<string, unknown> }[];

const NOTHING_UNSENT: Unsent = () => [];

/**
 * Apply a server changeset (pull result or push echo).
 *
 * A merged field is *combined* with what is here only while this device has
 * something unsent for that row. That used to be unconditional, and the
 * unconditional version is why a device could not be told it was wrong: a
 * local CRDT state that had gone bad — see `replacementBody` on the server —
 * survived every pull of the corrected row, because merging a state into a
 * broken one keeps the broken one. With nothing of ours in flight there is
 * nothing to protect and the row that arrived is simply the truth, which is
 * also what makes re-reading a row (`resync`) able to repair anything at all.
 */
export function applyChanges(changes: ChangeSet, unsent: Unsent = NOTHING_UNSENT): void {
  let touched = false;
  for (const entity of ENTITY_NAMES) {
    const rows = (changes as Record<string, any[]>)[entity];
    // A purge is done and not kept: a closed project is one for each row in it, and nothing here asks after them again.
    if (!rows?.length || entity === 'purge') continue;
    const table = tables[entity];
    const merging = entityDef(entity)?.crdt;
    for (const row of rows) {
      const existing = table.get(row.id);
      const queued = unsent(entity, row.id);
      // The merge is what stops a page somebody is typing into losing the
      // paragraph to the row coming back from a pull — which is exactly when
      // it would happen, and only while that paragraph is still queued.
      if (existing && merging) {
        for (const field of merging) {
          const incoming = row[field];
          // A changeset that does not carry the field at all — a push echo is
          // only the values the server decided — must not read as "cleared".
          if (incoming === undefined || incoming === null) row[field] = existing[field] ?? incoming;
          else if (queued.length) row[field] = crdt.merge(existing[field], incoming);
        }
      }
      // Our unsent edits stay on top of the server's row (and its saved copy), or a title or card jumps back until the push lands.
      for (const { op, patch } of queued) {
        if (op === 'delete') row.deleted_at = existing?.deleted_at ?? row.deleted_at ?? now();
        else for (const field in patch) if (!merging?.includes(field)) row[field] = patch[field];
      }
      put(entity, existing ? { ...existing, ...row } : row);
    }
    bump(entity);
    touched = true;
  }
  if (applyPurges(changes)) touched = true;
  if (touched) emit();
}

/**
 * A purge is a tombstone that has itself been thrown away.
 *
 * The row it names is dropped outright rather than marked, because there is
 * nothing left to mark: the trash screen reads the tombstones, so leaving one
 * behind would keep offering to restore a thing the server no longer has.
 */
function applyPurges(changes: ChangeSet): boolean {
  const purges = (changes as Record<string, any[]>).purge;
  if (!purges?.length) return false;
  let touched = false;
  for (const purge of purges) {
    if (Object.hasOwn(tables, purge.entity) && drop(purge.entity as EntityName, purge.row_id)) {
      bump(purge.entity as EntityName);
      touched = true;
    }
  }
  return touched;
}

/** The rows a changeset's purges named, so the same thing leaves IndexedDB. */
export function purgedRows(changes: ChangeSet): { store: string; keys: string[] }[] {
  const byStore = new Map<string, string[]>();
  for (const purge of ((changes as Record<string, any[]>).purge ?? [])) {
    const keys = byStore.get(purge.entity) ?? [];
    keys.push(purge.row_id);
    byStore.set(purge.entity, keys);
  }
  return [...byStore].map(([store, keys]) => ({ store, keys }));
}

/**
 * Forget a row this device invented and the server would not take.
 *
 * Not a delete: a delete is a tombstone that syncs, and there is nothing to
 * tell anybody about — the row never existed anywhere but here. It is dropped
 * from the table outright, and `sync.ts` drops it from IndexedDB in the same
 * breath.
 */
export function forgetLocal(entity: EntityName, id: string): void {
  if (drop(entity, id)) bump(entity);
}

/** Merge one row locally (optimistic update). */
export function patchLocal(entity: EntityName, id: string, patch: Record<string, unknown>): Record<string, any> {
  const existing = tables[entity].get(id) ?? { id };
  const next = { ...existing, ...patch, updated_at: now() };
  put(entity, next);
  bump(entity);
  emit();
  return next;
}

/**
 * Fill a table from IndexedDB at startup.
 *
 * Marks the table as changed but does not notify: this runs once per entity
 * across the whole cache, and forty-two rounds of re-rendering before the first
 * paint is worse than one. `sync.ts` calls `notifyStore` when it has finished.
 */
export function hydrate(entity: EntityName, rows: any[]): void {
  if (!rows.length) return;
  for (const row of rows) put(entity, row);
  bump(entity);
}

export function reset(): void {
  for (const entity of ENTITY_NAMES) {
    tables[entity].clear();
    bump(entity);
  }
  for (const fields of Object.values(indexes)) for (const index of fields) index.ids.clear();
  emit();
}

export const notifyStore = emit;
