/**
 * One number, whoever counts.
 *
 * A tile says twelve, somebody presses it, and there are nine rows: that is a
 * number nobody looks at again. So the same set of tasks is counted here by
 * everything that counts it — the tile, the tab, the list on *All work*, a
 * saved view read on the server, and an assistant asking for the list or for
 * the filter written down — over the real mirror and the real server.
 *
 * The tasks are the awkward ones on purpose: a blocker that is finished, one in
 * a project this person is not in, a column whose name says review and which
 * counts as done, work in a project that has been put away.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-work-lists-${process.pid}`;

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { directFetch, installBrowser, net } from './browser.ts';

installBrowser();

const { server } = await import('../../server/src/index.ts');
const { all, run, tx } = await import('../../server/src/kernel/platform/db/index.ts');
const { tasksMatching, readFilters } = await import('../../server/src/modules/work/viewquery.ts');
const { addDays, dashboardTileSpec, parseQuery, printQuery, todayIn, WORK_LISTS, workList } = await import('@kolibri/shared') as any;
const store = await import('../src/kernel/sync/store');
const sync = await import('../src/kernel/sync/sync');
const { asks, hiddenBehind, visibleTasks, waitingOnOthers, workListTasks, workOf } = await import('../src/modules/work/visible');

const DAY = 86_400_000;
let w = '';
let ada = '';
let token = '';
const LIN = 'lin-user';

async function call(path: string, body?: unknown): Promise<any> {
  const response = await directFetch(`${net.base}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', cookie: net.cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (response.status >= 400) throw new Error(`${response.status} ${path}: ${text}`);
  return JSON.parse(text);
}

async function tool(name: string, args: Record<string, unknown>): Promise<any> {
  const response = await directFetch(`${net.base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const { result } = await response.json() as any;
  if (result.isError) throw new Error(result.content[0].text);
  return result.structuredContent.result ?? result.structuredContent;
}

const insert = (table: string, row: Record<string, unknown>) => {
  const values: Record<string, unknown> = { created_at: Date.now(), updated_at: Date.now(), seq: 1, clocks: '{}', workspace_id: w, ...row };
  run(`INSERT INTO ${table} (${Object.keys(values).join(', ')}) VALUES (${Object.keys(values).map(() => '?').join(', ')})`, ...Object.values(values) as any[]);
};

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  net.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { api } = await import('../src/kernel/sync/api');
  const session = await api.register({ email: 'ada@example.com', name: 'Ada', password: 'correct horse battery' });
  ada = session.user.id;
  w = session.workspaces[0].id;
  token = (await call('/api/tokens', { name: 'ada', workspaceId: w })).token;
  run(`DELETE FROM tasks`);

  const today = todayIn();
  tx(() => {
    run(`INSERT INTO users (id, email, name, password_hash, created_at, updated_at, seq, clocks) VALUES (?, 'lin@example.com', 'Lin', 'x', 1, 1, 0, '{}')`, LIN);
    insert('workspace_members', { id: 'wm-lin', user_id: LIN, role: 'member' });
    for (const [id, visibility, archived] of [['p-web', 'public', 0], ['p-app', 'public', 0], ['p-lin', 'private', 0], ['p-old', 'public', 1]] as const) {
      insert('projects', { id, name: id, key: id.slice(2).toUpperCase(), visibility, archived });
      for (const [at, [name, group]] of [
        ['Todo', 'unstarted'], ['Doing', 'started'], [id === 'p-app' ? 'Zur Prüfung' : 'In Review', 'started'],
        ['Done', 'completed'], ['Reviews, closed', 'completed'],
      ].entries()) {
        insert('states', { id: `${id}-${at}`, project_id: id, name, group_key: group, sort_order: `a${at}` });
      }
    }
    insert('project_members', { id: 'pm-lin', project_id: 'p-lin', user_id: LIN });

    // Every combination of a project, a column, who has it, how long it has
    // lain there and when it is due — enough that no list is empty or whole.
    let number = 0;
    for (const project of ['p-web', 'p-app', 'p-lin', 'p-old']) {
      for (let at = 0; at < 48; at++) {
        number++;
        const lain = [0, 5, 13, 14, 40][Math.floor(at / 5) % 5];
        insert('tasks', {
          id: `t-${number}`, project_id: project, number, identifier: `T-${number}`, title: `Task ${number}`,
          state_id: `${project}-${at % 5}`, sort_order: `a${number}`,
          assignees: JSON.stringify([[], [ada], [LIN], [ada, LIN]][at % 4]),
          due_date: [null, addDays(today, -3), addDays(today, 3)][at % 3],
          created_by: [ada, LIN, ada][at % 3], archived: at % 16 === 15 ? 1 : 0,
          // Hours past the whole days, so the count does not turn while this runs.
          touched_at: at % 7 === 6 ? null : Date.now() - lain * DAY - 3_600_000, state_since: Date.now() - lain * DAY - 3_600_000,
          updated_at: Date.now() - (at % 20) * DAY,
          parent_id: at % 6 === 5 ? `t-${number - 1}` : null,
        });
      }
    }
    // Both spellings of a link; blockers that are open, finished, and where Ada may not look.
    const link = (id: string, kind: string, from: number, to: number) =>
      insert('task_relations', { id, task_id: `t-${from}`, related_task_id: `t-${to}`, kind });
    link('r-1', 'blocks', 2, 1);
    link('r-2', 'blocked_by', 7, 2);
    link('r-3', 'blocks', 4, 3); // t-4 is done
    link('r-4', 'blocks', 97, 6); // t-97 is in Lin's own project
    link('r-5', 'relates_to', 2, 8);
    link('r-6', 'blocks', 50, 13);
  });
  await sync.start(w, ada);
});

after(() => {
  sync.stop();
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});

const ids = (rows: { id?: unknown }[]) => rows.map((row) => String(row.id)).sort();
const vocabulary = () => ({
  meId: ada,
  states: store.list('state'), projects: store.list('project'),
  people: [{ id: ada, name: 'Ada' }, { id: LIN, name: 'Lin' }],
});
const OPEN = 'group not in (completed, cancelled)';

describe('the ready lists', () => {
  it('count the same on the tile, on the screen, in a saved view on the server and over MCP', async () => {
    const open = visibleTasks(workOf(w), { filters: {}, showDone: false, orderBy: 'manual' }).length;
    for (const list of WORK_LISTS) {
      const filters = workList(list);
      const tile = workListTasks(list, w);
      const screen = visibleTasks(workOf(w), { filters, showDone: false, orderBy: 'priority' });
      const saved = tasksMatching({ workspaceId: w, reader: ada, filters: readFilters(JSON.stringify(filters)), limit: 2000 });
      // The call `get_dashboard` hands an assistant for this tile.
      const { answeredBy, ask } = dashboardTileSpec(`work.${list}`);
      const asked = await tool(answeredBy, { ...ask({}), limit: 200 });
      const written = await tool('list_tasks', { query: `${printQuery(filters, vocabulary())} AND ${OPEN}`, limit: 200 });

      assert.ok(tile.length > 0 && tile.length < open, `${list} tells no two tasks apart: ${tile.length} of ${open}`);
      assert.deepEqual(ids(screen), ids(tile), `${list}: the screen`);
      assert.deepEqual(ids(saved), ids(tile), `${list}: a saved view on the server`);
      assert.deepEqual(ids(asked), ids(tile), `${list}: list_tasks`);
      assert.deepEqual(ids(written), ids(tile), `${list}: ${printQuery(filters, vocabulary())}`);
      assert.deepEqual(asked.slice(0, 6).map((row: any) => row.id), tile.slice(0, 6).map((row) => row.id), `${list}: the first of them, in the tile's order`);
    }
  });

  it('do so for one project as well', async () => {
    for (const list of WORK_LISTS) {
      assert.deepEqual(ids(await tool('list_tasks', { ...dashboardTileSpec(`work.${list}`).ask({ project: 'p-app' }), limit: 200 })), ids(workListTasks(list, w, 'p-app')), list);
    }
  });

  it('leave out what has been put away and what this person cannot open', () => {
    const projects = new Set(workOf(w).map((task) => task.project_id));
    assert.deepEqual([...projects].sort(), ['p-app', 'p-web']);
    assert.ok(workOf(w, ['p-old']).length > 0, 'the archived one is there for whoever names it');
  });

  it('call blocked what waits for something open that this person can see', () => {
    assert.deepEqual(ids(workListTasks('blocked', w)), ['t-1', 't-13', 't-7']);
  });

  it('take a column for a review by its name, and never one that counts as done', () => {
    const names = new Set(workListTasks('review', w).map((task) => store.byId('state', task.state_id)!.name));
    assert.deepEqual([...names].sort(), ['In Review', 'Zur Prüfung']);
  });

  it('hold nothing, rather than everything, where no column is for reviews', () => {
    const elsewhere = workOf(w).filter((task) => !['In Review', 'Zur Prüfung'].includes(store.byId('state', task.state_id)!.name!));
    assert.equal(visibleTasks(elsewhere, { filters: workList('review'), showDone: true, orderBy: 'manual' }).length, 0);
  });

  it('go on asking the same of a project made after somebody saved one as a view', async () => {
    // What "Save as a new view" on the tab writes, before there is the project.
    const saved = JSON.stringify(workList('review'));
    const later = await call(`/api/workspaces/${w}/projects`, { name: 'Later', key: 'LAT' });
    const columns: any[] = await call(`/api/workspaces/${w}/states?project_id=${later.id}`);
    const { id } = await call(`/api/workspaces/${w}/tasks`, { project_id: later.id, title: 'Look at this', state_id: columns.find((one) => one.name === 'In Review').id });
    await sync.pull();
    try {
      const view = visibleTasks(workOf(w), { filters: JSON.parse(saved), showDone: false, orderBy: 'quiet' });
      assert.ok(ids(view).includes(id));
      assert.deepEqual(ids(view), ids(workListTasks('review', w)), 'and the tab it was saved from');
      assert.deepEqual(ids(tasksMatching({ workspaceId: w, reader: ada, filters: readFilters(saved), limit: 2000 })), ids(view), 'and the link to it');
      assert.ok(asks(JSON.parse(saved), workList('review')), 'its tab is still lit');
    } finally {
      await directFetch(`${net.base}/api/projects/${later.id}`, { method: 'DELETE', headers: { cookie: net.cookie } });
      await sync.pull();
    }
  });

  it('are the same on a tile narrowed to a project and on the screen it opens, also once that project is put away', async () => {
    for (const project of ['p-app', 'p-old']) {
      for (const list of WORK_LISTS) {
        const filters = { ...workList(list), project: [project] };
        const tile = ids(workListTasks(list, w, project));
        assert.ok(tile.length > 0 || list === 'blocked', `${list} of ${project}`);
        assert.deepEqual(ids(visibleTasks(workOf(w, filters.project), { filters, showDone: false, orderBy: 'quiet' })), tile, `${list} of ${project}: the screen`);
        assert.deepEqual(ids(tasksMatching({ workspaceId: w, reader: ada, filters: readFilters(JSON.stringify(filters)), limit: 2000 })), tile, 'a view saved there');
        assert.deepEqual(ids(await tool('list_tasks', { query: `${printQuery(filters, vocabulary())} AND ${OPEN}`, limit: 200 })), tile, printQuery(filters, vocabulary()));
      }
    }
  });

  it('move when a link or a column does, not only when a task does', () => {
    const before = ids(workListTasks('blocked', w));
    const blocker = store.byId('task', 't-2')!;
    store.patchLocal('task', 't-2', { state_id: 'p-web-3' });
    assert.deepEqual(ids(workListTasks('blocked', w)), ['t-13'], 'finished, and what waited for it is free');
    store.patchLocal('task', 't-2', { state_id: blocker.state_id });
    assert.deepEqual(ids(workListTasks('blocked', w)), before);
    store.patchLocal('state', 'p-web-1', { group_key: 'completed' });
    assert.deepEqual(ids(workListTasks('blocked', w)), ['t-13'], 'and so it is when its column starts to count as done');
    store.patchLocal('state', 'p-web-1', { group_key: 'started' });
  });

  it('are worked out again for a screen that keeps its last answer', () => {
    // What `useQuery` does: one selector, and its answer kept until a row it read has changed.
    const screen = () => visibleTasks(workOf(w), { filters: { blocked: true }, showDone: false, orderBy: 'manual' });
    const shown = () => ids(store.query(screen));
    const before = shown();
    assert.equal(store.query(screen), store.query(screen), 'kept while nothing has moved');
    store.patchLocal('relation', 'r-6', { kind: 'relates_to' });
    assert.deepEqual(shown(), before.filter((id) => id !== 't-13'), 'a link that means something else now');
    store.patchLocal('relation', 'r-6', { kind: 'blocks' });
    assert.deepEqual(shown(), before);
    store.patchLocal('state', 'p-web-1', { group_key: 'completed' });
    assert.deepEqual(shown(), ['t-13'], 'a column that counts as done now');
    store.patchLocal('state', 'p-web-1', { group_key: 'started' });
  });

  it('stay lit while they are narrowed, and not once they ask something else', () => {
    const stuck = workList('stuck');
    assert.ok(asks({ ...stuck, assignee: [ada] }, stuck));
    assert.ok(!asks({ ...stuck, quiet: 30 }, stuck));
    assert.ok(!asks({}, stuck));
  });
});

describe('waiting on others', () => {
  it('is open work I asked for that somebody else has, and the same behind “Show all”', async () => {
    const filters = waitingOnOthers(ada);
    const mine = visibleTasks(workOf(w), { filters, showDone: false, orderBy: 'quiet' });
    assert.ok(mine.length > 1);
    for (const task of mine) {
      assert.equal(task.created_by, ada);
      assert.deepEqual(task.assignees, [LIN]);
      assert.ok(!['Done', 'Reviews, closed'].includes(store.byId('state', task.state_id)!.name));
    }
    const lain = mine.map((task) => task.touched_at ?? task.updated_at);
    assert.deepEqual(lain, [...lain].sort((a, b) => a - b), 'longest untouched first');

    const link = printQuery(filters, vocabulary());
    assert.equal(link, 'created_by = me AND assignee not in (me, none)');
    assert.deepEqual(parseQuery(link, vocabulary()).filters, filters);
    assert.deepEqual(ids(await tool('list_tasks', { query: `${link} AND ${OPEN}`, limit: 200 })), ids(mine));
  });
});

describe('the filter language over MCP', () => {
  it('says which word it does not know, instead of looking for it', async () => {
    await assert.rejects(tool('list_tasks', { query: 'priorty = high' }), /Unknown filter: priorty; did you mean priority\?/);
    await assert.rejects(tool('list_tasks', { list: 'urgent' }), /no list called "urgent"/i);
  });

  it('still looks for plain words', async () => {
    assert.deepEqual((await tool('list_tasks', { query: 'Task 12' })).map((row: any) => row.identifier), ['T-12']);
  });

  it('answers the clauses it was given', async () => {
    const lain = await tool('list_tasks', { query: 'quiet > 14 AND waiting > 14 AND project = WEB', limit: 200 });
    assert.ok(lain.length > 0);
    assert.deepEqual(ids(lain), all<any>(
      `SELECT id FROM tasks WHERE project_id = 'p-web' AND archived = 0 AND COALESCE(touched_at, updated_at) <= ? AND state_since <= ?`,
      Date.now() - 14 * DAY, Date.now() - 14 * DAY,
    ).map((row) => row.id).sort());
    const parents = await tool('list_tasks', { query: 'subtasks = open AND project = WEB', limit: 200 });
    assert.ok(parents.length > 0);
    for (const row of parents) assert.ok(store.list('task', (task) => task.parent_id === row.id).length);
  });
});

describe('an empty list', () => {
  const left = (filters: Record<string, unknown>, showDone = false) => {
    const shown = visibleTasks(workOf(w), { filters, showDone, orderBy: 'manual' });
    assert.equal(shown.length, 0, JSON.stringify(filters));
    return hiddenBehind(shown);
  };
  const all = (showDone: boolean) => visibleTasks(workOf(w), { filters: {}, showDone, orderBy: 'manual' }).length;

  it('counts what clearing the filters would bring back, and that is no finished work where it is left out', () => {
    assert.deepEqual(left({ text: 'nowhere' }), { filtered: all(false), finished: 0 });
    assert.deepEqual(left({ text: 'nowhere' }, true), { filtered: all(true), finished: 0 });
  });

  it('knows when the filters ask for finished work that the list leaves out', () => {
    const done = all(true) - all(false);
    assert.ok(done > 0);
    assert.deepEqual(left({ group: ['completed'] }), { filtered: all(false), finished: done });
    assert.deepEqual(left({ state: ['p-web-3', 'p-web-4'], project: ['p-web'] }).finished, visibleTasks(workOf(w), { filters: { state: ['p-web-3', 'p-web-4'] }, showDone: true, orderBy: 'manual' }).length);
  });
});
