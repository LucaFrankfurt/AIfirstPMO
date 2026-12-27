/**
 * The rules engine, driven over the API the way people reach it.
 *
 * `automation.test.ts` is what the first engine promised. This is what it did
 * not: that a rule cannot take somebody's change down with it, feed itself,
 * switch another off, do more than its author may, or stop working without a
 * word — and then what a rule can say now.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-rules-${process.pid}`;

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { Clock, type RuleDefinition } from '@kolibri/shared';

const { server } = await import('../src/index.ts');
const { all, get, run } = await import('../src/kernel/platform/db/index.ts');
const { onCommitted } = await import('../src/kernel/write-path/repo.ts');
const { runWaits } = await import('../src/modules/automation/clock.ts');
const { sweep } = await import('../src/modules/automation/scheduler.ts');

const DAY = 86_400_000;
let base = '';
type Who = { cookie: string; id: string };
const ada: Who = { cookie: '', id: '' };
const lin: Who = { cookie: '', id: '' };
const guest: Who = { cookie: '', id: '' };
let ws = '';

async function raw(who: Who, path: string, body?: unknown, method?: string): Promise<{ status: number; body: any }> {
  const response = await fetch(`${base}${path}`, {
    method: method ?? (body !== undefined ? 'POST' : 'GET'),
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(who.cookie ? { cookie: who.cookie } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const cookie = response.headers.get('set-cookie');
  if (cookie && !who.cookie) who.cookie = cookie.split(';')[0];
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}
async function api(who: Who, path: string, body?: unknown, method?: string): Promise<any> {
  const answer = await raw(who, path, body, method);
  if (answer.status >= 400) throw new Error(`${answer.status} ${path}: ${JSON.stringify(answer.body)}`);
  return answer.body;
}

interface Project { id: string; states: Record<string, string>; labels: Record<string, string> }
let keys = 0;
async function project(extra: Record<string, unknown> = {}, who = ada): Promise<Project> {
  const row = await api(who, `/api/workspaces/${ws}/projects`, { name: `Project ${++keys}`, key: `P${keys}X`, ...extra });
  const states = await api(who, `/api/workspaces/${ws}/states?project_id=${row.id}`);
  const labels = await api(who, `/api/workspaces/${ws}/labels?project_id=${row.id}`);
  const named = (rows: any[]) => Object.fromEntries(rows.map((entry) => [entry.name, entry.id]));
  return { id: row.id, states: named(states), labels: named(labels) };
}
const task = (p: Project, body: Record<string, unknown> = {}, who = ada) => api(who, `/api/workspaces/${ws}/tasks`, { project_id: p.id, title: 'Work', ...body });
const patch = (id: string, body: unknown, who = ada) => api(who, `/api/tasks/${id}`, body, 'PATCH');
const read = (id: string): any => get(`SELECT * FROM tasks WHERE id = ?`, id);
const rule = (p: Project | null, definition: Partial<RuleDefinition>, extra: Record<string, unknown> = {}, who = ada) => api(who, `/api/workspaces/${ws}/rules`, {
  name: 'Rule', project_id: p?.id ?? null, definition: { v: 1, if: [], options: {}, ...definition }, ...extra,
});
/** A rule that is fine when it is saved and cannot do its last step when it runs. */
const broken = async (p: Project, when: RuleDefinition['when'], then: RuleDefinition['then'] = []) => {
  const made = await rule(p, { when, then: [...then, { do: 'priority', to: 'low' }] });
  run(`UPDATE automations SET definition = replace(definition, '"to":"low"', '"to":"banana"'), seq = seq + 1000000 WHERE id = ?`, made.id);
  return made;
};
const runs = (id: string): any[] => all(`SELECT * FROM automation_runs WHERE automation_id = ? ORDER BY created_at, rowid`, id)
  .map((row: any) => ({ ...row, detail: row.detail ? JSON.parse(row.detail) : null }));
const told = (who: Who, kind = 'rule') => all<any>(`SELECT * FROM notifications WHERE user_id = ? AND kind = ?`, who.id, kind);
const count = (sql: string, ...params: unknown[]) => Number(get<any>(sql, ...params).n);

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const session = await api(ada, '/api/auth/register', { email: 'ada@example.com', name: 'Ada', password: 'correct horse battery' });
  ada.id = session.user.id;
  ws = session.workspaces[0].id;
  for (const [who, name, role] of [[lin, 'Lin', 'member'], [guest, 'Gus', 'guest']] as const) {
    const invite = await api(ada, `/api/workspaces/${ws}/invites`, { role });
    who.id = (await api(who, '/api/auth/register', { email: `${name}@example.com`, name, password: 'another good pass' })).user.id;
    await api(who, `/api/invites/${invite.code}/accept`, {});
  }
});
after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});
// Each case is about its own rules: the ones every project starts with are off.
beforeEach(() => { run(`UPDATE automations SET enabled = 0`); });

describe('a rule that cannot do its job', () => {
  it('leaves the person’s change alone, says why, and tells whoever saved it', async () => {
    const open = await project();
    const secret = await project({ visibility: 'private' });
    const made = await broken(open, { on: 'entered', states: [open.states['In Review']] }, [{ do: 'task', project: secret.id, title: 'Look at {identifier}', who: [{ kind: 'lead' }] }]);

    const mine = await task(open, {}, lin);
    const answer = await raw(lin, `/api/tasks/${mine.id}`, { state_id: open.states['In Review'] }, 'PATCH');
    assert.equal(answer.status, 200, 'the card moves');
    assert.equal(read(mine.id).state_id, open.states['In Review']);
    const [entry] = runs(made.id);
    assert.equal(entry.skipped, 'failed');
    assert.match(entry.detail.error, /priority/);
    assert.equal(count(`SELECT count(*) AS n FROM tasks WHERE title LIKE 'Look at%'`), 0, 'and nothing of the rule is left half done');
    assert.equal(told(ada, 'rule_problem').length, 1);
  });

  it('is switched off after five failures in a row, and says so', async () => {
    const p = await project();
    const made = await broken(p, { on: 'commented' });
    const mine = await task(p);
    for (let n = 0; n < 6; n += 1) await api(ada, `/api/workspaces/${ws}/comments`, { task_id: mine.id, body: 'again' });
    const row: any = get(`SELECT * FROM automations WHERE id = ?`, made.id);
    assert.equal(row.enabled, 0);
    assert.equal(row.paused_reason, 'failed');
    assert.equal(runs(made.id).length, 5, 'the sixth found it off');
  });

  it('goes on with the next rule', async () => {
    const p = await project();
    await broken(p, { on: 'created' });
    const second = await rule(p, { when: { on: 'created' }, then: [{ do: 'priority', to: 'high' }] });
    const mine = await task(p);
    assert.equal(mine.priority, 'high', 'and the answer already says so');
    assert.equal(runs(second.id)[0].skipped, '');
  });
});

describe('a rule that files work somewhere else', () => {
  it('puts it in the column that project has for arrivals, unless the step names one', async () => {
    const [ideas, site] = [await project(), await project()];
    await api(ada, `/api/projects/${site.id}`, { arrival_state_id: site.states.Todo }, 'PATCH');
    const made = await rule(ideas, { when: { on: 'entered', states: [ideas.states.Done] }, then: [{ do: 'move', project: site.id }] });
    const idea = await task(ideas);
    await patch(idea.id, { state_id: ideas.states.Done });
    assert.deepEqual([read(idea.id).project_id, read(idea.id).state_id], [site.id, site.states.Todo]);

    await api(ada, `/api/automations/${made.id}`, { enabled: 0 }, 'PATCH');
    await rule(ideas, { when: { on: 'entered', states: [ideas.states.Done] }, then: [{ do: 'move', project: site.id, state: site.states.Backlog }] });
    const other = await task(ideas);
    await patch(other.id, { state_id: ideas.states.Done });
    assert.equal(read(other.id).state_id, site.states.Backlog);
  });
});

describe('a chain of rules', () => {
  it('files one checklist for one new task, not twenty-one', async () => {
    const p = await project();
    for (const asSubtasks of [1, 0]) {
      const template = await api(ada, `/api/workspaces/${ws}/templates`, {
        project_id: p.id, name: 'Kickoff', title: 'Kickoff: {identifier}', kind: 'task', subtasks: ['one', 'two', 'three'], as_subtasks: asSubtasks,
      });
      const made = await rule(p, { when: { on: 'created' }, then: [{ do: 'file', template: template.id, who: [{ kind: 'user', ref: lin.id }] }] });
      const present = count(`SELECT count(*) AS n FROM tasks`);
      await task(p);
      assert.equal(count(`SELECT count(*) AS n FROM tasks`) - present, asSubtasks ? 5 : 2);
      const filed: any = get(`SELECT * FROM tasks WHERE title LIKE 'Kickoff:%' ORDER BY rowid DESC LIMIT 1`);
      assert.equal(filed.rule_id, made.id, 'the task carries the rule that filed it');
      if (asSubtasks) {
        assert.deepEqual(all<any>(`SELECT assignees FROM tasks WHERE parent_id = ?`, filed.id).map((row) => JSON.parse(row.assignees)), [[lin.id], [lin.id], [lin.id]]);
      } else assert.match(filed.description, /- \[ \] one\n- \[ \] two/);
      await api(ada, `/api/automations/${made.id}`, { enabled: 0 }, 'PATCH');
    }
  });

  it('lets two rules work on one task, and again the next time round', async () => {
    const p = await project();
    const urgent = await rule(p, { when: { on: 'entered', states: [p.states['In Review']] }, then: [{ do: 'priority', to: 'urgent' }] });
    const says = await rule(p, { when: { on: 'entered', states: [p.states['In Review']] }, then: [{ do: 'tell', who: [{ kind: 'user', ref: lin.id }], text: '{identifier} waits' }] });
    const mine = await task(p);
    for (let round = 0; round < 2; round += 1) {
      await patch(mine.id, { state_id: p.states['In Review'], priority: 'none' });
      await patch(mine.id, { state_id: p.states['In Progress'] });
    }
    assert.deepEqual(runs(urgent.id).map((entry) => entry.skipped), ['', '']);
    assert.deepEqual(runs(says.id).map((entry) => entry.skipped), ['', '']);
  });

  it('stops two rules that push a task back and forth after one round', async () => {
    const p = await project();
    const there = await rule(p, { when: { on: 'entered', states: [p.states['In Progress']] }, then: [{ do: 'move', state: p.states['In Review'] }] });
    const back = await rule(p, { when: { on: 'entered', states: [p.states['In Review']] }, then: [{ do: 'move', state: p.states['In Progress'] }] });
    const mine = await task(p);
    await patch(mine.id, { state_id: p.states['In Progress'] });
    assert.equal(read(mine.id).state_id, p.states['In Review'], 'the first rule in the list chose the column');
    assert.deepEqual(runs(there.id).map((entry) => entry.skipped), ['']);
    assert.deepEqual(runs(back.id)[0].detail.skipped, [{ index: 0, why: 'moved' }], 'and the second says why it did not');
  });

  it('writes so much and no more', async () => {
    const p = await project();
    const parent = await task(p);
    for (let n = 0; n < 55; n += 1) await task(p, { parent_id: parent.id, title: `Part ${n}` });
    const made = await rule(p, { when: { on: 'entered', groups: ['completed'] }, then: [{ do: 'finish_subtasks' }] });
    await patch(parent.id, { state_id: p.states.Done });
    assert.equal(runs(made.id)[0].skipped, 'limit');
    assert.equal(count(`SELECT count(*) AS n FROM tasks WHERE parent_id = ? AND state_id = ?`, parent.id, p.states.Done), 0, 'all or nothing');
    assert.equal(read(parent.id).state_id, p.states.Done, 'and the person’s own change stands');
  });
});

describe('what a rule did', () => {
  it('is told, written into the history and sent on, under the rule’s name', async () => {
    const p = await project();
    const heard: any[] = [];
    onCommitted((entity, row, prior, changed, opts) => { if (entity === 'task' && row.project_id === p.id) heard.push([Object.keys(changed).sort().join(), row.priority, opts.cause?.name ?? null]); });
    await rule(p, { when: { on: 'created' }, then: [{ do: 'assign', how: 'add', who: [{ kind: 'user', ref: lin.id }] }, { do: 'priority', to: 'low' }] }, { name: 'Give it to Lin' });
    const before = told(lin, 'assigned').length;
    const mine = await task(p, { assignees: [ada.id] });
    assert.deepEqual(mine.assignees, [ada.id, lin.id], 'added, not replaced');
    assert.equal(told(lin, 'assigned').length, before + 1);
    const lines = all<any>(`SELECT verb, field, via, cause_name FROM activities WHERE task_id = ? ORDER BY rowid`, mine.id);
    assert.deepEqual(lines.map((line) => `${line.verb}:${line.field ?? ''}:${line.via ?? ''}:${line.cause_name ?? ''}`), [
      'created:::', 'updated:priority:rule:Give it to Lin', 'updated:assignees:rule:Give it to Lin',
    ].sort((a, b) => lines.findIndex((line) => a.includes(`:${line.field ?? ''}:`)) - lines.findIndex((line) => b.includes(`:${line.field ?? ''}:`))));
    assert.equal(heard.length, 2, 'the person’s write, then the rule’s');
    assert.deepEqual([heard[0][1], heard[0][2]], ['none', null]);
    assert.deepEqual([heard[1][1], heard[1][2]], ['low', 'Give it to Lin']);
  });
});

describe('who may write a rule', () => {
  it('is every member, in their projects, and never a guest', async () => {
    const p = await project();
    const definition = { when: { on: 'created' as const }, then: [{ do: 'priority' as const, to: 'low' as const }] };
    const made = await rule(p, definition, {}, lin);
    assert.equal(made.created_by, lin.id);
    assert.equal((await raw(guest, `/api/workspaces/${ws}/rules`, { name: 'x', project_id: p.id, definition: { v: 1, if: [], ...definition } })).status, 403);
    // A colleague may change it: the project's rules are the project's.
    await api(ada, `/api/rules/${made.id}`, { name: 'Ada’s now', project_id: p.id, definition: { v: 1, if: [], ...definition }, base: made.saved_at }, 'PUT');
  });

  it('may do no more than whoever saved it could', async () => {
    const open = await project();
    const secret = await project({ visibility: 'private' });
    const guarded = await project();
    await api(ada, `/api/states/${guarded.states.Done}`, { allowed_roles: ['admin'] }, 'PATCH');
    const tries: [string, Project, Partial<RuleDefinition>][] = [
      ['files into a project they cannot open', open, { when: { on: 'created' }, then: [{ do: 'task', project: secret.id, title: 'x' }] }],
      ['moves into one', open, { when: { on: 'created' }, then: [{ do: 'move', project: secret.id }] }],
      ['watches one', secret, { when: { on: 'created' }, then: [{ do: 'priority', to: 'low' }] }],
      ['moves into a column they may not use', guarded, { when: { on: 'created' }, then: [{ do: 'move', state: guarded.states.Done }] }],
      ['sets what no task can hold', open, { when: { on: 'created' }, then: [{ do: 'set', patch: { priority: 'banana' } }] }],
      ['calls another system', open, { when: { on: 'created' }, then: [{ do: 'send', hook: 'nowhere' }] }],
    ];
    for (const [what, where, definition] of tries) {
      const { status } = await raw(lin, `/api/workspaces/${ws}/rules`, { name: 'x', project_id: where.id, definition: { v: 1, if: [], ...definition } });
      assert.ok([400, 403, 404].includes(status), `${what}: ${status}`);
    }
    // And the flat columns an old client writes are asked the same.
    const old = await raw(lin, `/api/workspaces/${ws}/automations`, { name: 'x', project_id: secret.id, trigger_kind: 'task_created', action_kind: 'set_fields', action_patch: { priority: 'low' } });
    assert.equal(old.status, 404);
    assert.equal((await raw(ada, `/api/workspaces/${ws}/automations`, { name: 'x', trigger_kind: 'no_such', action_kind: 'explode' })).status, 400);
  });

  it('for the whole workspace: its author and the administrators', async () => {
    const definition = { v: 1, if: [], when: { on: 'created' }, then: [{ do: 'priority', to: 'low' }] };
    const byAda = await api(ada, `/api/workspaces/${ws}/rules`, { name: 'Everywhere', project_id: null, definition });
    assert.equal((await raw(lin, `/api/automations/${byAda.id}`, { enabled: 0 }, 'PATCH')).status, 403);
    assert.equal((await raw(lin, `/api/automations/${byAda.id}`, undefined, 'DELETE')).status, 403);
    assert.equal((await raw(lin, `/api/rules/${byAda.id}`, { name: 'Mine', project_id: null, definition, base: byAda.saved_at }, 'PUT')).status, 403);
    const byLin = await api(lin, `/api/workspaces/${ws}/rules`, { name: 'Lin’s', project_id: null, definition });
    await api(lin, `/api/automations/${byLin.id}`, { enabled: 0 }, 'PATCH');
    await api(ada, `/api/automations/${byLin.id}`, undefined, 'DELETE');
  });
});

describe('rules nobody is on record for', () => {
  it('are the old ones, and not the one a new workspace starts with', async () => {
    const asked = async () => api(ada, `/api/workspaces/${ws}/rules/unowned`);
    const [seeded] = all<any>(`SELECT * FROM automations WHERE workspace_id = ? AND project_id IS NULL ORDER BY created_at, rowid`, ws);
    assert.deepEqual([seeded.created_by, seeded.saved_by], [ada.id, ada.id], 'whoever made the workspace');
    assert.deepEqual(await asked(), []);

    run(`UPDATE automations SET created_by = NULL, saved_by = NULL WHERE id = ?`, seeded.id);
    assert.equal((await asked()).length, 1, 'one from before that was kept is shown once');
    await api(ada, `/api/workspaces/${ws}/rules/unowned`, {});
    assert.deepEqual(await asked(), []);
    assert.equal(get<any>(`SELECT created_by FROM automations WHERE id = ?`, seeded.id).created_by, ada.id);
  });
});

describe('a rule for the whole workspace', () => {
  it('stays out of a private project until somebody there lets it in, and again once it is changed', async () => {
    const secret = await project({ visibility: 'private' });
    const open = await project();
    const definition: any = { v: 1, if: [], when: { on: 'created' }, then: [{ do: 'priority', to: 'low' }] };
    const made = await rule(null, definition, {}, lin);
    assert.equal((await task(open)).priority, 'low');
    assert.equal((await task(secret)).priority, 'none');

    assert.equal((await raw(lin, `/api/projects/${secret.id}/let-in`, { rule_id: made.id, allow: true, saved_at: made.saved_at })).status, 404, 'not for somebody outside to say');
    await api(ada, `/api/projects/${secret.id}/let-in`, { rule_id: made.id, allow: true, saved_at: made.saved_at });
    assert.equal((await task(secret)).priority, 'low');

    await api(lin, `/api/rules/${made.id}`, { name: 'Changed', project_id: null, base: made.saved_at, definition: { ...definition, then: [{ do: 'priority', to: 'high' }] } }, 'PUT');
    assert.equal((await task(secret)).priority, 'none', 'what was let in was the rule as somebody had read it');
    const pulled = await api(lin, `/api/sync/pull?workspace=${ws}&since=0&knows=rules`);
    assert.ok(pulled.changes.automation.some((entry: any) => entry.id === made.id), 'Lin is sent the rule');
    assert.ok(!JSON.stringify(pulled).includes(secret.id), 'and nobody outside learns the project exists');
  });

  it('means the column and the label by name, in every project', async () => {
    const one = await project();
    const two = await project();
    const made = await rule(null, {
      when: { on: 'entered', states: [one.states['In Review']] }, if: [{ label: [one.labels.bug] }], then: [{ do: 'label', add: [one.labels.feature] }],
    });
    const mine = await task(two, { labels: [two.labels.bug] });
    await patch(mine.id, { state_id: two.states['In Review'] });
    assert.deepEqual(JSON.parse(read(mine.id).labels), [two.labels.bug, two.labels.feature]);
    const other = await task(two);
    await patch(other.id, { state_id: two.states['In Review'] });
    assert.deepEqual(runs(made.id).map((entry) => entry.skipped), ['', 'conditions']);
    assert.deepEqual(Object.keys(runs(made.id)[1].detail.missed[0]), ['label'], 'and says which condition it was');
  });
});

describe('the log', () => {
  it('shows a reader only work they may open', async () => {
    const secret = await project({ visibility: 'private' });
    const made = await rule(null, { when: { on: 'created' }, then: [{ do: 'priority', to: 'low' }] });
    await api(ada, `/api/projects/${secret.id}/let-in`, { rule_id: made.id, allow: true, saved_at: made.saved_at });
    await task(secret, { title: 'Terminate the contract' });
    for (const path of [`/api/automations/${made.id}/runs`, `/api/workspaces/${ws}/rule-runs`]) {
      assert.ok(JSON.stringify(await api(ada, path)).includes('Terminate'));
      const theirs = await api(lin, path);
      assert.ok(theirs.length, 'that the rule ran is no secret');
      assert.ok(!JSON.stringify(theirs).includes('Terminate'));
    }
  });
});

describe('what sets a rule off', () => {
  const says = (text: string) => [{ do: 'tell' as const, who: [{ kind: 'user' as const, ref: lin.id }], text }];
  const heard = (text: string) => told(lin).filter((row) => row.title === text).length;

  it('hears each kind of change once', async () => {
    const p = await project();
    const from = await project();
    const triggers: [string, RuleDefinition['when']][] = [
      ['created', { on: 'created' }], ['entered', { on: 'entered', groups: ['started'] }], ['back', { on: 'sent_back' }], ['arrived', { on: 'arrived' }],
      ['assigned', { on: 'assigned' }], ['unassigned', { on: 'unassigned' }], ['urgent', { on: 'changed', field: 'priority', to: ['urgent'] }],
      ['labelled', { on: 'changed', field: 'labels', to: [p.labels.bug] }], ['commented', { on: 'commented' }],
    ];
    for (const [name, when] of triggers) await rule(p, { when, then: says(`${name} {title}`) });
    const mine = await task(p, { title: 'A' });
    await patch(mine.id, { state_id: p.states['In Progress'] });
    await patch(mine.id, { state_id: p.states['In Review'] });
    await patch(mine.id, { state_id: p.states['In Progress'] }, lin);
    await patch(mine.id, { assignees: [lin.id] });
    await patch(mine.id, { assignees: [] });
    await patch(mine.id, { priority: 'high' });
    await patch(mine.id, { priority: 'urgent' });
    await patch(mine.id, { labels: [p.labels.feature] });
    await patch(mine.id, { labels: [p.labels.feature, p.labels.bug] });
    await api(ada, `/api/workspaces/${ws}/comments`, { task_id: mine.id, body: 'hm' });
    const moved = await task(from, { title: 'B' });
    await patch(moved.id, { project_id: p.id });
    for (const name of ['created', 'entered', 'back', 'assigned', 'unassigned', 'urgent', 'labelled', 'commented']) assert.equal(heard(`${name} A`), 1, name);
    assert.deepEqual([heard('arrived B'), heard('created B')], [1, 0]);
  });

  it('counts work created in a column as entering it', async () => {
    const p = await project();
    await rule(p, { when: { on: 'entered', states: [p.states['In Progress']] }, if: [{ assignee: [''] }], then: [{ do: 'assign', how: 'if_nobody', who: [{ kind: 'actor' }] }] });
    assert.deepEqual((await task(p, { state_id: p.states['In Progress'] }, lin)).assignees, [lin.id]);
    assert.deepEqual((await task(p, { state_id: p.states['In Progress'], assignees: [ada.id] }, lin)).assignees, [ada.id]);
  });

  it('counts work created with a value as becoming that value, and as no change where none is named', async () => {
    const p = await project();
    const cycle = await api(ada, `/api/workspaces/${ws}/cycles`, { project_id: p.id, name: 'Sprint', start_date: '2026-01-01', end_date: '2026-01-14' });
    await rule(p, { when: { on: 'changed', field: 'priority', to: ['urgent'] }, then: says('urgent {title}') });
    // In a rule for every project a label stands for its name, here as well.
    await rule(null, { when: { on: 'changed', field: 'labels', to: [(await project()).labels.bug] }, then: says('labelled {title}') });
    await rule(p, { when: { on: 'changed', field: 'cycle_id', to: [cycle.id] }, then: says('planned {title}') });
    await rule(p, { when: { on: 'changed', field: 'priority', to: ['none'] }, then: says('lost {title}') });
    const any = await rule(p, { when: { on: 'changed', field: 'priority' }, then: says('any {title}') });
    await rule(p, { when: { on: 'changed', field: 'estimate' }, then: says('estimated {title}') });
    const all = (title: string) => ['urgent', 'labelled', 'planned', 'lost', 'any', 'estimated'].filter((word) => heard(`${word} ${title}`));

    await task(p, { title: 'Payment fails', priority: 'urgent', labels: [p.labels.feature, p.labels.bug], cycle_id: cycle.id, estimate: 3 }, lin);
    assert.deepEqual(all('Payment fails'), ['urgent', 'labelled', 'planned']);
    assert.equal(heard('urgent Payment fails'), 1);
    const plain = await task(p, { title: 'Plain' });
    assert.deepEqual(all('Plain'), []);
    assert.equal(runs(any.id).length, 0, 'creating a task is no change of its priority');
    await patch(plain.id, { priority: 'urgent' });
    await patch(plain.id, { priority: 'none' });
    assert.deepEqual(all('Plain'), ['urgent', 'lost', 'any']);
  });

  it('counts it for what a rule files from a template, and not for a copy or a table read in', async () => {
    const p = await project();
    const bug = await api(ada, `/api/workspaces/${ws}/templates`, { project_id: p.id, name: 'Bug', title: 'Look into {identifier}', kind: 'task', priority: 'urgent' });
    const urgent = await rule(p, { when: { on: 'changed', field: 'priority', to: ['urgent'] }, then: [{ do: 'assign', how: 'add', who: [{ kind: 'user', ref: lin.id }] }] });
    await rule(p, { when: { on: 'commented' }, then: [{ do: 'file', template: bug.id, who: [{ kind: 'user', ref: ada.id }] }] });
    const first = await task(p, { title: 'First' });
    await api(ada, `/api/workspaces/${ws}/comments`, { task_id: first.id, body: 'hm' });
    const filed = get<any>(`SELECT * FROM tasks WHERE project_id = ? AND title LIKE 'Look into%'`, p.id);
    assert.deepEqual(JSON.parse(filed.assignees).sort(), [ada.id, lin.id].sort());
    assert.equal(runs(urgent.id).length, 1);

    const wide = await rule(null, { when: { on: 'changed', field: 'priority', to: ['urgent'] }, then: [{ do: 'archive' }] });
    await api(ada, `/api/workspaces/${ws}/projects/${p.id}/copy`, { name: 'Copy', include: { tasks: true } });
    await api(ada, `/api/workspaces/${ws}/import`, { project_id: p.id, csv: 'Title,Priority\nFrom a table,urgent\n', dry_run: false });
    assert.equal(get<any>(`SELECT priority FROM tasks WHERE title = 'From a table'`).priority, 'urgent');
    assert.deepEqual([runs(wide.id).length, runs(urgent.id).length], [0, 1]);
  });

  it('hears a parent’s last part and a blocker’s end', async () => {
    const p = await project();
    await rule(p, { when: { on: 'subtasks_done' }, then: [{ do: 'move', state: p.states['In Review'] }] });
    await rule(p, { when: { on: 'unblocked' }, then: says('free {title}') });
    const parent = await task(p, { title: 'Parent' });
    const parts = [await task(p, { parent_id: parent.id }), await task(p, { parent_id: parent.id })];
    await patch(parts[0].id, { state_id: p.states.Done });
    assert.notEqual(read(parent.id).state_id, p.states['In Review']);
    await patch(parts[1].id, { state_id: p.states.Cancelled ?? p.states.Done });
    assert.equal(read(parent.id).state_id, p.states['In Review']);

    const waiting = await task(p, { title: 'Waiting' });
    const blockers = [await task(p), await task(p)];
    await api(ada, `/api/workspaces/${ws}/relations`, { task_id: blockers[0].id, related_task_id: waiting.id, kind: 'blocks' });
    await api(ada, `/api/workspaces/${ws}/relations`, { task_id: waiting.id, related_task_id: blockers[1].id, kind: 'blocked_by' });
    await patch(blockers[0].id, { state_id: p.states.Done });
    assert.equal(heard('free Waiting'), 0);
    await patch(blockers[1].id, { state_id: p.states.Done });
    assert.equal(heard('free Waiting'), 1);
  });

  it('takes one sitting at a page as one edit', async () => {
    const p = await project();
    const made = await rule(p, { when: { on: 'page_edited' }, then: says('page {title}') });
    const page = await api(ada, `/api/workspaces/${ws}/pages`, { project_id: p.id, title: 'Handbook', content: 'a' });
    for (const content of ['ab', 'abc', 'abcd']) await api(ada, `/api/pages/${page.id}`, { content }, 'PATCH');
    assert.equal(runWaits(), 0, 'not while somebody is still writing');
    assert.equal(runWaits(Date.now() + 11 * 60_000), 1);
    assert.equal(heard('page Handbook'), 1);
    assert.equal(runs(made.id)[0].page_id, page.id);
    // A page only its author may read stays out of what the team's rules say.
    const own = await api(ada, `/api/workspaces/${ws}/pages`, { project_id: p.id, title: 'My notes', content: 'a', access: 'private' });
    await api(ada, `/api/pages/${own.id}`, { content: 'ab' }, 'PATCH');
    assert.equal(runWaits(Date.now() + 11 * 60_000), 0);
    // The pair that once made every page in its project impossible to save.
    const { status } = await raw(ada, `/api/workspaces/${ws}/rules`, { name: 'x', project_id: p.id, definition: { v: 1, if: [], when: { on: 'page_edited' }, then: [{ do: 'priority', to: 'low' }] } });
    assert.equal(status, 400);
  });

  it('does not hear an import', async () => {
    const p = await project();
    const made = await rule(p, { when: { on: 'created' }, then: [{ do: 'priority', to: 'urgent' }] });
    await api(ada, `/api/workspaces/${ws}/import`, { project_id: p.id, csv: 'Title\nOne\nTwo\n', dry_run: false });
    assert.equal(count(`SELECT count(*) AS n FROM tasks WHERE project_id = ?`, p.id), 2);
    assert.equal(runs(made.id).length, 0);
  });
});

describe('a clock', () => {
  const says = [{ do: 'tell' as const, who: [{ kind: 'responsible' as const }], text: '{identifier} {days}' }];

  it('finds what has waited, once per stay, and stays quiet about what was there before', async () => {
    const p = await project();
    await api(ada, `/api/projects/${p.id}`, { lead_id: lin.id }, 'PATCH');
    const old = await task(p, { state_id: p.states['In Review'] });
    run(`UPDATE tasks SET state_since = ? WHERE id = ?`, Date.now() - 9 * DAY, old.id);
    const when = { on: 'waiting' as const, states: [p.states['In Review']], days: 3 };
    const tried = await api(ada, `/api/workspaces/${ws}/rules/try`, { project_id: p.id, definition: { v: 1, if: [], when, then: says } });
    assert.equal(tried.present.count, 1, 'the editor can say how many match already');
    await rule(p, { when, then: says });
    sweep();
    assert.equal(told(lin).filter((row) => row.task_id === old.id).length, 0, 'switched on from today');

    const fresh = await task(p, { state_id: p.states['In Review'] });
    sweep();
    assert.equal(told(lin).filter((row) => row.task_id === fresh.id).length, 0);
    for (let hour = 0; hour < 3; hour += 1) sweep(Date.now() + 3 * DAY + hour * 3_600_000);
    const [notice, ...more] = told(lin).filter((row) => row.task_id === fresh.id);
    assert.equal(notice.title, `${fresh.identifier} 3`, 'the lead, because nobody is on it');
    assert.equal(more.length, 0);

    // Out by a slip and put back at once, it has been there all along.
    await patch(fresh.id, { state_id: p.states['In Progress'] });
    await patch(fresh.id, { state_id: p.states['In Review'] });
    sweep(Date.now() + 4 * DAY);
    assert.equal(told(lin).filter((row) => row.task_id === fresh.id).length, 1);
    // Away for an hour and back again is a new stay.
    await patch(fresh.id, { state_id: p.states['In Progress'] });
    run(`UPDATE activities SET created_at = created_at - 3600000 WHERE task_id = ?`, fresh.id);
    await patch(fresh.id, { state_id: p.states['In Review'] });
    sweep(Date.now() + 4 * DAY);
    assert.equal(told(lin).filter((row) => row.task_id === fresh.id).length, 2);
  });

  it('includes them when it is asked to', async () => {
    const p = await project();
    const old = await task(p, { assignees: [lin.id] });
    run(`UPDATE tasks SET touched_at = ? WHERE id = ?`, Date.now() - 20 * DAY, old.id);
    await rule(p, { when: { on: 'quiet', days: 14 }, then: says }, { include_present: true });
    sweep();
    assert.equal(told(lin).filter((row) => row.task_id === old.id).length, 1);
    // A rule's own touch is not somebody's.
    assert.ok(Date.now() - read(old.id).touched_at > 19 * DAY);
  });

  it('is not stopped by one bad task, and never files its neighbours twice', async () => {
    const p = await project();
    const due = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);
    const made = await rule(p, { when: { on: 'due', days: 2 }, then: [{ do: 'task', title: 'Chase {identifier}' }] });
    const other = await rule(p, { when: { on: 'due', days: 1 }, then: says });
    const [good, bad] = [await task(p, { due_date: due(-3), assignees: [lin.id] }), await task(p, { due_date: due(-3), assignees: [lin.id] })];
    run(`CREATE TRIGGER bad_task BEFORE INSERT ON tasks WHEN NEW.title = 'Chase ${bad.identifier}' BEGIN SELECT RAISE(ABORT, 'no'); END`);
    try { for (let hour = 0; hour < 4; hour += 1) sweep(Date.now() + hour * 3_600_000); } finally { run(`DROP TRIGGER bad_task`); }
    assert.equal(count(`SELECT count(*) AS n FROM tasks WHERE title = ?`, `Chase ${good.identifier}`), 1);
    assert.deepEqual(runs(made.id).map((entry) => entry.skipped).sort(), ['', 'failed']);
    assert.equal(runs(other.id).filter((entry) => entry.skipped === '').length, 2, 'and the rule after it ran');
  });
});

describe('saving', () => {
  it('refuses to write over somebody else’s newer version, and says what it is', async () => {
    const p = await project();
    const definition: any = { v: 1, if: [], when: { on: 'created' }, then: [{ do: 'priority', to: 'low' }] };
    const made = await rule(p, definition);
    await api(lin, `/api/rules/${made.id}`, { name: 'Lin’s', project_id: p.id, definition, base: made.saved_at }, 'PUT');
    const late = await raw(ada, `/api/rules/${made.id}`, { name: 'Ada’s', project_id: p.id, definition, base: made.saved_at }, 'PUT');
    assert.equal(late.status, 409);
    assert.equal(late.body.rule.name, 'Lin’s');
  });

  it('names every problem and where it is', async () => {
    const p = await project();
    const { status, body } = await raw(ada, `/api/workspaces/${ws}/rules`, {
      name: 'x', project_id: p.id,
      definition: { v: 1, when: { on: 'entered' }, if: [{ label: ['gone'] }], then: [{ do: 'tell', who: [], text: 'Hi {nmae}' }, { do: 'move' }] },
    });
    assert.equal(status, 400);
    assert.deepEqual(body.problems.map((entry: any) => `${entry.at}:${entry.code}`), ['when:state_needed', '0:people_needed', '0:placeholder', '1:nothing', 'if:foreign']);
  });

  it('cannot be undone by an old app writing the old columns', async () => {
    const p = await project();
    const made = await rule(p, { when: { on: 'created' }, then: [{ do: 'priority', to: 'low' }] });
    assert.equal((await raw(ada, `/api/automations/${made.id}`, { trigger_kind: 'comment_added', template_id: 'x' }, 'PATCH')).status, 400);
    await api(ada, `/api/automations/${made.id}`, { name: 'Renamed', enabled: 0 }, 'PATCH');
  });

  it('keeps what a rule said before, and brings a deleted one back', async () => {
    const p = await project();
    const made = await rule(p, { when: { on: 'created' }, then: [{ do: 'priority', to: 'low' }] }, { name: 'First' });
    await api(ada, `/api/rules/${made.id}`, { name: 'Second', project_id: p.id, base: made.saved_at, definition: { v: 1, if: [], when: { on: 'created' }, then: [{ do: 'priority', to: 'high' }] } }, 'PUT');
    await api(lin, `/api/automations/${made.id}`, undefined, 'DELETE');
    const versions = await api(ada, `/api/rules/${made.id}/versions`);
    assert.deepEqual(versions.map((entry: any) => [entry.what, entry.actor_id === lin.id]), [['deleted', true], ['saved', false], ['saved', false]]);
    assert.ok((await api(ada, `/api/workspaces/${ws}/rules/deleted`)).some((row: any) => row.id === made.id && row.deleted_by === lin.id));
    const back = await api(ada, `/api/rules/${made.id}/versions/${versions[2].id}/restore`, {});
    assert.deepEqual([back.name, back.deleted_at], ['First', null]);
    assert.equal((await task(p)).priority, 'low');
  });
});

describe('trying a rule', () => {
  it('shows what it would do and leaves no trace', async () => {
    const p = await project();
    const mine = await task(p, { title: '[bug] Login fails' });
    const seq = count(`SELECT value AS n FROM counters WHERE name = 'seq'`);
    const notices = count(`SELECT count(*) AS n FROM notifications`);
    const definition = {
      v: 1, when: { on: 'created' }, if: [{ priority: ['none'], label: [p.labels.feature] }], then: [{ do: 'label_prefix' }],
    };
    const no = await api(ada, `/api/workspaces/${ws}/rules/try`, { project_id: p.id, task_id: mine.id, definition });
    assert.deepEqual(no.checks[0].map((entry: any) => entry.ok), [true, false]);
    assert.equal(no.outcome.skipped, 'conditions');
    const yes = await api(ada, `/api/workspaces/${ws}/rules/try`, {
      project_id: p.id, task_id: mine.id, definition: { ...definition, if: [], then: [...definition.then, { do: 'tell', who: [{ kind: 'user', ref: lin.id }], text: 'x' }] },
    });
    assert.deepEqual(yes.outcome.detail.changed.map((entry: any) => [entry.field, entry.to]), [['title', 'Login fails'], ['labels', [p.labels.bug]]]);
    assert.deepEqual(yes.outcome.detail.told, [lin.id]);
    assert.equal(read(mine.id).title, '[bug] Login fails');
    assert.equal(count(`SELECT value AS n FROM counters WHERE name = 'seq'`), seq);
    assert.equal(count(`SELECT count(*) AS n FROM notifications`), notices);
  });
});

describe('a button', () => {
  it('works as the person who presses it, with their rights, and says so', async () => {
    const ideas = await project();
    const product = await project();
    const made = await rule(ideas, {
      when: { on: 'button', ask: [{ id: 'who', kind: 'person', label: 'Who takes it?' }] },
      then: [
        { do: 'move', project: product.id, state: product.states.Backlog }, { do: 'assign', how: 'add', who: [{ kind: 'answer', ref: 'who' }] },
        { do: 'label_prefix' }, { do: 'comment', text: 'For {who}' },
      ],
    }, { name: 'Accept' });
    const idea = await task(ideas, { title: '[feature] Stamp cards', state_id: ideas.states['In Review'] });
    const { results } = await api(lin, `/api/rules/${made.id}/press`, { task_ids: [idea.id], answers: { who: ada.id } });
    assert.equal(results[0].outcome.skipped, '');
    const now = read(idea.id);
    assert.deepEqual([now.project_id, now.state_id, now.title, JSON.parse(now.assignees), JSON.parse(now.labels)],
      [product.id, product.states.Backlog, 'Stamp cards', [ada.id], [product.labels.feature]]);
    const line: any = get(`SELECT * FROM activities WHERE task_id = ? AND field = 'project_id'`, idea.id);
    assert.deepEqual([line.actor_id, line.via, line.cause_name], [lin.id, 'button', 'Accept']);
    assert.equal(get<any>(`SELECT body FROM comments WHERE task_id = ?`, idea.id).body, 'For Ada');

    // Nobody can be handed a right by a button.
    await api(ada, `/api/states/${product.states.Done}`, { allowed_roles: ['admin'] }, 'PATCH');
    const finish = await rule(product, { when: { on: 'button' }, then: [{ do: 'priority', to: 'low' }, { do: 'move', state: product.states.Done }] }, { name: 'Finish' });
    const refused = await api(lin, `/api/rules/${finish.id}/press`, { task_ids: [idea.id] });
    assert.equal(refused.results[0].outcome.skipped, 'failed');
    assert.notEqual(read(idea.id).priority, 'low', 'and nothing is half done');
    assert.equal(get<any>(`SELECT enabled FROM automations WHERE id = ?`, finish.id).enabled, 1, 'which is no fault of the button');
  });
});

describe('something a rule needs is deleted', () => {
  it('switches it off with the reason and tells its author; one for every project goes on by name', async () => {
    const p = await project();
    await project();
    const own = await rule(p, { when: { on: 'entered', states: [p.states['In Review']] }, then: [{ do: 'priority', to: 'low' }] }, {}, lin);
    const wide = await rule(null, { when: { on: 'entered', states: [p.states['In Review']] }, then: [{ do: 'priority', to: 'low' }] });
    await api(ada, `/api/states/${p.states['In Review']}`, undefined, 'DELETE');
    const row: any = get(`SELECT * FROM automations WHERE id = ?`, own.id);
    assert.deepEqual([row.enabled, row.paused_reason], [0, 'gone:state:In Review']);
    assert.ok(told(lin, 'rule_problem').some((notice) => notice.body === 'In Review'));
    assert.equal(get<any>(`SELECT enabled FROM automations WHERE id = ?`, wide.id).enabled, 1);
  });
});

describe('sending', () => {
  it('goes out after the save, once, and only for administrators’ rules', async () => {
    const p = await project();
    const hook = await api(ada, `/api/workspaces/${ws}/webhooks`, { name: 'Slack', url: 'http://127.0.0.1:9/x', events: '', direction: 'out', format: 'slack' });
    const definition = { when: { on: 'changed', field: 'priority', to: ['urgent'] }, then: [{ do: 'send', hook: hook.id, text: 'Urgent: {title}' }] } as Partial<RuleDefinition>;
    await assert.rejects(rule(p, definition, {}, lin), /administrator|40[03]/);
    const made = await rule(p, definition);
    const mine = await task(p, { title: 'Till is down' });
    await patch(mine.id, { priority: 'urgent' });
    // Read off the queue the hook's own events wait in: it is the same way out.
    const sent = all<any>(`SELECT event, subject, body, chain_id FROM webhook_deliveries WHERE webhook_id = ?`, hook.id);
    assert.deepEqual(sent.map((row) => [row.event, row.subject, JSON.parse(row.body).text]), [['rule.sent', `${mine.identifier} Till is down`, 'Urgent: Till is down']]);
    assert.equal(sent[0].chain_id, runs(made.id)[0].chain_id, 'and says which run of rules it is from');
  });
});

describe('an app that does not know rules yet', () => {
  it('is shown them as gone, and keeps everything else', async () => {
    const p = await project();
    const made = await rule(p, { when: { on: 'created' }, then: [{ do: 'priority', to: 'low' }] });
    const pull = async (knows: string) => (await api(ada, `/api/sync/pull?workspace=${ws}&since=0${knows}`)).changes.automation;
    const [old, now] = [await pull(''), await pull('&knows=rules')];
    assert.equal(old.length, now.length);
    const mine = (rows: any[]) => rows.find((row) => row.id === made.id);
    assert.ok(mine(old).deleted_at && mine(old).definition === undefined);
    assert.deepEqual([mine(now).deleted_at, mine(now).definition.when.on], [null, 'created']);
    const template = await api(ada, `/api/workspaces/${ws}/templates`, { project_id: p.id, name: 'Old', title: 'Old', kind: 'task' });
    const flat = await api(ada, `/api/workspaces/${ws}/automations`, { project_id: p.id, name: 'Old', trigger_kind: 'task_created', template_id: template.id, recipients: [{ kind: 'lead' }] });
    const [before, after] = [await pull(''), await pull('&knows=rules')];
    const legacy = after.find((row: any) => row.id === flat.id);
    assert.equal(legacy.deleted_at, null, 'one it could have written it is shown');
    assert.deepEqual(before.find((row: any) => row.id === legacy.id), legacy);
  });

  it('says which button a change made offline came from', async () => {
    const p = await project();
    const made = await rule(p, { when: { on: 'button' }, then: [{ do: 'priority', to: 'high' }] }, { name: 'Hurry' });
    const mine = await task(p);
    await api(lin, '/api/sync/push', {
      workspaceId: ws, clientId: 'phone', mutations: [{ id: 'm1', entity: 'task', entityId: mine.id, op: 'upsert', patch: { priority: 'high' }, hlc: new Clock('phone').now(), button: made.id }],
    }).then((answer) => assert.deepEqual(answer.rejected, []));
    const line: any = get(`SELECT * FROM activities WHERE task_id = ? AND field = 'priority'`, mine.id);
    assert.deepEqual([line.actor_id, line.via, line.cause_name], [lin.id, 'button', 'Hurry']);
    assert.deepEqual(runs(made.id).map((entry) => [entry.skipped, entry.actor_id, entry.detail.changed]), [['', lin.id, [{ field: 'priority', from: 'none', to: 'high' }]]]);
  });
});

describe('where a rule’s message goes', () => {
  const channels = (text: string) => { const row = told(lin).find((entry) => entry.title === text); return row ? JSON.parse(row.channels) : null; };
  it('is the project’s to say, and somebody’s own “off” comes first', async () => {
    const p = await project();
    await rule(p, { when: { on: 'created' }, then: [{ do: 'tell', who: [{ kind: 'user', ref: lin.id }], text: 'new {title}' }] });
    await task(p, { title: 'one' });
    assert.deepEqual(channels('new one'), ['inbox', 'telegram'], 'until somebody decides');
    await api(ada, `/api/projects/${p.id}`, { rule_channels: ['inbox', 'push', 'email'] }, 'PATCH');
    await task(p, { title: 'two' });
    assert.deepEqual(channels('new two'), ['inbox', 'push', 'email']);
    await api(lin, '/api/me', { rule_prefs: 'inbox' }, 'PATCH');
    await task(p, { title: 'three' });
    assert.deepEqual(channels('new three'), ['inbox']);
    await api(lin, '/api/me', { rule_prefs: 'off' }, 'PATCH');
    await task(p, { title: 'four' });
    assert.equal(channels('new four'), null);
    assert.equal((await api(lin, '/api/me/rule-messages')).preference, 'off');
    await api(lin, '/api/me', { rule_prefs: 'project' }, 'PATCH');
  });
});
