/**
 * The same project file, read a second time into the project it is about.
 *
 * A merge is asked for so that a project can be brought up to date, so it has
 * two ways to do harm: what is there can leave it, and what is there can come
 * once more. Both were quiet. The report counted the tasks it had updated, and
 * they were in no project; and an hour somebody had booked was two.
 *
 * So there is one project here with a row of every kind a file carries, and
 * the question is asked of every table rather than of the ones somebody
 * thought of.
 */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { before, describe, it } from 'node:test';
import { Device } from './mirror-kit.ts';
import { ada, all, api, lin, patch, place, project, rule, task, template, type Project, type Who } from './rules-kit.ts';

const { server } = await import('../src/index.ts');
const { rollRecurringTasks } = await import('../src/modules/automation/scheduler.ts');

const at = (path: string, ws = place.ws) => `/api/workspaces/${ws}${path}`;
const HANGS = 'task_id IN (SELECT id FROM tasks WHERE project_id = ?1) OR page_id IN (SELECT id FROM pages WHERE project_id = ?1)';
const TABLES: Record<string, string> = {
  projects: 'id = ?1', states: 'project_id = ?1', labels: 'project_id = ?1', cycles: 'project_id = ?1', modules: 'project_id = ?1',
  custom_fields: 'project_id = ?1', field_values: 'project_id = ?1', tasks: 'project_id = ?1',
  task_relations: 'task_id IN (SELECT id FROM tasks WHERE project_id = ?1)', comments: HANGS, pages: 'project_id = ?1',
  artboards: 'page_id IN (SELECT id FROM pages WHERE project_id = ?1)', templates: 'project_id = ?1', automations: 'project_id = ?1',
  views: 'project_id = ?1', time_entries: 'project_id = ?1', baselines: 'project_id = ?1', channels: 'project_id = ?1',
  messages: 'channel_id IN (SELECT id FROM channels WHERE project_id = ?1)', attachments: HANGS, project_members: 'project_id = ?1',
};
/** Everything in a project, as it is, without what every write moves. */
const everything = (projectId: string): Record<string, unknown[]> => Object.fromEntries(Object.entries(TABLES).map(([table, where]) => [
  table,
  all<any>(`SELECT * FROM ${table} WHERE (${where}) AND deleted_at IS NULL ORDER BY id`, projectId)
    .map(({ seq: _seq, clocks: _clocks, updated_at: _updated, touched_at: _touched, next_number: _next, ...row }) => row),
]));

let p: Project;
let shared = { cycle: '', module: '', field: '', template: '' };
let elsewhere = '';

async function setUp() {
  p = await project({ visibility: 'private' });
  await api(ada, at('/project-members'), { project_id: p.id, user_id: lin.id, role: 'member' });
  const make = (path: string, body: unknown, who: Who = ada) => api(who, at(path), body);
  shared = {
    cycle: (await make('/cycles', { name: 'Fortnight' })).id, module: (await make('/modules', { name: 'Platform' })).id,
    field: (await make('/fields', { name: 'Customer', kind: 'text' })).id, template: (await template({ name: 'Everybody’s', title: 'Look again' })).id,
  };
  const cycle = await make('/cycles', { name: 'Sprint 1', project_id: p.id });
  const module = await make('/modules', { name: 'Billing', project_id: p.id });
  const asks = await make('/fields', { name: 'Contact', kind: 'person', project_id: p.id });

  // A number that is missing: what the file makes elsewhere is counted without the gap.
  await api(ada, `/api/tasks/${(await task(p, { title: 'Given up' })).id}`, undefined, 'DELETE');
  const whole = await task(p, { title: 'Contract', state_id: p.states['In Progress'], assignees: [lin.id], reviewer_id: lin.id, labels: [Object.values(p.labels)[0]], cycle_id: shared.cycle, module_id: shared.module });
  const part = await task(p, { title: 'Invoice', parent_id: whole.id, cycle_id: cycle.id, module_id: module.id });
  for (const [field_id, value] of [[asks.id, lin.id], [shared.field, 'ACME']]) await make('/field-values', { id: `${whole.id}.${field_id}`, project_id: p.id, task_id: whole.id, field_id, value });
  await make('/relations', { task_id: whole.id, related_task_id: part.id, kind: 'blocks' });
  const round = await task(p, { title: 'Close the books', recurrence: 'monthly:1', due_date: '2026-01-31' });
  await api(ada, `/api/tasks/${round.id}`, { state_id: p.states.Done }, 'PATCH');
  assert.equal(rollRecurringTasks(), 1);

  const said = await make('/comments', { task_id: whole.id, body: 'Agreed' });
  // The same words twice are two comments, in the thread and beside it.
  for (const parent_id of [said.id, said.id, null]) await make('/comments', { task_id: whole.id, body: '+1', parent_id });
  await api(ada, `/api/comments/${(await make('/comments', { task_id: whole.id, body: 'Said by mistake' })).id}`, undefined, 'DELETE');

  const page = await make('/pages', { project_id: p.id, title: 'Plan', content: 'What we do' });
  await make('/pages', { project_id: p.id, title: 'Notes', content: '', parent_id: page.id });
  await make('/comments', { page_id: page.id, body: 'And when?' });
  const canvas = await make('/pages', { project_id: p.id, title: 'Sketch', format: 'canvas' });
  for (const title of ['Start', 'Start']) await make('/artboards', { page_id: canvas.id, title, content: '<p>Hello</p>' });

  for (let twice = 0; twice < 2; twice++) await make('/time-entries', { project_id: p.id, task_id: whole.id, minutes: 30, spent_on: '2026-02-03', note: 'Call' }, lin);
  await make('/baselines', { project_id: p.id, name: 'As promised', taken_at: 1_760_000_000_000, entries: { [whole.id]: { start: '2026-02-01', due: '2026-02-05' } } });
  const channel = await make('/channels', { project_id: p.id, name: 'contract', kind: 'channel' });
  for (const body of ['Signed?', 'Signed.', 'Signed.']) await make('/messages', { channel_id: channel.id, body });
  await template({ name: 'Ours', title: 'And again', project_id: p.id });
  await make('/views', { project_id: p.id, name: 'Late', filters: { state: [p.states.Todo] }, shared: 1 });
  await rule(p, { when: { on: 'commented' }, then: [{ do: 'file', template: shared.template, who: [{ kind: 'lead' }] }] });
  const uploaded = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${at(`/files?task_id=${whole.id}`)}`, {
    method: 'POST', headers: { 'content-type': 'text/plain', 'x-filename': 'contract.txt', cookie: ada.cookie }, body: 'Signed',
  });
  assert.equal(uploaded.status, 200);

  const made = await api(lin, '/api/workspaces', { name: 'Elsewhere' });
  elsewhere = made.id ?? made.workspace.id;
}

const written = (projectId = p.id, who = ada) => api(who, at(`/projects/${projectId}/export`));

describe('a project file read into the project it was written from', () => {
  before(setUp);

  it('has a row of every kind to ask about', () => {
    const empty = Object.entries(everything(p.id)).filter(([, rows]) => !rows.length).map(([table]) => table);
    assert.deepEqual(empty, []);
  });

  it('changes nothing', async () => {
    const before = everything(p.id);
    const report = await api(ada, at('/import/json'), { document: await written(), project_id: p.id });
    assert.equal(report.updated, before.tasks.length);
    assert.deepEqual(report.counts, { 'field-values': 2 });
    assert.deepEqual(everything(p.id), before);
    assert.equal(rollRecurringTasks(), 0, 'and what repeats has its next one');
  });

  it('leaves a task what the file names and does not bring', async () => {
    const document = await written();
    const before = everything(p.id);
    for (const section of ['states', 'cycles', 'modules', 'people']) document[section] = [];
    document.tasks = document.tasks.filter((one: any) => one.title !== 'Contract');
    const report = await api(ada, at('/import/json'), { document, project_id: p.id });
    assert.equal(report.updated, before.tasks.length - 1);
    assert.deepEqual(everything(p.id).tasks, before.tasks);
  });

  it('writes nothing over the workspace a task is in', async () => {
    const document = await written();
    document.tasks = document.tasks.map((one: any) => ({ ...one, workspace_id: elsewhere, title: `${one.title}!` }));
    await api(ada, at('/import/json'), { document, project_id: p.id });
    assert.deepEqual([...new Set(everything(p.id).tasks.map((one: any) => one.workspace_id))], [place.ws]);
    assert.ok(everything(p.id).tasks.every((one: any) => one.title.endsWith('!')), 'and still brings the tasks up to date');
  });
});

for (const [where, who, ws] of [['the same workspace', ada, () => place.ws], ['another workspace', lin, () => elsewhere]] as const) {
  describe(`a project file read into the project it made in ${where}`, () => {
    let id = '';
    let document: any;

    it('leaves everything where it is, once', async () => {
      document = await written();
      ({ project: { id } } = await api(who, at('/import/json', ws()), { document, name: 'Read' }));
      const made = everything(id);
      assert.deepEqual(made.time_entries.map((one: any) => one.user_id), [lin.id, lin.id], 'whose hours they are');
      const kinds = Object.entries(made).filter(([, rows]) => !rows.length).map(([table]) => table);
      assert.deepEqual(kinds, where === 'the same workspace' ? [] : ['attachments'], 'bytes this workspace does not hold are named, not written');
      assert.equal(rollRecurringTasks(), 0, 'what repeats already has its next one');

      const report = await api(who, at('/import/json', ws()), { document, project_id: id });
      assert.equal(report.updated, document.tasks.length);
      assert.deepEqual(everything(id), made);
      assert.ok(!made.comments.some((one: any) => one.body === 'Said by mistake'), 'a comment somebody took back is in no file');
    });

    it('brings what is new in it, beside what was written here since', async () => {
      const plan = everything(id).pages.find((one: any) => one.title === 'Plan') as any;
      await api(who, `/api/pages/${plan.id}`, { content: 'What we did' }, 'PATCH');
      const [whole] = document.tasks.filter((one: any) => one.title.startsWith('Contract'));
      const newer = {
        ...document,
        tasks: document.tasks.map((one: any) => (one.id === whole.id ? { ...one, title: 'Contract, signed' } : one)),
        comments: [...document.comments, { id: 'one-more', task_id: whole.id, body: 'Agreed' }],
      };
      const before = everything(id) as Record<string, any[]>;
      await api(who, at('/import/json', ws()), { document: newer, project_id: id });
      const now = everything(id) as Record<string, any[]>;
      assert.deepEqual(now.tasks.map((one) => one.title), before.tasks.map((one) => (one.title === whole.title ? 'Contract, signed' : one.title)));
      const mine = now.tasks.find((one) => one.title === 'Contract, signed').id;
      const agreed = (rows: any[]) => rows.filter((one) => one.task_id === mine && one.body === 'Agreed').length;
      assert.equal(agreed(now.comments), agreed(before.comments) + 1, 'the same words a second time are a second comment');
      const plans = now.pages.filter((one) => one.title === 'Plan');
      assert.deepEqual(plans.map((one) => one.content).sort(), ['What we did', 'What we do'], 'neither text is lost');
      assert.equal(plans.find((one) => one.id === plan.id).content, 'What we did');
    });

    it('brings back what was deleted here, as itself', async () => {
      const invoice = everything(id).tasks.find((one: any) => one.title.startsWith('Invoice')) as any;
      const before = everything(id).tasks.length;
      await api(who, `/api/tasks/${invoice.id}`, undefined, 'DELETE');
      for (let twice = 0; twice < 2; twice++) await api(who, at('/import/json', ws()), { document, project_id: id });
      const now = everything(id).tasks as any[];
      assert.equal(now.length, before);
      assert.equal(now.find((one) => one.id === invoice.id)?.identifier, invoice.identifier);
    });
  });
}

describe('a task that comes back with its file after the trash was emptied', () => {
  it('is on every device: in use, away since before, and new', async () => {
    const from = await project();
    for (const title of ['One', 'Two']) await task(from, { title });
    const document = await written(from.id);
    const { project: { id: into } } = await api(ada, at('/import/json'), { document, name: 'Read' });
    const [device, away] = [await new Device(ada).pull(), await new Device(ada).pull()];
    const two = (everything(into).tasks as any[]).find((one) => one.title === 'Two').id;
    await api(ada, `/api/tasks/${two}`, undefined, 'DELETE');
    await new Promise((done) => setTimeout(done, 5));
    await api(ada, at('/trash/empty'), {});
    assert.ok(!(await device.pull()).rows.has(`task:${two}`));
    await api(ada, at('/import/json'), { document, project_id: into });
    for (const [which, one] of [['in use', device], ['away', away], ['new', new Device(ada)]] as const) {
      const theirs = [...(await one.pull()).rows].filter(([key, row]) => key.startsWith('task:') && row.project_id === into);
      assert.deepEqual(theirs.map(([, row]) => row.title).sort(), ['One', 'Two'], which);
    }
  });
});

const held = (id: string) => (everything(id).tasks as any[]).map((one) => [one.title, one.description]).sort();

describe('a file about something else read into a project', () => {
  it('does not read an old conversation out in a channel that is called the same', async () => {
    const into = await project();
    const from = await project();
    for (const [one, body] of [[into, 'Ours'], [from, 'Theirs']] as const) {
      const channel = await api(ada, at('/channels'), { project_id: one.id, name: 'general', kind: 'channel' });
      await api(ada, at('/messages'), { channel_id: channel.id, body });
      await api(ada, at('/pages'), { project_id: one.id, title: 'Notes', content: body });
    }
    await api(ada, at('/import/json'), { document: await written(from.id), project_id: into.id });
    const { channels, messages, pages } = everything(into.id) as Record<string, any[]>;
    assert.equal(channels.length, 2);
    assert.equal(new Set(messages.map((one) => one.channel_id)).size, 2);
    assert.deepEqual(pages.map((one) => one.content).sort(), ['Ours', 'Theirs']);
  });

  it('takes no task for another because it has the same number', async () => {
    const into = await project();
    const from = await project();
    for (const title of ['One', 'Two', 'Three']) await task(from, { title });
    const document = await written(from.id);
    // As a project was numbered that was made from a file with a gap: each is called what the one before it was.
    const { identifier } = await task(into, { title: 'Two' });
    await task(into, { title: 'Three' });
    const [key] = identifier.split('-');
    document.tasks = document.tasks.map((one: any) => ({ ...one, identifier: `${key}-${one.identifier.split('-')[1]}` })).filter((one: any) => one.title !== 'One');
    await api(ada, at('/import/json'), { document, project_id: into.id });
    const titles = (everything(into.id).tasks as any[]).map((one) => one.title).sort();
    assert.deepEqual([...new Set(titles)], ['Three', 'Two'], 'both are there');
  });

  /** The tasks of a project as a file from another Kolibri, where a project with this key has them. */
  const abroad = async (key: string, ...titles: string[]) => {
    const from = await project();
    for (const title of titles) await task(from, { title, description: `Theirs: ${title}` });
    const document = await written(from.id);
    return { ...document, tasks: document.tasks.map((one: any) => ({ ...one, id: crypto.randomUUID(), identifier: `${key}-${one.identifier.split('-')[1]}` })) };
  };
  it('writes over none that has its number and another title, nor over what the file before it brought', async () => {
    const into = await project();
    const ours = await task(into, { title: 'Pay the rent', description: 'Ours' });
    const [key] = ours.identifier.split('-');
    const files = [await abroad(key, 'Paint the fence', 'Mow the lawn'), await abroad(key, 'Order the paint', 'Sharpen the mower')];
    for (const document of files) assert.equal((await api(ada, at('/import/json'), { document, project_id: into.id })).updated, 0);
    const all = [['Pay the rent', 'Ours'], ...['Paint the fence', 'Mow the lawn', 'Order the paint', 'Sharpen the mower'].map((title) => [title, `Theirs: ${title}`])].sort();
    assert.deepEqual(held(into.id), all);
    for (const document of files) assert.equal((await api(ada, at('/import/json'), { document, project_id: into.id })).updated, 2);
    assert.deepEqual(held(into.id), all, 'and brings each up to date where it is');
  });

  it('knows the one it was read into before by its number and its title together', async () => {
    const into = await project();
    const ours = await task(into, { title: 'Paint the fence', description: 'Ours' });
    const report = await api(ada, at('/import/json'), { document: await abroad(ours.identifier.split('-')[0], 'Paint the fence'), project_id: into.id });
    assert.deepEqual([report.updated, held(into.id)], [1, [['Paint the fence', 'Theirs: Paint the fence']]]);
  });
});

describe('a project file read again after work has gone to another project', () => {
  for (const own of [true, false]) {
    it(`leaves it there, ${own ? 'read into the project that wrote it' : 'read into one it was read into before'}`, async () => {
      const [from, next] = [await project(), await project()];
      const make = (path: string, body: unknown) => api(ada, at(path), body);
      const [one, two] = [await task(from, { title: 'One' }), await task(from, { title: 'Two' })];
      await make('/comments', { task_id: one.id, body: 'Said' });
      await make('/time-entries', { project_id: from.id, task_id: one.id, minutes: 30, spent_on: '2026-02-03', note: 'Call' });
      await make('/relations', { task_id: one.id, related_task_id: two.id, kind: 'blocks' });
      await make('/pages', { project_id: from.id, title: 'Plan', content: 'What we do' });
      const document = await written(from.id);
      const id = own ? from.id : (await api(ada, at('/import/json'), { document, name: 'Read' })).project.id;
      const [moved] = (everything(id).tasks as any[]).filter((row) => row.title === 'One');
      await patch(moved.id, { project_id: next.id });
      if (own) await api(ada, `/api/pages/${(everything(id).pages as any[])[0].id}`, { project_id: next.id }, 'PATCH');
      const before = [everything(id), everything(next.id)];
      for (let twice = 0; twice < 2; twice++) {
        const report = await api(ada, at('/import/json'), { document, project_id: id });
        assert.deepEqual([report.updated, report.elsewhere], [1, own ? 2 : 1], 'and says so');
      }
      assert.deepEqual([everything(id), everything(next.id)], before);
    });
  }

  it('is still read into another project of the workspace, whose own it is not', async () => {
    const [from, into] = [await project(), await project()];
    await task(from, { title: 'One' });
    const report = await api(ada, at('/import/json'), { document: await written(from.id), project_id: into.id });
    assert.deepEqual([report.elsewhere, held(into.id).length], [0, 1]);
  });
});
