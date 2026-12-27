/**
 * A rule that is on and cannot do what it says any more is not quiet about it.
 *
 * Deleting something switches the rules that need it off, with a word to
 * whoever saved them. Here nothing is deleted: somebody leaves, a connection is
 * switched off, a project closed, a template reworded. Whoever saved the rule
 * hears of it once, the row says it for as long as it is so, and what has to do
 * with one task only is nobody's news.
 */
import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import { ada, api, guest, input, lin, max, place, project, row, rule, run, runs, task, template, told, type Project, type Who } from './rules-kit.ts';

const { tokenOf, tool } = await import('./doors-kit.ts');
const { lookAfterRules } = await import('../src/modules/automation/engine.ts');
const { sweep } = await import('../src/modules/automation/scheduler.ts');
const at = (path: string) => `/api/workspaces/${place.ws}${path}`;
const news = (who: Who) => told(who, 'rule_problem').map((notice) => [notice.title, notice.body]);
const state = (id: string) => [row(id).enabled, row(id).paused_reason];
const tell = (...who: unknown[]) => ({ do: 'tell', who, text: 'New: {title}' });
const user = (who: Who) => ({ kind: 'user', ref: who.id });
const created = { on: 'created' };
const connection = (name: string, extra: Record<string, unknown> = {}) => api(ada, at('/webhooks'), { name, url: 'https://example.com/x', direction: 'out', events: [], ...extra });
const join = (p: Project, who: Who) => api(ada, at('/project-members'), { project_id: p.id, user_id: who.id, role: 'member' });
/** One whose lead has gone: whoever makes a project leads it at first. */
const leadless = async () => {
  const p = await project();
  await api(ada, `/api/projects/${p.id}`, { lead_id: null }, 'PATCH');
  return p;
};

beforeEach(() => {
  run(`UPDATE workspace_members SET deleted_at = NULL, role = 'member' WHERE user_id IN (?, ?)`, lin.id, max.id);
  run(`DELETE FROM notifications`);
});
after(() => { run(`UPDATE workspace_members SET deleted_at = NULL WHERE user_id = ?`, max.id); });

describe('a rule that can no longer do what it says', () => {
  it('because the one person it names has left: its owner hears once, and the row says it until they are back', async () => {
    const p = await project();
    const made = await rule(p, { when: created, then: [tell(user(max))] }, { name: 'Tell Max' }, lin);
    lookAfterRules();
    assert.deepEqual([state(made.id), news(lin)], [[1, null], []]);
    await api(ada, at(`/members/${max.id}`), undefined, 'DELETE');
    await task(p);
    await task(p);
    lookAfterRules();
    assert.deepEqual(news(lin), [['“Tell Max” can no longer do everything it says', 'The people it names have left or cannot open the project.']]);
    assert.equal(news(ada).length, 0);
    assert.deepEqual(state(made.id), [1, 'idle:nobody'], 'it stays on');
    run(`UPDATE workspace_members SET deleted_at = NULL WHERE user_id = ?`, max.id);
    lookAfterRules();
    assert.deepEqual([state(made.id), news(lin).length], [[1, null], 1]);
  });

  it('is found by the hourly look, before it has missed anything', async () => {
    const p = await project();
    const hook = await connection('Chat');
    const made = await rule(p, { when: { on: 'waiting', groups: ['started'], days: 3 }, then: [{ do: 'send', hook: hook.id, text: '{title}' }] }, { name: 'Remind' });
    await api(ada, `/api/webhooks/${hook.id}`, { enabled: 0 }, 'PATCH');
    sweep();
    sweep();
    assert.deepEqual([state(made.id), news(ada)], [[1, 'idle:no_connection'], [['“Remind” can no longer do everything it says', 'A connection it uses is switched off.']]]);
    await api(ada, `/api/webhooks/${hook.id}`, { enabled: 1 }, 'PATCH');
    sweep();
    assert.deepEqual(state(made.id), [1, null]);
  });

  it('because the connection or the area it waits for is switched off', async () => {
    const p = await project();
    const area = (on: boolean) => api(ada, `/api/workspaces/${place.ws}`, { features: { incidents: on } }, 'PATCH');
    await area(true);
    const incidents = await rule(null, { when: { on: 'moment', moment: 'incident_opened' }, then: [tell(user(lin))] });
    const hook = await connection('Alerts', { direction: 'in', url: '' });
    const made = await rule(p, { when: { on: 'call', hook: hook.id }, then: [{ do: 'task', title: '{body.title}' }] });
    await api(ada, `/api/webhooks/${hook.id}`, { enabled: 0 }, 'PATCH');
    lookAfterRules();
    assert.deepEqual([state(made.id)[1], state(incidents.id)[1], news(ada).length], ['idle:no_connection', null, 1]);
    await area(false);
    lookAfterRules();
    assert.equal(state(incidents.id)[1], 'idle:no_area');
  });

  it('because the project it puts work into is archived', async () => {
    const [p, to] = [await project(), await project()];
    const moves = await rule(p, { when: created, then: [{ do: 'move', project: to.id }] });
    const files = await rule(p, { when: { on: 'commented' }, then: [{ do: 'task', project: to.id, title: 'More' }] });
    await api(ada, `/api/projects/${to.id}`, { archived: 1 }, 'PATCH');
    await task(p);
    assert.deepEqual([state(moves.id)[1], state(files.id)[1], news(ada).length], ['idle:no_access', null, 1], 'the one that ran');
    lookAfterRules();
    assert.deepEqual([state(files.id)[1], news(ada).length], ['idle:no_access', 2]);
  });

  it('because its template says something else by now, until somebody has saved it again', async () => {
    const [open, secret] = [await project(), await project({ visibility: 'private' })];
    const theirs = await template({ title: 'One more', target_project_id: open.id }, lin);
    const made = await rule(secret, { when: created, then: [{ do: 'file', template: theirs.id, who: [user(ada)] }] });
    await api(lin, `/api/templates/${theirs.id}`, { title: 'Seen {title}' }, 'PATCH');
    await task(secret);
    assert.deepEqual([state(made.id)[1], news(ada).length, news(lin).length], ['idle:template_moved', 1, 0]);
    const { definition, saved_at } = row(made.id);
    await api(ada, `/api/rules/${made.id}`, { ...input(secret, JSON.parse(definition)), base: saved_at }, 'PUT');
    assert.deepEqual(state(made.id), [1, null]);
  });

  it('because its team is empty, or nobody has the role it names', async () => {
    const p = await project();
    const team = await api(ada, at('/teams'), { name: 'Support', key: 'SUP' });
    const member = await api(ada, at('/team-members'), { team_id: team.id, user_id: lin.id });
    const teams = await rule(p, { when: created, then: [tell({ kind: 'team', ref: team.id })] });
    run(`UPDATE workspace_members SET role = 'admin' WHERE user_id = ?`, max.id);
    const roles = await rule(p, { when: created, then: [{ do: 'review', who: [{ kind: 'role', ref: 'admin' }] }] });
    lookAfterRules();
    assert.deepEqual([state(teams.id)[1], state(roles.id)[1]], [null, null]);
    await api(ada, `/api/team-members/${member.id}`, undefined, 'DELETE');
    run(`UPDATE workspace_members SET role = 'member' WHERE user_id = ?`, max.id);
    lookAfterRules();
    assert.deepEqual([state(teams.id)[1], state(roles.id)[1]], ['idle:nobody', 'idle:nobody']);
  });

  it('because it turns to a lead there is none of, once a task has come to nothing by it', async () => {
    const p = await leadless();
    const made = await rule(p, { when: created, then: [tell({ kind: 'responsible' })] });
    lookAfterRules();
    await task(p, { assignees: [lin.id] });
    assert.deepEqual([state(made.id)[1], news(ada)], [null, []], 'everybody has somebody on it so far');
    await task(p);
    await task(p, { assignees: [lin.id] });
    await task(p);
    lookAfterRules();
    assert.deepEqual([state(made.id)[1], news(ada).length], ['idle:lead', 1]);
    await api(ada, `/api/projects/${p.id}`, { lead_id: lin.id }, 'PATCH');
    lookAfterRules();
    assert.equal(state(made.id)[1], null);
  });

  it('says so no longer once whoever or whatever it was missing is there, and not an hour later', async () => {
    const secret = await project({ visibility: 'private' });
    const made = await rule(secret, { when: created, then: [{ do: 'review', who: [{ kind: 'role', ref: 'guest' }] }] });
    const team = await api(ada, at('/teams'), { name: 'Desk', key: 'DSK' });
    const open = await leadless();
    const asks = await rule(open, { when: created, then: [tell({ kind: 'team', ref: team.id })] });
    const turns = await rule(open, { when: { on: 'commented' }, then: [tell({ kind: 'lead' })] });
    const hook = await connection('Desk');
    const sends = await rule(open, { when: { on: 'commented' }, then: [{ do: 'send', hook: hook.id, text: '{title}' }] });
    await api(ada, `/api/webhooks/${hook.id}`, { enabled: 0 }, 'PATCH');
    const about = await task(open);
    await api(ada, at('/comments'), { task_id: about.id, body: 'x' });
    lookAfterRules();
    const marks = () => [made, asks, turns, sends].map((one) => state(one.id)[1]);
    assert.deepEqual(marks(), ['idle:nobody', 'idle:nobody', 'idle:lead', 'idle:no_connection']);
    const told = news(ada).length;
    await join(secret, guest);
    assert.deepEqual(marks(), [null, 'idle:nobody', 'idle:lead', 'idle:no_connection']);
    await api(ada, at('/team-members'), { team_id: team.id, user_id: lin.id });
    assert.deepEqual(marks(), [null, null, 'idle:lead', 'idle:no_connection']);
    await api(ada, `/api/projects/${open.id}`, { lead_id: lin.id }, 'PATCH');
    assert.deepEqual(marks(), [null, null, null, 'idle:no_connection']);
    await api(ada, `/api/webhooks/${hook.id}`, { enabled: 1 }, 'PATCH');
    assert.deepEqual([marks(), news(ada).length], [[null, null, null, null], told]);
  });

  it('says so no longer once it has done its work again', async () => {
    const p = await project();
    const made = await rule(p, { when: created, then: [tell(user(max))] });
    run(`UPDATE workspace_members SET deleted_at = 1 WHERE user_id = ?`, max.id);
    await task(p);
    assert.deepEqual(state(made.id), [1, 'idle:nobody']);
    run(`UPDATE workspace_members SET deleted_at = NULL WHERE user_id = ?`, max.id);
    await task(p);
    assert.deepEqual([state(made.id), told(max).length], [[1, null], 1]);
  });

  it('says so to an assistant that reads the rules', async () => {
    const p = await project();
    const made = await rule(p, { when: created, then: [tell(user(max))] });
    run(`UPDATE workspace_members SET deleted_at = 1 WHERE user_id = ?`, max.id);
    lookAfterRules();
    const rules = await tool(await tokenOf(ada), 'list_rules');
    const read = rules.find((one: any) => one.id === made.id);
    assert.deepEqual([read.on, read.paused, read.cannot_do_it_all], [true, undefined, 'The people it names have left or cannot open the project.']);
  });

  it('is told to an administrator when whoever saved it is a guest by now', async () => {
    const p = await project();
    await rule(p, { when: created, then: [tell(user(max))] }, {}, lin);
    run(`UPDATE workspace_members SET role = 'guest' WHERE user_id = ?`, lin.id);
    run(`UPDATE workspace_members SET deleted_at = 1 WHERE user_id = ?`, max.id);
    lookAfterRules();
    assert.deepEqual([news(lin).length, news(ada).length], [0, 1]);
  });

  it('is one whose owner has switched it off, once they have: the reason goes with it', async () => {
    const p = await project();
    const made = await rule(p, { when: created, then: [tell(user(max))] });
    run(`UPDATE workspace_members SET deleted_at = 1 WHERE user_id = ?`, max.id);
    lookAfterRules();
    await api(ada, `/api/automations/${made.id}`, { enabled: 0 }, 'PATCH');
    assert.deepEqual(state(made.id), [0, null]);
    const [last] = await api(ada, `/api/rules/${made.id}/versions`);
    assert.deepEqual([last.what, last.snapshot.paused_reason], ['off', null]);
  });
});

describe('what is no news', () => {
  it('is a step that came to nothing for this one task', async () => {
    const p = await project({ lead_id: ada.id });
    const made = await rule(p, { when: created, then: [tell({ kind: 'assignees' }), { do: 'review', who: [{ kind: 'lead' }] }], options: { skip_actor: true } });
    await task(p);
    lookAfterRules();
    assert.deepEqual(runs(made.id)[0].detail.skipped.map((step: any) => step.why), ['nobody', 'nobody']);
    assert.deepEqual([state(made.id)[1], news(ada)], [null, []]);
  });

  it('is a task whose own people did it themselves and are not told of it', async () => {
    const p = await leadless();
    const made = await rule(p, { when: { on: 'entered', groups: ['completed'] }, then: [tell({ kind: 'responsible' }), tell({ kind: 'reviewer' })], options: { skip_actor: true } });
    const own = await task(p, { assignees: [lin.id], reviewer_id: lin.id });
    await api(lin, `/api/tasks/${own.id}`, { state_id: p.states.Done }, 'PATCH');
    assert.deepEqual([runs(made.id)[0].skipped, state(made.id)[1], news(ada)], ['no-recipients', null, []]);
    const nobodys = await task(p);
    await api(lin, `/api/tasks/${nobodys.id}`, { state_id: p.states.Done }, 'PATCH');
    assert.deepEqual([state(made.id)[1], news(ada).length], ['idle:lead', 1], 'one that nobody is on turns to the lead');
    const again = await task(p, { assignees: [lin.id], reviewer_id: lin.id });
    await api(lin, `/api/tasks/${again.id}`, { state_id: p.states.Done }, 'PATCH');
    assert.deepEqual([state(made.id)[1], news(ada).length], ['idle:lead', 1], 'and there is still none');
  });

  it('is a rule for every project that has nobody to turn to in one of them', async () => {
    const [one] = [await leadless(), await project()];
    const made = await rule(null, { when: created, then: [tell({ kind: 'lead' })] });
    await task(one, {}, lin);
    lookAfterRules();
    assert.deepEqual([runs(made.id)[0].skipped, state(made.id)[1], news(ada)], ['no-recipients', null, []]);
  });
});

describe('a rule a private project has let in', () => {
  const letIn = async (p: Project, id: string) => api(ada, `/api/projects/${p.id}/let-in`, { rule_id: id, allow: true, saved_at: row(id).saved_at });
  const save = (id: string, definition: Record<string, unknown>, who = lin) =>
    api(who, `/api/rules/${id}`, { ...input(null, definition), name: 'Sort', base: row(id).saved_at }, 'PUT');
  const priority = (to: string) => ({ when: created, then: [{ do: 'priority', to }] });

  it('and that is changed is told to the people of the project, once for each yes', async () => {
    const secret = await project({ visibility: 'private', name: 'Merger' });
    await join(secret, max);
    await join(secret, guest);
    const made = await rule(null, priority('low'), { name: 'Sort' }, lin);
    await letIn(secret, made.id);
    await save(made.id, priority('high'));
    const said = [['“Sort” was changed. It no longer runs in “Merger” until somebody there lets it in again', 'When a task is created: set the priority to high.']];
    assert.deepEqual([news(ada), news(max), news(guest), news(lin)], [said, said, [], []]);
    assert.equal(told(max, 'rule_problem')[0].link, `/projects/${secret.id}?tab=settings`);
    await save(made.id, priority('urgent'));
    lookAfterRules();
    assert.equal(news(max).length, 1);
    await letIn(secret, made.id);
    await save(made.id, priority('low'));
    assert.equal(news(max).length, 2);
  });

  it('and that says word for word what it said is no news', async () => {
    const secret = await project({ visibility: 'private' });
    const made = await rule(null, priority('low'), { name: 'Sort' });
    await letIn(secret, made.id);
    await save(made.id, priority('low'), ada);
    lookAfterRules();
    assert.deepEqual(news(ada), []);
  });

  it('and whose template was changed has stopped there and goes on elsewhere: the project hears it, its owner does not', async () => {
    const [open, secret] = [await project(), await project({ visibility: 'private', name: 'Merger' })];
    const theirs = await template({ title: 'One more', target_project_id: open.id }, lin);
    const made = await rule(null, { when: { on: 'commented' }, then: [{ do: 'file', template: theirs.id, who: [user(lin)] }] }, { name: 'File' }, lin);
    await letIn(secret, made.id);
    await api(lin, `/api/templates/${theirs.id}`, { title: 'Seen {title}' }, 'PATCH');
    lookAfterRules();
    lookAfterRules();
    assert.deepEqual([news(ada), news(lin)], [[['“File” can no longer do everything it says in “Merger”', 'Its template has been changed. Look at both, then save the rule again.']], []]);
    assert.deepEqual(state(made.id), [1, null]);
  });
});

it('trying a rule leaves nobody a message about it', async () => {
  const p = await leadless();
  const made = await rule(p, { when: created, then: [tell({ kind: 'lead' })] });
  const about = await task(p);
  run(`DELETE FROM notifications`);
  run(`UPDATE automations SET paused_reason = NULL WHERE id = ?`, made.id);
  const tried = await api(ada, at('/rules/try'), { ...input(p, JSON.parse(row(made.id).definition)), id: made.id, task_id: about.id });
  assert.deepEqual([tried.outcome.skipped, state(made.id), news(ada)], ['no-recipients', [1, null], []]);
});
