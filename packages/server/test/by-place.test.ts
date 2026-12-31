/**
 * What a device holds when a project is opened or closed, somebody comes into it or leaves it, and work is carried in and out.
 *
 * None of that touches the rows it is about. So the question every case here
 * asks is the one of `by-role.test.ts`: does the device that has been in use
 * hold what one set up today would be sent.
 */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { voteId, type EntityName } from '@kolibri/shared';
import { Device, kinds } from './mirror-kit.ts';
import { ada, api, get, guest, lin, max, patch, place, project, raw, rule, run, task, type Project, type Who } from './rules-kit.ts';

const { hangingOn } = await import('../src/kernel/sync/by-place.ts');
const { serverClock } = await import('../src/kernel/write-path/bootstrap.ts');
const { writeEntity } = await import('../src/kernel/write-path/repo.ts');

const at = (path: string) => `/api/workspaces/${place.ws}/${path}`;
const make = (path: string, body: unknown, who = ada) => api(who, at(path), body);
const change = (path: string, body: unknown, who = ada) => api(who, `/api/${path}`, body, 'PATCH');
/** What it holds, and what a new one of the same person is sent. */
const both = async (device: Device, who: Who) => [(await device.pull()).holds(), (await new Device(who).pull()).holds()];
const same = async (device: Device, who: Who, when: string) => { const [has, should] = await both(device, who); assert.deepEqual(has, should, when); };

let secret: Project;
let inside: Record<string, any>;
/** Of each kind that can hang on a project, one in there. */
async function furnish(p: Project): Promise<Record<string, any>> {
  const mine = { project_id: p.id, name: 'Inside' };
  const [card, other] = [await task(p, { title: 'Prices' }), await task(p, { title: 'Terms' })];
  const [page, canvas] = [await make('pages', { ...mine, title: 'Inside' }), await make('pages', { ...mine, title: 'Board', format: 'canvas' })];
  const [budget, kpi, decision] = [await make('budgets', { ...mine, project_id: null, projects: [p.id] }), await make('kpis', mine), await make('decisions', { ...mine, question: 'Who?' })];
  const [field, option] = [await make('fields', { ...mine, kind: 'text' }), await make('decision-options', { decision_id: decision.id, label: 'Us' })];
  const [cycle, product, channel] = [await make('cycles', mine), await make('products', { name: 'Shop' }), await make('channels', { ...mine, kind: 'channel' })];
  const rows: [string, Record<string, unknown>][] = [
    ['comments', { task_id: card.id, body: 'x' }], ['comments', { page_id: page.id, body: 'x' }], ['relations', { task_id: card.id, related_task_id: other.id, kind: 'blocks' }],
    ['attachments', { task_id: card.id, name: 'x', url: '/files/x' }], ['attachments', { subject_kind: 'decision', subject_id: decision.id, name: 'x', url: '/files/x' }],
    ['field-values', { project_id: p.id, task_id: card.id, field_id: field.id, value: 'x' }], ['time-entries', { project_id: p.id, task_id: card.id, minutes: 5 }],
    ['artboards', { page_id: canvas.id, title: 'x', content: '<p>x</p>' }], ['shares', { kind: 'tasks', project_id: p.id, name: 'x' }], ['views', { ...mine, filters: {} }], ['modules', mine],
    ['webhooks', { ...mine, url: 'https://kolibri.invalid/x', events: '' }], ['templates', { ...mine, title: 'x', kind: 'task' }], ['moves', { ...mine, title: 'x' }],
    ['budget-lines', { budget_id: budget.id, name: 'x', amount: 1 }], ['budget-actuals', { budget_id: budget.id, description: 'x', amount: 1 }], ['budget-scenarios', { budget_id: budget.id, name: 'x' }],
    ['kpi-targets', { kpi_id: kpi.id, value: 1 }], ['kpi-readings', { kpi_id: kpi.id, value: 1 }], ['decision-votes', { id: voteId(decision.id, option.id, ada.id), decision_id: decision.id, option_id: option.id }],
    ['messages', { channel_id: channel.id, body: 'x' }], ['secrets', { ...mine, kind: 'token', value: 'x' }], ['widgets', { ...mine, identity: 'anonymous' }],
    ['product-links', { product_id: product.id, subject_kind: 'task', subject_id: card.id }],
  ];
  for (const [path, body] of rows) await make(path, body);
  await rule(p, { when: { on: 'created' }, then: [{ do: 'priority', to: 'low' }] });
  // What only the server writes, or another door than this one.
  const write = (entity: EntityName, id: string, body: Record<string, unknown>) =>
    writeEntity(entity, id, body, { workspaceId: place.ws, actorId: ada.id, hlc: serverClock.now(), system: true });
  write('baseline', 'b', { ...mine, tasks: '[]' });
  write('intake', 'i', { ...mine, title: 'x' });
  write('conversation', 'c', { project_id: p.id, widget_id: 'w', visitor_id: 'v', last_message_at: 1 });
  write('conversationMessage', 'cm', { conversation_id: 'c', body: 'x' });
  write('testBrief', 'tb', { project_id: p.id, task_id: card.id, summary: 'x' });
  write('testRun', 'tr', { project_id: p.id, task_id: card.id, round: 1, verdict: 'passed' });
  write('codeRef', 'cr', { project_id: p.id, task_id: card.id, provider: 'github', kind: 'pr', external_id: 'acme/shop#1', title: 'x', url: 'https://github.com/acme/shop/pull/1' });
  return { card, other, page, budget, kpi, cycle, channel };
}

describe('the place a thing is in', () => {
  before(async () => {
    await api(ada, `/api/workspaces/${place.ws}`, { features: { budget: true, kpi: true, decisions: true, infrastructure: true, incidents: true, meetings: true, support: true, products: true, secrets: true, testing: true } }, 'PATCH');
    secret = await project({ visibility: 'private', name: 'Merger' });
    inside = await furnish(secret);
  });

  it('leaves a device in use with what a new one is sent, whenever a project is opened and closed', async () => {
    const [device, theirs] = [await new Device(lin).pull(), await new Device(ada).pull()];
    const without = device.holds();
    const asked = hangingOn('project').map(([entity]) => entity as string).sort();
    for (const visibility of ['public', 'private', 'public', 'private']) {
      await change(`projects/${secret.id}`, { visibility });
      await same(device, lin, visibility);
      await same(theirs, ada, `${visibility}, for somebody in it`);
      if (visibility === 'public') assert.deepEqual(kinds(device.holds()).filter((kind) => asked.includes(kind)), asked, 'each kind is among what was asked about');
      else assert.deepEqual(device.holds(), without);
    }
  });

  it('is the same for somebody who comes into a private one, is taken out, and comes back', async () => {
    const device = await new Device(lin).pull();
    const others = await new Device(max).pull();
    const member = await make('project-members', { project_id: secret.id, user_id: lin.id, role: 'member' });
    await same(device, lin, 'in');
    assert.equal(device.rows.get(`task:${inside.card.id}`).title, 'Prices');
    await api(ada, `/api/project-members/${member.id}`, undefined, 'DELETE');
    await same(device, lin, 'out');
    assert.ok(!device.rows.has(`task:${inside.card.id}`) && !device.rows.has(`project:${secret.id}`));
    assert.ok(!JSON.stringify((await others.pull()).news).includes(inside.card.id), 'and nobody else hears of what is in there');
    await make('project-members', { project_id: secret.id, user_id: guest.id, role: 'member' });
    assert.ok(!JSON.stringify((await device.pull()).news).includes(inside.card.id), 'nor do they, when somebody comes in after them');
    await change(`project-members/${member.id}`, { role: 'lead' });
    await same(device, lin, 'back in');
    assert.ok(device.rows.has(`task:${inside.card.id}`));
    // Made over to somebody else, it lets one in and the other out.
    await change(`project-members/${member.id}`, { user_id: max.id });
    await same(device, lin, 'made over');
    await same(others, max, 'and taken');
    assert.ok(others.rows.has(`comment:${get<any>(`SELECT id FROM comments WHERE task_id = ?`, inside.card.id).id}`));
    await api(ada, `/api/project-members/${member.id}`, undefined, 'DELETE');
  });

  it('goes with a task that is carried into it and out again, with everything said about it', async () => {
    const open = await project();
    const card = await task(open, { title: 'Till' });
    const part = await task(open, { title: 'Drawer', parent_id: card.id });
    for (const id of [card.id, part.id]) await make('comments', { task_id: id, body: 'x' });
    await make('attachments', { task_id: card.id, name: 'x', url: '/files/x' });
    const device = await new Device(lin).pull();
    for (const p of [secret, open, secret, open]) {
      await patch(card.id, { project_id: p.id });
      await same(device, lin, p === open ? 'out' : 'in');
      assert.equal(device.rows.has(`task:${card.id}`), p === open);
    }
  });

  it('is a page, a budget, a sprint, a channel as well, whatever says who sees it', async () => {
    const open = await project();
    const page = await make('pages', { title: 'Plan', project_id: open.id });
    await make('comments', { page_id: page.id, body: 'x' });
    const budget = await make('budgets', { name: 'Both', projects: [open.id, secret.id] });
    await make('budget-lines', { budget_id: budget.id, name: 'x', amount: 1 });
    const kpi = await make('kpis', { name: 'Open' });
    await make('kpi-readings', { kpi_id: kpi.id, value: 1 });
    const channel = await make('channels', { name: 'talk', kind: 'channel' });
    await make('messages', { channel_id: channel.id, body: 'x' });
    const cycle = await make('cycles', { name: 'Sprint', projects: [open.id, secret.id] });
    const device = await new Device(lin).pull();
    const steps: [string, Record<string, unknown>, boolean][] = [
      [`pages/${page.id}`, { access: 'private' }, false], [`pages/${page.id}`, { access: 'workspace' }, true], [`pages/${page.id}`, { project_id: secret.id }, false], [`pages/${page.id}`, { project_id: null }, true],
      [`budgets/${budget.id}`, { projects: [secret.id] }, false], [`budgets/${budget.id}`, { projects: [open.id, secret.id] }, true],
      [`kpis/${kpi.id}`, { project_id: secret.id }, false], [`kpis/${kpi.id}`, { project_id: null }, true],
      [`cycles/${cycle.id}`, { projects: [secret.id] }, false], [`cycles/${cycle.id}`, { projects: [] }, true],
      [`channels/${channel.id}`, { is_private: 1, members: [ada.id] }, false], [`channels/${channel.id}`, { members: [ada.id, lin.id] }, true], [`channels/${channel.id}`, { members: [ada.id] }, false],
    ];
    for (const [path, body, seen] of steps) {
      await change(path, body);
      await same(device, lin, `${path} ${JSON.stringify(body)}`);
      const [collection, id] = path.split('/');
      assert.equal(device.rows.has(`${collection.slice(0, -1)}:${id}`), seen, path);
    }
  });

  it('says of what it takes back nothing but which rows they are, and not to those who still have them', async () => {
    await change(`projects/${secret.id}`, { visibility: 'public' });
    const [device, theirs] = [await new Device(lin).pull(), await new Device(ada).pull()];
    await patch(inside.card.id, { title: 'Prices for the merger' });
    await change(`projects/${secret.id}`, { visibility: 'private' });
    const text = JSON.stringify((await device.pull()).news);
    assert.ok(text.includes(inside.card.id));
    assert.doesNotMatch(text, /merger/i);
    assert.deepEqual((await theirs.pull()).news.flatMap((changes) => changes.purge ?? []), []);
    // Said once: the next pull has nothing more about it, however much is done in there.
    await patch(inside.card.id, { title: 'Prices' });
    assert.deepEqual((await device.pull()).news.map((changes) => Object.keys(changes)), [[]]);
  });

  it('is no matter of how long a device was away, or of how much it is sent at once', async () => {
    const big = await project({ name: 'Archive' });
    run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 4500)
         INSERT INTO tasks (id, workspace_id, project_id, number, identifier, title, created_at, updated_at, seq)
         SELECT 'big-' || i, ?, ?, i, 'BIG-' || i, 'x', 1, 1, 1 FROM n`, place.ws, big.id);
    await change(`projects/${big.id}`, { visibility: 'private' });
    const [device, away] = [await new Device(lin).pull(), await new Device(lin).pull()];
    for (const visibility of ['public', 'private', 'public']) {
      await change(`projects/${big.id}`, { visibility });
      await same(device, lin, visibility);
    }
    assert.ok(device.news.length > 1, 'page after page');
    await same(away, lin, 'away for all of it');
    assert.equal([...away.rows.keys()].filter((key) => key.startsWith('task:big-')).length, 4500);
    await change(`projects/${big.id}`, { visibility: 'private' });
    await same(away, lin, 'and closed');
  });

  it('names a private project in a template to nobody outside, and does once it is open', async () => {
    const [open, target] = [await project(), await project({ visibility: 'private' })];
    const { id } = await make('templates', { name: 'Report', title: 'x', kind: 'task', project_id: open.id, target_project_id: target.id });
    const device = await new Device(lin).pull();
    const names = async () => (await device.pull()).rows.get(`template:${id}`).target_project_id;
    assert.equal(await names(), null);
    await change(`projects/${target.id}`, { visibility: 'public' });
    assert.equal(await names(), target.id);
    await change(`projects/${target.id}`, { visibility: 'private' });
    assert.equal(await names(), null);
  });

  /** What a pull has just said is gone, as the kind of each row. */
  const told = async (device: Device) => (await device.pull()).news.flatMap((changes) => changes.purge ?? []);

  it('is told to nobody who was never in it, when somebody leaves or a thing goes on from there', async () => {
    const [a, b, open] = [await project({ visibility: 'private' }), await project({ visibility: 'private' }), await project()];
    const channel = await make('channels', { name: 'layoffs', kind: 'channel', is_private: 1, members: [ada.id, max.id] });
    await make('messages', { channel_id: channel.id, body: 'x' });
    const card = await task(a, { title: 'Merger' });
    const page = await make('pages', { title: 'My notice', project_id: open.id, access: 'private' });
    const seat = await make('project-members', { project_id: a.id, user_id: max.id, role: 'member' });
    const [outside, left] = [await new Device(lin).pull(), await new Device(max).pull()];
    await change(`channels/${channel.id}`, { members: [ada.id] });
    await patch(card.id, { project_id: b.id });
    await change(`pages/${page.id}`, { project_id: a.id });
    await api(ada, `/api/project-members/${seat.id}`, undefined, 'DELETE');
    assert.deepEqual(await told(outside), []);
    assert.deepEqual((await told(left)).filter((one) => [channel.id, card.id, page.id].includes(one.row_id)).map((one) => one.entity).sort(), ['channel', 'task'], 'and those who had it hear of that');
    await same(left, max, 'left');
  });

  it('is told of an open project that is closed without what was somebody’s alone in there', async () => {
    const open = await project();
    const mine = { project_id: open.id, name: 'Mine' };
    const page = await make('pages', { ...mine, title: 'My notice', access: 'private' });
    const note = await make('comments', { page_id: page.id, body: 'x' });
    const secretOne = await make('secrets', { ...mine, kind: 'token', value: 'x', access: 'private' });
    const channel = await make('channels', { ...mine, kind: 'channel', is_private: 1, members: [ada.id] });
    const decision = await make('decisions', { ...mine, question: 'Who?', visibility: 'anonymous' });
    const option = await make('decision-options', { decision_id: decision.id, label: 'Us' });
    const vote = await make('decision-votes', { id: voteId(decision.id, option.id, ada.id), decision_id: decision.id, option_id: option.id });
    const device = await new Device(lin).pull();
    await change(`projects/${open.id}`, { visibility: 'private' });
    const rows = (await told(device)).map((one) => one.row_id);
    assert.ok(rows.includes(decision.id) && rows.includes(option.id));
    assert.deepEqual([page, note, secretOne, channel, vote].filter((one) => rows.includes(one.id)), [], 'a vote has its voter in its id');
    await same(device, lin, 'closed');
  });

  it('is taken back however much has happened to it before the device is there again', async () => {
    const [p, other] = [await project({ visibility: 'private' }), await project({ visibility: 'private' })];
    const seat = await make('project-members', { project_id: p.id, user_id: lin.id, role: 'member' });
    const [card, gone] = [await task(p), await task(p)];
    const page = await make('pages', { title: 'x', project_id: p.id });
    const channel = await make('channels', { name: 'x', kind: 'channel', project_id: p.id });
    for (const [path, body] of [['comments', { task_id: card.id }], ['comments', { page_id: page.id }], ['messages', { channel_id: channel.id }]] as const) await make(path, { ...body, body: 'x' });
    const device = await new Device(lin).pull();
    const away = await new Device(lin).pull();
    await api(ada, `/api/project-members/${seat.id}`, undefined, 'DELETE');
    // Out of there, before the device has heard that its owner is.
    await patch(card.id, { project_id: other.id });
    await change(`pages/${page.id}`, { access: 'private' });
    await api(ada, `/api/tasks/${gone.id}`, undefined, 'DELETE');
    await new Promise((done) => setTimeout(done, 5));
    await make('trash/empty', {});
    assert.equal(get(`SELECT 1 FROM project_members WHERE id = ?`, seat.id), undefined, 'and nothing is left that says who was taken out');
    await same(device, lin, 'the trash was emptied');
    await api(ada, `/api/projects/${p.id}`, undefined, 'DELETE');
    await new Promise((done) => setTimeout(done, 5));
    await make('trash/empty', {});
    await same(away, lin, 'and the project with it');
  });

  it('is there for somebody who is let in, all of it and page after page, and costs those in it nothing', async () => {
    const big = await project({ name: 'Big', visibility: 'private' });
    run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 4500)
         INSERT INTO tasks (id, workspace_id, project_id, number, identifier, title, created_at, updated_at, seq)
         SELECT 'let-' || i, ?, ?, i, 'LET-' || i, 'x', 1, 1, i FROM n`, place.ws, big.id);
    const [theirs, device] = [await new Device(ada).pull(), await new Device(lin).pull()];
    const seat = await make('project-members', { project_id: big.id, user_id: lin.id, role: 'member' });
    await theirs.pull();
    assert.deepEqual(theirs.news.map((changes) => Object.keys(changes)), [['projectMember']]);
    await same(device, lin, 'in');
    assert.ok(device.news.length > 2 && device.news.every((changes) => (changes.task ?? []).length <= 2000), 'page after page');
    // A new device has it all from the rows, and is not sent it a second time.
    const sent = (await new Device(lin).pull()).news.flatMap((changes) => changes.task ?? []).filter((row) => row.project_id === big.id);
    assert.equal(sent.length, 4500);
    await api(ada, `/api/project-members/${seat.id}`, undefined, 'DELETE');
    assert.deepEqual((await new Device(lin).pull()).news.flatMap((changes) => changes.purge ?? []).filter((one) => one.reason === 'place'), [], 'nor told of what it never had');
    await same(device, lin, 'out');
  });

  it('is not sent once more to whoever closes it, on its list or not', async () => {
    const open = await project();
    const card = await task(open);
    const device = await new Device(lin).pull();
    await change(`projects/${open.id}`, { visibility: 'private' }, lin);
    assert.ok(!JSON.stringify((await device.pull()).news).includes(card.id));
    await same(device, lin, 'closed');
    assert.ok(device.rows.has(`task:${card.id}`));
  });

  it('brings what was said in a conversation that comes back out of the trash to whoever came in meanwhile', async () => {
    const p = await project({ visibility: 'private' });
    const channel = await make('channels', { name: 'x', kind: 'channel', project_id: p.id });
    const line = await make('messages', { channel_id: channel.id, body: 'x' });
    await api(ada, `/api/projects/${p.id}`, undefined, 'DELETE');
    await make('project-members', { project_id: p.id, user_id: lin.id, role: 'member' });
    const device = await new Device(lin).pull();
    await change(`projects/${p.id}`, { deleted_at: null });
    await same(device, lin, 'restored');
    assert.ok(device.rows.has(`message:${line.id}`));
  });

  it('leaves what somebody wrote in there without a connection to be refused, and with its reason', async () => {
    await change(`projects/${secret.id}`, { visibility: 'private' });
    const edit = { id: crypto.randomUUID(), entity: 'task', entityId: inside.card.id, op: 'upsert', patch: { title: 'Mine' }, hlc: serverClock.now() };
    const { body } = await raw(lin, '/api/sync/push', { workspaceId: place.ws, clientId: 'x', mutations: [edit] });
    assert.deepEqual([body.accepted, body.rejected.map((one: any) => one.reason)], [[], ['task not found']]);
  });
});
