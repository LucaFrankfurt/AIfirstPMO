/**
 * What a column asks of a task before it comes in.
 *
 * A gate is worth what its weakest door is, so most of this is the doors: the
 * screen's own write, a device that was offline, a token, an assistant, a rule
 * and a button. Then the ones it leaves open on purpose, each with its reason.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-column-needs-${process.pid}`;

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { Clock, missingFor, needsOf, planSteps, refuses, type PlanContext, type RuleDefinition, type State, type Task } from '@kolibri/shared';

const { server } = await import('../src/index.ts');
const { all, get, run } = await import('../src/kernel/platform/db/index.ts');
const { resetRateLimits } = await import('../src/kernel/identity/ratelimit.ts');

let base = '';
let ws = '';
type Who = { cookie: string; id: string; key: string };
const ada: Who = { cookie: '', id: '', key: '' };
const lin: Who = { cookie: '', id: '', key: '' };
const max: Who = { cookie: '', id: '', key: '' };

async function raw(who: Who, path: string, body?: unknown, method?: string, bearer?: string): Promise<{ status: number; body: any }> {
  resetRateLimits();
  const response = await fetch(`${base}${path}`, {
    method: method ?? (body !== undefined ? 'POST' : 'GET'),
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(bearer ? { authorization: `Bearer ${bearer}` } : who.cookie ? { cookie: who.cookie } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const cookie = response.headers.get('set-cookie');
  if (cookie && !who.cookie && !bearer) who.cookie = cookie.split(';')[0];
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}
async function api(who: Who, path: string, body?: unknown, method?: string): Promise<any> {
  const answer = await raw(who, path, body, method);
  if (answer.status >= 400) throw new Error(`${answer.status} ${path}: ${JSON.stringify(answer.body)}`);
  return answer.body;
}
let pushes = 0;
const push = async (who: Who, entityId: string, patch: Record<string, unknown>) => (await api(who, '/api/sync/push', {
  workspaceId: ws, clientId: `device-${who.id}`,
  mutations: [{ id: `change-${++pushes}`, entity: 'task', entityId, op: 'upsert', patch, hlc: new Clock(`d${pushes}`, () => Date.now() + 1000 + pushes).now() }],
})) as { rejected: { code?: string; reason: string }[] };
let calls = 0;
async function tool(name: string, args: Record<string, unknown>): Promise<any> {
  const { body } = await raw(ada, '/mcp', { jsonrpc: '2.0', id: ++calls, method: 'tools/call', params: { name, arguments: args } }, 'POST', ada.key);
  if (body.error) throw new Error(body.error.message);
  if (body.result?.isError) throw new Error(body.result.content?.[0]?.text);
  return body.result.structuredContent;
}

let keys = 0;
interface Project { id: string; key: string; states: Record<string, string> }
async function project(extra: Record<string, unknown> = {}): Promise<Project> {
  const row = await api(ada, `/api/workspaces/${ws}/projects`, { name: `Project ${++keys}`, key: `N${keys}X`, ...extra });
  const states: any[] = await api(ada, `/api/workspaces/${ws}/states?project_id=${row.id}`);
  return { id: row.id, key: row.key, states: Object.fromEntries(states.map((state) => [state.name, state.id])) };
}
const task = (p: Project, body: Record<string, unknown> = {}, who = ada) => api(who, `/api/workspaces/${ws}/tasks`, { project_id: p.id, title: 'Work', ...body });
const column = (id: string, body: unknown, who = ada) => raw(who, `/api/states/${id}`, body, 'PATCH');
const at = (id: string): string => get<any>(`SELECT s.name FROM tasks t JOIN states s ON s.id = t.state_id WHERE t.id = ?`, id).name;

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const session = await api(ada, '/api/auth/register', { email: 'ada@example.com', name: 'Ada', password: 'correct horse battery' });
  ada.id = session.user.id;
  ws = session.workspaces[0].id;
  for (const [who, name] of [[lin, 'Lin'], [max, 'Max']] as const) {
    const invite = await api(ada, `/api/workspaces/${ws}/invites`, { role: 'member' });
    who.id = (await api(who, '/api/auth/register', { email: `${name}@example.com`, name, password: 'another good pass' })).user.id;
    await api(who, `/api/invites/${invite.code}/accept`, {});
  }
  ada.key = (await api(ada, '/api/tokens', { name: 'mcp', workspaceId: ws })).token;
});
after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});
beforeEach(() => { run(`UPDATE automations SET enabled = 0`); });

describe('what is missing', () => {
  const bare = { id: 't', assignees: [], due_date: null, estimate: null, reviewer_id: null };
  const clear = { blocked: () => false, openSubtasks: () => false };
  const asks = (...needs: string[]) => ({ needs } as unknown as State);

  it('is decided by one function, need by need', () => {
    assert.deepEqual(missingFor(asks('assignee', 'due_date', 'estimate', 'subtasks', 'unblocked', 'reviewer'), bare, { blocked: () => true, openSubtasks: () => true }),
      ['assignee', 'due_date', 'estimate', 'subtasks', 'unblocked', 'reviewer']);
    assert.deepEqual(missingFor(asks('assignee', 'estimate'), { ...bare, assignees: ['a'], estimate: 0 }, clear), [], 'nought is an estimate');
    assert.deepEqual(missingFor(undefined, bare, clear), []);
  });

  it('reads whatever a device or a row holds, and refuses only when told to', () => {
    assert.deepEqual(needsOf({} as State), [], 'a column from before there were any');
    assert.deepEqual(needsOf({ needs: '["due_date","banana"]' } as unknown as State), ['due_date']);
    assert.deepEqual(needsOf({ needs: 'not json' } as unknown as State), []);
    assert.equal(refuses({} as State), false);
    assert.equal(refuses({ needs_mode: 'refuse' }), true);
  });

  it('is asked of the task as a rule leaves it, in whichever order the steps come', () => {
    const context: PlanContext = {
      people: () => ['lin'], today: '2027-01-01', landing: () => null, column: (_, state) => state, first: () => null, label: () => null, labelNamed: () => null,
      missing: (now) => (now.assignees?.length ? [] : ['assignee']),
    };
    const row = { id: 't', project_id: 'p', state_id: 'todo', assignees: [], labels: [] } as unknown as Task;
    const move = { do: 'move' as const, state: 'doing' };
    assert.equal(planSteps([move, { do: 'assign', how: 'add', who: [{ kind: 'lead' }] }], row, context).patch.state_id, 'doing');
    const alone = planSteps([move, { do: 'priority', to: 'high' }], row, context);
    assert.deepEqual(alone.patch, { priority: 'high' }, 'the rest of the rule still happens');
    assert.deepEqual(alone.skipped, [{ index: 0, why: 'needs', needs: ['assignee'] }]);
  });
});

describe('a column that says what it needs', () => {
  it('is set by the project’s lead and the administrators', async () => {
    const p = await project();
    await api(ada, `/api/projects/${p.id}`, { lead_id: lin.id }, 'PATCH');
    assert.equal((await column(p.states['In Progress'], { needs: ['assignee'] }, lin)).status, 200);
    const refused = await column(p.states['In Progress'], { needs: [] }, max);
    assert.equal(refused.status, 403);
    assert.equal(refused.body.error, 'column_needs_forbidden');
    assert.equal((await column(p.states['In Progress'], { needs_mode: 'refuse' }, max)).status, 403);
    assert.equal((await column(p.states['In Progress'], { name: 'Doing', needs: ['assignee'] }, max)).status, 200, 'sending back what it already asks for changes nothing');
    assert.equal((await column(p.states.Done, { needs_mode: 'warn' }, max)).status, 200);
    const stored = await column(p.states['In Progress'], { needs: ['reviewer', 'banana'], needs_mode: 'shout' });
    assert.deepEqual([stored.body.needs, stored.body.needs_mode], [['reviewer'], 'warn']);
  });

  it('that only says so lets the task in', async () => {
    const p = await project();
    await column(p.states['In Progress'], { needs: ['assignee', 'due_date'] });
    const mine = await task(p);
    assert.equal((await raw(ada, `/api/tasks/${mine.id}`, { state_id: p.states['In Progress'] }, 'PATCH')).status, 200);
  });

  it('that refuses does so at every door', async () => {
    const p = await project();
    const doing = p.states['In Progress'];
    await column(doing, { needs: ['assignee', 'due_date'], needs_mode: 'refuse' });
    const mine = await task(p);
    const was = at(mine.id);

    const screen = await raw(ada, `/api/tasks/${mine.id}`, { state_id: doing }, 'PATCH');
    assert.equal(screen.status, 409);
    assert.equal(screen.body.error, 'column_needs');
    assert.match(screen.body.message, /“In Progress” asks for somebody on it, a due date first/);
    const { rejected } = await push(ada, mine.id, { state_id: doing });
    assert.equal(rejected[0]?.code, 'column_needs');
    assert.equal((await raw(ada, `/api/tasks/${mine.id}`, { state_id: doing }, 'PATCH', ada.key)).status, 409, 'an API token');
    await assert.rejects(tool('update_task', { task: mine.identifier, state: 'In Progress' }), /asks for somebody on it/);
    await assert.rejects(tool('create_task', { project: p.key, title: 'Straight in', state: 'In Progress' }), /asks for/);
    assert.equal(at(mine.id), was);

    const brought = await raw(ada, `/api/tasks/${mine.id}`, { state_id: doing, assignees: [ada.id], due_date: '2027-02-01' }, 'PATCH');
    assert.equal(brought.status, 200, 'one write that brings what is asked for goes in');
    assert.equal((await raw(ada, `/api/tasks/${mine.id}`, { due_date: null }, 'PATCH')).status, 200, 'the question is asked at the door and not afterwards');
    const states = (await tool('list_states', { project: p.key })).result;
    assert.deepEqual(states.find((state: any) => state.id === doing)?.needs, ['assignee', 'due_date'], 'and an assistant can see it coming');
  });

  it('asks about sub-tasks, blockers and a reviewer as well', async () => {
    const p = await project();
    await column(p.states.Done, { needs: ['subtasks', 'unblocked', 'reviewer'], needs_mode: 'refuse' });
    const [mine, blocker] = [await task(p), await task(p, { title: 'First' })];
    const part = await task(p, { parent_id: mine.id, title: 'Part' });
    await api(ada, `/api/workspaces/${ws}/relations`, { task_id: blocker.id, related_task_id: mine.id, kind: 'blocks' });
    const finish = () => raw(ada, `/api/tasks/${mine.id}`, { state_id: p.states.Done }, 'PATCH');
    assert.deepEqual((await finish()).body.needs, ['subtasks', 'unblocked', 'reviewer']);
    await api(ada, `/api/tasks/${part.id}`, { state_id: p.states.Cancelled }, 'PATCH');
    await api(ada, `/api/tasks/${blocker.id}`, { state_id: p.states.Cancelled }, 'PATCH');
    await api(ada, `/api/tasks/${mine.id}`, { reviewer_id: lin.id }, 'PATCH');
    assert.equal((await finish()).status, 200);
  });

  it('is asked for a task that is filed there from another project, and not for the parts that follow it', async () => {
    const [from, to] = [await project(), await project()];
    for (const id of Object.values(to.states)) await column(id, { needs: ['assignee'], needs_mode: 'refuse' });
    const parent = await task(from);
    const part = await task(from, { parent_id: parent.id });
    assert.equal((await raw(ada, `/api/tasks/${parent.id}`, { project_id: to.id }, 'PATCH')).status, 409);
    await api(ada, `/api/tasks/${parent.id}`, { project_id: to.id, assignees: [ada.id] }, 'PATCH');
    assert.equal(get<any>(`SELECT project_id FROM tasks WHERE id = ?`, part.id).project_id, to.id);
    assert.deepEqual((await push(ada, part.id, { project_id: to.id, state_id: get<any>(`SELECT state_id FROM tasks WHERE id = ?`, part.id).state_id })).rejected, []);
  });

  it('lets a new task be written down where new tasks start, and asks on the way in to anywhere else', async () => {
    const p = await project();
    for (const id of Object.values(p.states)) await column(id, { needs: ['assignee'], needs_mode: 'refuse' });
    const mine = await task(p);
    assert.equal((await raw(ada, `/api/workspaces/${ws}/tasks`, { project_id: p.id, title: 'Work', state_id: p.states['In Progress'] })).status, 409);
    await api(ada, `/api/tasks/${mine.id}`, { state_id: p.states['In Progress'], assignees: [ada.id] }, 'PATCH');
    // Not by the person who has just taken it out: that is `takeback.test.ts`.
    assert.equal((await raw(lin, `/api/tasks/${mine.id}`, { state_id: mine.state_id, assignees: [] }, 'PATCH')).status, 409, 'moved back, it is asked like any other');
  });

  it('keeps a task a device wrote there while it asked for nothing, and says where it went', async () => {
    const p = await project();
    await column(p.states['In Progress'], { needs: ['assignee'], needs_mode: 'refuse' });
    await column(p.states['In Review'], { allowed_roles: ['admin'] });
    for (const name of ['In Progress', 'In Review']) {
      const id = `train-${p.key}-${name}`;
      const clock = new Clock('train');
      const answer = await api(lin, '/api/sync/push', {
        workspaceId: ws, clientId: 'train',
        mutations: [
          { id: `${id}-1`, entity: 'task', entityId: id, op: 'upsert', patch: { project_id: p.id, title: 'Written on the train', description: 'Two hours of notes', state_id: p.states[name] }, hlc: clock.now() },
          { id: `${id}-2`, entity: 'comment', entityId: `${id}-c`, op: 'upsert', patch: { task_id: id, body: 'and a comment' }, hlc: clock.now() },
        ],
      });
      assert.deepEqual(answer.rejected.map((one: any) => [one.id, one.status, one.code]), [[`${id}-1`, 409, 'filed_at_start']]);
      assert.deepEqual([at(id), get<any>(`SELECT description FROM tasks WHERE id = ?`, id).description], ['Backlog', 'Two hours of notes']);
      const settled = answer.patched.task.find((row: any) => row.id === id);
      assert.deepEqual([settled.state_id, settled.identifier], [p.states.Backlog, get<any>(`SELECT identifier FROM tasks WHERE id = ?`, id).identifier]);
      assert.equal(get<any>(`SELECT count(*) AS n FROM comments WHERE task_id = ?`, id).n, 1);
    }
    const numbers = all<any>(`SELECT number FROM tasks WHERE project_id = ? ORDER BY number`, p.id).map((row) => row.number);
    assert.deepEqual(numbers, [1, 2], 'and the refusal costs no number');
    // What was wrong besides the column is still refused, in its own words.
    const wrong = await push(lin, `wrong-${p.key}`, { project_id: p.id, title: 'No', state_id: p.states['In Progress'], priority: 'whenever' });
    assert.match(wrong.rejected[0].reason, /priority/);
  });

  it('lets an import through: what it brings was true somewhere else', async () => {
    const p = await project();
    for (const id of Object.values(p.states)) await column(id, { needs: ['assignee'], needs_mode: 'refuse' });
    const answer = await raw(ada, `/api/workspaces/${ws}/import`, { project_id: p.id, csv: 'title,state\nOld work,Done\n', dry_run: false });
    const count = Number(get<any>(`SELECT count(*) AS n FROM tasks WHERE project_id = ?`, p.id).n);
    assert.equal(count, 1, JSON.stringify(answer.body));
  });
});

describe('a rule in front of a column that refuses', () => {
  const rule = (p: Project, definition: Partial<RuleDefinition>) => api(ada, `/api/workspaces/${ws}/rules`, {
    name: 'Rule', project_id: p.id, definition: { v: 1, if: [], options: {}, ...definition },
  });
  const runs = (id: string): any[] => all<any>(`SELECT * FROM automation_runs WHERE automation_id = ? ORDER BY created_at, rowid`, id)
    .map((row) => ({ ...row, detail: JSON.parse(row.detail ?? 'null') }));

  it('steps over the move, says why, and is not counted as broken', async () => {
    const p = await project();
    await column(p.states['In Progress'], { needs: ['assignee'], needs_mode: 'refuse' });
    const made = await rule(p, { when: { on: 'commented' }, then: [{ do: 'move', state: p.states['In Progress'] }, { do: 'priority', to: 'high' }] });
    const mine = await task(p);
    const was = at(mine.id);
    await api(ada, `/api/workspaces/${ws}/comments`, { task_id: mine.id, body: 'go' });
    assert.equal(at(mine.id), was);
    const [entry] = runs(made.id);
    assert.equal(entry.skipped, '');
    assert.deepEqual(entry.detail.skipped, [{ index: 0, why: 'needs', needs: ['assignee'] }]);
    assert.equal(get<any>(`SELECT priority FROM tasks WHERE id = ?`, mine.id).priority, 'high');
    assert.equal(get<any>(`SELECT failures FROM automations WHERE id = ?`, made.id).failures, 0);
  });

  it('is a button’s answer too, and leaves open the parts a column will not have', async () => {
    const p = await project();
    await column(p.states['In Progress'], { needs: ['due_date'], needs_mode: 'refuse' });
    const button = await rule(p, { when: { on: 'button' }, then: [{ do: 'move', state: p.states['In Progress'] }, { do: 'tell', who: [{ kind: 'user', ref: lin.id }], text: 'x' }] });
    const mine = await task(p);
    const { results } = await api(ada, `/api/rules/${button.id}/press`, { task_ids: [mine.id] });
    assert.deepEqual(results[0].outcome.detail.skipped, [{ index: 0, why: 'needs', needs: ['due_date'] }]);

    await column(p.states.Done, { needs: ['assignee'], needs_mode: 'refuse' });
    const finish = await rule(p, { when: { on: 'changed', field: 'priority' }, then: [{ do: 'finish_subtasks' }] });
    const [ready, bare] = [await task(p, { parent_id: mine.id, assignees: [lin.id] }), await task(p, { parent_id: mine.id })];
    await api(ada, `/api/tasks/${mine.id}`, { priority: 'low' }, 'PATCH');
    assert.equal(at(ready.id), 'Done');
    assert.notEqual(at(bare.id), 'Done');
    assert.equal(runs(finish.id)[0].skipped, '');
    await api(ada, `/api/tasks/${mine.id}`, { priority: 'high' }, 'PATCH');
    assert.equal(runs(finish.id)[1].detail.skipped[0].why, 'needs');
  });
});
