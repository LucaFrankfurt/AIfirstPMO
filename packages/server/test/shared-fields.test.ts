/**
 * A custom field asked in several projects, and the answers a task takes with
 * it when it moves (KOL-15).
 *
 * Before this, a field was one project's and its answers stayed behind on a
 * move: still on the row, unread by any screen, which is indistinguishable
 * from losing them. "Impact", "Urgency" and "T-shirt size" were typed into
 * every project separately. These drive the server end of the change through
 * the doors a move and a field can come through — REST, MCP, a project copy,
 * an export — and the visibility rule a field with no owner needs.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-shared-fields-${process.pid}`;

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { fieldValueId } from '@kolibri/shared';

const { server } = await import('../src/index.ts');
const { get } = await import('../src/kernel/platform/db/index.ts');

let base = '';

interface Person { cookie: string; token: string }

async function call(path: string, options: { cookie?: string; token?: string; body?: unknown; method?: string } = {}) {
  const response = await fetch(`${base}${path}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers: {
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null, setCookie: response.headers.get('set-cookie') };
}

async function ok<T = any>(path: string, options: Parameters<typeof call>[1] = {}): Promise<T> {
  const result = await call(path, options);
  if (result.status >= 400) throw new Error(`${result.status} ${path}: ${JSON.stringify(result.body)}`);
  return result.body as T;
}

async function register(email: string): Promise<{ person: Person; workspace: string }> {
  const result = await call('/api/auth/register', { body: { email, name: email.split('@')[0], password: 'correct horse battery' } });
  if (result.status >= 400) throw new Error(`register ${email}: ${result.body?.message}`);
  const cookie = result.setCookie!.split(';')[0];
  const workspace = result.body.workspaces[0].id;
  const { token } = await ok('/api/tokens', { cookie, body: { name: 'mcp', workspaceId: workspace } });
  return { person: { cookie, token }, workspace };
}

let me: Person;
let ws = '';
let web = '';
let api = '';
let ops = '';

const rpc = async (name: string, args: unknown) => {
  const result = await ok('/mcp', {
    token: me.token,
    body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
  });
  if (result.error) throw new Error(result.error.message);
  if (result.result?.isError) throw new Error(result.result.content?.[0]?.text ?? 'failed');
  return JSON.parse(result.result.content[0].text);
};

const field = (body: Record<string, unknown>) => ok(`/api/workspaces/${ws}/fields`, { cookie: me.cookie, body });
const task = (project: string, title: string) => ok(`/api/workspaces/${ws}/tasks`, { cookie: me.cookie, body: { project_id: project, title } });
const answer = (taskRow: any, fieldId: string, value: string) => ok(`/api/workspaces/${ws}/field-values`, {
  cookie: me.cookie,
  body: { id: fieldValueId(taskRow.id, fieldId), project_id: taskRow.project_id, task_id: taskRow.id, field_id: fieldId, value },
});
const move = (taskRow: any, project: string) => ok(`/api/tasks/${taskRow.id}`, { cookie: me.cookie, method: 'PATCH', body: { project_id: project } });
const fieldRow = (id: string) => get<any>(`SELECT project_id, projects, options FROM custom_fields WHERE id = ?`, id);
const valueRow = (taskId: string, fieldId: string) =>
  get<any>(`SELECT project_id, value, deleted_at FROM field_values WHERE id = ?`, fieldValueId(taskId, fieldId));

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const made = await register('fields@example.com');
  me = made.person;
  ws = made.workspace;
  web = (await ok(`/api/workspaces/${ws}/projects`, { cookie: me.cookie, body: { name: 'Web', key: 'WEB' } })).id;
  api = (await ok(`/api/workspaces/${ws}/projects`, { cookie: me.cookie, body: { name: 'API', key: 'API' } })).id;
  ops = (await ok(`/api/workspaces/${ws}/projects`, { cookie: me.cookie, body: { name: 'Ops', key: 'OPS' } })).id;
});

after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});

describe('a field asked in several projects', () => {
  it('is one row, with no owner and the projects listed', async () => {
    const impact = await field({ projects: [web, api], name: 'Impact', kind: 'select', options: ['low', 'high'] });
    assert.equal(impact.project_id, null);
    assert.deepEqual(impact.projects, [web, api]);
  });

  it('is listed as a field of each project that asks it, and of no other', async () => {
    const names = async (project: string) =>
      (await ok<any[]>(`/api/workspaces/${ws}/fields?project_id=${project}`, { cookie: me.cookie })).map((row) => row.name);
    assert.ok((await names(web)).includes('Impact'));
    assert.ok((await names(api)).includes('Impact'));
    assert.ok(!(await names(ops)).includes('Impact'), 'Ops was not chosen');
  });

  it('stores a list of one as the owner it is, so a row is never spelt two ways', async () => {
    const own = await field({ projects: [ops], name: 'Pager', kind: 'text', options: [] });
    assert.equal(own.project_id, ops);
    assert.deepEqual(own.projects, []);
  });

  it('is asked of every task over MCP, in every project that shares it', async () => {
    const row = await task(api, 'Rate limiter');
    const read = await rpc('get_task', { task: row.identifier });
    assert.ok(read.fields.some((f: any) => f.name === 'Impact'));
    await rpc('update_task', { task: row.identifier, fields: { impact: 'high' } });
    const again = await rpc('get_task', { task: row.identifier });
    assert.equal(again.fields.find((f: any) => f.name === 'Impact').value, 'high');
  });
});

describe('a task moved to another project', () => {
  it('keeps its answer when both projects ask the field, re-filed under the new project', async () => {
    const impact = (await ok<any[]>(`/api/workspaces/${ws}/fields?project_id=${web}`, { cookie: me.cookie }))
      .find((row) => row.name === 'Impact');
    const row = await task(web, 'Checkout button');
    await answer(row, impact.id, 'high');

    await move(row, api);

    const value = valueRow(row.id, impact.id);
    assert.equal(value.value, 'high');
    assert.equal(value.project_id, api, 'so the devices that see only API are sent it, and may change it');
  });

  it('brings a field the destination does not ask, widened to cover it', async () => {
    const size = await field({ project_id: web, name: 'T-shirt size', kind: 'select', options: ['S', 'M', 'L'] });
    const row = await task(web, 'Search page');
    await answer(row, size.id, 'M');

    await move(row, ops);

    const stored = fieldRow(size.id);
    assert.equal(stored.project_id, null);
    assert.deepEqual(JSON.parse(stored.projects).sort(), [web, ops].sort(), 'asked in both now');
    assert.equal(valueRow(row.id, size.id).value, 'M');
    assert.equal(valueRow(row.id, size.id).project_id, ops);
    const read = await rpc('get_task', { task: row.identifier });
    assert.equal(read.fields.find((f: any) => f.name === 'T-shirt size').value, 'M', 'and shown there');
  });

  it('copies into the destination’s own field of the same name and kind, adding a choice it lacks', async () => {
    const theirs = await field({ project_id: api, name: 'Urgency', kind: 'select', options: ['soon', 'now'] });
    const ours = await field({ project_id: web, name: 'urgency', kind: 'select', options: ['later', 'now'] });
    const row = await task(web, 'Cookie banner');
    await answer(row, ours.id, 'later');

    await move(row, api);

    assert.equal(valueRow(row.id, theirs.id).value, 'later', 'filed under API’s own Urgency');
    assert.deepEqual(JSON.parse(fieldRow(theirs.id).options), ['soon', 'now', 'later'], 'which now offers it');
    assert.equal(fieldRow(ours.id).project_id, web, 'and Web’s field is not dragged along with it');
    assert.equal(valueRow(row.id, ours.id).value, 'later', 'the original stays, for the day it is filed back');
  });

  it('takes the answers of the sub-tasks that follow it', async () => {
    const size = (await ok<any[]>(`/api/workspaces/${ws}/fields?project_id=${web}`, { cookie: me.cookie }))
      .find((row) => row.name === 'T-shirt size');
    const parent = await task(web, 'Rebrand');
    const child = await ok(`/api/workspaces/${ws}/tasks`, {
      cookie: me.cookie, body: { project_id: web, title: 'New logo', parent_id: parent.id },
    });
    await answer(child, size.id, 'L');

    await move(parent, ops);

    assert.equal(valueRow(child.id, size.id).project_id, ops);
  });

  it('over MCP, the same way', async () => {
    const effort = await field({ project_id: web, name: 'Effort', kind: 'number', options: [] });
    const row = await task(web, 'Dark mode');
    await answer(row, effort.id, '5');

    await rpc('update_task', { task: row.identifier, project: 'API' });

    const read = await rpc('get_task', { task: row.identifier });
    assert.equal(read.fields.find((f: any) => f.name === 'Effort').value, 5);
  });
});

describe('copying and exporting a project that asks a shared field', () => {
  it('a copy asks the shared field too, rather than a duplicate of it', async () => {
    const result = await ok(`/api/workspaces/${ws}/projects/${web}/copy`, {
      cookie: me.cookie, body: { name: 'Web 2', include: { tasks: true } },
    });
    const names = (await ok<any[]>(`/api/workspaces/${ws}/fields?project_id=${result.project.id}`, { cookie: me.cookie }))
      .map((row) => row.name);
    assert.equal(names.filter((name) => name === 'Impact').length, 1);
    const impact = get<any>(`SELECT projects FROM custom_fields WHERE name = 'Impact' AND deleted_at IS NULL`);
    assert.ok(JSON.parse(impact.projects).includes(result.project.id));
  });

  it('an export carries it, and the import lands it as the new project’s own, answers and all', async () => {
    const doc = await ok(`/api/workspaces/${ws}/projects/${api}/export`, { cookie: me.cookie });
    assert.ok(doc.fields.some((row: any) => row.name === 'Impact'), 'the shared field is in the file');

    const result = await ok(`/api/workspaces/${ws}/import/json`, { cookie: me.cookie, body: { document: doc, name: 'API (copy)' } });
    const fields = await ok<any[]>(`/api/workspaces/${ws}/fields?project_id=${result.project.id}`, { cookie: me.cookie });
    const impact = fields.find((row) => row.name === 'Impact');
    assert.ok(impact);
    assert.equal(impact.project_id, result.project.id, 'its own: the other projects are not in the file');
    assert.deepEqual(impact.projects, []);
    const answers = await ok<any[]>(`/api/workspaces/${ws}/field-values?field_id=${impact.id}`, { cookie: me.cookie });
    assert.ok(answers.some((row) => row.value === 'high'));
  });
});

describe('who may see a field with no owner', () => {
  let other: Person;
  let secretField = '';
  let openField = '';

  before(async () => {
    const secret = (await ok(`/api/workspaces/${ws}/projects`, {
      cookie: me.cookie, body: { name: 'Secret', key: 'SEC', visibility: 'private' },
    })).id;
    const vault = (await ok(`/api/workspaces/${ws}/projects`, {
      cookie: me.cookie, body: { name: 'Vault', key: 'VLT', visibility: 'private' },
    })).id;
    secretField = (await field({ projects: [secret, vault], name: 'Codename', kind: 'text', options: [] })).id;
    openField = (await field({ projects: [web, secret], name: 'Customer', kind: 'text', options: [] })).id;

    const colleague = await register('colleague@example.com');
    other = colleague.person;
    const invite = await ok(`/api/workspaces/${ws}/invites`, {
      cookie: me.cookie, body: { email: 'colleague@example.com', role: 'member' },
    });
    await ok(`/api/invites/${invite.code}/accept`, { cookie: other.cookie, body: {} });
  });

  it('refuses one shared only between private projects, by id and in a list', async () => {
    assert.equal((await call(`/api/fields/${secretField}`, { cookie: other.cookie })).status, 403);
    const listed = await ok<any[]>(`/api/workspaces/${ws}/fields`, { cookie: other.cookie });
    assert.ok(!listed.some((row) => row.id === secretField));
  });

  it('keeps it out of a pull, and sends one shared with a project they can see', async () => {
    const pull = await ok(`/api/sync/pull?workspace=${ws}&since=0`, { cookie: other.cookie });
    const ids = (pull.changes.field ?? []).map((row: any) => row.id);
    assert.ok(!ids.includes(secretField), 'never reaches the device');
    assert.ok(ids.includes(openField), 'a field with no owner still syncs to the projects that ask it');
  });
});
