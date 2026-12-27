/**
 * The offline-first sync engine.
 *
 * Reads always come from IndexedDB via the store; writes go to the store, to
 * IndexedDB and into an outbox, and are pushed when the network allows. The
 * server merges per field with last-writer-wins, so a phone that was offline
 * for a day merges cleanly instead of clobbering the team's work.
 */
import {
  Clock, COLLECTIONS, ENTITY_NAMES,
  type ChangeSet, type EntityName, type Mutation, type PullResponse, type Purge, type PushResponse, type QueuedPress, type StepShort,
} from '@kolibri/shared';
import { api, ApiError, refusalText } from './api';
import { now } from './clock';
import { serverUrl, sessionToken } from './server';
import * as idb from './idb';
import { currentLocale, translate } from '../i18n/i18n';
import { afterwards, applyChanges, byId, forgetLocal, hydrate, notifyStore, purgedRows, reset, tables, together, type Unsent } from './store';

export type SyncState = 'starting' | 'synced' | 'syncing' | 'offline' | 'error';

/** A change the server refused, kept with its content until somebody dismisses it. */
export interface RejectedChange extends Mutation {
  reason: string;
  /** What the row was called. It may be gone from this device by the time the line is read: refused, because a project was closed. */
  called?: Called;
}

type Called = { identifier?: string; title?: string; name?: string; /** The task it was about, for what is said about one. */ on?: string };

export interface SyncStatus {
  state: SyncState;
  pending: number;
  lastSyncedAt: number | null;
  message?: string;
  rejected: RejectedChange[];
}

const listeners = new Set<(status: SyncStatus) => void>();
let status: SyncStatus = { state: 'starting', pending: 0, lastSyncedAt: null, rejected: [] };

export function subscribeSync(listener: (status: SyncStatus) => void): () => void {
  listeners.add(listener);
  listener(status);
  return () => listeners.delete(listener);
}

/** Whether the last request that has come to an end had no answer. */
let unanswered = false;

function setStatus(patch: Partial<SyncStatus>): void {
  if (patch.state === 'offline') unanswered = true;
  else if (patch.lastSyncedAt || (patch.state && patch.state !== 'syncing')) unanswered = false;
  status = { ...status, ...patch };
  for (const listener of listeners) listener(status);
}

export const getStatus = (): SyncStatus => status;

/**
 * Whether there is a server to ask something of right now, as far as this device knows.
 *
 * It knows by the last answer, and an attempt is none. While a server is away
 * every retry is 'syncing' for as long as it runs, and what stands on the
 * screen for the time without a connection went and came back with each.
 */
export const connected = (): boolean => navigator.onLine && !unanswered;

/**
 * Whether this row is still waiting for the network.
 *
 * `status.pending` counts the queue, which answers "is anything unsent" and
 * not "is *this* unsent" — and the second is the one a conversation needs, so
 * that a message written in a tunnel can say it has not left yet instead of
 * looking exactly like one that arrived. Scanning the outbox is cheap because
 * a full outbox is a short list; if it ever is not, nothing is being sent and
 * that is the larger problem.
 *
 * Subscribe with `subscribeSync`: the queue only changes where the status
 * does, so a listener there already sees every change to this.
 */
export const isPendingRow = (entity: EntityName, entityId: string): boolean =>
  outbox.some((mutation) => mutation.entity === entity && mutation.entityId === entityId);

/** Rows a changeset was applied to under our queued changes; read back once those are sent, as no pull may mention them again. */
const masked = new Set<string>();
const rowKey = (entity: string, id: string): string => `${entity}:${id}`;

/** The outbox by row, built once per changeset rather than scanned per row. */
function unsentByRow(): Unsent {
  const byRow = new Map<string, Mutation[]>();
  for (const mutation of outbox) {
    const key = rowKey(mutation.entity, mutation.entityId);
    const queued = byRow.get(key);
    if (queued) queued.push(mutation);
    else byRow.set(key, [mutation]);
  }
  return (entity, id) => {
    const queued = byRow.get(rowKey(entity, id)) ?? [];
    if (queued.length) masked.add(rowKey(entity, id));
    return queued;
  };
}

/* ------------------------------------------------------------------ engine */

const CLIENT_KEY = 'kolibri.client-id';

let clientId = localStorage.getItem(CLIENT_KEY) ?? '';
if (!clientId) {
  clientId = crypto.randomUUID().slice(0, 8);
  localStorage.setItem(CLIENT_KEY, clientId);
}

/**
 * The stamp that decides which of two concurrent edits wins.
 *
 * It is handed `now` — this device's reading of the *server's* clock — rather
 * than left to read its own. A browser five minutes fast would otherwise stamp
 * every write five minutes into the future, and last-writer-wins would mean
 * that browser always wins for as long as its clock stays wrong. `observe`
 * catches a clock that is behind; nothing catches one that is ahead.
 */
export const clock = new Clock(clientId, now);

// Per page load: tabs share `clientId`, and a CRDT agent must be one writer (sessionStorage is copied by "duplicate tab").
const tabAgent = `${clientId}.${crypto.randomUUID().slice(0, 6)}`;

/** This tab's identity, as the text CRDT uses it. */
export const agentId = (): string => tabAgent;

let workspaceId = '';
let cursor = 0;
let outbox: Mutation[] = [];
let stream: EventSource | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let pulling: { generation: number; done: Promise<void>; failed?: boolean; again?: Promise<void> } | null = null;
let flushing: { generation: number; done: Promise<void>; again?: Promise<void> } | null = null;
let retryDelay = 1000;

/** Long enough for a first page of a large workspace on a slow line; a half-open connection becomes a retry. */
const ANSWER_WITHIN = 120_000;
const bounded = (): RequestInit => ({ signal: AbortSignal.timeout?.(ANSWER_WITHIN) });

/** Bumped by every start, suspend and sign-out; an answer from an older one is dropped. */
let generation = 0;

/** The device's sign-out count when this mirror was opened; see `suspend`. */
let epoch = 0;

/** A generation whose pushes the server refused outright; nothing is resent until the next `start`. */
let refused = -1;

/**
 * What this version understands that an older one did not. The server leaves
 * the rest out of what it sends, so a mirror filled by a version that knew
 * less is missing it: it is read again from the start, once.
 */
const KNOWS = 'rules';

/**
 * Whether a version that knew less has written into this mirror beside this one.
 *
 * The tabs of a browser share it, and on the day of an update one of them is
 * still the app from before. A rule it cannot read is sent to it as a deleted
 * one, and it keeps that over the rule; `knows` beside the cursor is this
 * version's word and says nothing about it. The row does: it says that it is a
 * definition, and has none.
 */
const wroteBeside = (rules: Record<string, unknown>[]): boolean =>
  rules.some((rule) => rule.trigger_kind === 'definition' && !rule.definition);

interface SyncMeta { workspaceId: string; cursor: number; epoch?: number; knows?: string }

/** The meta key of a mirror's refused changes. */
const REJECTED = 'rejected';

export function currentWorkspace(): string {
  return workspaceId;
}

/** Load the cached workspace from disk, then catch up with the server. */
export async function start(id: string, userId: string): Promise<void> {
  const name = idb.mirrorName(userId, id);
  if (workspaceId === id && idb.currentMirror() === name) return;
  stop();
  const mine = ++generation;
  workspaceId = id;
  idb.selectMirror(name);
  cursor = 0;
  outbox = [];
  masked.clear();
  reset();
  setStatus({ state: 'starting', pending: 0, message: undefined, rejected: [] });

  await adoptLegacyMirror(id, name);
  const [cached, signOuts, rows, queued, rejected] = await Promise.all([
    idb.getMeta<SyncMeta>('sync', name),
    idb.getMeta<number>('epoch', idb.DEVICE),
    Promise.all(ENTITY_NAMES.map((entity) => idb.readAll(entity, name))),
    idb.readAll<Mutation>(idb.OUTBOX, name),
    idb.getMeta<RejectedChange[]>(REJECTED, name),
  ]);
  if (mine !== generation) return;
  epoch = signOuts ?? 0;
  // A 401 since the last pull may mean a restored server: download again, keep the queue.
  const whole = cached?.knows === KNOWS && !wroteBeside(rows[ENTITY_NAMES.indexOf('automation')] as Record<string, unknown>[]);
  cursor = cached && (cached.epoch ?? 0) >= epoch && whole ? cached.cursor : 0;
  ENTITY_NAMES.forEach((entity, i) => hydrate(entity, rows[i]));
  notifyStore();
  // Disk returns the queue by random id; the stamps are its order.
  const known = new Set(outbox.map((mutation) => mutation.id));
  outbox = [...queued.filter((mutation) => !known.has(mutation.id)), ...outbox]
    .sort((a, b) => (a.hlc < b.hlc ? -1 : a.hlc > b.hlc ? 1 : 0));
  setStatus({ pending: outbox.length, rejected: rejected ?? [] });

  await flush();
  if (mine !== generation) return;
  await pull();
  if (mine !== generation) return;
  connect();
  void idb.requestPersistence();
}

/** The mirror from before the split moves into its workspace's own; its outbox is unsent work. */
async function adoptLegacyMirror(id: string, name: string): Promise<void> {
  const legacy = await idb.getMeta<SyncMeta | null>('sync', idb.DEVICE);
  if (legacy?.workspaceId !== id) return;
  const stores = [...ENTITY_NAMES, idb.OUTBOX];
  const entries = await Promise.all(stores.map(async (store) => ({ store, values: await idb.readAll(store, idb.DEVICE) })));
  await idb.putMany(entries.filter((entry) => entry.values.length), name);
  await idb.setMeta('sync', legacy, name);
  await clearLegacyMirror();
}

async function clearLegacyMirror(): Promise<void> {
  await idb.clear([...ENTITY_NAMES, idb.OUTBOX], idb.DEVICE);
  await idb.setMeta('sync', null, idb.DEVICE);
}

export function stop(): void {
  stream?.close();
  stream = null;
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
}

/** A 401: mirror and queue stay for the next sign-in; every mirror re-downloads, as a restore signs everybody out. */
export async function suspend(): Promise<void> {
  stop();
  generation += 1;
  workspaceId = '';
  outbox = [];
  const count = (await idb.getMeta<number>('epoch', idb.DEVICE)) ?? 0;
  await idb.setMeta('epoch', count + 1, idb.DEVICE);
}

/** Signing out on purpose: this person's mirrors leave the device, queues included. */
export async function signOutLocal(userId: string): Promise<void> {
  stop();
  generation += 1;
  workspaceId = '';
  cursor = 0;
  outbox = [];
  reset();
  setStatus({ pending: 0, message: undefined, rejected: [] });
  for (const name of await idb.mirrorsOf(userId)) await idb.erase(name);
  idb.selectMirror(idb.DEVICE);
  await clearLegacyMirror();
  // The service worker's offline copies of files (`sw.js`) leave with the mirrors.
  if (typeof caches !== 'undefined') {
    await caches.keys().then((keys) => Promise.all(keys.filter((key) => key.endsWith('-files')).map((key) => caches.delete(key)))).catch(() => undefined);
  }
}

/** Changes of this person's that no server has yet, in every workspace on this device. */
export async function unsentChanges(userId: string): Promise<number> {
  let count = 0;
  for (const name of await idb.mirrorsOf(userId)) count += (await idb.readAll(idb.OUTBOX, name)).length;
  return count + (await idb.readAll(idb.OUTBOX, idb.DEVICE)).length;
}

/* -------------------------------------------------------------------- pull */

/**
 * Fetch what has changed. One at a time; a call during a flight gets one
 * follow-up after it.
 *
 * It used to get the flight itself, and what it had been called for may have
 * happened after the server answered that one: a colleague's task then stayed
 * away until the next minute's round, under a pill that said everything was
 * there. A flight that failed is not followed up, since the retry is set by then.
 */
export function pull(): Promise<void> {
  const flight = pulling;
  if (flight?.generation === generation) {
    return (flight.again ??= flight.done.then(() => (flight.failed ? undefined : pull())));
  }
  const mine: NonNullable<typeof pulling> = { generation, done: Promise.resolve() };
  pulling = mine;
  mine.done = (async () => {
    try {
      if (!workspaceId) return;
      const ws = workspaceId;
      const db = idb.currentMirror();
      setStatus({ state: 'syncing' });
      let more = true;
      // Only while this pull goes on: one that is broken off says nothing the next time, and is told more than it needs.
      let fresh = 0;
      while (more) {
        const response = await api.get<PullResponse>(`/api/sync/pull?workspace=${ws}&since=${cursor}&knows=${KNOWS}${fresh ? `&fresh=${fresh}` : ''}`, bounded());
        if (mine.generation !== generation) return;
        if (response.reset) fresh = response.upto ?? 0;
        if (response.reset && cursor === 0) {
          reset();
          // The rows only: the queue is unsent work and the snapshot does not contain it.
          await idb.clear(ENTITY_NAMES, db);
        }
        rememberNames(response.changes);
        applyChanges(response.changes, unsentByRow());
        await persist(response.changes, db);
        if (mine.generation !== generation) return;
        const before = cursor;
        cursor = response.cursor;
        await idb.setMeta('sync', { workspaceId: ws, cursor, epoch, knows: KNOWS } satisfies SyncMeta, db);
        // The server says whether it truncated. The `cursor > before` guard
        // stays: a server that ever answered without advancing would otherwise
        // spin here forever.
        more = !!response.hasMore && response.cursor > before;
      }
      retryDelay = 1000;
      setStatus({ state: outbox.length ? 'syncing' : 'synced', lastSyncedAt: Date.now(), message: undefined });
    } catch (err) {
      mine.failed = true;
      if (mine.generation === generation) handleError(err);
    } finally {
      if (pulling === mine) pulling = null;
    }
  })();
  return mine.done;
}

/** What rows were called that have left this device with a change to them still in the queue. */
const departed = new Map<string, Called>();

const nameOf = (entity: EntityName, id: string): Called | undefined => {
  const row = tables[entity].get(id) as Called | undefined;
  return row ? { identifier: row.identifier, title: row.title, name: row.name } : departed.get(rowKey(entity, id));
};
const called = ({ entity, entityId, patch }: Mutation): Called => ({ ...nameOf(entity, entityId), on: nameOf('task', String(patch.task_id))?.identifier });

/**
 * Before a pull takes rows away: a project was closed while somebody still had
 * a change to a task in it under way. The change will be refused, and the line
 * that says so has to say which task it was.
 */
function rememberNames(changes: ChangeSet): void {
  const purges = (changes.purge ?? []) as unknown as Purge[];
  if (!outbox.length || !purges.length) return;
  const waiting = new Set(outbox.flatMap(({ entity, entityId, patch }) => [rowKey(entity, entityId), rowKey('task', String(patch.task_id))]));
  for (const { entity, row_id } of purges) {
    const key = rowKey(entity, row_id);
    const names = waiting.has(key) && nameOf(entity, row_id);
    if (names) departed.set(key, names);
  }
}

async function persist(changes: ChangeSet, db = idb.currentMirror()): Promise<void> {
  const entries = Object.entries(changes)
    .filter(([entity, rows]) => rows?.length && entity !== 'purge')
    .map(([entity, rows]) => ({ store: entity, values: rows as unknown[] }));
  if (entries.length) await idb.putMany(entries, db);
  // A purge names a row that is gone for good, so it leaves the device too —
  // otherwise a reload would read the tombstone straight back out of IndexedDB
  // and put it in the trash again.
  for (const { store, keys } of purgedRows(changes)) await idb.removeMany(store, keys, db);
}

/**
 * The rows an answer to a push is about, whole.
 *
 * It names only what the server decided, a date or an identifier, and the disk
 * keeps rows. Written down as it came, a task was its date and nothing else
 * until the pull behind the push had been: a tunnel in between, and the app
 * opened there again without the title, the project and the column.
 */
const asHeld = (echo: ChangeSet): ChangeSet => Object.fromEntries(Object.entries(echo).map(([entity, rows]) =>
  [entity, (rows as { id: string }[]).map((row) => tables[entity as EntityName].get(row.id) ?? row)]));

/* -------------------------------------------------------------------- push */

/** The button whose changes are being queued right now, and what it has queued so far. */
let pressing: { id: string; made: Mutation[]; short?: ReadonlyMap<string, StepShort[]> } | null = null;

/**
 * Everything `work` changes is the button's doing, and the history will say so: a rule's id, or `SENT_BACK`.
 * `short` is what it did not do, by task, for the button's log. Answers with what was queued.
 */
export function asButton(id: string, work: () => void, short?: ReadonlyMap<string, StepShort[]>): readonly Mutation[] {
  const mine = pressing = { id, made: [] as Mutation[], short };
  try { together(work); } finally { pressing = null; }
  return mine.made;
}

/**
 * The part of a button only the server can do, queued behind its edits.
 *
 * One entry for each task, sent like any other change, so everything that is
 * true of those holds here: it survives a reload, it waits for the edits before
 * it, and however often it is sent the server carries it out once.
 */
export function enqueuePress(id: string, ruleId: string, press: QueuedPress): void {
  const mutation: Mutation = { id, entity: 'automation', entityId: ruleId, op: 'upsert', patch: {}, hlc: clock.now(), press };
  outbox.push(mutation);
  setStatus({ pending: outbox.length });
  void idb.putMany([{ store: idb.OUTBOX, values: [mutation] }]);
  scheduleFlush();
}

/** The changes a push has on the wire right now, whose answer is still to come. */
const leaving = new Set<string>();

/**
 * The changes that have been sent without an answer to say what became of them.
 *
 * They stay in the queue and go again, which does nothing twice. But a server
 * that did all of it and could not say so has told somebody by now, and a thing
 * is not taken back by forgetting it here. So they are out until an answer
 * names them.
 */
const unheard = new Set<string>();

const maybeOut = (id: string): boolean => leaving.has(id) || unheard.has(id);

/**
 * Take presses out of the queue again. False when one of them has left, or may just be leaving.
 *
 * Asked of the entries and not of whether anything is being sent: a flight ends
 * with the pull behind it, and that one may hang for minutes over something else.
 */
export function withdraw(ids: readonly string[]): boolean {
  if (!ids.length) return true;
  const waiting = outbox.filter((mutation) => ids.includes(mutation.id));
  outbox = outbox.filter((mutation) => !waiting.includes(mutation));
  void idb.removeMany(idb.OUTBOX, waiting.map((mutation) => mutation.id));
  setStatus({ pending: outbox.length });
  return waiting.length === ids.length && !ids.some(maybeOut);
}

/**
 * Take back a row this device has made and no server has heard of: it goes,
 * and with it the changes that would have made it. False when any of it has
 * left, and then it is deleted like every other.
 *
 * A row that is made and deleted in one push is a row all the same. A comment
 * said with a button, both taken back on the train, was a notice on somebody's
 * phone about words nobody can read any more.
 */
export function retract(entity: EntityName, entityId: string): boolean {
  const own = outbox.filter((mutation) => mutation.entity === entity && mutation.entityId === entityId);
  // Only what makes a row says its id: without it here, that part has left.
  if (own[0]?.patch.id !== entityId || own.some(({ id }) => leaving.has(id))) return false;
  // Where it may be out, the deletion goes alone: a server that has the row
  // drops it, and one that never heard of it is not told of it first.
  if (!withdraw(own.map(({ id }) => id))) return false;
  forgetLocal(entity, entityId);
  notifyStore();
  void idb.remove(entity, entityId);
  return true;
}

/** What has been queued and not written to disk yet: one change, or the lot of one act. */
let unsaved: { queue: Mutation[]; rows: Map<EntityName, Map<string, Record<string, unknown>>>; replaced: string[] } = { queue: [], rows: new Map(), replaced: [] };

/** One transaction for the changes and their rows, so a page left right after keeps both or neither. */
function saveQueued(): void {
  const { queue, rows, replaced } = unsaved;
  unsaved = { queue: [], rows: new Map(), replaced: [] };
  void idb.putMany([
    ...(queue.length ? [{ store: idb.OUTBOX, values: queue }] : []),
    ...[...rows].map(([entity, held]) => ({ store: idb.storeFor(entity), values: [...held.values()] })),
  ]);
  // After the put, so a reload in between finds both rather than neither.
  if (replaced.length) void idb.removeMany(idb.OUTBOX, replaced);
}

/** Have a row written down with whatever is saved next. For one this device changed beside the row a change is about. */
export function keepRow(entity: EntityName, row: Record<string, unknown>): void {
  unsaved.rows.set(entity, (unsaved.rows.get(entity) ?? new Map()).set(String(row.id), row));
  afterwards(saveQueued);
}

const sayQueued = (): void => {
  setStatus({ pending: outbox.length, state: 'syncing' });
  scheduleFlush();
};

/** Queue a local change: store first, network whenever it comes back. `row` is the optimistic row to save with it. */
export function enqueue(
  entity: EntityName, entityId: string, patch: Record<string, unknown>, op: 'upsert' | 'delete' = 'upsert', row?: Record<string, unknown>,
): void {
  const short = pressing?.short?.get(entity === 'task' ? entityId : String(patch.task_id ?? ''));
  const after = pressing && entity === 'comment' ? pressing.made.filter((edit) => edit.entityId === patch.task_id).map((edit) => edit.id) : [];
  const mutation: Mutation = {
    id: crypto.randomUUID(),
    entity,
    entityId,
    op,
    patch,
    hlc: clock.now(),
    ...(pressing ? { button: pressing.id } : {}),
    ...(short?.length ? { short } : {}),
    ...(after.length ? { after } : {}),
  };
  pressing?.made.push(mutation);
  const replaced = op === 'upsert' ? supersededBy(mutation) : [];
  if (replaced.length) outbox = outbox.filter((queued) => !replaced.includes(queued));
  outbox.push(mutation);
  unsaved.queue.push(mutation);
  unsaved.replaced.push(...replaced.map((queued) => queued.id));
  if (row) unsaved.rows.set(entity, (unsaved.rows.get(entity) ?? new Map()).set(entityId, row));
  afterwards(saveQueued);
  afterwards(sayQueued);
}

/**
 * Queued upserts this one fully supersedes; partial overlaps and a possible create stay.
 *
 * Only the latest ones of the row, up to the first that stays. What stays may
 * rest on what came before it: somebody was put on a task, it was moved into a
 * column that asks for somebody, and then it was to be somebody else. With the
 * first of the three dropped, the server was asked for the move before anybody
 * was on the task.
 * A press stays, which changes no field at all, and so does what a press or a
 * comment said with one waits for: they ask after those edits by their ids.
 */
function supersededBy(next: Mutation): Mutation[] {
  const keys = new Set(Object.keys(next.patch));
  const same = outbox.filter((queued) => queued.entity === next.entity && queued.entityId === next.entityId);
  const known = !!tables[next.entity].get(next.entityId)?.seq;
  const awaited = new Set(outbox.flatMap((queued) => queued.after ?? queued.press?.after ?? []));
  const stays = same.findLastIndex((queued, i) =>
    queued.op !== 'upsert' || !!queued.press || awaited.has(queued.id) || (!known && i === 0) || Object.keys(queued.patch).some((key) => !keys.has(key)));
  return same.slice(stays + 1);
}

function scheduleFlush(delay = 250): void {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => void flush(), delay);
}

/** Half the server's 8 MiB body limit; a proxy that allows less answers 413, see `tooLarge`. */
const PUSH_BYTES = 4 * 1024 * 1024;
let pushBytes = PUSH_BYTES;

const encoder = new TextEncoder();
const sizeOf = (mutation: Mutation): number => encoder.encode(JSON.stringify(mutation)).length;

/** The head of the queue within both limits, and never empty, or a large mutation would never go. */
function nextBatch(): { batch: Mutation[]; bytes: number } {
  const batch: Mutation[] = [];
  let bytes = 0;
  for (const mutation of outbox) {
    const size = sizeOf(mutation);
    if (batch.length && (batch.length === 200 || bytes + size > pushBytes)) break;
    batch.push(mutation);
    bytes += size;
  }
  return { batch, bytes };
}

/** One push at a time: a call during a flight gets one follow-up after it, not a second push beside it. */
export function flush(): Promise<void> {
  const flight = flushing;
  if (flight?.generation === generation) return (flight.again ??= flight.done.catch(() => undefined).then(() => flush()));
  const mine: NonNullable<typeof flushing> = { generation, done: Promise.resolve() };
  flushing = mine;
  mine.done = push().finally(() => {
    if (flushing === mine) flushing = null;
  });
  return mine.done;
}

async function push(): Promise<void> {
  if (!workspaceId || !outbox.length || refused === generation) return;
  if (!navigator.onLine) {
    setStatus({ state: 'offline' });
    return;
  }
  const mine = generation;
  const db = idb.currentMirror();
  const { batch, bytes } = nextBatch();
  for (const { id } of batch) leaving.add(id);
  const sent = (heard: boolean) => {
    for (const { id } of batch) {
      leaving.delete(id);
      if (heard) unheard.delete(id); else unheard.add(id);
    }
  };
  try {
    const response = await api.post<PushResponse>('/api/sync/push', { workspaceId, clientId, mutations: batch }, bounded()).catch((err: unknown) => {
      // A refusal of all of it is an answer. A gateway's word about a server that did not finish is none.
      sent(err instanceof ApiError && err.status > 0 && err.status < 500);
      throw err;
    });
    sent(true);
    const failing = response.rejected.filter((r) => (r.status ?? 0) >= 500);
    const declined = response.rejected.filter((r) => !failing.includes(r));
    // Kept before it leaves the outbox, so a reload in between loses nothing.
    if (declined.length) {
      await keepRejected(batch.flatMap((mutation) => {
        const refusal = declined.find((r) => r.id === mutation.id);
        if (refusal === undefined) return [];
        // A new task that was taken, but for the column: that is all there is to keep of it.
        const patch = refusal.code === 'filed_at_start' ? { state_id: mutation.patch.state_id } : mutation.patch;
        return [{ ...mutation, patch, called: called(mutation), reason: refusalText(currentLocale(), refusal) }];
      }), db);
    }
    const done = new Set([...response.accepted, ...declined.map((r) => r.id)]);
    if (mine === generation) outbox = outbox.filter((m) => !done.has(m.id));
    // The mirror the batch came from, even if another workspace is open by now.
    await idb.removeMany(idb.OUTBOX, [...done], db);
    if (mine !== generation) return;

    if (declined.length) {
      console.warn('[sync] server rejected mutations', declined);
      setStatus({ message: refusalText(currentLocale(), declined[0]) });
      // The change was already applied locally, and a row the server did not
      // change will not come back in a delta pull — so the rows a rejection
      // touched are re-read by hand. Without this the screen keeps showing an
      // edit the server refused.
      await undo(batch.filter((mutation) => declined.some((r) => r.id === mutation.id)));
    }
    // The server may have decided values for us (task identifiers, defaults).
    applyChanges(response.patched, unsentByRow());
    await persist(asHeld(response.patched), db);
    for (const mutation of batch) {
      const key = rowKey(mutation.entity, mutation.entityId);
      if (!response.accepted.includes(mutation.id) || !masked.has(key) || isPendingRow(mutation.entity, mutation.entityId)) continue;
      masked.delete(key);
      void resync(mutation.entity, mutation.entityId);
    }

    if (failing.length) {
      // The server failed on these (a locked database, say) rather than refused them: kept queued, sent again later.
      retryDelay = Math.min(retryDelay * 2, 30_000);
      setStatus({ pending: outbox.length, state: 'error', message: failing[0].reason });
      scheduleFlush(retryDelay);
      return;
    }
    setStatus({ pending: outbox.length, state: outbox.length ? 'syncing' : 'synced', lastSyncedAt: Date.now() });
    retryDelay = 1000;
    if (outbox.length) scheduleFlush(0);
    else await pull();
  } catch (err) {
    if (mine !== generation) return;
    if (err instanceof ApiError && err.status === 413) {
      await tooLarge(batch, bytes, db);
    } else if (err instanceof ApiError && err.status === 403) {
      // Not a member any more, or a read-only token: kept, but not resent before the next start.
      refused = mine;
      setStatus({ state: 'error', message: translate(currentLocale(), 'sync.refused', { reason: err.message }) });
    } else {
      handleError(err);
    }
  }
}

/** A page being left beacons its queue (64 KiB cap; a keepalive fetch was measured to drop); the server skips a mutation it already applied. */
function sendOnLeave(): void {
  // A beacon carries the cookie only, not the packaged app's bearer token.
  if (!workspaceId || !outbox.length || refused === generation || !navigator.onLine || sessionToken()) return;
  if (typeof navigator.sendBeacon !== 'function') return;
  const batch: Mutation[] = [];
  let bytes = 0;
  for (const mutation of outbox) {
    bytes += sizeOf(mutation);
    if (bytes > 60_000) break;
    batch.push(mutation);
  }
  if (!batch.length) return;
  // Nobody waits for its answer, and the page may be come back to.
  for (const { id } of batch) unheard.add(id);
  const body = new Blob([JSON.stringify({ workspaceId, clientId, mutations: batch })], { type: 'application/json' });
  navigator.sendBeacon(serverUrl('/api/sync/push'), body);
}

/** A 413: halve the batch; one mutation too large alone is dropped like a rejection, or it blocks the queue for good. */
async function tooLarge(batch: Mutation[], bytes: number, db: string): Promise<void> {
  if (batch.length > 1) {
    pushBytes = Math.max(1, Math.floor(bytes / 2));
    scheduleFlush(0);
    return;
  }
  console.warn('[sync] server refused a mutation as too large', batch[0].entity, batch[0].entityId);
  const reason = translate(currentLocale(), 'sync.tooLarge');
  await keepRejected([{ ...batch[0], reason }], db);
  outbox = outbox.filter((mutation) => mutation.id !== batch[0].id);
  await idb.removeMany(idb.OUTBOX, [batch[0].id], db);
  setStatus({ pending: outbox.length, message: reason });
  await undo(batch);
  if (outbox.length) scheduleFlush(0);
}

let keeping: Promise<void> = Promise.resolve();

/** Adds refused changes to the mirror's list (the newest 50); chained, so two pushes cannot overwrite each other's. */
function keepRejected(changes: RejectedChange[], db: string): Promise<void> {
  if (!changes.length) return Promise.resolve();
  keeping = keeping.catch(() => undefined).then(async () => {
    const ids = new Set(changes.map((change) => change.id));
    const before = (await idb.getMeta<RejectedChange[]>(REJECTED, db)) ?? [];
    const kept = [...before.filter((change) => !ids.has(change.id)), ...changes].slice(-50);
    await idb.setMeta(REJECTED, kept, db);
    if (db === idb.currentMirror()) setStatus({ rejected: kept });
  });
  return keeping;
}

/** Forget the refused changes of the open workspace. */
export function dismissRejected(): Promise<void> {
  const db = idb.currentMirror();
  setStatus({ rejected: [] });
  keeping = keeping.catch(() => undefined).then(async () => {
    await idb.setMeta(REJECTED, [], db);
    if (db === idb.currentMirror()) setStatus({ rejected: [] });
  });
  return keeping;
}

/**
 * Read one row back from the server and take it as it is.
 *
 * A pull is a delta, so a row the server did not change is a row no pull will
 * ever mention again — and that is the hole this fills. Two callers need it
 * and they need the same thing: `undo` below, for a write the server refused,
 * and `resync` for a row this device has reason to believe it holds wrongly.
 *
 * Deliberately *not* merged into what is here. The point of asking is that the
 * local copy is not trusted, and the outbox is empty of it by the time either
 * caller asks — `flush` drops a mutation before it undoes it, and `resync`
 * checks. An edit queued while the answer was on its way stays on top, as in a pull.
 */
async function reread(entity: EntityName, id: string): Promise<void> {
  const mine = generation;
  const db = idb.currentMirror();
  const row = await api.get<Record<string, unknown>>(`/api/${COLLECTIONS[entity]}/${id}`, bounded());
  if (mine !== generation) return;
  applyChanges({ [entity]: [row] } as ChangeSet, unsentByRow());
  await persist({ [entity]: [row] } as ChangeSet, db);
}

/**
 * Throw away what this device holds for one row and take the server's.
 *
 * For the caller that can *tell* its copy is wrong — a page whose CRDT and
 * whose text disagree, say, which the server never stores and which no merge
 * can repair, because merging a good state into a bad one keeps the bad one.
 * Nothing happens while the row is still queued: then the disagreement is just
 * this device being ahead, which is the ordinary case and not a fault.
 *
 * Quiet on failure. It is a repair, not a write somebody is waiting on, and
 * the screen it was called from is no worse off than before it tried.
 */
export async function resync(entity: EntityName, id: string): Promise<void> {
  if (isPendingRow(entity, id)) return;
  try {
    await reread(entity, id);
  } catch {
    /* offline, or gone — the next attempt is the next time somebody looks */
  }
}

/**
 * Put back what the server would not take.
 *
 * One read per rejected row, which is fine: a rejection is rare by design — the
 * interface does not offer moves the rules forbid, so this is the path for the
 * API, another device, or a rule that changed while somebody was offline.
 */
async function undo(rejected: Mutation[]): Promise<void> {
  const seen = new Set<string>();
  for (const mutation of rejected) {
    const key = `${mutation.entity}:${mutation.entityId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      await reread(mutation.entity, mutation.entityId);
    } catch (error) {
      /*
       * A row the server does not have, because it refused to create it.
       *
       * "The next full sync settles it" was the comment here, and it does not:
       * a pull is a delta, and a row that was never created is a row no delta
       * will ever mention. So the optimistic copy stayed on the device
       * indefinitely — visible, editable, and gone the moment anybody reloaded
       * from a snapshot. It looked exactly like a duplicate the server had
       * accepted.
       *
       * Rare by design, as the note above says, because the interface does not
       * offer moves the rules forbid — but connecting a mailbox is the case
       * where a person can trip a uniqueness rule by typing, and it turned two
       * rows out of one.
       *
       * Narrow on purpose. Only a definite 404, and only for a row this device
       * invented: a row that has a `seq` came down a pull, so the server had it
       * once and a 404 now means something else — deleted elsewhere, or a
       * permission that changed — and dropping it locally would be guessing.
       */
      const invented = !byId(mutation.entity, mutation.entityId)?.seq;
      if (error instanceof ApiError && error.status === 404 && invented) {
        forgetLocal(mutation.entity, mutation.entityId);
        await idb.remove(mutation.entity, mutation.entityId);
        continue;
      }
      // Anything else: gone, unreadable, or a bad moment on the network.
    }
  }
}

function handleError(err: unknown): void {
  const offline = !navigator.onLine || (err instanceof ApiError && err.status === 0);
  if (offline) {
    setStatus({ state: 'offline', message: undefined });
  } else if (err instanceof ApiError && err.status === 401) {
    setStatus({ state: 'error', message: translate(currentLocale(), 'sync.sessionExpired') });
    void suspend();
    window.dispatchEvent(new CustomEvent('kolibri:signed-out'));
    return;
  } else {
    setStatus({ state: 'error', message: err instanceof Error ? err.message : translate(currentLocale(), 'sync.failed') });
  }
  retryDelay = Math.min(retryDelay * 2, 30_000);
  // One retry pending at a time, however many requests failed meanwhile.
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (navigator.onLine) void flush().then(() => pull());
  }, retryDelay);
}

/* --------------------------------------------------------------- realtime */

/**
 * A frame on the sync stream that is not a change.
 *
 * The stream carries `change`, which is this file's own business, and anything
 * else a capability wants pushed to it. Presence is the one today, and it used
 * to be four calls from here into `modules/chat/presence` — the sync engine
 * knowing which capability wanted its frames, which is backwards: sync owns the
 * connection, the capability owns what the frame means.
 */
export interface StreamHandler {
  /** The event name the server sends. */
  event: string;
  /** `first` is true for the first frame after the connection opened. */
  onFrame(data: string, first: boolean): void;
  /** The connection opened, or came back after a drop. */
  onOpen?(): void;
  /** The connection went away; whatever this was showing is now stale. */
  onDrop?(): void;
}

const handlers: StreamHandler[] = [];

/** @port a handler for one kind of frame on the live connection */
export function onStream(handler: StreamHandler): void {
  if (!handlers.includes(handler)) handlers.push(handler);
}

function connect(): void {
  stream?.close();
  if (!workspaceId) return;
  // `EventSource` cannot set a header, which is why the server has always read
  // `access_token` from the query for this one endpoint. A browser sends
  // neither and is authenticated by the cookie `withCredentials` carries.
  const token = sessionToken();
  const auth = token ? `&access_token=${encodeURIComponent(token)}` : '';
  stream = new EventSource(
    serverUrl(`/api/sync/stream?workspace=${workspaceId}&client=${clientId}${auth}`),
    { withCredentials: true },
  );
  stream.addEventListener('change', () => void pull());
  // Anything else riding the same connection is handled entirely separately: it
  // carries no cursor, so it never triggers a pull and a dropped frame costs
  // nothing but a stale dot until the next one.
  let first = true;
  for (const handler of handlers) {
    stream.addEventListener(handler.event, (event) => {
      try {
        handler.onFrame((event as MessageEvent).data, first);
      } catch {
        /* malformed frame: the next one will be fine */
      }
    });
  }
  stream.addEventListener('error', () => {
    // EventSource reconnects on its own; a pull on recovery closes any gap.
    for (const handler of handlers) handler.onDrop?.();
    if (stream?.readyState === EventSource.CLOSED) setTimeout(connect, 5000);
  });
  stream.addEventListener('open', () => {
    first = true;
    for (const handler of handlers) handler.onOpen?.();
    void pull();
  });
}

window.addEventListener('online', () => {
  setStatus({ state: 'syncing' });
  void flush().then(() => pull());
  connect();
});
window.addEventListener('offline', () => setStatus({ state: 'offline' }));
window.addEventListener('pagehide', sendOnLeave);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && navigator.onLine) void pull();
});
setInterval(() => {
  if (navigator.onLine && workspaceId && document.visibilityState === 'visible') void pull();
}, 60_000);

