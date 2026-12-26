/**
 * Rules that broke, ran twice, never ran, or did more than they may.
 *
 * Found by somebody who went looking, each with the smallest case that showed
 * it, and kept with the letters of that review. `rules.test.ts` says what a
 * rule does; this says what it does when something around it is not as usual.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Clock } from '@kolibri/shared';
import { ada, all, api, count, DAY, get, input, lin, patch, place, project, raw, read, row, rule, run, runs, task, template, told } from './rules-kit.ts';

const { sweep } = await import('../src/modules/automation/scheduler.ts');
const { runClock } = await import('../src/modules/automation/clock.ts');
const day = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);
const low = [{ do: 'priority', to: 'low' }];

describe('a malformed definition', () => {
  it('E1 is refused, or at least stops nobody’s work', async () => {
    const p = await project();
    const mine = await task(p);
    const saved = await raw(lin, `/api/workspaces/${place.ws}/rules`, input(null, { when: { on: 'changed', field: 'priority', to: 'urgent' }, then: low }));
    const first = await raw(ada, `/api/tasks/${mine.id}`, { priority: 'high' }, 'PATCH');
    run(`UPDATE automations SET enabled = 0`);
    const other = await raw(lin, `/api/workspaces/${place.ws}/rules`, input(null, { when: { on: 'entered', groups: { length: 1 } }, then: low }));
    const second = await raw(ada, `/api/tasks/${mine.id}`, { state_id: p.states.Done }, 'PATCH');
    assert.deepEqual([first.status, second.status], [200, 200], `rules saved: ${saved.status}, ${other.status}; Ada’s own changes: ${JSON.stringify(first.body).slice(0, 90)} / ${JSON.stringify(second.body).slice(0, 90)}`);
  });
  it('E2 does not stop every other clock', async () => {
    const p = await project();
    await raw(lin, `/api/workspaces/${place.ws}/rules`, input(null, { when: { on: 'waiting', groups: { length: 1 }, days: 1 }, then: low }, { include_present: true }));
    const good = await rule(p, { when: { on: 'due', days: 0 }, then: low }, { include_present: true });
    const mine = await task(p, { due_date: day(-2) });
    run(`UPDATE tasks SET state_since = 1 WHERE id = ?`, mine.id);
    assert.doesNotThrow(() => runClock());
    assert.equal(runs(good.id).length, 1);
  });
  it('E3 a priority no task can hold is refused when it is saved', async () => {
    const p = await project();
    assert.ok((await raw(ada, `/api/workspaces/${place.ws}/rules`, input(p, { when: { on: 'created' }, then: [{ do: 'priority', to: 'banana' }] }))).status === 400);
  });
});

describe('role columns', () => {
  it('E4 an administrator’s rule moves work into a column for administrators', async () => {
    const p = await project();
    await api(ada, `/api/states/${p.states.Done}`, { allowed_roles: ['admin'] }, 'PATCH');
    const made = await rule(p, { when: { on: 'created' }, then: [{ do: 'move', state: p.states.Done }] });
    const mine = await task(p);
    assert.equal(read(mine.id).state_id, p.states.Done, `saved_role is ${JSON.stringify(row(made.id).saved_role)}; ${JSON.stringify(runs(made.id)[0].detail)}`);
  });
  it('E5 saving a rule forgets the failures of the one before', async () => {
    const p = await project();
    const made = await rule(p, { when: { on: 'commented' }, then: low });
    run(`UPDATE automations SET failures = 5, enabled = 0, paused_reason = 'failed' WHERE id = ?`, made.id);
    await api(ada, `/api/rules/${made.id}`, input(p, { when: { on: 'commented' }, then: low }, { base: made.saved_at, enabled: true }), 'PUT');
    assert.equal(row(made.id).failures, 0);
  });
});

describe('something a condition needs is deleted', () => {
  it('E6 a rule for one customer does not become a rule for everybody', async () => {
    const p = await project();
    const field = await api(ada, `/api/workspaces/${place.ws}/fields`, { project_id: p.id, name: 'Customer', kind: 'text' });
    const made = await rule(p, { when: { on: 'changed', field: 'priority' }, if: [{ field: { [field.id]: ['ACME'] } }], then: [{ do: 'archive' }] });
    const mine = await task(p);
    await patch(mine.id, { priority: 'high' });
    assert.equal(read(mine.id).archived, 0);
    await api(ada, `/api/fields/${field.id}`, undefined, 'DELETE');
    await patch(mine.id, { priority: 'urgent' });
    assert.deepEqual([read(mine.id).archived, row(made.id).enabled], [0, 0], 'archived, enabled');
  });
  it('E7 a workspace rule notices that the project its column was in has gone', async () => {
    const p = await project();
    await project();
    const state = await api(ada, `/api/workspaces/${place.ws}/states`, { project_id: p.id, name: 'Only here', group_key: 'started', sort_order: 'W' });
    const made = await rule(null, { when: { on: 'entered', states: [state.id] }, then: low });
    await api(ada, `/api/projects/${p.id}`, undefined, 'DELETE');
    assert.deepEqual([row(made.id).enabled, row(made.id).paused_reason], [0, 'gone:state:Only here']);
  });
});

describe('a clock', () => {
  it('E8 gets past a hundred tasks its conditions do not want', async () => {
    const p = await project();
    for (let n = 0; n < 100; n += 1) await task(p, { due_date: day(-30) });
    const wanted = await task(p, { due_date: day(-5), priority: 'urgent' });
    const made = await rule(p, { when: { on: 'due', days: 3 }, if: [{ priority: ['urgent'] }], then: [{ do: 'archive' }] }, { include_present: true });
    for (let hour = 0; hour < 5; hour += 1) sweep(Date.now() + hour * 3_600_000);
    assert.equal(read(wanted.id).archived, 1, `five sweeps, ${runs(made.id).length} runs`);
  });
  it('E9 still does what it was asked to after somebody renames it', async () => {
    const p = await project();
    const old = await task(p, { due_date: day(-5) });
    const made = await rule(p, { when: { on: 'due', days: 3 }, then: [{ do: 'archive' }] }, { include_present: true });
    await api(ada, `/api/automations/${made.id}`, { name: 'Better name' }, 'PATCH');
    sweep();
    assert.equal(read(old.id).archived, 1, `marks: ${JSON.stringify(all(`SELECT mark FROM rule_marks WHERE rule_id = ?`, made.id))}`);
  });
  it('E10 counts days as the task’s own calendar does, in the trigger and in the step', async () => {
    const p = await project();
    run(`UPDATE users SET timezone = 'Pacific/Kiritimati' WHERE id = ?`, lin.id);
    try {
      const noon = Date.parse('2027-03-10T12:00:00Z');
      const mine = await task(p, { due_date: '2027-03-11', assignees: [lin.id] });
      await rule(p, { when: { on: 'due', days: 0 }, then: [{ do: 'due', in_days: 1 }] });
      const { mock } = await import('node:test');
      mock.timers.enable({ apis: ['Date'], now: noon });
      try { runClock(noon); } finally { mock.timers.reset(); }
      assert.equal(read(mine.id).due_date, '2027-03-12', 'it is the 11th for whoever has the task: a day later is the 12th');
    } finally { run(`UPDATE users SET timezone = NULL WHERE id = ?`, lin.id); }
  });
});

describe('a chain', () => {
  it('E11 writes no more than fifty rows, a template’s parts included', async () => {
    const p = await project();
    await api(ada, `/api/projects/${p.id}`, { lead_id: ada.id }, 'PATCH');
    const big = await template({ project_id: p.id, title: 'Big', subtasks: Array.from({ length: 200 }, (_, n) => `Part ${n}`), as_subtasks: 1 });
    await rule(p, { when: { on: 'created' }, then: [{ do: 'file', template: big.id, who: [{ kind: 'user', ref: ada.id }, { kind: 'user', ref: lin.id }], each: true }] });
    const before = count(`SELECT count(*) AS n FROM tasks`);
    await task(p);
    const written = count(`SELECT count(*) AS n FROM tasks`) - before - 1;
    assert.ok(written <= 50, `one new task, ${written} more written`);
  });
  it('E12 a rule that failed has moved nothing, so the next one still may', async () => {
    const p = await project();
    const broken = await rule(p, { when: { on: 'created' }, then: [{ do: 'move', state: p.states['In Progress'] }, { do: 'task', title: 'x' }] });
    const next = await rule(p, { when: { on: 'created' }, then: [{ do: 'move', state: p.states['In Review'] }] });
    run(`CREATE TRIGGER no_x BEFORE INSERT ON tasks WHEN NEW.title = 'x' BEGIN SELECT RAISE(ABORT, 'no'); END`);
    try {
      const mine = await task(p);
      assert.equal(runs(broken.id)[0].skipped, 'failed');
      assert.equal(read(mine.id).state_id, p.states['In Review'], JSON.stringify(runs(next.id)[0].detail));
    } finally { run(`DROP TRIGGER no_x`); }
  });
  it('E13 moves a sub-task once: with its parent, and not on from there', async () => {
    const [a, b, c] = [await project(), await project(), await project()];
    const parent = await task(a);
    const child = await task(a, { parent_id: parent.id });
    await rule(a, { when: { on: 'entered', states: [a.states['In Review']] }, then: [{ do: 'move', project: b.id }] });
    await rule(b, { when: { on: 'arrived' }, then: [{ do: 'move', project: c.id }] });
    await patch(parent.id, { state_id: a.states['In Review'] });
    assert.deepEqual([read(parent.id).project_id === b.id, read(child.id).project_id === b.id], [true, true], `the child was moved ${count(`SELECT count(*) AS n FROM activities WHERE task_id = ? AND field = 'project_id'`, child.id)} times, and is ${read(child.id).project_id === c.id ? 'in the third project without its parent' : 'elsewhere'}`);
  });
  it('E14 one moved task is one arrival, however many parts it has', async () => {
    const [a, b] = [await project(), await project()];
    const parent = await task(a);
    for (let n = 0; n < 4; n += 1) await task(a, { parent_id: parent.id, title: `Part ${n}` });
    const made = await rule(b, { when: { on: 'arrived' }, then: [{ do: 'task', title: 'Welcome {identifier}' }] });
    await patch(parent.id, { project_id: b.id });
    assert.equal(count(`SELECT count(*) AS n FROM tasks WHERE title LIKE 'Welcome%' AND rule_id = ?`, made.id), 1);
  });
});

describe('going back', () => {
  it('E15 a restore that is refused leaves the rule deleted', async () => {
    const p = await project();
    await api(ada, `/api/states/${p.states.Done}`, { allowed_roles: ['admin'] }, 'PATCH');
    const made = await rule(p, { when: { on: 'commented' }, then: [{ do: 'move', state: p.states.Done }] });
    await api(ada, `/api/automations/${made.id}`, undefined, 'DELETE');
    const [entry] = (await api(ada, `/api/workspaces/${place.ws}/rules/deleted`)).filter((one: any) => one.id === made.id);
    const answer = await raw(lin, `/api/rules/${made.id}/versions/${entry.version}/restore`, {});
    assert.equal(answer.status, 403);
    assert.ok(row(made.id).deleted_at, `answered 403, and the rule is ${row(made.id).deleted_at ? 'deleted' : `back, enabled = ${row(made.id).enabled}`}`);
  });
  it('E16 a definition that was rolled back is forgotten, so the next save is read as it is', async () => {
    const p = await project();
    const made = await rule(p, { when: { on: 'due', days: 1 }, then: low });
    await task(p, { due_date: day(-3) });
    const bad = await raw(ada, `/api/rules/${made.id}`, input(p, { when: { on: 'due', days: 1 }, if: [{ group: { length: 1 } }], then: [{ do: 'archive' }] }, { base: made.saved_at }), 'PUT');
    const good = await raw(ada, `/api/rules/${made.id}`, input(p, { when: { on: 'due', days: 1 }, then: [{ do: 'priority', to: 'high' }] }, { base: row(made.id).saved_at }), 'PUT');
    assert.equal(good.status, 200, `the bad one was answered ${bad.status}, and the good one after it ${good.status}`);
  });
});

describe('a project that is moved about', () => {
  it('E17 is copied with its rules, and they work in the copy', async () => {
    const p = await project();
    await rule(p, { when: { on: 'entered', states: [p.states['In Review']] }, then: [{ do: 'priority', to: 'urgent' }] }, { name: 'Watch the review' });
    const answer = await raw(ada, `/api/workspaces/${place.ws}/projects/${p.id}/copy`, { name: 'Copy', include: { automations: true } });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    const copied = get<any>(`SELECT * FROM automations WHERE name = 'Watch the review' AND project_id = ?`, answer.body.project.id);
    assert.ok(!copied.definition.includes(p.states['In Review']), 'the copy watches the source’s column');
  });
  it('E17b and once a copy goes through, its rules watch the copy’s own columns', async () => {
    const p = await project();
    const any = await template({ project_id: p.id });
    const made = await rule(p, { when: { on: 'entered', states: [p.states['In Review']] }, then: [{ do: 'priority', to: 'urgent' }] }, { name: 'Watch the review' });
    // Only so that the copy gets past E17.
    run(`UPDATE automations SET template_id = ? WHERE id = ?`, any.id, made.id);
    const copy = (await api(ada, `/api/workspaces/${place.ws}/projects/${p.id}/copy`, { name: 'Copy', include: { automations: true } })).project;
    const states = await api(ada, `/api/workspaces/${place.ws}/states?project_id=${copy.id}`);
    const mine = await task(copy);
    await patch(mine.id, { state_id: states.find((state: any) => state.name === 'In Review').id });
    assert.equal(read(mine.id).priority, 'urgent');
  });
  it('E18 is exported and read back with its rules', async () => {
    const p = await project();
    await rule(p, { when: { on: 'entered', states: [p.states['In Review']] }, then: [{ do: 'priority', to: 'urgent' }] }, { name: 'Watch' });
    const document = await api(ada, `/api/workspaces/${place.ws}/projects/${p.id}/export`);
    const answer = await raw(ada, `/api/workspaces/${place.ws}/import/json`, { document, name: 'Back' });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
  });
});

describe('the log', () => {
  it('E19 shows a reader their own rules’ problems, whatever else went wrong elsewhere', async () => {
    const secret = await project({ visibility: 'private' });
    const p = await project();
    const [hidden, mine] = [await rule(secret, { when: { on: 'created' }, then: low }), await rule(p, { when: { on: 'created' }, then: low })];
    const line = (id: string, at: number, n: number) => run(`INSERT INTO automation_runs (id, workspace_id, automation_id, task_id, skipped, created_at) VALUES (?, ?, ?, '', 'failed', ?)`, `r${id}${n}`, place.ws, id, at);
    line(mine.id, Date.now() - 1000, 0);
    for (let n = 0; n < 50; n += 1) line(hidden.id, Date.now(), n);
    const seen = await api(lin, `/api/workspaces/${place.ws}/rule-runs?problems=1`);
    assert.equal(seen.length > 0, true, `Lin’s list has ${seen.length} lines, and one of hers failed`);
  });
});

describe('a button', () => {
  it('E20 pressed on several tasks says what became of each, also when one is gone', async () => {
    const p = await project();
    const made = await rule(p, { when: { on: 'button' }, then: [{ do: 'priority', to: 'high' }, { do: 'tell', who: [{ kind: 'user', ref: lin.id }], text: 'x' }] });
    const [first, second] = [await task(p), await task(p)];
    await api(ada, `/api/tasks/${second.id}`, undefined, 'DELETE');
    const answer = await raw(ada, `/api/rules/${made.id}/press`, { task_ids: [first.id, second.id] });
    assert.ok(answer.status === 200 || read(first.id).priority === 'none', `answered ${answer.status} ${JSON.stringify(answer.body)}, and the first task is ${read(first.id).priority}`);
  });
});

describe('what a rule may do', () => {
  it('E25 is what whoever saved it last may, also after an administrator had it', async () => {
    const [p, other] = [await project(), await project()];
    await api(ada, `/api/states/${p.states.Done}`, { allowed_roles: ['admin'] }, 'PATCH');
    // Written by an owner the way an older app writes one, then changed by a member.
    const made = await api(ada, `/api/workspaces/${place.ws}/automations`, { name: 'x', project_id: p.id, trigger_kind: 'task_created', action_kind: 'set_fields', action_patch: { priority: 'low' } });
    const saved = await raw(lin, `/api/rules/${made.id}`, input(p, { when: { on: 'created' }, then: [{ do: 'move', state: other.states.Done }] }, { base: made.saved_at ?? row(made.id).saved_at }), 'PUT');
    const mine = await task(p, {}, lin);
    assert.notEqual(read(mine.id).state_id, p.states.Done, `saved: ${saved.status}, saved_by Lin: ${row(made.id).saved_by === lin.id}, saved_role: ${row(made.id).saved_role}`);
  });
  it('E26 a rule that was switched off because its column is gone does not simply go back on', async () => {
    const p = await project();
    const made = await rule(p, { when: { on: 'entered', states: [p.states['In Review']] }, then: low });
    await api(ada, `/api/states/${p.states['In Review']}`, undefined, 'DELETE');
    assert.equal(row(made.id).enabled, 0);
    const answer = await raw(ada, `/api/automations/${made.id}`, { enabled: 1 }, 'PATCH');
    assert.ok(answer.status >= 400 || row(made.id).paused_reason, `answered ${answer.status}: enabled = ${row(made.id).enabled}, paused_reason = ${row(made.id).paused_reason}`);
  });
  it('E27 the clock tells nobody that a task is overdue which the same pass has just finished', async () => {
    const p = await project();
    const parent = await task(p, { due_date: day(-9), assignees: [lin.id] });
    const child = await task(p, { due_date: day(-8), assignees: [lin.id], parent_id: parent.id });
    await rule(p, { when: { on: 'due', days: 3 }, then: [{ do: 'finish_subtasks' }, { do: 'tell', who: [{ kind: 'assignees' }], text: 'late: {identifier}' }] }, { include_present: true });
    sweep();
    assert.equal(read(child.id).state_id, p.states.Done);
    assert.deepEqual(told(lin).filter((entry) => entry.task_id === child.id).map((entry) => entry.title), []);
  });
});

describe('a rule for every project', () => {
  it('E28 goes on meaning the column it meant, when somebody renames the one it was picked from', async () => {
    const [a, b] = [await project(), await project()];
    const made = await rule(null, { when: { on: 'created' }, then: [{ do: 'move', state: a.states['In Review'] }] });
    assert.equal((await raw(lin, `/api/rules/${made.id}`, input(null, { when: { on: 'created' }, then: low }, { base: made.saved_at }), 'PUT')).status, 403, 'Lin may not change it');
    await api(ada, `/api/workspaces/${place.ws}/states`, { project_id: b.id, name: 'Rubbish', group_key: 'cancelled', sort_order: 'Z' });
    await api(lin, `/api/states/${a.states['In Review']}`, { name: 'Rubbish' }, 'PATCH');
    const mine = await task(b);
    const name = get<any>(`SELECT name FROM states WHERE id = ?`, read(mine.id).state_id).name;
    assert.equal(name, 'In Review');
  });

  it('asks about a review by what each project calls the column for it, also in one made later', async () => {
    await rule(null, { when: { on: 'commented' }, if: [{ in_review: true }], then: low });
    const later = await project();
    await api(ada, `/api/states/${later.states['In Review']}`, { name: 'Zur Abnahme' }, 'PATCH');
    const [asked, begun] = [await task(later, { state_id: later.states['In Review'] }), await task(later, { state_id: later.states['In Progress'] })];
    for (const one of [asked, begun]) await api(lin, `/api/workspaces/${place.ws}/comments`, { task_id: one.id, body: 'Seen' });
    assert.deepEqual([read(asked.id).priority, read(begun.id).priority], ['low', 'none']);
  });
});

describe('odd ends', () => {
  it('E29 a button that only says something leaves a line in its log when an app pressed it', async () => {
    const p = await project();
    const made = await rule(p, { when: { on: 'button' }, then: [{ do: 'comment', text: 'Seen' }] });
    const mine = await task(p);
    await api(lin, '/api/sync/push', { workspaceId: place.ws, clientId: 'phone', mutations: [
      { id: 'e29', entity: 'comment', entityId: 'e29c', op: 'upsert', patch: { task_id: mine.id, body: 'Seen', author_id: lin.id }, hlc: new Clock('phone').now(), button: made.id },
    ] });
    assert.equal(runs(made.id).length, 1);
  });
  it('E31 the same press sets off the same rules, whoever carries it out', async () => {
    const [ideas, product] = [await project(), await project()];
    const button = await rule(ideas, { when: { on: 'button' }, then: [{ do: 'move', project: product.id, state: product.states['In Progress'] }] });
    const triage = await rule(product, { when: { on: 'entered', states: [product.states.Backlog] }, then: [{ do: 'comment', text: 'Needs triage' }] });
    const [here, there] = [await task(ideas, { state_id: ideas.states.Backlog }), await task(ideas, { state_id: ideas.states.Backlog })];
    await api(lin, `/api/rules/${button.id}/press`, { task_ids: [there.id] });
    const clock = new Clock('phone');
    // What `pressHere` queues for it: one change, with the column it ends in. See W3 in `press-edges.test.ts`.
    await api(lin, '/api/sync/push', { workspaceId: place.ws, clientId: 'phone', mutations: [
      { id: 'e31a', entity: 'task', entityId: here.id, op: 'upsert', patch: { project_id: product.id, state_id: product.states['In Progress'], labels: [], cycle_id: null, module_id: null }, hlc: clock.now(), button: button.id },
      { id: 'e31b', entity: 'comment', entityId: 'e31c', op: 'upsert', patch: { task_id: here.id, body: 'Accepted', author_id: lin.id }, hlc: clock.now(), button: button.id },
    ] });
    const fired = (id: string) => runs(triage.id).filter((entry) => entry.task_id === id && entry.skipped === '').length;
    assert.deepEqual([fired(here.id), fired(there.id), runs(button.id).filter((entry) => entry.task_id === here.id).length], [0, 0, 1], 'triage after a press in the app, after one on the server, and lines in the button’s log for the one press in the app');
  });
  it('a rule that is tried files what it files once it is saved', async () => {
    const [secret, open] = [await project({ visibility: 'private' }), await project()];
    const follow = await template({ project_id: secret.id, target_project_id: open.id, title: 'Follow-up' });
    const definition = { when: { on: 'commented' }, then: [{ do: 'file', template: follow.id, who: [{ kind: 'user', ref: ada.id }] }] };
    const mine = await task(secret);
    const { outcome } = await api(ada, `/api/workspaces/${place.ws}/rules/try`, { ...input(secret, definition), task_id: mine.id });
    const made = await rule(secret, definition);
    await api(ada, `/api/workspaces/${place.ws}/comments`, { task_id: mine.id, body: 'go' });
    const [ran] = runs(made.id);
    assert.deepEqual([outcome.skipped, outcome.detail.filed?.length], [ran.skipped, ran.detail.filed?.length]);
    assert.equal(ran.detail.filed.length, 1);
  });
  it('E30 a button pressed on more tasks than it takes says so', async () => {
    const p = await project();
    const made = await rule(p, { when: { on: 'button' }, then: low });
    const ids: string[] = [];
    for (let n = 0; n < 102; n += 1) ids.push((await task(p)).id);
    const answer = await raw(ada, `/api/rules/${made.id}/press`, { task_ids: ids });
    assert.ok(answer.status >= 400 || answer.body.results.length === 102, `answered ${answer.status} with ${answer.body.results?.length} of 102`);
  });
  it('E22 leaves archived sub-tasks alone, as “the last part is done” does', async () => {
    const p = await project();
    const parent = await task(p);
    const shelved = await task(p, { parent_id: parent.id, archived: 1 });
    await patch(shelved.id, { archived: 1 });
    await rule(p, { when: { on: 'entered', groups: ['completed'] }, then: [{ do: 'finish_subtasks' }] });
    await patch(parent.id, { state_id: p.states.Done });
    assert.notEqual(read(shelved.id).state_id, p.states.Done);
  });
  it('E23 files nothing into a project that has been closed', async () => {
    const [a, b] = [await project(), await project()];
    const made = await rule(a, { when: { on: 'entered', states: [a.states.Done] }, then: [{ do: 'move', project: b.id }] });
    await api(ada, `/api/projects/${b.id}`, { archived: 1 }, 'PATCH');
    const mine = await task(a);
    await patch(mine.id, { state_id: a.states.Done });
    assert.equal(read(mine.id).project_id, a.id, `the browser refuses this move with no_access; the server: ${JSON.stringify(runs(made.id)[0].detail).slice(0, 120)}`);
  });
});
