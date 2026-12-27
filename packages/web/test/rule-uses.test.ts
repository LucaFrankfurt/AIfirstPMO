/**
 * What a column takes with it, as the dialog that deletes it finds out.
 *
 * The dialog belongs to `planning` and the rules to `automation`, so between
 * them stands a port. Here is what comes through it, against the real server:
 * which rules are named, that "use another one" holds and can be taken back,
 * and that "switch them off" can too, but only once the column is there again.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-uses-${process.pid}`;

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { RuleDefinition, State } from '@kolibri/shared';
import { directFetch, installBrowser, net } from './browser.ts';

installBrowser();

const { server } = await import('../../server/src/index.ts');
const { byId, list } = await import('../src/kernel/sync/store');
const sync = await import('../src/kernel/sync/sync');
const { updateTasks } = await import('../src/kernel/sync/mutations');
const { removeState, removeStateAtOnce } = await import('../src/modules/planning/state-removal');
const { replaceUses, resumeUses, usesHere, usesOf } = await import('../src/kernel/design-system/uses');
const { installRuleUses } = await import('../src/modules/automation/install-uses');

let ws = '';
let me = '';
let columns: Record<string, State> = {};
const who = () => ({ me, admin: true });
const names = (uses: { name: string }[]) => uses.map((use) => use.name);

async function call(path: string, body: unknown): Promise<any> {
  const response = await directFetch(`${net.base}/api/workspaces/${ws}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie: net.cookie }, body: JSON.stringify(body),
  });
  const text = await response.text();
  if (response.status >= 400) throw new Error(`${response.status} ${path}: ${text}`);
  return JSON.parse(text);
}
const rule = (name: string, project: string | null, definition: Partial<RuleDefinition>, enabled = true) => call('/rules', {
  name, project_id: project, enabled, definition: { v: 1, if: [], options: {}, ...definition },
});

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  net.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const session = await (await import('../src/kernel/sync/api')).api.register({ email: 'ada@example.com', name: 'Ada', password: 'correct horse battery' });
  me = session.user.id;
  ws = session.workspaces[0].id;
  const [p, other] = [await call('/projects', { name: 'Shop' }), await call('/projects', { name: 'Else' })];
  const lab = await call('/states', { project_id: p.id, name: 'Lab', group_key: 'started' });
  await sync.start(ws, me);
  columns = Object.fromEntries(list('state', (row) => row.project_id === p.id).map((row) => [row.name, row]));
  const urgent = [{ do: 'priority' as const, to: 'urgent' as const }];
  await rule('Watches', p.id, { when: { on: 'entered', states: [lab.id] }, then: urgent });
  await rule('Asks', p.id, { when: { on: 'created' }, if: [{ not: { state: [lab.id] } }], then: urgent });
  await rule('Button', p.id, { when: { on: 'button' }, then: [{ do: 'move', state: lab.id }] });
  await rule('Is off', p.id, { when: { on: 'entered', states: [lab.id] }, then: urgent }, false);
  await rule('Not about it', p.id, { when: { on: 'entered', states: [columns.Done.id] }, then: urgent });
  await rule('By name', null, { when: { on: 'entered', states: [lab.id] }, then: urgent });
  await rule('By a name others have', null, { when: { on: 'entered', states: [columns.Done.id] }, then: urgent });
  assert.ok(other.id);
  await sync.pull();
});

after(() => {
  sync.stop();
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});

describe('the rules a column takes with it', () => {
  it('are nobody’s business until somebody says how to find them', () => {
    assert.deepEqual(usesOf('state', columns.Lab.id, who()), []);
    installRuleUses();
  });

  it('are the ones that run and name it, wherever in the rule that is', () => {
    assert.deepEqual(names(usesOf('state', columns.Lab.id, who())), ['Asks', 'Button', 'By name', 'Watches']);
    assert.deepEqual(names(usesOf('state', columns.Done.id, who())), ['Not about it'], 'another project still has a column called that');
    const asMember = usesOf('state', columns.Lab.id, { me: 'somebody else', admin: false });
    assert.deepEqual(asMember.filter((use) => !use.mine).map((use) => use.name), ['By name'], 'a rule for everybody is its author’s');
  });

  it('and beside them the ones for every project, which go on elsewhere and find none here', () => {
    assert.deepEqual(usesHere(columns.Done.id), ['By a name others have']);
    assert.deepEqual(usesHere(columns.Lab.id), [], 'there it is the only one, and the rule goes with it');
    assert.deepEqual(usesHere(columns.Todo.id), []);
  });

  it('go on with another column, and come back with this one', async () => {
    const watches = list('automation', (row) => row.name === 'Watches')[0].id;
    const states = () => (byId('automation', watches)!.definition as RuleDefinition).when as { states?: string[] };
    const putBack = await replaceUses('state', columns.Lab.id, columns.Done.id);
    assert.deepEqual([states().states, byId('automation', watches)!.enabled], [[columns.Done.id], 1]);
    await putBack();
    assert.deepEqual(states().states, [columns.Lab.id]);
  });

  it('go with its cards in one request, and run for none of them', async () => {
    const watches = list('automation', (row) => row.name === 'Watches')[0].id;
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await call('/tasks', { project_id: columns.Lab.project_id, title: `Sample ${i}`, state_id: columns.Lab.id })).id);
    await sync.pull();
    const cards = () => ids.map((id) => [byId('task', id)!.state_id, byId('task', id)!.priority]);
    // Handled when they came, and somebody has decided otherwise since.
    updateTasks(ids.map((id) => byId('task', id)!), { priority: 'low' });
    const undo = await removeStateAtOnce(columns.Lab, columns['In Progress'], columns['In Progress'].id);
    assert.equal(byId('state', columns.Lab.id), undefined);
    assert.deepEqual(cards(), ids.map(() => [columns['In Progress'].id, 'low']));
    const names = () => [byId('automation', watches)!.enabled, ((byId('automation', watches)!.definition as RuleDefinition).when as { states: string[] }).states];
    assert.deepEqual(names(), [1, [columns['In Progress'].id]]);
    assert.equal(sync.getStatus().pending, 0, 'nothing is left for the queue to say again');

    assert.equal(await undo(), true);
    assert.deepEqual(cards(), ids.map(() => [columns.Lab.id, 'low']));
    assert.deepEqual(names(), [1, [columns.Lab.id]]);
  });

  it('or are switched off, and on again once it is back', async () => {
    const paused = usesOf('state', columns.Lab.id, who());
    assert.equal(paused.length, 4);
    const on = () => paused.map((use) => byId('automation', use.id)!.enabled);
    const undo = removeState(columns.Lab, columns.Done);
    await sync.flush();
    await sync.pull();
    assert.deepEqual(on(), [0, 0, 0, 0]);
    undo();
    resumeUses(paused.map((use) => use.id));
    await sync.flush();
    await sync.pull();
    assert.deepEqual(on(), [1, 1, 1, 1]);
    assert.equal(byId('automation', paused[0].id)!.paused_reason, null);
  });

  it('wait for a connection, where the column and its cards do not', async () => {
    const [id] = list('task', (row) => row.state_id === columns.Lab.id).map((row) => row.id);
    const undo = await removeStateAtOnce(columns.Lab, columns['In Progress'], columns['In Progress'].id);
    net.online = false;
    assert.equal(await undo(), false, 'the rules stay with the other column, and whoever asked is told');
    assert.ok(byId('state', columns.Lab.id));
    assert.equal(byId('task', id)!.state_id, columns.Lab.id);
    await assert.rejects(removeStateAtOnce(columns.Lab, columns['In Progress'], columns['In Progress'].id));
    assert.ok(byId('state', columns.Lab.id), 'nothing is deleted when the request does not get through');
    net.online = true;
    await sync.flush();
    await sync.pull();
    assert.deepEqual([byId('state', columns.Lab.id)?.name, byId('task', id)!.state_id], ['Lab', columns.Lab.id]);
  });
});
