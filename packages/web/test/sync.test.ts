/**
 * The client, tested where it actually lives: the real store, the real outbox
 * and the real sync engine, running against a real server, with the network
 * switched off underneath them.
 *
 * These are the paths the API tests cannot reach. A server test can prove the
 * merge rule; only this can prove that a change typed on a train survives the
 * tunnel, the reload and somebody else editing the same task meanwhile.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-client-${process.pid}`;

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { Clock, crdt, timestampOf, toggleTask } from '@kolibri/shared';
import { directFetch, installBrowser, net, settle } from './browser.ts';

// Before anything from `src/lib` is loaded: those modules read `localStorage`
// and `navigator` at import time.
installBrowser();

const { server } = await import('../../server/src/index.ts');
const { writeEntity } = await import('../../server/src/kernel/write-path/repo.ts');
const { serverClock } = await import('../../server/src/kernel/write-path/bootstrap.ts');
const store = await import('../src/kernel/sync/store');
const sync = await import('../src/kernel/sync/sync');
const mutations = await import('../src/kernel/sync/mutations');
const idb = await import('../src/kernel/sync/idb');
const clock = await import('../src/kernel/sync/clock');

let workspaceId = '';
let projectId = '';
let userId = '';

/** The other device: online even when this client is not. */
async function otherDevice(path: string, body?: unknown, method?: string): Promise<any> {
  const response = await directFetch(`${net.base}${path}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { 'content-type': 'application/json', cookie: net.cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (response.status >= 400) throw new Error(`${response.status} ${path}: ${text}`);
  return text ? JSON.parse(text) : null;
}

/** Another device's write, carrying a stamp it made itself. */
const pushAs = (clientId: string, entityId: string, patch: Record<string, unknown>, hlc: string) =>
  otherDevice('/api/sync/push', {
    workspaceId, clientId,
    mutations: [{ id: crypto.randomUUID(), entity: 'task', entityId, op: 'upsert', patch, hlc }],
  });

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  net.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const session = await (await import('../src/kernel/sync/api')).api.register({
    email: 'ada@example.com', name: 'Ada', password: 'correct horse battery',
  });
  userId = session.user.id;
  workspaceId = session.workspaces[0].id;
  const project = await otherDevice(`/api/workspaces/${workspaceId}/projects`, { name: 'Client', key: 'CLI' });
  projectId = project.id;

  await sync.start(workspaceId, userId);
});

after(() => {
  sync.stop();
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});

describe('the clock, learned from ordinary traffic', () => {
  /*
   * The unit tests either side of this one prove that the server sends its
   * clock and that the formatter uses it. Only this can prove the wire between
   * them: that a real response, through the real `api.ts`, actually leaves a
   * reading behind. It is the half that was missing when every relative
   * timestamp in the app was five minutes old.
   */
  it('is measured from the real responses, not left at this device', async () => {
    const clock = await import('../src/kernel/sync/clock');
    const sample = clock.lastSample();
    assert.ok(sample, 'signing in and pulling should have left a reading');
    assert.ok(sample.rtt >= 0 && sample.rtt < 10_000, `a local round trip, not a guess (${sample.rtt}ms)`);
    // This server *is* this process, so the two clocks are the same one and the
    // offset has to come out at nothing. A reading that drifts here is the
    // arithmetic being wrong, not the machines disagreeing.
    assert.ok(Math.abs(clock.clockOffset()) < 1000, `offset ${clock.clockOffset()}ms against our own clock`);
  });
});

describe('the first load', () => {
  it('fills the store from the server and writes it all to IndexedDB', async () => {
    assert.equal(store.byId('project', projectId)?.name, 'Client', 'the project the other device made');
    assert.ok(store.list('state', (s) => s.project_id === projectId).length >= 3, 'and its workflow states');

    // What is in IndexedDB is what a reload will find. If the pull only landed
    // in memory, the app would come back empty and nobody would notice offline.
    const stored = await idb.readAll('project');
    assert.ok(stored.some((row: any) => row.id === projectId), 'the project is on disk, not only in memory');
  });
});

describe('writing while offline', () => {
  let taskId = '';

  it('shows the change immediately and keeps it in the outbox', async () => {
    net.online = false;

    taskId = mutations.createTask({ project_id: projectId, title: 'Fix the tunnel' }, userId);
    // The interface reads the store, so this is what somebody sees — before any
    // network call has been attempted, let alone answered.
    assert.equal(store.byId('task', taskId)?.title, 'Fix the tunnel');

    await sync.flush();
    await settle(20);
    assert.equal(sync.getStatus().state, 'offline');
    assert.equal(sync.getStatus().pending, 1, 'one change waiting');

    const queued = await idb.readAll(idb.OUTBOX);
    assert.equal(queued.length, 1, 'and it is on disk, so a reload does not lose it');
    assert.equal((queued[0] as any).entityId, taskId);
  });

  it('sends it the moment the network comes back, and takes the server values', async () => {
    net.online = true;
    await sync.flush();
    await settle(20);

    assert.equal(sync.getStatus().pending, 0, 'the outbox is empty');
    assert.equal((await idb.readAll(idb.OUTBOX)).length, 0, 'on disk too');

    const onServer = await otherDevice(`/api/tasks/${taskId}`);
    assert.equal(onServer.title, 'Fix the tunnel', 'the server has the change');

    // The identifier was a placeholder until the server decided it.
    assert.match(store.byId('task', taskId)!.identifier, /^CLI-\d+$/, 'and the server’s answer replaced the guess');
  });
});

describe('two devices editing one task', () => {
  it('keeps both changes, because the merge is per field', async () => {
    const taskId = mutations.createTask({ project_id: projectId, title: 'Write it down' }, userId);
    await sync.flush();
    await settle(20);

    // This client goes offline and changes the priority.
    net.online = false;
    mutations.update('task', taskId, { priority: 'urgent' });
    await settle(10);

    // Meanwhile somebody else renames it.
    await otherDevice(`/api/tasks/${taskId}`, { title: 'Write it down properly' }, 'PATCH');

    net.online = true;
    await sync.flush();
    await settle(20);
    await sync.pull();
    await settle(20);

    const merged = store.byId('task', taskId)!;
    assert.equal(merged.priority, 'urgent', 'the field this device changed');
    assert.equal(merged.title, 'Write it down properly', 'and the field the other one did');

    const onServer = await otherDevice(`/api/tasks/${taskId}`);
    assert.equal(onServer.priority, 'urgent', 'and the server agrees with both');
    assert.equal(onServer.title, 'Write it down properly');
  });

  /**
   * The contest the hybrid logical clock exists for, between machines that
   * disagree about what time it is.
   *
   * A stamp is `<wall clock>-<counter>-<device>`, so whoever's wall clock reads
   * highest wins the field — and `observe` only ever drags a clock *forward*.
   * A browser five minutes fast therefore won every field it touched, and went
   * on winning for five minutes against everybody who edited afterwards. That
   * is the same disagreement that made "geändert vor 5 Minuten" appear under a
   * task saved a second ago, seen from the write path instead of the screen.
   * The server restamps a stamp that runs ahead of it, so the later writer wins (DAT-04).
   */
  it('keeps a field from a device whose clock is five minutes fast, even if that device stamps its own', async () => {
    const taskId = mutations.createTask({ project_id: projectId, title: 'Whose turn' }, userId);
    await sync.flush();
    await settle(20);

    // What the client used to send: a stamp off a browser clock that is wrong.
    const fast = new Clock('fast-device', () => Date.now() + 5 * 60_000);
    await pushAs('fast-device', taskId, { title: 'From the fast device' }, fast.now());

    // This client edits the same field afterwards, on the server's clock.
    mutations.update('task', taskId, { title: 'From here, later' });
    await sync.flush();
    await settle(20);

    const onServer = await otherDevice(`/api/tasks/${taskId}`);
    assert.equal(onServer.title, 'From here, later', 'the wrong clock took the field from the later writer');
  });

  it('settles it by who wrote last, once both stamp on the workspace clock', async () => {
    const taskId = mutations.createTask({ project_id: projectId, title: 'Whose turn again' }, userId);
    await sync.flush();
    await settle(20);

    // The same device with the same wrong clock, reading the offset it measured
    // from the server instead of trusting itself — which is exactly what
    // `sync.ts` hands its HLC now.
    const corrected = new Clock('fast-device', clock.now);
    await pushAs('fast-device', taskId, { title: 'From the fast device' }, corrected.now());
    await settle(20);

    mutations.update('task', taskId, { title: 'From here, later' });
    await sync.flush();
    await settle(20);

    const onServer = await otherDevice(`/api/tasks/${taskId}`);
    assert.equal(onServer.title, 'From here, later', 'the later edit wins, whatever the other device thinks the time is');
  });

  it('does not resurrect a task somebody else deleted', async () => {
    const taskId = mutations.createTask({ project_id: projectId, title: 'Temporary' }, userId);
    await sync.flush();
    await settle(20);

    await otherDevice(`/api/tasks/${taskId}`, undefined, 'DELETE');
    await sync.pull();
    await settle(20);

    assert.equal(store.byId('task', taskId), undefined, 'gone here as well');
    // The row itself is kept as a tombstone: that is how a third device learns.
    assert.ok(store.tables.task.get(taskId)?.deleted_at, 'as a tombstone rather than a hole');
  });
});

describe('coming back after a reload', () => {
  it('starts from IndexedDB with no network at all, outbox included', async () => {
    const pendingTitle = 'Typed in a lift';
    net.online = false;
    const pendingId = mutations.createTask({ project_id: projectId, title: pendingTitle }, userId);
    await settle(10);

    // A reload is a fresh sync engine over the same IndexedDB: the query makes
    // Node load a second copy of the module, while `store` and `idb` — imported
    // by their plain names — stay the singletons they are in a browser tab.
    store.reset();
    // The specifier is built rather than written out so it stays a runtime
    // value: a literal would be resolved at compile time and the query — the
    // whole point — would look like a module that does not exist.
    const fresh = `${'../src/kernel/sync/sync.ts'}?reload=1`;
    const reloaded = (await import(fresh)) as typeof sync;
    await reloaded.start(workspaceId, userId);
    await settle(30);

    assert.equal(store.byId('project', projectId)?.name, 'Client', 'the workspace is there with the network down');
    assert.equal(store.byId('task', pendingId)?.title, pendingTitle, 'including the change that never left the device');
    assert.ok(reloaded.getStatus().pending >= 1, 'and it is still queued to send');

    net.online = true;
    await reloaded.flush();
    await settle(30);
    const onServer = await otherDevice(`/api/tasks/${pendingId}`);
    assert.equal(onServer.title, pendingTitle, 'and it arrives once there is a network');
    reloaded.stop();
  });
});

describe('a connection that goes between a change and the pull behind it', () => {
  it('leaves the whole task on the disk, and not only what the server decided about it', async () => {
    const { id } = await otherDevice(`/api/workspaces/${workspaceId}/tasks`, { project_id: projectId, title: 'The till is slow' });
    await sync.pull();
    const through = globalThis.fetch;
    globalThis.fetch = ((url: string, init?: RequestInit) =>
      (String(url).includes('/sync/pull') ? Promise.reject(new TypeError('Failed to fetch')) : through(url, init))) as typeof fetch;
    try {
      mutations.update('task', id, { priority: 'high' });
      await sync.flush();
      assert.equal(sync.getStatus().pending, 0, 'the change is with the server');
      const saved = (await idb.readAll('task')).find((one: { id: string }) => one.id === id);
      assert.deepEqual([saved?.title, saved?.project_id, saved?.priority], ['The till is slow', projectId, 'high']);
      assert.ok(saved?.touched_at, 'with the date the server put on it');
    } finally {
      globalThis.fetch = through;
    }
    await sync.pull();
  });
});

describe('a mirror an older app writes into as well', () => {
  it('is read again from the start, so a rule that runs is in the list', async () => {
    const states = await otherDevice(`/api/workspaces/${workspaceId}/states?project_id=${projectId}`);
    const rule = await otherDevice(`/api/workspaces/${workspaceId}/rules`, {
      name: 'Day one', project_id: projectId,
      definition: { v: 1, when: { on: 'entered', states: [states[0].id] }, if: [], then: [{ do: 'priority', to: 'low' }], options: {} },
    });
    await sync.pull();
    assert.equal(store.byId('automation', rule.id)?.name, 'Day one');

    // A second tab, still the app from before the update: it does not say that
    // it can read rules, and keeps what it is sent in the mirror both share.
    const theirs = await otherDevice(`/api/sync/pull?workspace=${workspaceId}&since=${Number(rule.seq) - 1}`);
    const kept = theirs.changes.automation.find((row: any) => row.id === rule.id);
    assert.ok(kept.deleted_at, 'an app that cannot read a rule is told it is gone');
    await idb.putMany([{ store: 'automation', values: [kept] }]);

    const again = async (query: string) => {
      const pulled: string[] = [];
      const through = globalThis.fetch;
      globalThis.fetch = ((url: string, init?: RequestInit) => { if (String(url).includes('/sync/pull')) pulled.push(String(url)); return through(url, init); }) as typeof fetch;
      store.reset();
      const fresh = `${'../src/kernel/sync/sync.ts'}?${query}`;
      const reloaded = (await import(fresh)) as typeof sync;
      await reloaded.start(workspaceId, userId);
      await settle(30);
      reloaded.stop();
      globalThis.fetch = through;
      return pulled;
    };
    const pulled = await again('beside=1');
    assert.equal(store.byId('automation', rule.id)?.name, 'Day one', 'the rule the server runs is in the list again');
    assert.match(pulled[0], /since=0&/);
    // Once: what came down then is whole, and the next start goes on from there.
    assert.doesNotMatch((await again('beside=2'))[0], /since=0&/);
  });
});

describe('a role that changes while the app is in use', () => {
  it('takes what a guest is not sent off the screen and off the disk, and brings it back', async () => {
    const meeting = await otherDevice(`/api/workspaces/${workspaceId}/meetings`, { title: 'Weekly', starts_at: Date.now() });
    await sync.pull();
    const own = store.list('member', (row) => row.user_id === userId)[0];
    const become = async (role: string) => {
      writeEntity('member', own.id, { role }, { workspaceId, actorId: userId, hlc: serverClock.now(), system: true });
      await sync.pull();
      const saved = (await idb.readAll('meeting')).map((row: { id: string }) => row.id);
      return [store.byId('meeting', meeting.id)?.title, saved.includes(meeting.id)];
    };
    assert.deepEqual(await become('guest'), [undefined, false]);
    assert.deepEqual(await become('owner'), ['Weekly', true]);
  });
});

describe('a project that is closed while the app is in use', () => {
  it('leaves the screen and the disk with everything in it, and comes back whole', async () => {
    const closed = await otherDevice(`/api/workspaces/${workspaceId}/projects`, { name: 'Merger', key: 'MRG' });
    const card = await otherDevice(`/api/workspaces/${workspaceId}/tasks`, { project_id: closed.id, title: 'Prices' });
    await otherDevice(`/api/workspaces/${workspaceId}/comments`, { task_id: card.id, body: 'Too high' });
    await sync.pull();
    const own = store.list('projectMember', (row) => row.project_id === closed.id && row.user_id === userId)[0];
    const write = (entity: 'project' | 'projectMember', id: string, patch: Record<string, unknown>, op?: 'delete') =>
      writeEntity(entity, id, patch, { workspaceId, actorId: userId, hlc: serverClock.now(), system: true, op });
    const holds = async () => {
      await sync.pull();
      const saved = (await Promise.all((['project', 'task', 'comment', 'state', 'purge'] as const).map((entity) => idb.readAll<any>(entity)))).flat();
      const about = (rows: any[]) => rows.filter((row) => [row.id, row.project_id, row.task_id].some((id) => id === closed.id || id === card.id)).length;
      return [about(store.listAll('project')), about(store.listAll('task')), about(store.listAll('comment')), about(saved), store.listAll('purge').length];
    };
    if (own) write('projectMember', own.id, {}, 'delete');
    const open = await holds();
    assert.ok(open[0] === 1 && open[1] === 1 && open[2] === 1 && open[3] > 3);

    // A change is under way when it closes: refused, and the line says to which task, which has gone by then.
    net.online = false;
    const { identifier } = store.byId('task', card.id)!;
    mutations.updateTasks([store.byId('task', card.id)!], { priority: 'high' });
    mutations.comment({ task_id: card.id }, 'Still too high', userId);
    write('project', closed.id, { visibility: 'private' });
    net.online = true;
    await sync.pull();
    assert.equal(store.byId('task', card.id), undefined);
    await sync.flush();
    await settle();
    assert.deepEqual(await holds(), [0, 0, 0, 0, 0]);
    const { rejected } = sync.getStatus();
    assert.deepEqual(rejected.map(({ called }) => [called?.title, called?.on]), [['Prices', undefined], [undefined, identifier]]);
    assert.deepEqual([...new Set(rejected.map(({ reason }) => reason))], ['What this was about was deleted, or you can no longer open it.']);
    await sync.dismissRejected();

    write('project', closed.id, { visibility: 'public' });
    assert.deepEqual(await holds(), open);
  });
});

describe('a write the server refuses', () => {
  it('leaves nothing behind when it was a create', async () => {
    /*
     * The bug this pins: `undo` re-read the rejected row from the server and
     * swallowed the 404, on the theory that "the next full sync settles it".
     * A pull is a delta, and a row that was never created is a row no delta
     * will ever mention — so the optimistic copy stayed on the device, looking
     * exactly like a duplicate the server had accepted.
     *
     * Found by connecting the same mailbox twice on a screen, which is the
     * case where a person can trip a uniqueness rule by typing. Every other
     * guard fires on moves the interface does not offer, which is why this
     * survived so long.
     */
    await otherDevice(`/api/workspaces/${workspaceId}`, { features: { mail: true } }, 'PATCH');
    const first = await otherDevice(`/api/workspaces/${workspaceId}/mailboxes`, {
      address: 'support@example.com', host: 'imap.example.com',
    });
    await sync.pull();
    assert.equal(store.byId('mailbox', first.id)?.address, 'support@example.com');

    // The same address again, from this device. The server refuses it.
    const doomed = mutations.create('mailbox', {
      address: 'support@example.com', host: 'imap.example.com', port: 993, encryption: 'tls',
      access: 'workspace', members: [], enabled: 1, sync_days: 365,
    });
    assert.ok(store.byId('mailbox', doomed), 'the optimistic row is shown while it is in flight');

    await sync.flush();
    await settle(20);

    assert.equal(store.byId('mailbox', doomed), undefined, 'the refused row is gone from the store');
    assert.equal((await idb.readAll('mailbox')).some((row: any) => row.id === doomed), false,
      'and gone from IndexedDB, or a reload brings it back');
    // The one the server did take is untouched.
    assert.equal(store.byId('mailbox', first.id)?.address, 'support@example.com');
  });

  it('keeps a row the server merely would not change', async () => {
    /*
     * The other half, and the reason the fix is narrow. A row that came down a
     * pull has a `seq`; the server had it once. A rejection then means the edit
     * was refused, not that the row is imaginary — so it is re-read and kept,
     * never dropped.
     */
    const mailbox = store.list('mailbox')[0];
    assert.ok(mailbox?.seq, 'this row came from the server');
    // A restricted mailbox with nobody on it is refused by the entity rule —
    // a real rejection, not a value the server quietly corrects, which is what
    // an invalid port would have been.
    mutations.update('mailbox', mailbox.id, { access: 'members', members: [] });
    await sync.flush();
    await settle(20);
    assert.ok(store.byId('mailbox', mailbox.id), 'a refused edit does not delete the row');
    assert.equal(store.byId('mailbox', mailbox.id)?.access, 'workspace', 'and the refused change is undone');
  });
});

describe('the store itself', () => {
  it('hides deleted rows from lists but keeps them for the sync engine', () => {
    const id = crypto.randomUUID();
    store.tables.label.set(id, { id, name: 'Gone', deleted_at: Date.now(), workspace_id: workspaceId });
    assert.equal(store.list('label', (l) => l.id === id).length, 0);
    assert.equal(store.byId('label', id), undefined);
    assert.ok(store.tables.label.get(id), 'still addressable, because a tombstone has to sync');
    store.tables.label.delete(id);
  });

  it('merges a server row into a local one instead of replacing it', () => {
    const id = crypto.randomUUID();
    store.tables.task.set(id, { id, title: 'Local', description: 'typed here', project_id: projectId });
    store.applyChanges({ task: [{ id, title: 'From the server' }] } as never);

    const row = store.tables.task.get(id);
    assert.equal(row.title, 'From the server');
    assert.equal(row.description, 'typed here', 'a field the response left out is not a field that was cleared');
    store.tables.task.delete(id);
  });
});

/**
 * The bug this was written for: the page rendered the new draft and the
 * editor opened on the old one, on the same screen, for as long as the device
 * lived.
 *
 * Two halves, each sound on its own. The server rebuilt a page's CRDT with
 * `fromText` on every whole-document write, and `fromText` mints the same
 * character identities every call — so the second rebuild named the same
 * characters as the first and disagreed about what letters they were. The
 * client then *merged* that into what it had, unconditionally, and a merge
 * keeps the identity it already holds. Everything but the editor reads
 * `content`, so the page looked right and only the textarea was wrong.
 *
 * It needs the real client against the real server, because neither half is
 * visible from inside the other.
 */
describe('a page rewritten whole by somebody else', () => {
  let pageId = '';

  it('is what the editor opens on, not the version this device saw first', async () => {
    const page = await otherDevice(`/api/workspaces/${workspaceId}/pages`, {
      title: 'Applikationsverantwortlichkeiten',
      content: 'Stand 09.10.2026 — Entwurf.\n',
    });
    pageId = page.id;
    await sync.pull();
    await settle(20);
    assert.equal(crdt.textOf(store.byId('page', pageId)!.body), 'Stand 09.10.2026 — Entwurf.\n');

    // An agent over MCP, a script over the API: a whole document, no CRDT.
    await otherDevice(`/api/pages/${pageId}`, { content: 'Stand 10.10.2026 — Entwurf.\n' }, 'PATCH');
    await sync.pull();
    await settle(20);

    const row = store.byId('page', pageId)!;
    assert.equal(row.content, 'Stand 10.10.2026 — Entwurf.\n', 'what every screen but the editor renders');
    assert.equal(crdt.textOf(row.body), row.content, 'and what the editor renders — these used to disagree');
  });

  it('is put right on a device already holding the bad copy, which no pull could do', async () => {
    // Not a made-up state: this is what the old pair actually produced and is
    // sitting in people's IndexedDB now — the rebuild for a long first draft
    // merged with the rebuild for a shorter second one, the two disagreeing
    // about every character they both name, and the overhang of the longer
    // one left behind with nothing to say it has gone.
    //
    // This shape is the reason the repair has to be a repair. A state whose
    // ids mean one thing here and another thing on the server cannot be
    // merged back into line by anything: the tombstones the server sends land
    // on whichever letters this device happens to have under those ids.
    const row = store.byId('page', pageId)!;
    const asItWent = crdt.merge(
      crdt.fromText('Stand 01.10.2026 — Entwurf, viel ausführlicher und länger.\n', 'server'),
      crdt.fromText(String(row.content), 'server'),
    );
    store.tables.page.set(pageId, { ...row, body: asItWent });
    assert.notEqual(crdt.textOf(asItWent), row.content, 'the editor and the page disagree');
    assert.notEqual(
      crdt.textOf(crdt.merge(asItWent, row.body)), row.content,
      'and the row the server holds cannot merge it back into line — that is the point',
    );

    // A delta pull will never mention this page again — the server did not
    // change it. Reading the row back is the only thing that can.
    await sync.resync('page', pageId);
    await settle(20);

    assert.equal(crdt.textOf(store.byId('page', pageId)!.body), 'Stand 10.10.2026 — Entwurf.\n');
  });

  it('leaves a copy alone while this device still has something unsent for it', async () => {
    net.online = false;
    const typed = crdt.edit(store.byId('page', pageId)!.body, 'Stand 10.10.2026 — Entwurf.\nUnd noch ein Satz.\n', 'here');
    mutations.update('page', pageId, { body: typed });

    await sync.resync('page', pageId);
    assert.match(
      crdt.textOf(store.byId('page', pageId)!.body), /noch ein Satz/,
      'a repair must never be a way to lose what is still queued',
    );

    net.online = true;
    await sync.flush();
    await settle(30);
    assert.equal(sync.getStatus().pending, 0);
  });
});

describe('a box ticked in the page as it is read', () => {
  /*
   * The page view ticks a checkbox by writing the body the way the editor does
   * — `crdt.edit` of the merged state, with the text alongside it — and these
   * two cases are why it has to.
   *
   * A tick is one character. Sent as a *replacement*, it is a whole new
   * document that happens to differ by that character, and the second case
   * below is what that costs somebody who was writing at the time. The first
   * is the same minute, done the way the code does it.
   */
  const checklist = '- [ ] Server\n- [ ] Client\n';

  it('keeps the paragraph somebody else was writing while it was ticked', async () => {
    const made = await otherDevice(`/api/workspaces/${workspaceId}/pages`, { title: 'Abnahme', content: checklist });
    await sync.pull();
    await settle(20);
    const base = store.byId('page', made.id)!.body;

    // This device, on a train: tick the second box, exactly as `rewrite` does.
    net.online = false;
    const ticked = toggleTask(crdt.textOf(base), 1);
    mutations.update('page', made.id, { body: crdt.edit(base, ticked, 'here'), content: ticked });

    // Meanwhile somebody with the editor open adds a sentence under it.
    const theirs = crdt.edit(base, `${checklist}\nNoch ein Absatz.\n`, 'other');
    await otherDevice(`/api/pages/${made.id}`, { body: JSON.stringify(theirs) }, 'PATCH');

    net.online = true;
    await sync.flush();
    await sync.pull();
    await settle(30);

    const row = store.byId('page', made.id)!;
    assert.match(row.content, /- \[x\] Client/, 'the tick survived');
    assert.doesNotMatch(row.content, /- \[x\] Server/, 'and only the box that was clicked');
    assert.match(row.content, /Noch ein Absatz/, 'so did the sentence written at the same time');
    assert.equal(crdt.textOf(row.body), row.content, 'and the two halves of the row still agree');
  });

  it('would have eaten it, had the tick been sent as a whole document', async () => {
    // Not a hypothetical: `content` on its own is a replacement and says so —
    // `replacementBody` on the server tombstones what was there. That is right
    // for MCP and the API, who mean the document they sent, and wrong for a
    // checkbox, who means one character.
    const made = await otherDevice(`/api/workspaces/${workspaceId}/pages`, { title: 'Abnahme, falsch', content: checklist });
    await sync.pull();
    await settle(20);
    const base = store.byId('page', made.id)!.body;

    const theirs = crdt.edit(base, `${checklist}\nNoch ein Absatz.\n`, 'other');
    await otherDevice(`/api/pages/${made.id}`, { body: JSON.stringify(theirs) }, 'PATCH');

    const asReplacement = toggleTask(crdt.textOf(base), 1);
    await otherDevice(`/api/pages/${made.id}`, { content: asReplacement }, 'PATCH');

    const onServer = await otherDevice(`/api/pages/${made.id}`);
    assert.match(String(onServer.content), /- \[x\] Client/);
    assert.doesNotMatch(String(onServer.content), /Noch ein Absatz/, 'their sentence is gone — this is the cost');
  });
});

/*
 * Last in the file, and it has to be.
 *
 * An HLC stamp may never go backwards — that is what the counter beside the
 * wall clock is for — so a device told that the workspace is a minute ahead
 * keeps stamping a minute ahead until real time catches up, and there is no
 * walking it back. Proving the stamp follows the measured clock therefore
 * costs a minute of this client's future, which is free here only because
 * nothing runs after it.
 */
describe('what a stamp is made from, in the real engine', () => {
  it('is the clock measured from the server, not the browser\'s own', async () => {
    const sentAt = Date.now();
    clock.observeServerTime(sentAt + 60_000, sentAt, sentAt);

    const stamped = timestampOf(sync.clock.now());
    assert.ok(
      Math.abs(stamped - (Date.now() + 60_000)) < 1000,
      `stamped ${stamped - Date.now()}ms from now, expected about +60000 — the HLC is reading Date.now() directly`,
    );

    // One real response is all it takes to put the measurement back.
    await (await import('../src/kernel/sync/api')).api.get('/api/session');
    assert.ok(Math.abs(clock.clockOffset()) < 1000, 'and the lie does not outlive the next request');
  });
});
