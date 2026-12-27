/**
 * Which columns and labels a rule means.
 *
 * In a rule for one project they are that project's own. In a rule for every
 * project they stand for their names, and go on doing so when the project they
 * were picked in is renamed about, merged into something else, or gone.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ada, all, api, get, input, lin, patch, place, project, raw, read, row, rule, run, runs, task, template, type Project, type Who } from './rules-kit.ts';

const at = (path: string) => `/api/workspaces/${place.ws}${path}`;
const save = (p: Project | null, definition: Record<string, unknown>, who = ada) => raw(who, at('/rules'), input(p, definition));
const column = async (p: Project, name: string) => { p.states[name] = (await api(ada, at('/states'), { project_id: p.id, name, group_key: 'started' })).id; };
const label = async (p: Project, name: string, who = ada) => { p.labels[name] = (await api(who, at('/labels'), { project_id: p.id, name })).id; };
const says = (id: string) => JSON.parse(row(id).definition);
const codes = (answer: { body: any }): string[] => (answer.body.problems ?? []).map((problem: any) => `${problem.at} ${problem.code} ${problem.what}`);
const high = [{ do: 'priority', to: 'high' }];

describe('a rule for one project', () => {
  it('is not saved with the columns and labels of another', async () => {
    const [here, there] = [await project(), await project()];
    await column(there, 'Doing');
    await label(there, 'Till');
    assert.deepEqual(codes(await save(here, { when: { on: 'entered', states: [there.states.Doing] }, then: high })), ['when elsewhere state']);
    assert.deepEqual(codes(await save(here, { when: { on: 'commented' }, if: [{ not: { label: [there.labels.Till] } }], then: [{ do: 'label', add: [there.labels.Till] }] })), ['if elsewhere label', '0 elsewhere label']);
    const made = await rule(there, { when: { on: 'entered', states: [there.states.Doing] }, then: high });
    assert.equal((await raw(ada, `/api/automations/${made.id}`, { project_id: here.id }, 'PATCH')).status, 400, 'nor moved there as it is');
  });

  it('names a column of the project it moves work to, and labels of both', async () => {
    const [here, there] = [await project(), await project()];
    await label(here, 'Own');
    await label(there, 'Theirs');
    const shared = await api(ada, at('/labels'), { project_id: null, name: 'Of everybody' });
    const then = [{ do: 'move', project: there.id, state: there.states.Done }, { do: 'label', add: [here.labels.Own, there.labels.Theirs, shared.id] }];
    assert.equal((await save(here, { when: { on: 'commented' }, then })).status, 200);
    assert.deepEqual(codes(await save(here, { when: { on: 'commented' }, then: [{ ...then[0], state: here.states.Done }] })), ['0 elsewhere state']);
  });
});

describe('a rule for every project whose column was picked in one that is gone', () => {
  it('goes on by the name: switched, tried, renamed and changed', async () => {
    const [first, second] = [await project(), await project()];
    for (const p of [first, second]) await column(p, 'Lab');
    const definition = { when: { on: 'entered', states: [first.states.Lab] }, then: high };
    const made = await rule(null, definition);
    await api(ada, `/api/projects/${first.id}`, undefined, 'DELETE');
    assert.equal((await raw(ada, `/api/automations/${made.id}`, { enabled: 0 }, 'PATCH')).status, 200);
    assert.equal((await raw(ada, `/api/automations/${made.id}`, { enabled: 1 }, 'PATCH')).status, 200);
    // Once the trash is emptied, nothing but the rule remembers what it was called.
    run(`DELETE FROM states WHERE id = ?`, first.states.Lab);
    const mine = await task(second);
    const tried = await raw(ada, at('/rules/try'), { ...input(null, says(made.id)), task_id: mine.id });
    assert.equal(tried.status, 200, JSON.stringify(tried.body));
    const saved = await raw(ada, `/api/rules/${made.id}`, { ...input(null, { ...definition, then: [{ do: 'priority', to: 'urgent' }] }), name: 'Another name', base: row(made.id).saved_at }, 'PUT');
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    await patch(mine.id, { state_id: second.states.Lab });
    assert.equal(read(mine.id).priority, 'urgent');
  });

  it('is refused when no project has a column of that name, and does not say that a private one has', async () => {
    const [first, secret] = [await project(), await project({ visibility: 'private' })];
    await column(secret, 'Layoffs');
    await column(first, 'Only here');
    const definition = { when: { on: 'entered', states: [first.states['Only here']] }, then: high };
    const made = await rule(null, definition);
    await api(ada, `/api/states/${first.states['Only here']}`, undefined, 'DELETE');
    assert.equal(row(made.id).enabled, 0);
    assert.equal((await raw(ada, `/api/automations/${made.id}`, { enabled: 1 }, 'PATCH')).status, 400);
    const guess = (name: string, who: Who) => save(null, { when: { on: 'entered', states: ['no-such-id'] }, then: high, names: { 'no-such-id': name } }, who);
    assert.deepEqual([codes(await guess('Layoffs', lin)), codes(await guess('Whatever', lin))], [['when foreign state'], ['when foreign state']]);
  });
});

describe('the review rule every workspace starts with', () => {
  /** A workspace of its own, whose first project calls the review column something else by the time the second is made. */
  async function renamed(name: string, between: (id: string) => Promise<unknown> = async () => undefined) {
    const { workspace } = await api(ada, '/api/workspaces', { name });
    const inside = (path: string) => `/api/workspaces/${workspace.id}${path}`;
    const [first] = await api(ada, inside('/projects'));
    const review = async (id: string) => (await api(ada, inside(`/states?project_id=${id}`))).find((state: any) => state.name === 'In Review');
    await api(ada, `/api/states/${(await review(first.id)).id}`, { name: 'Sign-off' }, 'PATCH');
    const rules = () => all<any>(`SELECT * FROM automations WHERE workspace_id = ? AND deleted_at IS NULL`, workspace.id);
    await between(rules()[0].id);
    const second = await api(ada, inside('/projects'), { name: 'Second' });
    return { rules: rules(), second, review: await review(second.id), inside };
  }

  it('is still that rule after somebody has renamed the column in the first project', async () => {
    const { rules, second, review, inside } = await renamed('Renamed');
    assert.equal(rules.length, 1);
    run(`UPDATE automations SET enabled = 1 WHERE id = ?`, rules[0].id);
    const invite = await api(ada, inside('/invites'), { role: 'member' });
    await api(lin, `/api/invites/${invite.code}/accept`, {});
    const mine = await api(lin, inside('/tasks'), { project_id: second.id, title: 'Work' });
    await api(lin, `/api/tasks/${mine.id}`, { state_id: review.id }, 'PATCH');
    assert.equal(all(`SELECT id FROM tasks WHERE project_id = ? AND rule_id IS NOT NULL`, second.id).length, 1, 'every review is asked for once');
  });

  it('is not brought back either, where it was deleted', async () => {
    const { rules } = await renamed('Deleted', (id) => api(ada, `/api/automations/${id}`, undefined, 'DELETE'));
    assert.deepEqual(rules, []);
  });
});

describe('labels of one name, merged and taken apart', () => {
  const merge = (name: string) => api(ada, at('/labels/merge'), { names: [name], dry_run: false });
  const apart = (id: string) => api(ada, at(`/labels/merge/${id}/undo`), {});
  const shared = (name: string) => get<any>(`SELECT id FROM labels WHERE workspace_id = ? AND name = ? AND project_id IS NULL AND deleted_at IS NULL`, place.ws, name)?.id;
  const onLabel = (id: string) => ({ when: { on: 'changed', field: 'labels', to: [id] }, then: high });
  const both = async (name: string) => { const two = [await project(), await project()]; for (const p of two) await label(p, name); return two; };

  it('leave a rule for every project hearing the label of a private project that kept its own', async () => {
    const [a] = await both('Aurora');
    const secret = await project({ visibility: 'private' }, lin);
    await label(secret, 'Aurora', lin);
    const made = await rule(null, { ...onLabel(a.labels.Aurora), if: [{ label: [a.labels.Aurora] }] });
    await api(lin, `/api/projects/${secret.id}/let-in`, { rule_id: made.id, allow: true, saved_at: made.saved_at });
    await merge('Aurora');
    assert.deepEqual(says(made.id).when.to, [shared('Aurora')]);
    const mine = await task(secret, {}, lin);
    await patch(mine.id, { labels: [secret.labels.Aurora] }, lin);
    assert.equal(read(mine.id).priority, 'high', JSON.stringify(runs(made.id)));
  });

  it('are found again by a view and a rule somebody has changed in between', async () => {
    const [a, b] = await both('Comet');
    const mine = await task(a, { labels: [a.labels.Comet], priority: 'high' });
    const view = await api(ada, at('/views'), { name: 'Comets', shared: 1, filters: { label: [a.labels.Comet, b.labels.Comet] } });
    const wide = await rule(null, onLabel(a.labels.Comet));
    const { id } = await merge('Comet');
    await api(ada, `/api/views/${view.id}`, { filters: { label: [shared('Comet')], priority: ['high'] } }, 'PATCH');
    const now = row(wide.id);
    await api(ada, `/api/rules/${wide.id}`, { ...input(null, { when: says(wide.id).when, then: [{ do: 'priority', to: 'urgent' }] }), base: now.saved_at }, 'PUT');
    assert.deepEqual((await apart(id)).left, [], 'nothing names the one any more');
    assert.deepEqual(JSON.parse(read(mine.id).labels), [a.labels.Comet]);
    const filters = JSON.parse(get<any>(`SELECT filters FROM views WHERE id = ?`, view.id).filters);
    assert.deepEqual([filters.label.sort(), filters.priority], [[a.labels.Comet, b.labels.Comet].sort(), ['high']]);
    const next = await task(b);
    await patch(next.id, { labels: [b.labels.Comet] });
    assert.equal(read(next.id).priority, 'urgent');
  });

  it('are found again by what was written in between', async () => {
    const [a, b] = await both('Orbit');
    const { id } = await merge('Orbit');
    const one = shared('Orbit');
    const own = await rule(a, onLabel(one));
    const checklist = await template({ project_id: b.id, title: 'Check', labels: [one] });
    const view = await api(ada, at('/views'), { name: 'In orbit', shared: 1, filters: { label: [one] } });
    assert.deepEqual((await apart(id)).left, []);
    assert.deepEqual(says(own.id).when.to, [a.labels.Orbit]);
    assert.deepEqual(JSON.parse(get<any>(`SELECT labels FROM templates WHERE id = ?`, checklist.id).labels), [b.labels.Orbit]);
    assert.deepEqual(JSON.parse(get<any>(`SELECT filters FROM views WHERE id = ?`, view.id).filters).label.sort(), [a.labels.Orbit, b.labels.Orbit].sort());
    const mine = await task(a);
    await patch(mine.id, { labels: [a.labels.Orbit] });
    assert.equal(read(mine.id).priority, 'high');
  });
});
