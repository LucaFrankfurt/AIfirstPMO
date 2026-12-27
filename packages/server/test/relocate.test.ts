/**
 * Moving a task to another project, where the interface is not the caller.
 *
 * Almost everything on a task that is not text belongs to the project it is
 * filed in: the columns, the labels, the cycle, the module.
 * A caller that sets `project_id` and nothing else — a `PATCH` over REST, an
 * MCP call, an import, an automation — would otherwise leave a row sitting in a
 * column its new board does not have, which renders as a task that is simply
 * not on the board at all.
 *
 * The interface performs the move itself so the board reacts without a round
 * trip. These are the same rules, checked on the side that has to hold even
 * when it does not.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-relocate-${process.pid}`;

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { Clock, relocate, type ProjectVocabulary } from '@kolibri/shared';

const { server } = await import('../src/index.ts');
const { get, all } = await import('../src/kernel/platform/db/index.ts');

let base = '';
let cookie = '';
let workspaceId = '';
/** Where tasks start, and where they are moved to. */
let from = '';
let to = '';
/** An MCP token for the same person, because MCP is the other way in. */
let token = '';

async function ok(path: string, body?: unknown, method?: string): Promise<any> {
  const response = await fetch(`${base}${path}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = response.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const text = await response.text();
  if (response.status >= 400) throw new Error(`${response.status} ${path}: ${text}`);
  return text ? JSON.parse(text) : null;
}

const patch = (path: string, body: unknown) => ok(path, body, 'PATCH');
const task = (id: string) => get<any>(`SELECT * FROM tasks WHERE id = ?`, id)!;
const statesOf = (projectId: string) =>
  all<any>(`SELECT id, name, group_key FROM states WHERE project_id = ? AND deleted_at IS NULL ORDER BY sort_order`, projectId);
const labelsOf = (projectId: string) =>
  all<any>(`SELECT id, name FROM labels WHERE project_id = ? AND deleted_at IS NULL`, projectId);

const named = (rows: { id: string; name: string }[], name: string): string => {
  const row = rows.find((candidate) => candidate.name.toLowerCase() === name.toLowerCase());
  assert.ok(row, `no "${name}" among ${JSON.stringify(rows.map((r) => r.name))}`);
  return row.id;
};

const makeTask = (title: string, extra: Record<string, unknown> = {}) =>
  ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: from, title, ...extra });

/** One MCP tool call as the holder of `token`. Throws whatever MCP refuses with. */
let rpc = 0;
async function tool(name: string, args: Record<string, unknown>): Promise<any> {
  const response = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } }),
  });
  const payload = await response.json() as any;
  if (payload.error) throw new Error(`refused: ${payload.error.message}`);
  if (payload.result?.isError) throw new Error(`refused: ${payload.result.content?.[0]?.text ?? 'failed'}`);
  return payload.result.structuredContent;
}

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const session = await ok('/api/auth/register', { email: 'ada@example.com', name: 'Ada', password: 'correct horse battery' });
  workspaceId = session.workspaces[0].id;
  from = (await ok(`/api/workspaces/${workspaceId}/projects`, { name: 'Website', key: 'WEB' })).id;
  to = (await ok(`/api/workspaces/${workspaceId}/projects`, { name: 'Public API', key: 'API' })).id;
  token = (await ok('/api/tokens', { name: 'ada', workspaceId })).token;
});

after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});

describe('a task filed under a different project', () => {
  it('lands in the column that means the same thing, not the first one', async () => {
    // The two projects were seeded with the same workflow, so "started" exists
    // in both — under whatever each of them calls it.
    const started = statesOf(from).find((state) => state.group_key === 'started');
    assert.ok(started, 'the seeded workflow has a started column');
    const row = await makeTask('Redesign the pricing page', { state_id: started.id });

    await patch(`/api/tasks/${row.id}`, { project_id: to });

    const moved = task(row.id);
    assert.equal(moved.project_id, to);
    const landed = statesOf(to).find((state) => state.id === moved.state_id);
    assert.ok(landed, 'the state it landed in belongs to the project it landed in');
    assert.equal(landed.group_key, 'started', 'and it is still started, not back to the top of the board');
  });

  it('keeps its identifier, because that is the address people pasted', async () => {
    const row = await makeTask('Fix the footer');
    const before = task(row.id).identifier;
    assert.match(before, /^WEB-\d+$/);

    await patch(`/api/tasks/${row.id}`, { project_id: to });
    assert.equal(task(row.id).identifier, before, 'WEB-n stays WEB-n after it moves');
  });

  it('carries a label across when the other project has one by that name', async () => {
    const here = await ok(`/api/workspaces/${workspaceId}/labels`, { project_id: from, name: 'regression', color: '#f00' });
    await ok(`/api/workspaces/${workspaceId}/labels`, { project_id: to, name: 'Regression', color: '#00f' });
    const row = await makeTask('Scroll position resets', { labels: [here.id] });

    await patch(`/api/tasks/${row.id}`, { project_id: to });

    const moved = task(row.id);
    assert.deepEqual(JSON.parse(moved.labels), [named(labelsOf(to), 'regression')],
      'the same word, the destination project\'s row for it');
  });

  it('drops a label the other project has never heard of, rather than inventing one', async () => {
    const only = await ok(`/api/workspaces/${workspaceId}/labels`, { project_id: from, name: 'needs-photography', color: '#0f0' });
    const row = await makeTask('New team page', { labels: [only.id] });

    await patch(`/api/tasks/${row.id}`, { project_id: to });

    assert.deepEqual(JSON.parse(task(row.id).labels), []);
    assert.equal(labelsOf(to).some((label) => label.name === 'needs-photography'), false,
      'and nothing was created in the destination on the strength of a drag');
  });

  it('leaves the cycle behind, because a cycle belongs to one project', async () => {
    const cycle = await ok(`/api/workspaces/${workspaceId}/cycles`, {
      project_id: from, name: 'Sprint 12', start_date: '2026-09-01', end_date: '2026-09-14',
    });
    const module_ = await ok(`/api/workspaces/${workspaceId}/modules`, { project_id: from, name: 'Checkout' });
    const row = await makeTask('Tidy the receipt', { cycle_id: cycle.id, module_id: module_.id });

    await patch(`/api/tasks/${row.id}`, { project_id: to });

    const moved = task(row.id);
    assert.equal(moved.cycle_id, null, 'no sprint');
    assert.equal(moved.module_id, null, 'and no module');
  });

  it('keeps a review a review where the other project has a column by that name', async () => {
    // Two columns are `started` in the seeded workflow, and the review is the
    // second of them: by group alone it arrived as work in progress.
    const row = await makeTask('Read the contract', { state_id: named(statesOf(from), 'In Review') });
    await patch(`/api/tasks/${row.id}`, { project_id: to });
    assert.equal(task(row.id).state_id, named(statesOf(to), 'In Review'));
  });

  it('keeps what the whole workspace shares: its labels, a cycle and a module that cover both', async () => {
    const customer = await ok(`/api/workspaces/${workspaceId}/labels`, { name: 'customer', color: '#00f' });
    const cycle = await ok(`/api/workspaces/${workspaceId}/cycles`, {
      name: 'Fortnight', start_date: '2026-09-01', end_date: '2026-09-14',
    });
    const module_ = await ok(`/api/workspaces/${workspaceId}/modules`, { projects: [from, to], name: 'Platform' });
    const row = await makeTask('Sign the order', { labels: [customer.id], cycle_id: cycle.id, module_id: module_.id });

    await patch(`/api/tasks/${row.id}`, { project_id: to });

    const moved = task(row.id);
    assert.deepEqual(JSON.parse(moved.labels), [customer.id]);
    assert.equal(moved.cycle_id, cycle.id);
    assert.equal(moved.module_id, module_.id);
  });

  it('reads labels sent with the move as the destination’s, and by the word where they are not', async () => {
    const here = await ok(`/api/workspaces/${workspaceId}/labels`, { project_id: from, name: 'security', color: '#f00' });
    const there = await ok(`/api/workspaces/${workspaceId}/labels`, { project_id: to, name: 'Security', color: '#f00' });
    const own = await ok(`/api/workspaces/${workspaceId}/labels`, { project_id: to, name: 'endpoint', color: '#f00' });
    const row = await makeTask('Rotate the keys');

    await patch(`/api/tasks/${row.id}`, { project_id: to, labels: [here.id, own.id] });
    assert.deepEqual(JSON.parse(task(row.id).labels), [there.id, own.id]);
  });

  it('tells the caller what it decided, rather than silently correcting it', async () => {
    const started = statesOf(from).find((state) => state.group_key === 'started')!;
    const row = await makeTask('Rewrite the onboarding copy', { state_id: started.id });

    const answer = await patch(`/api/tasks/${row.id}`, { project_id: to });
    // The response is the row as the server settled it, so a client that sent
    // only `project_id` can draw the result without asking again.
    assert.equal(answer.project_id, to);
    assert.ok(statesOf(to).some((state) => state.id === answer.state_id));
  });

  it('does not touch a client that already did the work', async () => {
    const started = statesOf(from).find((state) => state.group_key === 'started')!;
    const row = await makeTask('Prune the changelog', { state_id: started.id });
    // What the interface sends: the destination worked out locally, in full.
    const chosen = statesOf(to).find((state) => state.group_key === 'completed')!;

    await patch(`/api/tasks/${row.id}`, { project_id: to, state_id: chosen.id });

    assert.equal(task(row.id).state_id, chosen.id,
      'a valid choice is a choice, not something to re-derive');
  });

  it('leaves a task alone when the write is not a move at all', async () => {
    const row = await makeTask('Still here');
    const before = task(row.id);

    await patch(`/api/tasks/${row.id}`, { title: 'Still here, renamed' });

    const after_ = task(row.id);
    assert.equal(after_.project_id, before.project_id);
    assert.equal(after_.state_id, before.state_id);
  });
});

/**
 * A sub-task is filed where its parent is filed.
 *
 * Nothing carried the children before, and the result was a job split across
 * two boards: the parent on the new one, its three sub-tasks on the old one,
 * each still wearing the old project's column and each breadcrumb pointing at
 * a parent that had left. The move looked like it had worked from the card that
 * was dragged and from nowhere else.
 */
describe('the sub-tasks of a task that moved', () => {
  const childrenOf = (id: string) =>
    all<any>(`SELECT * FROM tasks WHERE parent_id = ? AND deleted_at IS NULL`, id);

  it('go where the parent went', async () => {
    const parent = await makeTask('Ship the new pricing page');
    const first = await makeTask('Write the copy', { parent_id: parent.id });
    const second = await makeTask('Draw the table', { parent_id: parent.id });

    await patch(`/api/tasks/${parent.id}`, { project_id: to });

    assert.equal(task(parent.id).project_id, to);
    assert.deepEqual(
      childrenOf(parent.id).map((child) => child.project_id).sort(),
      [to, to],
      `${first.identifier} and ${second.identifier} followed`,
    );
  });

  it('take the whole tree, not only the first floor', async () => {
    const parent = await makeTask('Rebuild the checkout');
    const child = await makeTask('Replace the card form', { parent_id: parent.id });
    const grandchild = await makeTask('Validate the expiry', { parent_id: child.id });

    await patch(`/api/tasks/${parent.id}`, { project_id: to });

    assert.equal(task(child.id).project_id, to, 'the child');
    assert.equal(task(grandchild.id).project_id, to, 'and the child of the child');
  });

  it('land in a column the destination actually has', async () => {
    const started = statesOf(from).find((state) => state.group_key === 'started')!;
    const parent = await makeTask('Tidy the settings screen');
    const child = await makeTask('Rename the tab', { parent_id: parent.id, state_id: started.id });

    await patch(`/api/tasks/${parent.id}`, { project_id: to });

    const landed = statesOf(to).find((state) => state.id === task(child.id).state_id);
    assert.ok(landed, 'the sub-task went through the same rule its parent did');
    assert.equal(landed.group_key, 'started', 'and kept the progress it had');
  });

  it('reaches past a child that was already filed there', async () => {
    // The shape that decided the walk: recursing through each child's own
    // effect stops at a row that needs no write, and this grandchild is behind
    // exactly such a row.
    const parent = await makeTask('Replace the search box');
    const child = await makeTask('Index the titles', { parent_id: parent.id, project_id: to });
    const grandchild = await makeTask('Strip the stop words', { parent_id: child.id });
    assert.equal(task(child.id).project_id, to, 'the middle row starts out in the destination');
    assert.equal(task(grandchild.id).project_id, from);

    await patch(`/api/tasks/${parent.id}`, { project_id: to });

    assert.equal(task(grandchild.id).project_id, to, 'and the row behind it came too');
  });

  it('stay where they are when the parent did not move', async () => {
    const parent = await makeTask('Still filed here');
    const child = await makeTask('And so is this', { parent_id: parent.id });

    await patch(`/api/tasks/${parent.id}`, { title: 'Still filed here, renamed' });

    assert.equal(task(child.id).project_id, from);
  });

  it('does not drag the parent along when a sub-task is the one that moved', async () => {
    const parent = await makeTask('Stays put');
    const child = await makeTask('Goes alone', { parent_id: parent.id });

    await patch(`/api/tasks/${child.id}`, { project_id: to });

    assert.equal(task(child.id).project_id, to);
    assert.equal(task(parent.id).project_id, from, 'filing a part of something is not filing the whole');
  });
});

/**
 * A container holds projects, not tasks.
 *
 * The rule is old — a project with tasks in it is refused the flag — and it had
 * a hole the other way round: nothing stopped a task being moved *into* a
 * container. The interface's own guard is in `moveTasksToProject`, which REST,
 * MCP, an import and an automation all go around, and a container draws a list
 * of projects rather than a board, so the task arrived somewhere with no screen
 * that shows it.
 */
describe('a task offered a container', () => {
  it('stays where it was, and the answer says so', async () => {
    const folder = await ok(`/api/workspaces/${workspaceId}/projects`, { name: 'Everything', key: 'ALL' });
    await patch(`/api/projects/${folder.id}`, { is_container: 1 });

    const row = await makeTask('Not for a folder');
    const answer = await patch(`/api/tasks/${row.id}`, { project_id: folder.id });

    assert.equal(answer.project_id, from, 'the value came back changed rather than obeyed');
    assert.equal(task(row.id).project_id, from);
  });
});

/**
 * The same move over MCP.
 *
 * `update_task` could change every field of a task except the one that decides
 * which board it is on, so an assistant asked to tidy a backlog could do
 * everything but the tidying. The project is resolved before the rest of the
 * call, because `{project: 'API', state: 'Doing'}` means the destination's
 * "Doing" and resolving it against the project being left behind finds the
 * wrong column or no column at all.
 */
describe('update_task over MCP', () => {
  it('files a task under another project by name', async () => {
    const row = await makeTask('Move me over MCP');

    const answer = await tool('update_task', { task: row.identifier, project: 'Public API' });

    assert.equal(answer.project_id ?? task(row.id).project_id, to);
    assert.equal(task(row.id).project_id, to);
    assert.equal(task(row.id).identifier, row.identifier, 'and keeps the address people pasted');
  });

  it('reads a state named in the same call against the project it is moving to', async () => {
    const row = await makeTask('Move and start');
    const wanted = statesOf(to).find((state) => state.group_key === 'started')!;

    await tool('update_task', { task: row.identifier, project: 'API', state: wanted.name });

    assert.equal(task(row.id).state_id, wanted.id, 'the destination’s column, not a column of the old board');
  });

  it('takes the sub-tasks with it', async () => {
    const parent = await makeTask('Parent over MCP');
    const child = await makeTask('Child over MCP', { parent_id: parent.id });

    await tool('update_task', { task: parent.identifier, project: 'API' });

    assert.equal(task(child.id).project_id, to);
  });

  it('refuses a container out loud rather than quietly correcting it', async () => {
    const folder = await ok(`/api/workspaces/${workspaceId}/projects`, { name: 'Archive box', key: 'BOX' });
    await patch(`/api/projects/${folder.id}`, { is_container: 1 });
    const row = await makeTask('Not for a folder either');

    await assert.rejects(
      () => tool('update_task', { task: row.identifier, project: 'Archive box' }),
      /container/,
      'an assistant reads a `forced` field as success, so this one throws',
    );
    assert.equal(task(row.id).project_id, from);
  });
});

/**
 * The same move, made on a screen and made by a script.
 *
 * The interface decides a move over its own copy of the rows and sends the
 * whole answer; REST sends `project_id` and lets the server decide. Both ask
 * `relocate`, and for a while that was not enough: the interface cleared the
 * cycle the function told it to clear and the server knew better. So this
 * makes one move both ways, over what a device is really sent, and compares
 * the rows.
 */
describe('a project that says where arrivals go', () => {
  const column = (id: string) => statesOf(to).find((state) => state.id === task(id).state_id)?.name;
  before(async () => { await patch(`/api/projects/${to}`, { arrival_state_id: named(statesOf(to), 'Backlog') }); });
  after(async () => { await patch(`/api/projects/${to}`, { arrival_state_id: null }); });

  it('puts what is moved there, and leaves its sub-tasks where theirs match', async () => {
    const at = (name: string) => ({ state_id: named(statesOf(from), name) });
    const idea = await makeTask('An idea that was accepted', at('Done'));
    const drawn = await makeTask('Draw it', { ...at('Done'), parent_id: idea.id });
    const priced = await makeTask('Price it', { ...at('In Review'), parent_id: idea.id });

    await patch(`/api/tasks/${idea.id}`, { project_id: to });
    assert.deepEqual([idea, drawn, priced].map((row) => column(row.id)), ['Backlog', 'Done', 'In Review']);
    assert.equal(task(idea.id).completed_at, null, 'it is open again, and says so');
    assert.ok(task(drawn.id).completed_at, 'what was finished on the way here still is');
  });

  it('does so for a move over MCP, and tells which column it is', async () => {
    const row = await makeTask('By an assistant', { state_id: named(statesOf(from), 'In Progress') });
    await tool('update_task', { task: row.identifier, project: 'API' });
    assert.equal(column(row.id), 'Backlog');
    const states = (await tool('list_states', { project: 'API' })).result;
    assert.deepEqual(states.filter((state: any) => state.takes_arrivals).map((state: any) => state.name), ['Backlog']);
  });

  it('does not overrule a column somebody named', async () => {
    const row = await makeTask('Straight into work', { state_id: named(statesOf(from), 'Todo') });
    await patch(`/api/tasks/${row.id}`, { project_id: to, state_id: named(statesOf(to), 'In Progress') });
    assert.equal(column(row.id), 'In Progress');
  });

  it('is set over MCP by the column’s name, and taken away again', async () => {
    const arrivals = () => get<any>(`SELECT arrival_state_id FROM projects WHERE id = ?`, to)!.arrival_state_id;
    await tool('update_project', { project: 'API', arrival_state: 'Todo' });
    assert.equal(arrivals(), named(statesOf(to), 'Todo'));
    await assert.rejects(tool('update_project', { project: 'API', arrival_state: 'Nirvana' }), /no column "Nirvana"/);
    await tool('update_project', { project: 'API', arrival_state: null });
    assert.equal(arrivals(), null);
  });

  it('takes no column of another workspace', async () => {
    const elsewhere = (await ok('/api/workspaces', { name: 'Elsewhere' })).workspace;
    const theirs = await ok(`/api/workspaces/${elsewhere.id}/projects`, { name: 'Theirs', key: 'THE' });
    await assert.rejects(patch(`/api/projects/${to}`, { arrival_state_id: statesOf(theirs.id)[0].id }), /4\d\d/);
  });
});

describe('one move through both doors', () => {
  // A step ahead, so that what was changed a moment ago by hand is never the later of the two.
  const clock = new Clock('screen', () => Date.now() + 20);
  const push = async (mutations: { id: string; patch: Record<string, unknown> }[]): Promise<any> => ok('/api/sync/push', {
    workspaceId, clientId: 'screen',
    mutations: mutations.map(({ id, patch: values }) => ({
      id: crypto.randomUUID(), entity: 'task', entityId: id, op: 'upsert', patch: values, hlc: clock.now(),
    })),
  });
  /** What `vocabularyOf` in the client's mutations reads, out of what the client is sent. */
  const mirror = async (): Promise<(projectId: string) => ProjectVocabulary> => {
    const { changes } = await ok(`/api/sync/pull?workspace=${workspaceId}&since=0`);
    const live = (rows: any[] = []) => rows.filter((row) => !row.deleted_at);
    return (projectId) => ({
      id: projectId,
      states: live(changes.state).filter((row) => row.project_id === projectId),
      labels: live(changes.label).filter((row) => !row.project_id || row.project_id === projectId),
      cycles: live(changes.cycle),
      modules: live(changes.module),
      defaultStateId: changes.project.find((row: any) => row.id === projectId)?.default_state_id,
      arrivalStateId: changes.project.find((row: any) => row.id === projectId)?.arrival_state_id,
    });
  };
  const filed = (id: string) => {
    const { project_id, state_id, labels, cycle_id, module_id, parent_id } = task(id);
    return { project_id, state_id, labels: JSON.parse(labels), cycle_id, module_id, parent_id };
  };

  it('ends in the same row, and the server has nothing to correct in the screen’s', async () => {
    const label = async (name: string, project_id: string | null) =>
      (await ok(`/api/workspaces/${workspaceId}/labels`, { name, color: '#0ff', ...(project_id ? { project_id } : {}) })).id;
    const labels = [await label('legal', from), await label('feature-x', from), await label('partner', null)];
    await label('Feature-X', to);
    const cycle = async (name: string, extra: Record<string, unknown>) => (await ok(`/api/workspaces/${workspaceId}/cycles`, {
      name, start_date: '2026-10-01', end_date: '2026-10-14', ...extra,
    })).id;
    const shared = await cycle('Both of them', { projects: [from, to] });
    const own = await cycle('Only here', { project_id: from });

    for (const extra of [
      { state_id: named(statesOf(from), 'In Review'), labels, cycle_id: shared },
      { state_id: statesOf(from)[0].id, labels: labels.slice(0, 1), cycle_id: own },
    ]) {
      const [script, screen] = [await makeTask('By a script', extra), await makeTask('On a screen', extra)];
      const offers = await mirror();

      await patch(`/api/tasks/${script.id}`, { project_id: to });
      const sent = { ...relocate(screen, offers(from), offers(to)), project_id: to };
      const answer = await push([{ id: screen.id, patch: sent }]);

      assert.deepEqual(filed(screen.id), filed(script.id));
      assert.deepEqual(answer.rejected, []);
      // The two dates are the server's to say: when it came to its column, and when somebody touched it.
      const corrected = (answer.patched.task ?? []).map(({ id, seq, updated_at, state_since, touched_at, ...rest }: any) => rest);
      assert.deepEqual(corrected, [{}], 'nothing else came back changed');
      const kept = { ...sent, parent_id: null };
      assert.deepEqual(filed(screen.id), kept);
    }
  });

  it('puts a tree back row by row, one that was already over there included', async () => {
    // What the undo of a move sends: parents first, each with everything it
    // held. The server takes a sub-tree along with its parent, so the row that
    // had never left the other project is dragged too, until its own write.
    const review = named(statesOf(from), 'In Review');
    const parent = await makeTask('Whole', { state_id: review });
    const middle = await makeTask('Already there', { parent_id: parent.id, project_id: to });
    const leaf = await makeTask('Behind it', { parent_id: middle.id, state_id: review });
    const ids = [parent.id, middle.id, leaf.id];
    const before = ids.map(filed);

    await patch(`/api/tasks/${parent.id}`, { project_id: to });
    assert.deepEqual(ids.map((id) => task(id).project_id), [to, to, to]);

    const answer = await push(ids.map((id, i) => ({ id, patch: before[i] })));
    assert.deepEqual(answer.rejected, []);
    assert.deepEqual(ids.map(filed), before);
  });

  it('keeps the day a task was finished when an undo finishes it again', async () => {
    const done = statesOf(from).find((state) => state.group_key === 'completed')!.id;
    const row = await makeTask('Long since done', { state_id: done });
    const finished = task(row.id).completed_at - 86_400_000;
    await push([{ id: row.id, patch: { completed_at: finished } }]);

    await push([{ id: row.id, patch: { state_id: statesOf(from)[0].id } }]);
    assert.equal(task(row.id).completed_at, null);
    await push([{ id: row.id, patch: { state_id: done, completed_at: finished } }]);
    assert.equal(task(row.id).completed_at, finished);

    // A day still to come is not one anybody finished anything on.
    await push([{ id: row.id, patch: { state_id: statesOf(from)[0].id } }]);
    await push([{ id: row.id, patch: { state_id: done, completed_at: Date.now() + 86_400_000 } }]);
    assert.ok(task(row.id).completed_at <= Date.now());
  });
});
