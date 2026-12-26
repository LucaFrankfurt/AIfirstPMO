/**
 * What somebody does on a train and what they take back, against the real server.
 *
 * Both are ordinary changes in a queue, and the server answers them one at a
 * time under rules of its own. So the order they were made in has to survive
 * the queue, an undo has to be let back where it came from, and what the device
 * shows until there is an answer has to be what the answer will say.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-way-back-${process.pid}`;

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { directFetch, installBrowser, net, settle } from './browser.ts';

installBrowser();

const { server } = await import('../../server/src/index.ts');
const { get, run } = await import('../../server/src/kernel/platform/db/index.ts');
const store = await import('../src/kernel/sync/store');
const sync = await import('../src/kernel/sync/sync');
const { comment, createTask, moveTasksToProject, update, updateTasks } = await import('../src/kernel/sync/mutations');
const { gate } = await import('../src/modules/planning/needs');
const { workListTasks } = await import('../src/modules/work/visible');

const DAY = 86_400_000;
let w = '';
let ada = '';
const LIN = 'lin-user';
const MAX = 'max-user';

async function call(path: string, body?: unknown, method?: string): Promise<any> {
  const response = await directFetch(`${net.base}${path}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { 'content-type': 'application/json', cookie: net.cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (response.status >= 400) throw new Error(`${response.status} ${path}: ${text}`);
  return JSON.parse(text);
}

const project = async (name: string, key: string) => {
  const row = await call(`/api/workspaces/${w}/projects`, { name, key });
  const states: any[] = await call(`/api/workspaces/${w}/states?project_id=${row.id}`);
  return { id: row.id as string, s: Object.fromEntries(states.map((one) => [one.name, one.id])) as Record<string, string> };
};
const task = async (project_id: string, body: Record<string, unknown> = {}): Promise<string> =>
  (await call(`/api/workspaces/${w}/tasks`, { project_id, title: 'Work', ...body })).id;
const online = async () => { net.online = true; await sync.flush(); await sync.pull(); await settle(20); await sync.flush(); await sync.pull(); };
const onServer = (id: string) => get<any>(`SELECT * FROM tasks WHERE id = ?`, id);
const row = (id: string) => store.byId('task', id) as any;
const refused = () => sync.getStatus().rejected.map((one) => one.reason);

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  net.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { api } = await import('../src/kernel/sync/api');
  const session = await api.register({ email: 'ada@example.com', name: 'Ada', password: 'correct horse battery' });
  ada = session.user.id;
  w = session.workspaces[0].id;
  for (const [id, name] of [[LIN, 'Lin'], [MAX, 'Max']]) {
    run(`INSERT INTO users (id, email, name, password_hash, created_at, updated_at, seq, clocks) VALUES (?, ?, ?, 'x', 1, 1, 0, '{}')`, id, `${id}@example.com`, name);
    run(`INSERT INTO workspace_members (id, workspace_id, user_id, role, created_at, updated_at, seq, clocks) VALUES (?, ?, ?, 'member', 1, 1, 1, '{}')`, `wm-${id}`, w, id);
  }
  await sync.start(w, ada);
});
beforeEach(async () => { net.online = true; await sync.dismissRejected(); });
after(() => { sync.stop(); server.close(); rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true }); });

describe('offline, in the order it was done', () => {
  it('a move into a column that asks for somebody survives a second thought about who', async () => {
    const p = await project('Shop', 'SHO');
    await call(`/api/states/${p.s['In Progress']}`, { needs: ['assignee'], needs_mode: 'refuse' }, 'PATCH');
    const id = await task(p.id);
    await sync.pull();

    net.online = false;
    update('task', id, { assignees: [LIN] });
    const move = { state_id: p.s['In Progress'] };
    assert.equal(gate([row(id)], () => move).go.length, 1, 'the board lets it go: somebody is on it');
    update('task', id, move);
    update('task', id, { assignees: [MAX] }); // no: Max does it
    assert.deepEqual([row(id).state_id, row(id).assignees], [p.s['In Progress'], [MAX]]);
    await online();

    assert.deepEqual(refused(), [], 'nothing of it is refused');
    assert.equal(onServer(id).state_id, p.s['In Progress'], 'it stands where it was put');
    assert.equal(row(id).state_id, p.s['In Progress']);
  });
});

describe('a task written into a column that has begun to refuse', () => {
  it('is there after all, where new tasks start, and whoever wrote it is told', async () => {
    const p = await project('Train', 'TRN');
    await sync.pull();
    net.online = false;
    const id = createTask({ project_id: p.id, title: 'Written on the train', description: 'Two hours of notes', state_id: p.s['In Progress'] }, ada);
    comment({ task_id: id }, 'and a comment', ada);
    await call(`/api/states/${p.s['In Progress']}`, { needs: ['assignee'], needs_mode: 'refuse' }, 'PATCH');
    await online();
    assert.equal(onServer(id).description, 'Two hours of notes');
    assert.deepEqual([row(id).state_id, row(id).identifier], [p.s.Backlog, onServer(id).identifier], 'and the screen says the same');
    assert.equal(store.list('comment', (one) => one.task_id === id).length, 1);
    const [kept, ...more] = sync.getStatus().rejected;
    assert.deepEqual([kept.patch, more], [{ state_id: p.s['In Progress'] }, []], 'the column is all that was not saved');
    assert.match(kept.reason, /where new tasks start/);
  });
});

describe('a change of mind that nothing rests on', () => {
  it('still takes the place of the first', async () => {
    const p = await project('Shelf', 'SHE');
    const id = await task(p.id);
    await sync.pull();
    net.online = false;
    for (const who of [LIN, MAX, LIN]) update('task', id, { assignees: [who] });
    assert.equal(sync.getStatus().pending, 1);
    update('task', id, { state_id: p.s.Todo });
    for (const who of [MAX, LIN, MAX]) update('task', id, { assignees: [who] });
    assert.equal(sync.getStatus().pending, 3, 'one before the move, the move, one after it');
    await online();
    assert.deepEqual(JSON.parse(onServer(id).assignees), [MAX]);
  });
});

describe('the way back', () => {
  it('leads back into a column that asks for something the task never had', async () => {
    const p = await project('Till', 'TIL');
    const id = await task(p.id, { state_id: p.s['In Progress'] });
    // The rule comes later than the task, which nobody is on.
    await call(`/api/states/${p.s['In Progress']}`, { needs: ['assignee'], needs_mode: 'refuse' }, 'PATCH');
    await sync.pull();
    const { count, undo } = updateTasks([row(id)], { state_id: p.s.Done }); // the slip
    assert.equal(count, 1);
    await online();
    undo(); // "Undo" in the toast
    assert.equal(row(id).state_id, p.s['In Progress'], 'back, on the screen');
    await online();
    assert.deepEqual(refused(), []);
    assert.equal(onServer(id).state_id, p.s['In Progress'], 'and on the server');
  });

  it('leads back out of another project too', async () => {
    const [from, to] = [await project('Ideas', 'IDE'), await project('Site', 'SIT')];
    const id = await task(from.id, { state_id: from.s['In Progress'] });
    await call(`/api/states/${from.s['In Progress']}`, { needs: ['due_date'], needs_mode: 'refuse' }, 'PATCH');
    await sync.pull();
    const { undo } = moveTasksToProject([id], to.id);
    await online();
    assert.equal(onServer(id).project_id, to.id);
    undo();
    await online();
    assert.deepEqual(refused(), []);
    assert.equal(onServer(id).project_id, from.id, 'it is back in its project');
  });
});

describe('the way back, for a member', () => {
  it('leads back into a column only some roles may move work into', async () => {
    const p = await project('Desk', 'DSK');
    const id = await task(p.id, { state_id: p.s['In Review'] });
    await call(`/api/states/${p.s['In Review']}`, { allowed_roles: ['admin'] }, 'PATCH');
    run(`UPDATE workspace_members SET role = 'member' WHERE user_id = ?`, ada);
    try {
      await sync.pull();
      const { undo } = updateTasks([row(id)], { state_id: p.s.Todo }); // taking work out is open to everybody
      await online();
      assert.equal(onServer(id).state_id, p.s.Todo);
      undo();
      await online();
      assert.deepEqual(refused(), []);
      assert.equal(onServer(id).state_id, p.s['In Review']);
    } finally { run(`UPDATE workspace_members SET role = 'owner' WHERE user_id = ?`, ada); }
  });
});

describe('the ready lists on a device without a network', () => {
  const stuck = (id: string) => workListTasks('stuck', w).some((one) => one.id === id);
  /** A task that has lain in its column for twenty days, on the server and here. */
  const old = async (key: string) => {
    const p = await project(key, key);
    const id = await task(p.id, { state_id: p.s['In Progress'] });
    const lain = Date.now() - 20 * DAY;
    run(`UPDATE tasks SET touched_at = ?, state_since = ? WHERE id = ?`, lain, lain, id);
    await sync.pull();
    store.applyChanges({ task: [{ ...row(id), touched_at: lain, state_since: lain }] } as never);
    assert.ok(stuck(id), 'stuck to begin with');
    return { p, id, lain };
  };

  it('let go of one that somebody has written on, and keep it off after a restart', async () => {
    const { id } = await old('WRI');
    const changed = row(id).updated_at;
    net.online = false;
    comment({ task_id: id }, 'I will look at it tomorrow', ada);
    assert.ok(!stuck(id));
    assert.equal(row(id).updated_at, changed, 'the task itself has not been changed');
    await settle(10);
    const idb = await import('../src/kernel/sync/idb');
    assert.equal((await idb.readAll('task')).find((one: { id: string }) => one.id === id).touched_at, row(id).touched_at);
    await online();
    assert.ok(!stuck(id), 'and the server says the same');
  });

  it('take back one whose change was taken back before anybody heard of it', async () => {
    const { p, id, lain } = await old('SLP');
    net.online = false;
    const { undo } = updateTasks([row(id)], { state_id: p.s.Todo });
    assert.ok(row(id).state_since > lain && !stuck(id));
    undo();
    assert.deepEqual([row(id).touched_at, row(id).state_since], [lain, lain]);
    assert.ok(stuck(id));
    await online();
    assert.deepEqual([onServer(id).touched_at, onServer(id).state_since], [lain, lain]);
    assert.ok(stuck(id));
  });

  it('let go of a stuck task the moment somebody does something about it', async () => {
    const p = await project('Old', 'OLD');
    const id = await task(p.id, { state_id: p.s['In Progress'] });
    run(`UPDATE tasks SET touched_at = ?, state_since = ?, seq = (SELECT max(seq) + 1 FROM tasks) WHERE id = ?`, Date.now() - 20 * DAY, Date.now() - 20 * DAY, id);
    await sync.pull();
    store.applyChanges({ task: [{ ...row(id), touched_at: Date.now() - 20 * DAY, state_since: Date.now() - 20 * DAY }] } as never);
    assert.ok(workListTasks('stuck', w).some((one) => one.id === id), 'stuck to begin with');

    net.online = false;
    update('task', id, { assignees: [LIN], priority: 'high' });
    assert.ok(!workListTasks('stuck', w).some((one) => one.id === id), 'dealt with, offline');
  });
});

describe('a slip over the stuck list, taken back', () => {
  it('leaves the list as it was', async () => {
    const p = await project('Pile', 'PIL');
    const ids = [await task(p.id, { state_id: p.s['In Progress'] }), await task(p.id, { state_id: p.s['In Progress'] })];
    const lain = Date.now() - 20 * DAY;
    for (const id of ids) run(`UPDATE tasks SET touched_at = ?, state_since = ? WHERE id = ?`, lain, lain, id);
    await sync.pull();
    store.applyChanges({ task: ids.map((id) => ({ ...row(id), touched_at: lain, state_since: lain })) } as never);
    const stuck = () => workListTasks('stuck', w).filter((one) => ids.includes(one.id)).length;
    assert.equal(stuck(), 2);
    const { undo } = updateTasks(ids.map(row), { state_id: p.s.Todo });
    await online();
    undo();
    await online();
    assert.deepEqual(ids.map((id) => onServer(id).state_id), [p.s['In Progress'], p.s['In Progress']], 'both are back in their column');
    assert.equal(stuck(), 2, 'and still the work that has lain there for twenty days');
  });
});

