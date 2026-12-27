/**
 * End-to-end API test. Boots the real server against a throwaway database and
 * drives it over HTTP the same way the browser client does.
 *
 * Run with: npm test
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = process.env.KOLIBRI_TEST_DIR ?? `/tmp/kolibri-test-${process.pid}`;

import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { Clock, compareOrder, orderKey, TASK_TITLE_MAX, type PullResponse, type PushResponse } from '@kolibri/shared';

// Imported dynamically: static imports are hoisted above the env setup above,
// and the server reads its data directory at module load.
const { server } = await import('../src/index.ts');
const { all } = await import('../src/kernel/platform/db/index.ts');
const { resetRateLimits } = await import('../src/kernel/identity/ratelimit.ts');

let base = '';
let cookie = '';
// A step ahead, so that what was changed a moment ago by hand is never the later of the two.
const clock = new Clock('test', () => Date.now() + 20);

interface Options {
  method?: string;
  body?: unknown;
  token?: string;
  headers?: Record<string, string>;
  raw?: Buffer;
}

async function api<T = any>(path: string, options: Options = {}): Promise<T> {
  const headers: Record<string, string> = { ...options.headers };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (cookie && !options.token) headers.cookie = cookie;
  if (options.token) headers.authorization = `Bearer ${options.token}`;

  const response = await fetch(`${base}${path}`, {
    method: options.method ?? (options.body !== undefined || options.raw ? 'POST' : 'GET'),
    headers,
    body: options.raw ?? (options.body !== undefined ? JSON.stringify(options.body) : undefined),
  });
  const setCookie = response.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  const text = await response.text();
  const payload = text ? JSON.parse(text) : null;
  if (!response.ok) throw new Error(`${response.status} ${path}: ${payload?.message ?? text}`);
  return payload as T;
}

/** How many mention notifications one person is holding, counted as them. */
async function countMentions(workspace: string, email: string, password: string): Promise<number> {
  const caller = cookie;
  cookie = '';
  await api('/api/auth/login', { body: { email, password } });
  const notifications = await api<any[]>(`/api/workspaces/${workspace}/notifications`);
  cookie = caller;
  return notifications.filter((n) => n.kind === 'mention').length;
}

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});

describe('kolibri api', () => {
  let workspaceId = '';
  let projectId = '';
  let taskId = '';
  let stateIds: Record<string, string> = {};
  let apiToken = '';

  it('registers the first user and bootstraps a workspace', async () => {
    const session = await api('/api/auth/register', {
      body: { email: 'ada@example.com', name: 'Ada', password: 'correct horse battery' },
    });
    assert.equal(session.user.email, 'ada@example.com');
    assert.equal(session.workspaces.length, 1);
    assert.equal(session.workspaces[0].role, 'owner');
    workspaceId = session.workspaces[0].id;
  });

  it('rejects a bad password', async () => {
    await assert.rejects(() => api('/api/auth/login', { body: { email: 'ada@example.com', password: 'nope' } }), /401/);
  });

  it('creates a project with default states', async () => {
    const project = await api(`/api/workspaces/${workspaceId}/projects`, {
      body: { name: 'Website relaunch', key: 'WEB' },
    });
    projectId = project.id;
    assert.equal(project.key, 'WEB');

    const states = await api(`/api/workspaces/${workspaceId}/states?project_id=${projectId}`);
    assert.equal(states.length, 6);
    stateIds = Object.fromEntries(states.map((s: any) => [s.name, s.id]));
    assert.ok(stateIds['In Progress']);
  });

  it('creates tasks with running identifiers', async () => {
    const first = await api(`/api/workspaces/${workspaceId}/tasks`, {
      body: { project_id: projectId, title: 'Design the landing page', priority: 'high' },
    });
    const second = await api(`/api/workspaces/${workspaceId}/tasks`, {
      body: { project_id: projectId, title: 'Wire up analytics' },
    });
    taskId = first.id;
    assert.equal(first.identifier, 'WEB-1');
    assert.equal(second.identifier, 'WEB-2');
    assert.equal(first.priority, 'high');
    assert.deepEqual(first.assignees, []);
  });

  it('sets completed_at when a task enters a done state', async () => {
    const updated = await api(`/api/tasks/${taskId}`, { method: 'PATCH', body: { state_id: stateIds.Done } });
    assert.ok(updated.completed_at, 'completed_at should be stamped');
    const reopened = await api(`/api/tasks/${taskId}`, { method: 'PATCH', body: { state_id: stateIds.Todo } });
    assert.equal(reopened.completed_at, null);
  });

  it('finds tasks through full-text search', async () => {
    const { results } = await api(`/api/workspaces/${workspaceId}/search?q=landing`);
    assert.ok(results.some((hit: any) => hit.id === taskId), 'search should find the task');
  });

  it('narrows a search to one kind', async () => {
    // The kind is part of the query rather than a sieve over its answer: asked
    // the other way round, a page ranked below the limit is never seen at all,
    // however few pages there are.
    const tasks = await api(`/api/workspaces/${workspaceId}/search?q=landing&kind=task`);
    assert.ok(tasks.results.some((hit: any) => hit.id === taskId));
    assert.deepEqual(tasks.results.filter((hit: any) => hit.kind !== 'task'), []);
    const pages = await api(`/api/workspaces/${workspaceId}/search?q=landing&kind=page`);
    assert.deepEqual(pages.results.filter((hit: any) => hit.kind !== 'page'), []);
  });

  /**
   * Archiving takes a row out of the index, and unarchiving puts it back.
   *
   * The two halves of search used to disagree. Every list in the interface
   * hides what is archived, the local instant search included — and this index
   * kept archived rows, so the same query returned a page or did not depending
   * on whether the client or the server got there first. The archive view is
   * where those pages are found now.
   */
  it('takes an archived page out of search, and gives it back on restore', async () => {
    const page = await api(`/api/workspaces/${workspaceId}/pages`, {
      body: { title: 'Pantograph notes', content: 'about the pantograph' },
    });
    const found = () => api(`/api/workspaces/${workspaceId}/search?q=pantograph`)
      .then(({ results }) => results.some((hit: any) => hit.id === page.id));

    assert.equal(await found(), true, 'a live page is findable');
    await api(`/api/pages/${page.id}`, { method: 'PATCH', body: { archived: 1 } });
    assert.equal(await found(), false, 'an archived page is not');
    await api(`/api/pages/${page.id}`, { method: 'PATCH', body: { archived: 0 } });
    assert.equal(await found(), true, 'and it comes straight back — the row never left its table');
  });

  it('pulls a full snapshot and then only deltas', async () => {
    const snapshot = await api<PullResponse>(`/api/sync/pull?workspace=${workspaceId}&since=0`);
    assert.ok(snapshot.changes.task?.length === 2);
    assert.ok(snapshot.changes.project?.length === 2); // "Getting started" + "Website relaunch"
    assert.ok(snapshot.cursor > 0);

    await api(`/api/workspaces/${workspaceId}/tasks`, { body: { project_id: projectId, title: 'Delta task' } });
    const delta = await api<PullResponse>(`/api/sync/pull?workspace=${workspaceId}&since=${snapshot.cursor}`);
    assert.equal(delta.changes.task?.length, 1);
    assert.equal(delta.changes.task?.[0].title, 'Delta task');
  });

  it('accepts an offline mutation batch and is idempotent on retry', async () => {
    const id = crypto.randomUUID();
    const mutationId = crypto.randomUUID();
    const push = () => api<PushResponse>('/api/sync/push', {
      body: {
        workspaceId,
        clientId: 'test-client',
        mutations: [{
          id: mutationId,
          entity: 'task',
          entityId: id,
          op: 'upsert',
          patch: { workspace_id: workspaceId, project_id: projectId, title: 'Filed while offline', sort_order: orderKey(null, null) },
          hlc: clock.now(),
        }],
      },
    });

    const first = await push();
    assert.deepEqual(first.rejected, []);
    assert.equal(first.patched.task?.[0].identifier, 'WEB-4');

    const again = await push();
    assert.deepEqual(again.rejected, []);
    assert.equal(again.patched.task, undefined, 'a replayed mutation must not create a second task');

    const task = await api(`/api/tasks/${id}`);
    assert.equal(task.title, 'Filed while offline');
  });

  it('merges concurrent edits field by field', async () => {
    const older = clock.now();
    const newer = clock.now();

    // Two offline clients: one renamed the task, the other changed its priority.
    await api('/api/sync/push', {
      body: {
        workspaceId, clientId: 'client-b',
        mutations: [{ id: crypto.randomUUID(), entity: 'task', entityId: taskId, op: 'upsert', patch: { title: 'Renamed by B' }, hlc: newer }],
      },
    });
    await api('/api/sync/push', {
      body: {
        workspaceId, clientId: 'client-a',
        mutations: [{ id: crypto.randomUUID(), entity: 'task', entityId: taskId, op: 'upsert', patch: { title: 'Renamed by A', priority: 'urgent' }, hlc: older }],
      },
    });

    const task = await api(`/api/tasks/${taskId}`);
    assert.equal(task.title, 'Renamed by B', 'the newer stamp wins for title');
    assert.equal(task.priority, 'urgent', 'the untouched field still takes the older write');
  });

  it('lets no pushed stamp lock a field against later edits', async () => {
    const tomorrow = new Clock('fast-device', () => Date.now() + 86_400_000).now();
    const push = (patch: Record<string, unknown>, hlc: unknown) => api('/api/sync/push', {
      body: { workspaceId, clientId: 'fast-device', mutations: [{ id: crypto.randomUUID(), entity: 'task', entityId: taskId, op: 'upsert', patch, hlc }] },
    });

    const future = await push({ title: 'From the fast device' }, tomorrow);
    assert.equal(future.accepted.length, 1, 'a stamp from the future is restamped, not refused');
    await api(`/api/tasks/${taskId}`, { method: 'PATCH', body: { title: 'Fixed via REST' } });
    assert.equal((await api(`/api/tasks/${taskId}`)).title, 'Fixed via REST', 'the later REST edit lost to a stamp from tomorrow');

    for (const garbage of ['~', 12345, '9999999999999:0:x', null]) {
      const refused = await push({ priority: 'low' }, garbage);
      assert.deepEqual(refused.accepted, [], `${JSON.stringify(garbage)} was accepted as a stamp`);
    }
  });

  it('stores uploads content-addressed and serves them back', async () => {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAFCAYAAABirU3bAAAAG0lEQVR4nGP8//8/AzGAiShVowZTx2AKAAAA//8DAAKrAsfKF8p1AAAAAElFTkSuQmCC',
      'base64',
    );
    const upload = await api(`/api/workspaces/${workspaceId}/files?task_id=${taskId}`, {
      raw: png,
      headers: { 'content-type': 'image/png', 'x-filename': 'pixel.png' },
    });
    assert.equal(upload.width, 10);
    assert.equal(upload.height, 5);
    assert.ok(upload.attachment.id);

    const response = await fetch(`${base}${upload.url}`, { headers: { cookie } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.equal((await response.arrayBuffer()).byteLength, png.length);

    const anonymous = await fetch(`${base}${upload.url}`);
    assert.equal(anonymous.status, 401, 'uploads must not be public');
  });

  it('keeps page history when the body changes', async () => {
    const page = await api(`/api/workspaces/${workspaceId}/pages`, {
      body: { title: 'Runbook', content: '# Runbook\n\nfirst revision' },
    });
    await api(`/api/pages/${page.id}`, { method: 'PATCH', body: { content: '# Runbook\n\nsecond revision' } });
    const versions = await api(`/api/pages/${page.id}/versions`);
    assert.equal(versions.length, 1);
    assert.equal(versions[0].title, 'Runbook');
  });

  /**
   * The other half of a page's history. `recordActivity` has written these rows
   * since pages existed and there was no route to read them, so a page's whole
   * non-textual past — renamed, moved, archived, made private — was recorded
   * and invisible.
   */
  it('tells you what happened to a page that was not the text', async () => {
    const page = await api(`/api/workspaces/${workspaceId}/pages`, { body: { title: 'Handbook' } });
    await api(`/api/pages/${page.id}`, { method: 'PATCH', body: { title: 'Team handbook' } });
    await api(`/api/pages/${page.id}`, { method: 'PATCH', body: { access: 'private' } });
    await api(`/api/pages/${page.id}`, { method: 'PATCH', body: { archived: 1 } });

    const trail = await api(`/api/pages/${page.id}/activity`);
    const verbs = trail.map((row: any) => `${row.verb}:${row.field ?? ''}`);
    assert.ok(verbs.includes('created:'), 'the page being written is the first thing that happened');
    assert.ok(verbs.includes('updated:title'), 'a rename');
    assert.ok(verbs.includes('updated:access'), 'a visibility change');
    assert.ok(verbs.includes('updated:archived'), 'archiving');

    // Newest first, the same order the screen shows and the versions route uses.
    const stamps = trail.map((row: any) => row.created_at);
    assert.deepEqual(stamps, [...stamps].sort((a: number, b: number) => b - a));

    // The body was never touched, so nothing claims it was. A page's text is
    // deliberately not a tracked field: every edit already writes a version.
    assert.deepEqual(trail.filter((row: any) => row.field === 'content'), []);
    await api(`/api/pages/${page.id}`, { method: 'PATCH', body: { archived: 0 } });
  });


  it('stores a saved view with every part of what it shows', async () => {
    // `show_done` was added after the first release. A column missing from the
    // entity registry is not an error anywhere — it is simply dropped on the
    // way in — so the interesting assertion is that it comes back at all.
    const view = await api(`/api/workspaces/${workspaceId}/views`, {
      body: {
        project_id: projectId,
        name: 'Mine, unfinished',
        layout: 'board',
        group_by: 'assignee',
        order_by: 'due_date',
        filters: { priority: ['urgent'] },
        show_done: 0,
        shared: 0,
      },
    });

    const [stored] = await api(`/api/workspaces/${workspaceId}/views`);
    assert.equal(stored.id, view.id);
    assert.equal(stored.show_done, 0, 'the column survived the registry');
    assert.equal(stored.shared, 0);
    assert.equal(stored.layout, 'board');
    assert.deepEqual(stored.filters, { priority: ['urgent'] }, 'filters are JSON, not a string');

    // Saving over a view has to be able to turn a flag back on. A patch that
    // treats 0 as "unset" would make a hidden-done view impossible to undo.
    await api(`/api/views/${view.id}`, { method: 'PATCH', body: { show_done: 1, shared: 1 } });
    const [updated] = await api(`/api/workspaces/${workspaceId}/views`);
    assert.equal(updated.show_done, 1);
    assert.equal(updated.shared, 1);
  });

  it('issues API tokens and speaks MCP', async () => {
    const created = await api('/api/tokens', { body: { name: 'mcp', workspaceId } });
    apiToken = created.token;
    assert.match(apiToken, /^kol_/);

    const listed = await api('/mcp', {
      token: apiToken,
      body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    });
    const names = listed.result.tools.map((t: any) => t.name);
    assert.ok(names.includes('create_task'));
    assert.ok(names.includes('project_status'));

    const call = await api('/mcp', {
      token: apiToken,
      body: {
        jsonrpc: '2.0', id: 2, method: 'tools/call',
        params: { name: 'create_task', arguments: { project: 'WEB', title: 'Filed by an assistant', priority: 'urgent' } },
      },
    });
    assert.equal(call.result.structuredContent.identifier, 'WEB-5');

    const status = await api('/mcp', {
      token: apiToken,
      body: { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'project_status', arguments: { project: 'WEB' } } },
    });
    assert.ok(status.result.structuredContent.by_state_group);

    const initialize = await api('/mcp', {
      token: apiToken,
      body: { jsonrpc: '2.0', id: 4, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    });
    assert.equal(initialize.result.serverInfo.name, 'kolibri');
  });

  /**
   * Quick-add syntax over MCP, and the reason it is opt-in.
   *
   * A tool with a schema should mean what the schema says. An assistant that
   * writes "Discuss with @ada" as a `title` means those words — so `title` is
   * never parsed, and `quick_add` is there for the other case: relaying a line
   * a person actually typed.
   */
  it('reads a quick-add line when asked, and never parses an ordinary title', async () => {
    const quick = await api('/mcp', {
      token: apiToken,
      body: {
        jsonrpc: '2.0', id: 10, method: 'tools/call',
        params: { name: 'create_task', arguments: { quick_add: 'Redraw the empty state !urgent #WEB @ada@example.com due:2026-12-24' } },
      },
    });
    const made = quick.result.structuredContent;
    assert.equal(made.title, 'Redraw the empty state', 'the tokens came out of the title');
    assert.equal(made.priority, 'urgent');
    assert.equal(made.due_date, '2026-12-24');
    assert.match(made.identifier, /^WEB-/, '#WEB chose the project, so `project` was not needed');
    assert.equal(made.assignees.length, 1, 'and an address names somebody as well as a name does');

    // The same string as a title is left exactly as typed.
    const plain = await api('/mcp', {
      token: apiToken,
      body: {
        jsonrpc: '2.0', id: 11, method: 'tools/call',
        params: { name: 'create_task', arguments: { project: 'WEB', title: 'Redraw the empty state !urgent #WEB due:2026-12-24' } },
      },
    });
    assert.equal(plain.result.structuredContent.title, 'Redraw the empty state !urgent #WEB due:2026-12-24');
    assert.equal(plain.result.structuredContent.priority, 'none');
    assert.equal(plain.result.structuredContent.due_date, null);
  });

  /**
   * Labels over MCP, both halves.
   *
   * The filter half was advertised by `list_tasks`' own description and never
   * implemented — an assistant passed `label` and got an unfiltered list back,
   * described as filtered. The listing half did not exist at all, which is how
   * an assistant ends up creating `improvements` beside the `improvement`
   * already there.
   *
   * What it expects to find is read out of the seed rather than typed here.
   * A list copied into a test is a list that goes on passing after the shipped
   * one changes — which is what happened when `bug` and `feature` were dropped
   * for colliding with the type of the same name: this test was the only thing
   * that noticed, and only because it named them.
   */
  it('lists the labels, so an assistant reuses one instead of inventing it', async () => {
    const listed = await api('/mcp', {
      token: apiToken,
      body: { jsonrpc: '2.0', id: 20, method: 'tools/call', params: { name: 'list_labels', arguments: {} } },
    });
    // An array return is wrapped — `structuredContent` must be an object.
    const labels = listed.result.structuredContent.result;
    // The English names of DEFAULT_LABELS, straight from the file that seeds them.
    const bootstrap = readFileSync(new URL('../src/kernel/write-path/bootstrap.ts', import.meta.url), 'utf8');
    const from = bootstrap.indexOf('const DEFAULT_LABELS');
    const keys = [...bootstrap.slice(from, bootstrap.indexOf('];', from)).matchAll(/name: '([\w.]+)'/g)].map((m) => m[1]);
    const { LOCALES } = await import('../src/kernel/i18n/i18n.ts');
    const expected = keys.map((key) => (LOCALES.en as Record<string, string>)[key].toLowerCase());
    assert.ok(expected.length >= 2, `only ${expected.length} seeded labels — the scan is broken`);

    assert.ok(Array.isArray(labels) && labels.length >= expected.length, JSON.stringify(labels).slice(0, 200));
    const names = labels.map((label: any) => String(label.name).toLowerCase());
    for (const one of expected) {
      assert.ok(names.includes(one), `${one} missing from ${names.join(', ')}`);
    }
    assert.ok(labels.every((label: any) => typeof label.open_tasks === 'number'));
  });

  it('actually filters by label, which its description has always claimed', async () => {
    const made = await api('/mcp', {
      token: apiToken,
      body: {
        jsonrpc: '2.0', id: 21, method: 'tools/call',
        params: { name: 'create_task', arguments: { project: 'WEB', title: 'Labelled for the filter', labels: ['bug'] } },
      },
    });
    assert.ok(made.result.structuredContent.id);

    const matching = await api('/mcp', {
      token: apiToken,
      body: {
        jsonrpc: '2.0', id: 22, method: 'tools/call',
        params: { name: 'list_tasks', arguments: { project: 'WEB', label: 'bug' } },
      },
    });
    const titles = matching.result.structuredContent.result.map((task: any) => task.title);
    assert.ok(titles.includes('Labelled for the filter'));

    // The proof that it filters at all: the project has more tasks than this.
    const everything = await api('/mcp', {
      token: apiToken,
      body: { jsonrpc: '2.0', id: 23, method: 'tools/call', params: { name: 'list_tasks', arguments: { project: 'WEB' } } },
    });
    assert.ok(everything.result.structuredContent.result.length > titles.length,
      `label filter returned all ${titles.length} tasks, so it did nothing`);
  });

  it('says so when the label does not exist, rather than returning everything', async () => {
    const wrong = await api('/mcp', {
      token: apiToken,
      body: {
        jsonrpc: '2.0', id: 24, method: 'tools/call',
        params: { name: 'list_tasks', arguments: { project: 'WEB', label: 'no-such-label' } },
      },
    });
    assert.match(JSON.stringify(wrong), /No label in this workspace/);
  });

  it('says which of the two is missing rather than filing a nameless task', async () => {
    const noProject = await api('/mcp', {
      token: apiToken,
      body: {
        jsonrpc: '2.0', id: 12, method: 'tools/call',
        params: { name: 'create_task', arguments: { quick_add: 'A task with nowhere to go' } },
      },
    });
    assert.match(JSON.stringify(noProject), /Which project/);

    const noTitle = await api('/mcp', {
      token: apiToken,
      body: {
        jsonrpc: '2.0', id: 13, method: 'tools/call',
        params: { name: 'create_task', arguments: { project: 'WEB', quick_add: '!urgent' } },
      },
    });
    assert.match(JSON.stringify(noTitle), /needs a title/);
  });

  /** One `tools/call`, without repeating the envelope twenty times. */
  const callTool = async (name: string, args: Record<string, unknown>, id = Math.floor(Math.random() * 1e6)) =>
    api('/mcp', { token: apiToken, body: { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } } });

  it('lists the states a project really has, with the group under each name', async () => {
    const states = (await callTool('list_states', { project: 'WEB' })).result.structuredContent.result;
    assert.ok(states.length >= 3, 'a project starts with a workflow');

    // The group is the part that is stable across projects, and the reason
    // this tool exists: names are per project, groups are not.
    for (const state of states) {
      assert.ok(['backlog', 'unstarted', 'started', 'completed', 'cancelled'].includes(state.group), state.group);
    }
    // Exactly one default, and it is the first in board order — the same rule
    // the server uses when `create_task` is given no state.
    assert.equal(states.filter((s: any) => s.is_default).length, 1);
    assert.equal(states[0].is_default, true);
  });

  it('creates a batch of tasks, or none of them', async () => {
    const before = (await callTool('list_tasks', { project: 'WEB' })).result.structuredContent.result.length;

    const made = (await callTool('create_tasks_batch', {
      project: 'WEB',
      tasks: [
        { title: 'Batch one', priority: 'high' },
        { title: 'Batch two', labels: ['bug'] },
        { quick_add: 'Batch three !urgent' },
      ],
    })).result.structuredContent;
    assert.equal(made.created, 3);
    assert.equal(made.tasks[0].priority, 'high');
    // Quick-add is read in a batch exactly as it is in a single call.
    assert.equal(made.tasks[2].priority, 'urgent');
    assert.equal(made.tasks[2].title, 'Batch three');

    /*
     * And the promise the description makes: all or nothing.
     *
     * The third entry has no title, so the whole call is refused — including
     * the two perfectly good tasks in front of it. Without the transaction an
     * assistant retrying a failed batch would double the entries that had
     * already gone in.
     */
    const rejected = await callTool('create_tasks_batch', {
      project: 'WEB',
      tasks: [{ title: 'Should not survive' }, { title: 'Nor this' }, { description: 'no title at all' }],
    });
    assert.match(JSON.stringify(rejected), /tasks\[2\]/, 'the error names which entry failed');

    const after = (await callTool('list_tasks', { project: 'WEB' })).result.structuredContent.result.length;
    assert.equal(after, before + 3, 'the rejected batch left nothing behind');
  });

  it('refuses an argument a batch entry does not have, as create_task does', async () => {
    const refused = await callTool('create_tasks_batch', {
      project: 'WEB',
      tasks: [{ title: 'Batch fine' }, { title: 'Batch owned and due', assignee: 'ada@example.com', due: '2026-12-01' }],
    });
    assert.equal(refused.result?.isError, true, JSON.stringify(refused));
    assert.match(refused.result.content[0].text, /tasks\[1\] has no argument `assignee`, `due`/);
    assert.equal(all<any>(`SELECT id FROM tasks WHERE title LIKE 'Batch fine%' OR title LIKE 'Batch owned%'`).length, 0);
  });

  it('reads text as the type the schema wants, where the text says exactly that', async () => {
    // What a client sends for an argument it learnt no type for: everything as text.
    const listed = await callTool('list_tasks', { project: 'WEB', limit: '2' });
    assert.equal(listed.result.isError, undefined, JSON.stringify(listed));
    assert.ok(listed.result.structuredContent.result.length <= 2, 'the number in the text is the number');
    const kinds = await callTool('search', { query: 'Batch', kinds: '["task"]' });
    assert.equal(kinds.result.isError, undefined, JSON.stringify(kinds));
    // Text that is not that type whole is refused as it always was.
    const half = await callTool('search', { query: 'Batch', kinds: 'task' });
    assert.match(half.result.content[0].text, /`kinds` must be an array, not a string/);
    const broken = await callTool('search', { query: 'Batch', kinds: '["task"' });
    assert.match(broken.result.content[0].text, /`kinds` must be an array, not a string/);
    const many = await callTool('list_tasks', { project: 'WEB', limit: '2 tasks' });
    assert.match(many.result.content[0].text, /`limit` must be a number, not a string/);
    // Where the schema takes text itself, text stays text: a title of "[1]" is a title.
    const titled = await callTool('create_task', { project: 'WEB', title: '[1]' });
    assert.equal(titled.result.structuredContent.title, '[1]');
  });

  it('answers a refused call as a tool result, and keeps JSON-RPC errors for protocol faults', async () => {
    const missing = await callTool('get_task', { task: 'WEB-99999' });
    assert.equal(missing.error, undefined, 'a task that is not there is not a protocol fault');
    assert.equal(missing.result.isError, true);
    assert.match(missing.result.content[0].text, /WEB-99999 not found/);

    // Checked against the schema before the tool runs, not discovered by it.
    const bare = await callTool('get_task', {});
    assert.equal(bare.result.isError, true);
    assert.match(bare.result.content[0].text, /`task` is required and was not given/);
    const wrong = await callTool('search', { query: 'anything', kinds: 12345 });
    assert.equal(wrong.result.isError, true);
    assert.match(wrong.result.content[0].text, /`kinds` must be an array, not a number/);

    const unknown = await callTool('no_such_tool', {});
    assert.equal(unknown.error?.code, -32602);
    assert.equal(unknown.result, undefined);
  });

  it('reads a cycle among the ones that cover the project, and refuses one that matches none', async () => {
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    await callTool('create_project', { name: 'Cycle theirs', key: 'CYA' });
    await callTool('create_project', { name: 'Cycle ours', key: 'CYB' });
    // Theirs first and starting later, so a workspace-wide lookup finds it before ours.
    await callTool('create_cycle', { project: 'CYA', name: 'Same name', start_date: day(0), end_date: day(7) });
    const ours = (await callTool('create_cycle', {
      project: 'CYB', name: 'Same name', start_date: day(-3), end_date: day(7),
    })).result.structuredContent;

    const filed = (await callTool('create_task', { project: 'CYB', title: 'In our sprint', cycle: 'Same name' })).result.structuredContent;
    assert.equal(filed.cycle_id, ours.id, 'a cycle of the same name in another project was picked');

    const current = (await callTool('list_tasks', { project: 'CYB', cycle: 'current' })).result.structuredContent.result;
    assert.deepEqual(current.map((task: any) => task.identifier), [filed.identifier]);
    const anywhere = (await callTool('list_tasks', { cycle: 'current' })).result.structuredContent.result;
    assert.ok(anywhere.some((task: any) => task.id === filed.id), 'without a project, every running cycle counts');

    const batch = (await callTool('create_tasks_batch', {
      project: 'CYB', tasks: [{ title: 'Batched into our sprint', cycle: 'current' }],
    })).result.structuredContent;
    assert.equal(batch.tasks[0].cycle_id, ours.id);

    const typo = await callTool('create_task', { project: 'CYB', title: 'Typo sprint', cycle: 'Smae name' });
    assert.match(typo.result.content[0].text, /No cycle matching "Smae name" covers CYB/);
    assert.equal(all<any>(`SELECT id FROM tasks WHERE title = 'Typo sprint'`).length, 0, 'refused, not filed without it');
  });

  it('links two tasks once, and refuses a circle of blockers', async () => {
    const a = (await callTool('create_task', { project: 'WEB', title: 'Foundations' })).result.structuredContent;
    const b = (await callTool('create_task', { project: 'WEB', title: 'Walls' })).result.structuredContent;
    const c = (await callTool('create_task', { project: 'WEB', title: 'Roof' })).result.structuredContent;

    const link = (await callTool('create_task_relation', {
      source_task: a.identifier, target_task: b.identifier, type: 'blocks',
    })).result.structuredContent;
    assert.equal(link.kind, 'blocks');
    assert.equal(link.source.identifier, a.identifier);

    // Asking twice does not draw it twice, and asking for the mirror image is
    // the same statement rather than a second link.
    const again = (await callTool('create_task_relation', {
      source_task: a.identifier, target_task: b.identifier, type: 'blocks',
    })).result.structuredContent;
    assert.equal(again.already, true);
    const mirrored = (await callTool('create_task_relation', {
      source_task: b.identifier, target_task: a.identifier, type: 'blocked_by',
    })).result.structuredContent;
    assert.equal(mirrored.already, true);

    // A → B → C, and then C → A would be a ring in which nothing can start.
    await callTool('create_task_relation', { source_task: b.identifier, target_task: c.identifier, type: 'blocks' });
    const loop = await callTool('create_task_relation', {
      source_task: c.identifier, target_task: a.identifier, type: 'blocks',
    });
    assert.match(JSON.stringify(loop), /circle/, 'a blocking loop must be refused');

    // `duplicate` is the obvious wrong guess, and is understood rather than
    // answered with an enum error.
    const dup = (await callTool('create_task_relation', {
      source_task: a.identifier, target_task: c.identifier, type: 'duplicate',
    })).result.structuredContent;
    assert.equal(dup.kind, 'duplicates');

    assert.match(
      JSON.stringify(await callTool('create_task_relation', {
        source_task: a.identifier, target_task: a.identifier, type: 'relates_to',
      })),
      /itself/,
    );
  });

  it('adds and edits a workflow column, and spells cancelled the way the app does', async () => {
    const before = (await callTool('list_states', { project: 'WEB' })).result.structuredContent.result;

    const made = (await callTool('create_state', {
      project: 'WEB', name: 'To Be Reviewed', group: 'started', color: '#3B82F6',
    })).result.structuredContent;
    assert.equal(made.group, 'started');
    // Lower-cased on the way in, because that is what the interface produces
    // and two spellings of one colour are two colours to a string comparison.
    assert.equal(made.color, '#3b82f6');

    const after = (await callTool('list_states', { project: 'WEB' })).result.structuredContent.result;
    assert.equal(after.length, before.length + 1);
    // Appended, not inserted — a new column must not shove everybody's board.
    assert.equal(after[after.length - 1].name, 'To Be Reviewed');
    assert.equal(after[0].is_default, true, 'the default is still the first column');

    /*
     * The spelling trap.
     *
     * Every "what is finished" count in Kolibri is `group_key IN
     * ('completed','cancelled')` — two Ls. A state stored as `canceled` would
     * look right in the settings screen and be silently absent from all of
     * them, so the American spelling is accepted and normalised rather than
     * stored.
     */
    const spelled = (await callTool('update_state', {
      state_id: made.id, group: 'canceled',
    })).result.structuredContent;
    assert.equal(spelled.group, 'cancelled');

    const renamed = (await callTool('update_state', {
      state_id: made.id, name: 'In QA', color: '#10b981', wip_limit: 3,
    })).result.structuredContent;
    assert.equal(renamed.name, 'In QA');
    assert.equal(renamed.wip_limit, 3);

    // `backlog` is one of the five and must be creatable, even though the
    // proposal that asked for this tool listed only four groups.
    assert.equal(
      (await callTool('create_state', { project: 'WEB', name: 'Icebox', group: 'backlog' })).result.structuredContent.group,
      'backlog',
    );

    // Two columns with one name is a board where "move it to In QA" has two answers.
    assert.match(
      JSON.stringify(await callTool('create_state', { project: 'WEB', name: 'in qa', group: 'started' })),
      /already has a state/,
    );
    assert.match(
      JSON.stringify(await callTool('create_state', { project: 'WEB', name: 'Nope', group: 'sideways' })),
      /Unknown group/,
    );
    // Prose in a colour field ends up in a stylesheet.
    assert.match(
      JSON.stringify(await callTool('create_state', { project: 'WEB', name: 'Nope2', group: 'started', color: 'blue' })),
      /hex colour/,
    );
  });

  it('edits and deletes a cycle, keeping the tasks that were in it', async () => {
    const cycle = (await callTool('create_cycle', {
      project: 'WEB', name: 'Sprint 9', start_date: '2026-09-01', end_date: '2026-09-14',
    })).result.structuredContent;

    const moved = (await callTool('update_cycle', {
      cycle: 'Sprint 9', end_date: '2026-09-21', status: 'active', description: 'Two weeks and a bit',
    })).result.structuredContent;
    assert.equal(moved.end_date, '2026-09-21');
    assert.equal(moved.status, 'active');

    // Status round-trips through the listing, so setting it is observable even
    // though nothing in the interface reads it yet.
    const listed = (await callTool('list_cycles', { project: 'WEB' })).result.structuredContent.result;
    assert.equal(listed.find((c: any) => c.id === cycle.id).status, 'active');

    assert.match(
      JSON.stringify(await callTool('update_cycle', { cycle: 'Sprint 9', start_date: '2026-10-01' })),
      /cannot end/,
      'a sprint that ends before it starts is not a sprint',
    );
    assert.match(
      JSON.stringify(await callTool('update_cycle', { cycle: 'Sprint 9', end_date: 'next friday' })),
      /YYYY-MM-DD/,
    );

    // A task in the cycle survives the cycle being deleted, and the answer says
    // how many just lost their sprint.
    const task = (await callTool('create_task', { project: 'WEB', title: 'In the sprint', cycle: 'Sprint 9' })).result.structuredContent;
    const gone = (await callTool('delete_cycle', { cycle: 'Sprint 9' })).result.structuredContent;
    assert.equal(gone.tasks_released, 1);
    assert.ok(
      (await callTool('get_task', { task: task.identifier })).result.structuredContent.id,
      'the task itself is still there',
    );
    assert.ok(!(await callTool('list_cycles', { project: 'WEB' })).result.structuredContent.result
      .some((c: any) => c.id === cycle.id));
  });

  it('lists and removes attachments', async () => {
    const task = (await callTool('create_task', { project: 'WEB', title: 'Has files' })).result.structuredContent;
    const one = (await callTool('upload_attachment', {
      task: task.identifier, name: 'first.csv', content_base64: Buffer.from('a,b\n1,2\n').toString('base64'),
    })).result.structuredContent;
    await callTool('upload_attachment', {
      task: task.identifier, name: 'second.txt', content_base64: Buffer.from('hello').toString('base64'),
    });

    const files = (await callTool('list_attachments', { task: task.identifier })).result.structuredContent.result;
    assert.equal(files.length, 2);
    assert.deepEqual(files.map((f: any) => f.name), ['first.csv', 'second.txt']);
    assert.ok(files[0].url.startsWith('/files/'));

    const removed = (await callTool('delete_attachment', { attachment_id: one.attachment.id })).result.structuredContent;
    assert.equal(removed.deleted, 'first.csv');
    const left = (await callTool('list_attachments', { task: task.identifier })).result.structuredContent.result;
    assert.deepEqual(left.map((f: any) => f.name), ['second.txt']);

    // The bytes are content-addressed and shared, so removing the row must not
    // take the file out from under anything else pointing at it.
    const still = await fetch(`${base}${one.url}`, { headers: { authorization: `Bearer ${apiToken}` } });
    assert.equal(still.status, 200, 'the stored bytes are shared and stay put');

    // Naming nothing is a refusal that says every way of naming something —
    // there are three now, since a file hangs off a decision or a budget as
    // readily as off a task.
    const nothing = JSON.stringify(await callTool('list_attachments', {}));
    for (const way of ['`task`', '`page`', '`subject`']) assert.match(nothing, new RegExp(way.replace(/[`]/g, '`')));
  });

  /**
   * A one-pixel PNG, written out rather than read from a fixture so the bytes
   * that go in are visibly the bytes that come back.
   */
  const onePixelPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );

  it('hands an image back as an image, and a text file back as text', async () => {
    const task = (await callTool('create_task', { project: 'WEB', title: 'Has a mockup' })).result.structuredContent;
    const shot = (await callTool('upload_attachment', {
      task: task.identifier, name: 'mockup.png', content_base64: onePixelPng.toString('base64'),
    })).result.structuredContent;

    // The point of the whole feature: an `image` block, not base64 in the JSON.
    // A model reads a string; it looks at a picture.
    const answer = (await callTool('get_attachment', { attachment: shot.attachment.id })).result;
    assert.equal(answer.content.length, 2, 'the metadata, and then the file');
    assert.equal(answer.content[0].type, 'text');
    assert.equal(answer.content[1].type, 'image');
    assert.equal(answer.content[1].mimeType, 'image/png');
    assert.deepEqual(
      Buffer.from(answer.content[1].data, 'base64'), onePixelPng,
      'the bytes that came back are not the bytes that went in',
    );

    // structuredContent is the metadata and never the bytes — a client reading
    // only that half still gets a usable answer, and nobody pays twice.
    assert.equal(answer.structuredContent.name, 'mockup.png');
    assert.equal(answer.structuredContent.size, onePixelPng.length);
    assert.equal(answer.structuredContent.width, 1);
    assert.ok(!JSON.stringify(answer.structuredContent).includes('iVBOR'), 'the base64 is in the answer twice');

    // The URL an image in a description points at addresses the same file, so
    // a caller holding one does not have to map it back through the listing.
    const byUrl = (await callTool('get_attachment', { file: shot.url })).result;
    assert.equal(byUrl.content[1].type, 'image');
    assert.deepEqual(Buffer.from(byUrl.content[1].data, 'base64'), onePixelPng);

    // Text comes back as text, which is what makes a CSV this same tool group
    // uploaded readable by the assistant that wrote it.
    const csv = (await callTool('upload_attachment', {
      task: task.identifier, name: 'rows.csv', content_base64: Buffer.from('a,b\n1,2\n').toString('base64'),
    })).result.structuredContent;
    const read = (await callTool('get_attachment', { attachment: csv.attachment.id })).result;
    assert.equal(read.content[1].type, 'text');
    assert.equal(read.content[1].text, 'a,b\n1,2\n');
    assert.equal(read.structuredContent.mime, 'text/csv');

    // And get_task names them, which is how anybody learns there is an image.
    const detail = (await callTool('get_task', { task: task.identifier })).result.structuredContent;
    assert.deepEqual(detail.attachments.map((a: any) => a.name), ['mockup.png', 'rows.csv']);
    assert.equal(detail.attachments[0].id, shot.attachment.id);
  });

  it('refuses what it cannot carry, and says where the file still is', async () => {
    const task = (await callTool('create_task', { project: 'WEB', title: 'Has an archive' })).result.structuredContent;
    const zip = (await callTool('upload_attachment', {
      task: task.identifier, name: 'export.zip', content_base64: Buffer.from('PK\u0003\u0004not really').toString('base64'),
    })).result.structuredContent;

    // A zip in a tool answer helps nobody. The refusal carries the URL, which
    // is a real answer: the file is still there for a person to open.
    const refused = JSON.stringify(await callTool('get_attachment', { attachment: zip.attachment.id }));
    assert.match(refused, /application\/zip/);
    assert.match(refused, /\/files\//, 'the refusal has to say where the file still is');

    // An SVG is an image to the interface and is not one to a model, so handing
    // it over as an image block would be an error in the client rather than a
    // picture. It is also the type mime.ts will not render in place.
    const svg = (await callTool('upload_attachment', {
      task: task.identifier, name: 'diagram.svg', content_base64: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64'),
    })).result.structuredContent;
    assert.match(
      JSON.stringify(await callTool('get_attachment', { attachment: svg.attachment.id })),
      /cannot look at/,
    );

    assert.match(JSON.stringify(await callTool('get_attachment', {})), /Pass `attachment` or `file`/);
    assert.match(
      JSON.stringify(await callTool('get_attachment', { file: 'mockup.png' })),
      /should be a \/files\/<hash>\/<name> URL/,
    );
    // A hash is not a capability: one that is nowhere in this workspace is a
    // refusal rather than a lookup somewhere else.
    assert.match(
      JSON.stringify(await callTool('get_attachment', { file: `/files/${'0'.repeat(64)}/ghost.png` })),
      /No such file in this workspace/,
    );
  });

  it('creates and edits labels, refusing one that already exists in scope', async () => {
    const made = (await callTool('create_label', {
      name: 'needs-design', color: '#A855F7', description: 'Waiting on a mock',
    })).result.structuredContent;
    assert.equal(made.color, '#a855f7');
    assert.equal(made.project_id, null, 'no project means every project may use it');

    // Case is forgiven when matching, which is the whole point — `create_task`
    // matches the same way, so this is the collision it cannot see.
    assert.match(
      JSON.stringify(await callTool('create_label', { name: 'Needs-Design' })),
      /already exists/,
    );
    // And a project-scoped one collides with the workspace-wide one too: on a
    // task the two look identical.
    assert.match(
      JSON.stringify(await callTool('create_label', { name: 'needs-design', project: 'WEB' })),
      /already exists/,
    );

    const edited = (await callTool('update_label', {
      label: 'needs-design', name: 'needs-a-mock', color: '#111827',
    })).result.structuredContent;
    assert.equal(edited.name, 'needs-a-mock');
    assert.equal(edited.color, '#111827');

    // Narrowing a workspace label to one project would strip it from tasks in
    // every other project that already carry it.
    assert.match(
      JSON.stringify(await callTool('update_label', { label: edited.id, workspace_wide: false })),
      /cannot be narrowed/,
    );
  });

  it('updates project metadata, and will not touch the key', async () => {
    const updated = (await callTool('update_project', {
      project: 'WEB',
      name: 'Website relaunch',
      icon: '🚀',
      description: 'The public site',
      status: 'in_progress',
      target_date: '2026-12-01',
    })).result.structuredContent;

    assert.equal(updated.name, 'Website relaunch');
    assert.equal(updated.icon, '🚀');
    assert.equal(updated.status, 'in_progress');
    assert.equal(updated.key, 'WEB', 'the key is not settable here');

    // Same spelling rule as the state groups.
    assert.equal(
      (await callTool('update_project', { project: 'WEB', status: 'canceled' })).result.structuredContent.status,
      'cancelled',
    );
    assert.match(
      JSON.stringify(await callTool('update_project', { project: 'WEB', status: 'on fire' })),
      /Unknown status/,
    );

    /*
     * `key` is not in the schema, and the identifier is safe either way — but
     * the caller is told now instead of left to assume.
     *
     * This used to pass and answer with the project unchanged, which kept the
     * key safe and taught the caller nothing. The cost of that showed up
     * elsewhere: `create_product` calls the billing period `billing` and
     * `set_product_price` calls it `recurrence`, and twelve package prices
     * went into a live catalogue as `once` because a call said the first word
     * to the second tool. Nothing was wrong with the write; nothing said the
     * argument had been dropped.
     */
    assert.match(
      JSON.stringify(await callTool('update_project', { project: 'WEB', key: 'SITE', name: 'Website relaunch' })),
      /has no argument .key./,
    );
    assert.equal((await callTool('get_task', { task: 'WEB-1' })).result.structuredContent.identifier, 'WEB-1',
      'and the identifiers it has minted are untouched, which was the point of dropping it');
    await callTool('update_project', { project: 'WEB', name: 'Website relaunch' });

    await callTool('update_project', { project: 'WEB', status: 'in_progress' });
  });

  it('gives a colourless label the colour the schema promises', async () => {
    // `color` is NOT NULL DEFAULT — writing an explicit null defeated the
    // default and the insert died with a raw constraint error. The one test
    // that existed always passed a colour, which is how it never noticed.
    const plain = (await callTool('create_label', { name: 'plain-colour-check' })).result.structuredContent;
    assert.equal(plain.color, '#6366f1');
  });

  it('sees a label clash from both directions, and refuses a widening that would collide', async () => {
    await callTool('create_project', { name: 'Label pen', key: 'LBL' });
    await callTool('create_label', { name: 'scoped-first', project: 'LBL' });
    // The reverse of the existing test: the project label exists, the
    // workspace-wide one arrives second — and would become usable in the very
    // project that already has one.
    assert.match(
      JSON.stringify(await callTool('create_label', { name: 'Scoped-First' })),
      /already exists in a project/,
    );

    // Widening collides the same way: LBL has its own `dupe-x`, so widening
    // LB2's `dupe-x` would put two identical chips on LBL's tasks. (Neither
    // lives in WEB, whose starting label set another test asserts verbatim.)
    await callTool('create_project', { name: 'Label pen two', key: 'LB2' });
    const mine = (await callTool('create_label', { name: 'dupe-x', project: 'LB2' })).result.structuredContent;
    await callTool('create_label', { name: 'dupe-x', project: 'LBL' });
    assert.match(
      JSON.stringify(await callTool('update_label', { label: mine.id, workspace_wide: true })),
      /already usable there/,
    );
  });

  it('refuses a lead it cannot resolve instead of clearing the real one', async () => {
    const set = (await callTool('update_project', { project: 'WEB', lead: 'ada@example.com' })).result.structuredContent;
    assert.ok(set.lead_id, 'the lead resolves by email');

    // The trap: resolveUsers drops what it does not recognise, so a typo used
    // to come back as success with lead_id null — the wrong person reported as
    // removed rather than the typo reported at all.
    assert.match(
      JSON.stringify(await callTool('update_project', { project: 'WEB', lead: 'No Such Person' })),
      /No member matching/,
    );
    const kept = (await callTool('update_project', { project: 'WEB', status: 'in_progress' })).result.structuredContent;
    assert.equal(kept.lead_id, set.lead_id, 'the failed update must not have touched the lead');

    const cleared = (await callTool('update_project', { project: 'WEB', lead: null })).result.structuredContent;
    assert.equal(cleared.lead_id, null, 'null is the one honest way to clear');
  });

  it('refuses a cycle, a person or a flag update_task cannot read, instead of clearing what is there', async () => {
    // Made first, so a workspace-wide lookup by name finds the other project's.
    await callTool('create_project', { name: 'Twin board', key: 'TWN' });
    await callTool('create_cycle', { project: 'TWN', name: 'Twin sprint', start_date: '2026-10-01', end_date: '2026-10-14' });
    const own = (await callTool('create_cycle', {
      project: 'WEB', name: 'Twin sprint', start_date: '2026-10-01', end_date: '2026-10-14',
    })).result.structuredContent;
    const task = (await callTool('create_task', {
      project: 'WEB', title: 'Planned and staffed', assignees: ['ada@example.com'],
    })).result.structuredContent;
    assert.equal(task.assignees.length, 1);

    const planned = (await callTool('update_task', { task: task.identifier, cycle: 'Twin sprint' })).result.structuredContent;
    assert.equal(planned.cycle_id, own.id, 'a sprint of the same name in another project was picked');

    const refusals: Array<[Record<string, unknown>, RegExp]> = [
      [{ cycle: 'Twin sprnit' }, /No cycle/],
      [{ assignees: 'ada@example.com' }, /assignees/],
      [{ assignees: ['Nobody At All'] }, /Nobody in this workspace/],
      [{ labels: 'bug' }, /labels/],
      // Not a yes or a no: refused. "false" itself is read as no (`readTextAsTyped`) — below.
      [{ archived: 'no' }, /archived/],
    ];
    for (const [args, refusal] of refusals) {
      const answer = await callTool('update_task', { task: task.identifier, ...args });
      assert.match(answer.result?.isError ? answer.result.content[0].text : 'accepted', refusal, `${JSON.stringify(args)} was not refused`);
    }
    const kept = (await callTool('get_task', { task: task.identifier })).result.structuredContent;
    assert.equal(kept.cycle_id, own.id, 'a misspelt cycle cleared the real one');
    assert.equal(kept.assignees.length, 1, 'a malformed list cleared the assignees');
    const unarchived = await callTool('update_task', { task: task.identifier, archived: 'false' });
    assert.equal(unarchived.result?.isError, undefined, '"false" is a no, read as one');
    assert.equal(all<any>(`SELECT archived FROM tasks WHERE id = ?`, task.id)[0].archived, 0, '"false" archived the task');
  });

  it('files a batch in the order it was given, at the top of the board', async () => {
    await callTool('create_tasks_batch', {
      project: 'WEB',
      tasks: [{ title: 'Order check 1' }, { title: 'Order check 2' }, { title: 'Order check 3' }],
    });
    // Each entry used to take the top for itself, so a plan landed reversed.
    const top = all<any>(
      `SELECT title FROM tasks WHERE project_id = (SELECT id FROM projects WHERE key = 'WEB')
        AND deleted_at IS NULL ORDER BY sort_order LIMIT 3`,
    ).map((row) => row.title);
    assert.deepEqual(top, ['Order check 1', 'Order check 2', 'Order check 3']);
  });

  it('stores blocked_by as the blocks row the schedulers actually read', async () => {
    const x = (await callTool('create_task', { project: 'WEB', title: 'Waits' })).result.structuredContent;
    const y = (await callTool('create_task', { project: 'WEB', title: 'Holds up' })).result.structuredContent;

    // "X is blocked by Y" — stored flipped, because the planner, the Gantt and
    // the scheduling cascade all read `kind = 'blocks'` only. Stored verbatim
    // it displayed correctly and scheduled nothing.
    const link = (await callTool('create_task_relation', {
      source_task: x.identifier, target_task: y.identifier, type: 'blocked_by', lag: 3,
    })).result.structuredContent;
    assert.equal(link.kind, 'blocks');
    assert.equal(link.source.identifier, y.identifier);
    assert.equal(link.target.identifier, x.identifier);
    // And the flip is what lets the lag count: it belongs to the blocker.
    assert.equal(link.lag, 3);
  });

  it('validates dates wherever a task takes one', async () => {
    assert.match(
      JSON.stringify(await callTool('create_task', { project: 'WEB', title: 'Bad date', due_date: 'next friday' })),
      /YYYY-MM-DD/,
    );
    assert.match(
      JSON.stringify(await callTool('create_tasks_batch', {
        project: 'WEB', tasks: [{ title: 'Fine' }, { title: 'Not fine', due_date: '2026/09/01' }],
      })),
      /tasks\[1\].*YYYY-MM-DD/,
    );
    const task = (await callTool('create_task', { project: 'WEB', title: 'Dated', due_date: '2026-09-01' })).result.structuredContent;
    assert.equal(task.due_date, '2026-09-01');
    assert.match(
      JSON.stringify(await callTool('update_task', { task: task.identifier, due_date: 'garbage' })),
      /YYYY-MM-DD/,
    );
    // Null still clears — the validation must not take that away.
    const cleared = (await callTool('update_task', { task: task.identifier, due_date: null })).result.structuredContent;
    assert.equal(cleared.due_date, null);
  });

  it('refuses task fields nothing can read, through REST, bulk and sync alike', async () => {
    const task = await api(`/api/workspaces/${workspaceId}/tasks`, { body: { project_id: projectId, title: 'Typed', priority: 'low' } });
    const status = async (path: string, body: unknown, method = 'POST') => (await fetch(`${base}${path}`, {
      method, headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body),
    })).status;
    const garbage: Record<string, unknown>[] = [
      { priority: 'banana' }, { estimate: 'lots' }, { due_date: 'next tuesday-ish' }, { start_date: '2026-02-31' },
      { archived: 'maybe' }, { state_id: { a: 1 } }, { parent_id: 42 }, { cycle_id: '' }, { title: 'x'.repeat(TASK_TITLE_MAX + 1) },
    ];
    for (const patch of garbage) {
      const label = JSON.stringify(patch).slice(0, 40);
      assert.equal(await status(`/api/tasks/${task.id}`, patch, 'PATCH'), 400, `PATCH stored ${label}`);
      assert.equal(await status(`/api/workspaces/${workspaceId}/tasks`, { project_id: projectId, title: 'New', ...patch }), 400, `create stored ${label}`);
      assert.equal(await status(`/api/workspaces/${workspaceId}/tasks/bulk`, { ids: [task.id], patch }), 400, `bulk stored ${label}`);
      const pushed = await api<PushResponse>('/api/sync/push', {
        body: { workspaceId, clientId: 'typed', mutations: [{ id: crypto.randomUUID(), entity: 'task', entityId: task.id, op: 'upsert', patch, hlc: clock.now() }] },
      });
      assert.deepEqual(pushed.accepted, [], `sync stored ${label}`);
    }
    const kept = await api(`/api/tasks/${task.id}`);
    assert.deepEqual([kept.title, kept.priority, kept.estimate, kept.due_date, kept.archived], ['Typed', 'low', null, null, 0]);

    // What a client really sends still lands, and create_task stays lenient.
    const fine = await api(`/api/tasks/${task.id}`, {
      method: 'PATCH', body: { priority: 'urgent', estimate: 2.5, due_date: '2026-09-01', start_date: null, archived: true, cycle_id: null },
    });
    assert.deepEqual([fine.priority, fine.estimate, fine.due_date, fine.archived], ['urgent', 2.5, '2026-09-01', 1]);
    const lenient = (await callTool('create_task', { project: 'WEB', title: 'y'.repeat(600), priority: 'critical' })).result.structuredContent;
    assert.equal(lenient.priority, 'none');
    assert.equal(lenient.title.length, TASK_TITLE_MAX);
  });

  it('lets a cleared date through the range check', async () => {
    await callTool('create_cycle', { project: 'WEB', name: 'Clearing', start_date: '2026-09-01', end_date: '2026-09-14' });
    // Final state: no start, end in August. Legal — but `??` resurrected the
    // old September start into the check and refused it.
    const cleared = (await callTool('update_cycle', {
      cycle: 'Clearing', start_date: null, end_date: '2026-08-20',
    })).result.structuredContent;
    assert.equal(cleared.start_date, null);
    assert.equal(cleared.end_date, '2026-08-20');
    await callTool('delete_cycle', { cycle: 'Clearing' });
  });

  it('marks the default state the server actually uses, not merely the first', async () => {
    const states = (await callTool('list_states', { project: 'WEB' })).result.structuredContent.result;
    const progress = states.find((s: any) => s.name === 'In Progress');
    const webId = all<any>(`SELECT id FROM projects WHERE key = 'WEB'`)[0].id;
    await api(`/api/projects/${webId}`, { method: 'PATCH', body: { default_state_id: progress.id } });

    // `applyCreateDefaults` prefers the project's own default_state_id; the
    // first-in-board-order rule is only its fallback. is_default has to say
    // where a stateless create will really land.
    const after = (await callTool('list_states', { project: 'WEB' })).result.structuredContent.result;
    assert.equal(after.find((s: any) => s.is_default)?.name, 'In Progress');
    const landed = (await callTool('create_task', { project: 'WEB', title: 'Lands in the default' })).result.structuredContent;
    assert.equal(landed.state, 'In Progress');

    await api(`/api/projects/${webId}`, { method: 'PATCH', body: { default_state_id: null } });
  });

  it('accepts an upload larger than the old transport ceiling', async () => {
    // The tool promised KOLIBRI_MAX_UPLOAD_MB (25 MB) but the MCP route read
    // its body through readJson's 8 MB default, so anything over ~6 MB died as
    // a bare HTTP 413 before the tool could answer. Nine megabytes sits square
    // in the gap: over the old ceiling, under the real limit.
    const task = (await callTool('create_task', { project: 'WEB', title: 'Big file' })).result.structuredContent;
    const big = Buffer.alloc(9 * 1024 * 1024, 7);
    const uploaded = (await callTool('upload_attachment', {
      task: task.identifier, name: 'big.bin', content_base64: big.toString('base64'),
    })).result.structuredContent;
    assert.equal(uploaded.size, big.length);
  });

  it('refuses a guest the writes REST already refuses them', async () => {
    const ada = cookie;
    const invite = await api(`/api/workspaces/${workspaceId}/invites`, { body: { role: 'guest' } });
    cookie = '';
    await api('/api/auth/register', { body: { email: 'guest@example.com', name: 'Guest', password: 'a fine password' } });
    await api(`/api/invites/${invite.code}/accept`, { body: {} });
    // The premise of the hole: a guest can mint themselves a write-scoped
    // token, because tokens only ever required membership.
    const minted = await api('/api/tokens', { body: { name: 'guest-token', workspaceId } });
    cookie = ada;

    const asGuest = async (name: string, args: Record<string, unknown>) => api('/mcp', {
      token: minted.token,
      body: { jsonrpc: '2.0', id: 99, method: 'tools/call', params: { name, arguments: args } },
    });

    // Every write door says what REST says; reading still works.
    for (const [name, args] of [
      ['create_task', { project: 'WEB', title: 'nope' }],
      ['create_state', { project: 'WEB', name: 'nope', group: 'started' }],
      ['upload_attachment', { task: 'WEB-1', name: 'x.txt', content_base64: 'aGk=' }],
      ['update_project', { project: 'WEB', name: 'nope' }],
    ] as const) {
      assert.match(JSON.stringify(await asGuest(name, args as Record<string, unknown>)), /Guests cannot create content/, name);
    }
    const listed = await asGuest('list_tasks', { project: 'WEB' });
    assert.ok(listed.result.structuredContent.result.length > 0, 'reading stays open to guests');
  });

  it('attaches a file to a task, and refuses what is not a file', async () => {
    const task = (await callTool('create_task', { project: 'WEB', title: 'Needs a report' })).result.structuredContent;
    const csv = 'name,count\nbugs,3\n';

    const uploaded = (await callTool('upload_attachment', {
      task: task.identifier,
      name: 'report.csv',
      content_base64: Buffer.from(csv).toString('base64'),
    })).result.structuredContent;

    assert.equal(uploaded.task, task.identifier);
    // Guessed from the name, since none was given.
    assert.equal(uploaded.mime, 'text/csv');
    assert.equal(uploaded.size, csv.length);
    assert.ok(uploaded.attachment?.id, 'an attachment row is what makes it show up on the task');

    // And the bytes come back, through the same URL the interface would use.
    const back = await fetch(`${base}${uploaded.url}`, { headers: { authorization: `Bearer ${apiToken}` } });
    assert.equal(await back.text(), csv);

    // The task's own Files section is the attachment list, so it has to be there.
    const attachments = await api(`/api/workspaces/${workspaceId}/attachments`);
    assert.ok(attachments.some((row: any) => row.task_id === task.id && row.name === 'report.csv'));

    /*
     * Not base64.
     *
     * `Buffer.from(x, 'base64')` skips what it cannot read rather than
     * failing, so raw text would be stored as a short buffer of nonsense and
     * downloaded later as a corrupt file with nothing anywhere saying so.
     */
    assert.match(
      JSON.stringify(await callTool('upload_attachment', {
        task: task.identifier, name: 'notes.txt', content_base64: 'this is plainly not base64!!',
      })),
      /not base64/,
    );

    assert.match(
      JSON.stringify(await callTool('upload_attachment', {
        task: task.identifier, name: 'empty.txt', content_base64: '',
      })),
      /empty/,
    );
  });

  /**
   * The half of the transport that is not a POST.
   *
   * This is what made the same server work in Claude Code and fail on
   * claude.ai. A client may open the optional server-to-client stream with a
   * GET; this one has nothing to push, and the transport says to answer 405.
   * It answered 200 with the discovery JSON instead, so the client opened a
   * stream, read to the end of the content length, and reported the connection
   * as interrupted. Nothing in the POST path could catch that.
   */
  it('refuses the stream a stateless server cannot open, and says so with Allow', async () => {
    const stream = await fetch(`${base}/mcp`, {
      headers: { authorization: `Bearer ${apiToken}`, accept: 'text/event-stream' },
    });
    assert.equal(stream.status, 405);
    assert.equal(stream.headers.get('allow'), 'POST');

    // Same answer for the session teardown of a transport with no sessions —
    // 404 would say "wrong address" about an endpoint the client has been
    // talking to all along.
    const gone = await fetch(`${base}/mcp`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${apiToken}` },
    });
    assert.equal(gone.status, 405);
    assert.equal(gone.headers.get('allow'), 'POST');
  });

  it('still answers a plain GET with what this endpoint is', async () => {
    const described = await api('/mcp', { token: apiToken });
    assert.equal(described.transport, 'streamable-http');
    assert.ok(described.tools.includes('create_task'));
  });

  /**
   * Discovery has to survive the 405.
   *
   * A client with no credentials probing the endpoint — with any `Accept` —
   * must still get the 401 that carries `WWW-Authenticate`, because that header
   * is the whole of how a connector added at claude.ai finds the sign-in from
   * nothing but a URL. Returning 405 before checking the credentials would hide
   * it and leave the connector with no way in.
   */
  it('challenges an unauthenticated probe even when it asks for the stream', async () => {
    for (const accept of ['text/event-stream', 'application/json']) {
      const response = await fetch(`${base}/mcp`, { headers: { accept } });
      assert.equal(response.status, 401, accept);
      assert.match(response.headers.get('www-authenticate') ?? '', /resource_metadata=/, accept);
    }
  });

  it('gives a new project the words it starts with', async () => {
    // Work item types used to be seeded here too — Task, Bug, Feature — beside
    // labels that in German were the same words. There is one list now.
    const labels = await api(`/api/workspaces/${workspaceId}/labels?project_id=${projectId}`);
    assert.deepEqual(
      labels.map((label: any) => label.name).sort(),
      ['bug', 'documentation', 'feature', 'improvement'],
    );
  });

  it('files and finds work by label over MCP', async () => {
    const filed = await api('/mcp', {
      token: apiToken,
      body: {
        jsonrpc: '2.0', id: 30, method: 'tools/call',
        params: { name: 'create_task', arguments: { project: 'WEB', title: 'Crash on save', labels: ['bug'] } },
      },
    });
    assert.deepEqual(filed.result.structuredContent.labels.length, 1, 'the view says what it is tagged');

    await api('/mcp', {
      token: apiToken,
      body: {
        jsonrpc: '2.0', id: 29, method: 'tools/call',
        params: { name: 'create_task', arguments: { project: 'WEB', title: 'Nothing special' } },
      },
    });

    const bugs = await api('/mcp', {
      token: apiToken,
      body: {
        jsonrpc: '2.0', id: 31, method: 'tools/call',
        params: { name: 'list_tasks', arguments: { project: 'WEB', label: 'bug' } },
      },
    });
    // `list_tasks` returns an array, which the dispatcher wraps as `result`.
    const titles = bugs.result.structuredContent.result.map((task: any) => task.title);
    assert.ok(titles.includes('Crash on save'));
    assert.ok(!titles.includes('Nothing special'), 'and only what carries it');

    // A label nobody has is an error on the way *out*, because a filter that
    // silently matches nothing looks like an empty project.
    const invented = await api('/mcp', {
      token: apiToken,
      body: {
        jsonrpc: '2.0', id: 32, method: 'tools/call',
        params: { name: 'list_tasks', arguments: { project: 'WEB', label: 'Epic' } },
      },
    });
    assert.ok(invented.result?.isError, 'an unknown label is an error, not an empty answer');
  });

  it('refuses writes from a read-only token', async () => {
    const readOnly = await api('/api/tokens', { body: { name: 'ro', workspaceId, scopes: 'read' } });
    const result = await api('/mcp', {
      token: readOnly.token,
      body: {
        jsonrpc: '2.0', id: 5, method: 'tools/call',
        params: { name: 'create_task', arguments: { project: 'WEB', title: 'should fail' } },
      },
    });
    assert.match(result.result?.content?.[0]?.text ?? result.error.message, /read-only/i);
  });

  it('notifies the person named in a comment', async () => {
    // Bob is invited further down; for the mention we need a second member now.
    const invite = await api(`/api/workspaces/${workspaceId}/invites`, { body: { role: 'member' } });
    const adaCookie = cookie;

    cookie = '';
    await api('/api/auth/register', { body: { email: 'lin@example.com', name: 'Lin Clark', password: 'yet another pass' } });
    await api(`/api/invites/${invite.code}/accept`, { body: {} });
    const linId = (await api('/api/session')).user.id;

    cookie = adaCookie;
    await api(`/api/workspaces/${workspaceId}/comments`, {
      body: { task_id: taskId, body: 'Can you take a look at this, @lin?' },
    });

    cookie = '';
    await api('/api/auth/login', { body: { email: 'lin@example.com', password: 'yet another pass' } });
    const notifications = await api(`/api/workspaces/${workspaceId}/notifications`);
    const mention = notifications.find((n: any) => n.kind === 'mention');
    assert.ok(mention, 'the mentioned user gets a notification');
    assert.equal(mention.user_id, linId);
    assert.match(mention.title, /mentioned/i);

    cookie = adaCookie;
  });

  it('tracks time spent, and adds it up', async () => {
    const first = await api(`/api/workspaces/${workspaceId}/time-entries`, {
      body: { task_id: taskId, project_id: projectId, minutes: 90, spent_on: '2026-08-17', note: 'pairing' },
    });
    assert.equal(first.minutes, 90);
    assert.equal(first.spent_on, '2026-08-17');

    // A running timer is a row with a start and no minutes yet, which is what
    // lets it survive a reload, a second device and being offline.
    const timer = await api(`/api/workspaces/${workspaceId}/time-entries`, {
      body: { task_id: taskId, project_id: projectId, minutes: 0, spent_on: '2026-08-18', started_at: 1_755_500_000_000 },
    });
    assert.equal(timer.started_at, 1_755_500_000_000);
    assert.equal(timer.minutes, 0);

    const stopped = await api(`/api/time-entries/${timer.id}`, {
      method: 'PATCH', body: { minutes: 25, started_at: null },
    });
    assert.equal(stopped.minutes, 25);
    assert.equal(stopped.started_at, null, 'stopping clears the clock rather than leaving it running');

    const entries = await api(`/api/workspaces/${workspaceId}/time-entries`);
    assert.equal(entries.reduce((sum: number, entry: any) => sum + entry.minutes, 0), 115);
  });

  it('refuses to log time into a workspace that has it switched off', async () => {
    // Off is the default. An assistant that recorded time nobody can see would
    // have done something worse than refuse: the row exists, the person who
    // asked believes it was kept, and no screen will ever show it.
    const refused = await api('/mcp', {
      token: apiToken,
      body: {
        jsonrpc: '2.0', id: 19, method: 'tools/call',
        params: { name: 'log_time', arguments: { task: 'WEB-1', amount: '1h' } },
      },
    });
    assert.ok(refused.result?.isError, 'switched off means refused');
    assert.match(refused.result.content[0].text, /switched off/i, 'and the message says where to switch it on');
  });

  it('logs time over MCP the way a person does over the form', async () => {
    await api(`/api/workspaces/${workspaceId}`, { method: 'PATCH', body: { features: { time: true } } });
    const logged = await api('/mcp', {
      token: apiToken,
      body: {
        jsonrpc: '2.0', id: 20, method: 'tools/call',
        params: { name: 'log_time', arguments: { task: 'WEB-1', amount: '1h30', note: 'review' } },
      },
    });
    assert.equal(logged.result.structuredContent.minutes, 90, 'the same shorthand the form takes');

    // A duration nobody can read must not become a silent zero-minute entry.
    const nonsense = await api('/mcp', {
      token: apiToken,
      body: {
        jsonrpc: '2.0', id: 21, method: 'tools/call',
        params: { name: 'log_time', arguments: { task: 'WEB-1', amount: 'a while' } },
      },
    });
    assert.ok(nonsense.result?.isError, 'an unreadable amount is refused, not rounded to nothing');
    assert.match(nonsense.result.content[0].text, /duration/i, 'and the message says what was wrong');

    const listed = await api('/mcp', {
      token: apiToken,
      body: {
        jsonrpc: '2.0', id: 22, method: 'tools/call',
        params: { name: 'list_time', arguments: { task: 'WEB-1' } },
      },
    });
    // WEB-1 is the task the previous case logged 115 minutes against, so the
    // total is everybody's time on it, not just what this token just added.
    assert.equal(listed.result.structuredContent.total_minutes, 205);
    assert.ok(listed.result.structuredContent.entries.every((entry: any) => entry.task === 'WEB-1'));

    const mine = await api('/mcp', {
      token: apiToken,
      body: {
        jsonrpc: '2.0', id: 23, method: 'tools/call',
        params: { name: 'list_time', arguments: { task: 'WEB-1', from: '2026-08-18' } },
      },
    });
    assert.ok(
      mine.result.structuredContent.entries.every((entry: any) => entry.spent_on >= '2026-08-18'),
      'a date range narrows it',
    );
  });

  it('carries a conversation on a page, not only on a task', async () => {
    const adaCookie = cookie;
    const page = await api(`/api/workspaces/${workspaceId}/pages`, {
      body: { title: 'Release checklist', content: 'Steps to follow before shipping.' },
    });

    // Lin joins the conversation first, so Ada has somebody to be told about.
    cookie = '';
    await api('/api/auth/login', { body: { email: 'lin@example.com', password: 'yet another pass' } });
    const linCookie = cookie;
    await api(`/api/workspaces/${workspaceId}/comments`, {
      body: { page_id: page.id, body: 'Should the database backup step come first?' },
    });

    cookie = adaCookie;
    const adaInbox = await api(`/api/workspaces/${workspaceId}/notifications`);
    const told = adaInbox.find((n: any) => n.page_id === page.id && n.kind === 'comment');
    assert.ok(told, 'the person who wrote the page hears about a comment on it');
    assert.match(told.title, /Release checklist/, 'and the title says which page');

    // Ada replies. Lin has spoken on this page, so Lin is part of its audience
    // now — a page has no assignees for the audience to be read from.
    await api(`/api/workspaces/${workspaceId}/comments`, {
      body: { page_id: page.id, body: 'Yes — I will reorder it.' },
    });
    cookie = linCookie;
    const linInbox = await api(`/api/workspaces/${workspaceId}/notifications`);
    assert.ok(
      linInbox.some((n: any) => n.page_id === page.id && n.kind === 'comment'),
      'whoever has commented is part of the conversation from then on',
    );

    cookie = adaCookie;
  });

  it('tells whoever watches a page about a new comment on it (DAT-09)', async () => {
    const page = await api(`/api/workspaces/${workspaceId}/pages`, {
      body: { title: 'Watched quietly', content: 'Nobody has said anything here yet.' },
    });
    // Read from the database rather than signed in as Lin: the login limiter
    // already counts every sign-in this file makes.
    const [lin] = all<any>(`SELECT id FROM users WHERE email = 'lin@example.com'`);
    const [ada] = all<any>(`SELECT id FROM users WHERE email = 'ada@example.com'`);
    await api(`/api/pages/${page.id}`, { method: 'PATCH', body: { watchers: [lin.id, ada.id] } });

    await api(`/api/workspaces/${workspaceId}/comments`, {
      body: { page_id: page.id, body: 'A first remark.' },
    });

    const told = (userId: string) =>
      all<any>(`SELECT id FROM notifications WHERE user_id = ? AND page_id = ? AND kind = 'comment'`, userId, page.id).length;
    assert.equal(told(lin.id), 1, 'a watcher who neither wrote the page nor commented hears about the comment');
    assert.equal(told(ada.id), 0, 'and the author of the comment is not told about their own words');
  });

  it('notices a mention written into a page, and only says so once', async () => {
    const adaCookie = cookie;
    const page = await api(`/api/workspaces/${workspaceId}/pages`, {
      body: { title: 'Onboarding', content: 'First draft.' },
    });
    const before = (await countMentions(workspaceId, 'lin@example.com', 'yet another pass'));

    cookie = adaCookie;
    await api(`/api/pages/${page.id}`, {
      method: 'PATCH', body: { content: 'First draft. @lin can you check the account section?' },
    });
    assert.equal(await countMentions(workspaceId, 'lin@example.com', 'yet another pass') - before, 1, 'a mention in a page body counts');

    // A page autosaves while you type, so every keystroke arrives as another
    // write with the same name in it. Being told once is the whole point.
    cookie = adaCookie;
    await api(`/api/pages/${page.id}`, {
      method: 'PATCH', body: { content: 'First draft. @lin can you check the account section? Thanks.' },
    });
    assert.equal(await countMentions(workspaceId, 'lin@example.com', 'yet another pass') - before, 1, 'editing around it says nothing new');

    cookie = adaCookie;
  });

  it('tells somebody a line of a page is theirs — once per line, as an assignment, and only if they may open it', async () => {
    const [lin] = all<any>(`SELECT id FROM users WHERE email = 'lin@example.com'`);
    const told = (pageId: string) => all<any>(
      `SELECT kind, title, body FROM notifications WHERE user_id = ? AND page_id = ? ORDER BY created_at, rowid`, lin.id, pageId,
    );
    const write = (pageId: string, content: string) => api(`/api/pages/${pageId}`, { method: 'PATCH', body: { content } });

    const audit = await api(`/api/workspaces/${workspaceId}/pages`, {
      body: { title: 'Code audit', content: '- [ ] F-01 SQL injection in users.ts\n- [ ] F-02 secrets in the log' },
    });
    await write(audit.id, '- [ ] F-01 SQL injection in users.ts {@lin}\n- [ ] F-02 secrets in the log');
    let heard = told(audit.id);
    assert.equal(heard.length, 1, 'the line given to Lin is told about');
    assert.equal(heard[0].kind, 'assigned', 'as an assignment — `{@lin}` holds `@lin`, and is not a mention');
    assert.match(heard[0].title, /Code audit/);
    assert.equal(heard[0].body, '– F-01 SQL injection in users.ts');

    // Typing in the line autosaves it, keystroke by keystroke: still one line.
    await write(audit.id, '- [ ] F-01 SQL-Injection in users.ts {@lin}\n- [ ] F-02 secrets in the log');
    await write(audit.id, '- [x] F-01 SQL-Injection in users.ts, fixed {@lin}\n- [ ] F-02 secrets in the log');
    assert.equal(told(audit.id).length, 1, 'editing a line Lin already holds says nothing new');

    await write(audit.id, '- [x] F-01 SQL-Injection in users.ts, fixed {@lin}\n- [ ] F-02 secrets in the log {@lin}');
    heard = told(audit.id);
    assert.equal(heard.length, 2, 'a second line is a second assignment');
    assert.equal(heard[1].body, '– F-02 secrets in the log', 'and says which line is new');

    // The author's own lines and a handle nobody answers to tell nobody.
    await write(audit.id, '- [x] F-01 fixed {@lin}\n- [ ] F-02 secrets in the log {@lin}\n- F-03 {@ada} {@nobody}');
    assert.equal(told(audit.id).length, 2);

    // A private page is Ada's alone: giving Lin a line on it shows Lin nothing.
    const notes = await api(`/api/workspaces/${workspaceId}/pages`, {
      body: { title: 'Private notes', content: 'Draft', access: 'private' },
    });
    assert.equal(notes.access, 'private', 'or the next line would prove nothing');
    await write(notes.id, 'Draft {@lin}');
    assert.equal(told(notes.id).length, 0, 'a page Lin may not open sends Lin none of its words');
  });

  it('writes notifications in the recipient\'s language, not the actor\'s', async () => {
    const adaCookie = cookie;

    // Lin switches to German; Ada stays on English.
    cookie = '';
    await api('/api/auth/login', { body: { email: 'lin@example.com', password: 'yet another pass' } });
    const me = await api('/api/me', { method: 'PATCH', body: { locale: 'de' } });
    assert.equal(me.user.locale, 'de');
    await assert.rejects(() => api('/api/me', { method: 'PATCH', body: { locale: 'klingon' } }), /400/);
    const linCookie = cookie;

    cookie = adaCookie;
    await api(`/api/workspaces/${workspaceId}/comments`, {
      body: { task_id: taskId, body: 'Zweiter Blick bitte, @lin' },
    });

    cookie = linCookie;
    const notifications = await api(`/api/workspaces/${workspaceId}/notifications`);
    const german = notifications.find((n: any) => n.kind === 'mention' && /erwähnt/.test(n.title));
    assert.ok(german, 'the German user gets a German notification title');

    cookie = adaCookie;
  });

  it('seeds a new project\'s workflow in the creator\'s language', async () => {
    const adaCookie = cookie;

    // Ada is on English, Lin switched to German a moment ago.
    const english = await api(`/api/workspaces/${workspaceId}/projects`, { body: { name: 'English project', key: 'ENP' } });
    const englishStates = await api(`/api/workspaces/${workspaceId}/states?project_id=${english.id}`);
    assert.ok(englishStates.some((s: any) => s.name === 'In Progress'), 'English workflow for an English creator');

    cookie = '';
    await api('/api/auth/login', { body: { email: 'lin@example.com', password: 'yet another pass' } });
    const german = await api(`/api/workspaces/${workspaceId}/projects`, { body: { name: 'Deutsches Projekt', key: 'DEP' } });
    const germanStates = await api(`/api/workspaces/${workspaceId}/states?project_id=${german.id}`);
    assert.ok(germanStates.some((s: any) => s.name === 'In Arbeit'), 'German workflow for a German creator');
    assert.ok(germanStates.some((s: any) => s.name === 'Erledigt'));
    const germanLabels = await api(`/api/workspaces/${workspaceId}/labels?project_id=${german.id}`);
    assert.ok(germanLabels.some((l: any) => l.name === 'Dokumentation'), 'labels follow too');

    cookie = adaCookie;
  });

  it('hides private projects from non-members', async () => {
    cookie = '';
    await api('/api/auth/register', { body: { email: 'bob@example.com', name: 'Bob', password: 'another good pass' } });
    const bobCookie = cookie;

    cookie = '';
    await api('/api/auth/login', { body: { email: 'ada@example.com', password: 'correct horse battery' } });
    const invite = await api(`/api/workspaces/${workspaceId}/invites`, { body: { role: 'member' } });
    const secret = await api(`/api/workspaces/${workspaceId}/projects`, {
      body: { name: 'Secret plans', key: 'SEC', visibility: 'private' },
    });

    cookie = bobCookie;
    await api(`/api/invites/${invite.code}/accept`, { body: {} });
    const projects = await api(`/api/workspaces/${workspaceId}/projects`);
    assert.ok(!projects.some((p: any) => p.id === secret.id), 'Bob must not see the private project');

    const pull = await api<PullResponse>(`/api/sync/pull?workspace=${workspaceId}&since=0`);
    assert.ok(!pull.changes.project?.some((p: any) => p.id === secret.id), 'sync must not leak private projects');
  });

  it('tells nobody about a mention in something they may not open', async () => {
    // Bob is a member of the workspace and not of SEC. The test above ends
    // signed in as Bob, and a mention written as him tells nobody — so Ada
    // signs in first, or the control below fails for the wrong reason.
    // Three sign-ins in a row is what the login limit exists to stop; a test
    // switching between two people is not that, so the count starts again.
    const as = async (email: string, password: string) => {
      resetRateLimits();
      cookie = '';
      await api('/api/auth/login', { body: { email, password } });
    };
    await as('ada@example.com', 'correct horse battery');
    const [bob] = all<any>(`SELECT id FROM users WHERE email = 'bob@example.com'`);
    const [sec] = all<any>(`SELECT id FROM projects WHERE key = 'SEC'`);
    const told = () => all<any>(`SELECT kind, body FROM notifications WHERE user_id = ?`, bob.id);
    const before = told().length;

    // The control, so the three below cannot pass by Bob never being told
    // anything: a page he may read does reach him.
    await api(`/api/workspaces/${workspaceId}/pages`, { body: { title: 'Open notes', content: 'Over to you, @bob' } });
    assert.equal(told().length - before, 1, 'a mention Bob may read reaches him');

    const notes = await api(`/api/workspaces/${workspaceId}/pages`, {
      body: { title: 'Salaries', content: 'Bob 1234 — @bob', access: 'private' },
    });
    assert.equal(notes.access, 'private');
    await as('bob@example.com', 'another good pass');
    await assert.rejects(() => api(`/api/pages/${notes.id}`), /40[34]/, 'Bob may not open the page');
    await as('ada@example.com', 'correct horse battery');

    const task = await api(`/api/workspaces/${workspaceId}/tasks`, {
      body: { project_id: sec.id, title: 'Secret launch', description: 'Codename Falcon, ask @bob' },
    });
    await api(`/api/workspaces/${workspaceId}/comments`, { body: { task_id: task.id, body: 'Falcon slips a week, @bob' } });
    await api(`/api/workspaces/${workspaceId}/comments`, { body: { page_id: notes.id, body: 'Raise it, @bob' } });

    const leaked = told().slice(before + 1);
    assert.deepEqual(leaked, [], 'a private page, a private project\'s task and the comments on both send Bob none of their words');
  });

  it('files a task given no place after the last one in its column', async () => {
    const filed = await api(`/api/workspaces/${workspaceId}/tasks`, { body: { project_id: projectId, title: 'Goes last' } });
    const column = (await api<any[]>(`/api/workspaces/${workspaceId}/tasks?project_id=${projectId}&limit=1000`))
      .filter((task) => task.state_id === filed.state_id && task.id !== filed.id);
    assert.ok(column.length > 1);
    for (const task of column) {
      assert.ok(compareOrder(task.sort_order, filed.sort_order) < 0, `${filed.sort_order} is not after ${task.sort_order}`);
    }
  });

/* ------------------------------------------------------------- ai review */

/**
 * The review endpoint, and the three doors in front of it.
 *
 * Worth testing here rather than in `ai-review.test.ts` because the gates are
 * the point: this is the one route in the app where a click spends somebody's
 * money and sends a workspace's own words to a company. Two switches have to
 * be on, a guest is refused, and the thing that reaches the provider carries
 * no more than it needs to.
 */
describe('asking a model to review a task', () => {
  let provider: import('node:http').Server;
  let sent: any[] = [];
  let answer: () => { status?: number; json?: unknown } = () => ({ json: {} });

  before(async () => {
    const { createServer } = await import('node:http');
    provider = createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', () => {
        sent.push(raw ? JSON.parse(raw) : {});
        const reply = answer();
        res.writeHead(reply.status ?? 200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(reply.json ?? {}));
      });
    });
    await new Promise<void>((done) => provider.listen(0, '127.0.0.1', done));
    // Earlier cases sign in as other people and leave the shared cookie there;
    // everything below needs the owner, who is the only one who may flip a
    // workspace switch.
    cookie = '';
    await api('/api/auth/login', { body: { email: 'ada@example.com', password: 'correct horse battery' } });
  });

  after(() => provider?.close());

  /** Turn a model on for the duration of one case, and off again after. */
  const withModel = async (run: () => Promise<void>) => {
    const { env } = await import('../src/kernel/platform/env.ts');
    const port = (provider.address() as AddressInfo).port;
    process.env.KOLIBRI_AI_PROVIDER = 'anthropic';
    const before = { ...env.ai };
    Object.assign(env.ai, { key: 'test-key', model: 'test-model', baseUrl: `http://127.0.0.1:${port}` });
    try {
      await run();
    } finally {
      delete process.env.KOLIBRI_AI_PROVIDER;
      Object.assign(env.ai, before);
    }
  };

  const setFeature = (ai: boolean) =>
    api(`/api/workspaces/${workspaceId}`, { method: 'PATCH', body: { features: { ai } } });

  it('says so when no model is configured, before it says anything else', async () => {
    await setFeature(true);
    await assert.rejects(
      api(`/api/tasks/${taskId}/review`, { body: {} }),
      /No model is configured/,
    );
    await setFeature(false);
  });

  it('refuses a workspace that has not switched it on', async () => {
    await withModel(async () => {
      await assert.rejects(api(`/api/tasks/${taskId}/review`, { body: {} }), /switched off/);
    });
  });

  it('reviews a task, and sends nothing about who or when', async () => {
    await setFeature(true);
    await withModel(async () => {
      sent = [];
      answer = () => ({
        json: {
          content: [{ type: 'text', text: JSON.stringify({
            verdict: 'needs-work',
            summary: 'The title names a component.',
            findings: [{ kind: 'title', problem: 'Not an outcome.', field: 'title', replacement: 'Ship the landing page copy' }],
            questions: ['Which page?'],
          }) }],
          usage: { input_tokens: 900, output_tokens: 300 },
        },
      });

      const review = await api(`/api/tasks/${taskId}/review`, { body: {} });
      // Counted on the workspace, as a widget's calls are on the widget.
      const usage = await api(`/api/workspaces/${workspaceId}/ai-usage`);
      assert.equal(usage.today.review.calls, 1);
      assert.equal(usage.today.review.input_tokens, 900);
      assert.equal(usage.today.review.output_tokens, 300);
      assert.equal(usage.last_30_days.review.calls, 1);
      assert.equal(review.verdict, 'needs-work');
      assert.equal(review.model, 'test-model');
      assert.equal(review.findings[0].field, 'title');
      assert.deepEqual(review.questions, ['Which page?']);

      // What actually left the building. Assignees and dates are not in it —
      // they do not make a task clearer, and they are somebody's information.
      const prompt = String(sent[0].messages[0].content);
      assert.match(prompt, /Title:/);
      assert.ok(!/assignee/i.test(prompt), 'the payload must not carry assignees');
      assert.ok(!/due/i.test(prompt), 'the payload must not carry dates');
    });
  });

  it('passes the provider’s own sentence through, and its verdict on trying again', async () => {
    await withModel(async () => {
      answer = () => ({ status: 401, json: { error: 'invalid x-api-key' } });
      await assert.rejects(api(`/api/tasks/${taskId}/review`, { body: {} }), /400 .*invalid x-api-key/);

      answer = () => ({ status: 503, json: { error: 'overloaded' } });
      await assert.rejects(api(`/api/tasks/${taskId}/review`, { body: {} }), /502 /);
    });
  });

  it('refuses a guest, who could not apply a word of it', async () => {
    const ada = cookie;
    const invite = await api(`/api/workspaces/${workspaceId}/invites`, { body: { role: 'guest' } });
    cookie = '';
    await api('/api/auth/register', { body: { email: 'reviewguest@example.com', name: 'Guest', password: 'a fine password' } });
    await api(`/api/invites/${invite.code}/accept`, { body: {} });
    await withModel(async () => {
      await assert.rejects(api(`/api/tasks/${taskId}/review`, { body: {} }), /Guests cannot ask for a review/);
    });
    cookie = ada;
    await setFeature(false);
  });
});

});
