/** Rows written into a private project by somebody outside it, by its id. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Clock } from '@kolibri/shared';
import { ada, api, lin, max, patch, place, project, pull, raw, read, rule, run, task, template } from './rules-kit.ts';

const clock = new Clock('dev9');
const push = (who: any, entity: string, patch_: Record<string, unknown>, id = crypto.randomUUID()) => raw(who, '/api/sync/push', { workspaceId: place.ws, clientId: 'dev9', mutations: [{ id: crypto.randomUUID(), entity, entityId: id, op: 'upsert', patch: patch_, hlc: clock.now() }] });

describe('into a private project', () => {
  it('nobody lets themselves in, with an id a rule told them', async () => {
    const secret = await project({ visibility: 'private', name: 'Merger' });
    const open = await project();
    await task(secret, { title: 'Terminate the Berlin lease' });
    await rule(open, { when: { on: 'entered', states: [open.states.Done] }, then: [{ do: 'move', project: secret.id }] }, { name: 'Hand over' });
    // Lin, a member outside it, reads the id off the rule every member of the open project is sent.
    const told = (await pull(lin)).automation.find((entry: any) => entry.name === 'Hand over').definition.then[0].project;
    assert.equal((await raw(lin, `/api/projects/${told}`)).status, 403);
    const joined = await raw(lin, `/api/workspaces/${place.ws}/project-members`, { project_id: told, user_id: lin.id, role: 'lead' });
    const seen = await raw(lin, `/api/workspaces/${place.ws}/tasks?project_id=${told}`);
    assert.ok(joined.status >= 400 && !JSON.stringify(seen.body).includes('Berlin'), `project-members answered ${joined.status}; Lin reads now: ${JSON.stringify(seen.body.map((entry: any) => entry.title))}`);
  });
  it('nor by a device’s push', async () => {
    const secret = await project({ visibility: 'private' });
    const answer = await push(max, 'projectMember', { project_id: secret.id, user_id: max.id, role: 'lead' });
    assert.equal((await raw(max, `/api/projects/${secret.id}`)).status, 403, JSON.stringify(answer.body));
  });
  it('nor writes anything else there by its id', async () => {
    const secret = await project({ visibility: 'private' });
    const bodies: Record<string, [string, Record<string, unknown>]> = {
      states: ['state', { name: 'S', group_key: 'started' }], labels: ['label', { name: 'L', color: '#111111' }],
      views: ['view', { name: 'V', layout: 'list', filters: {}, shared: 1 }], cycles: ['cycle', { name: 'C' }], modules: ['module', { name: 'M' }], templates: ['template', { name: 'T', title: 'T', kind: 'task' }],
      automations: ['automation', { name: 'A', trigger_kind: 'task_created', action_kind: 'set_fields', action_patch: { priority: 'low' } }], fields: ['field', { name: 'F', kind: 'text' }],
      pages: ['page', { title: 'P' }], tasks: ['task', { title: 'T' }], shares: ['share', { kind: 'tasks' }],
    };
    const got: Record<string, string> = {};
    for (const [collection, [entity, body]] of Object.entries(bodies)) {
      const rest = await raw(lin, `/api/workspaces/${place.ws}/${collection}`, { ...body, project_id: secret.id });
      const pushed = await push(lin, entity, { ...body, project_id: secret.id });
      if (rest.status < 400 || pushed.body?.accepted?.length) got[collection] = `${rest.status} ${pushed.body?.accepted?.length ? 'accepted' : 'rejected'}`;
    }
    assert.deepEqual(got, {});
  });
});

/**
 * What a row names is changed by it, so nobody names what they cannot open.
 *
 * Lin is in the workspace and outside the private project. She has the ids of
 * what is in it, as a device has that was in it once, and writes rows of her
 * own that point there.
 */
describe('a row that names something in a private project', () => {
  const all = (path: string) => `/api/workspaces/${place.ws}/${path}`;
  /** One of everything in there a column can name. */
  async function inside() {
    await api(ada, `/api/workspaces/${place.ws}`, { features: { budget: true, kpi: true, decisions: true, infrastructure: true, incidents: true, meetings: true } }, 'PATCH');
    const secret = await project({ visibility: 'private' });
    const at = { project_id: secret.id, name: 'Inside' };
    const make = (path: string, body: Record<string, unknown>) => api(ada, all(path), body);
    const [budget, kpi, decision] = [await make('budgets', at), await make('kpis', at), await make('decisions', { ...at, question: 'Who?' })];
    return {
      secret, budget, kpi, decision,
      card: await task(secret, { title: 'Inside', start_date: '2030-01-09', due_date: '2030-01-10' }), page: await make('pages', { ...at, title: 'Inside' }),
      cycle: await make('cycles', at), module: await make('modules', at), field: await make('fields', { ...at, kind: 'text' }), view: await make('views', { ...at, filters: {} }),
      line: await make('budget-lines', { budget_id: budget.id, name: 'Inside', amount: 1 }), template: await template(at),
    };
  }

  it('is refused at every column, and in the words for one that does not exist', async () => {
    const it = await inside();
    const open = await project();
    const mine = await task(open, {}, lin);
    const own = async (path: string, body: Record<string, unknown> = {}) => api(lin, all(path), { name: 'Mine', project_id: open.id, ...body });
    const [budget, kpi, decision, meeting, page] = [
      await own('budgets'), await own('kpis'), await own('decisions', { question: 'Mine' }), await own('meetings', { title: 'Mine' }), await own('pages', { title: 'Mine' }),
    ];
    const news: [string, Record<string, unknown>][] = [
      ['relations', { task_id: mine.id, related_task_id: it.card.id, kind: 'blocks' }], ['relations', { task_id: it.card.id, related_task_id: mine.id, kind: 'relates_to' }],
      ['tasks', { title: 'x', project_id: open.id, parent_id: it.card.id }], ['tasks', { title: 'x', project_id: open.id, cycle_id: it.cycle.id }],
      ['tasks', { title: 'x', project_id: open.id, module_id: it.module.id }], ['tasks', { title: 'x', project_id: open.id, state_id: it.secret.states.Todo }],
      ['comments', { body: 'x', task_id: it.card.id }], ['time-entries', { task_id: it.card.id, project_id: open.id, minutes: 5 }],
      ['field-values', { task_id: it.card.id, field_id: it.field.id, project_id: open.id, value: 'x' }], ['field-values', { task_id: mine.id, field_id: it.field.id, project_id: open.id, value: 'x' }],
      ['attachments', { task_id: it.card.id, name: 'x', url: '/files/x' }], ['attachments', { subject_kind: 'budget', subject_id: it.budget.id, name: 'x', url: '/files/x' }],
      ['pages', { title: 'x', parent_id: it.page.id }], ['decisions', { question: 'x', task_id: it.card.id }], ['decision-options', { decision_id: it.decision.id, label: 'x' }],
      ['budget-lines', { budget_id: it.budget.id, name: 'x', amount: 1 }], ['budget-actuals', { budget_id: it.budget.id, description: 'x', amount: 1 }],
      ['budget-actuals', { budget_id: budget.id, line_id: it.line.id, description: 'x', amount: 1 }], ['budget-lines', { budget_id: budget.id, name: 'x', amount: 1, allocations: [{ project_id: it.secret.id, share: 10_000 }] }],
      ['kpi-readings', { kpi_id: it.kpi.id, value: 1 }], ['kpi-targets', { kpi_id: kpi.id, value: 1, module_id: it.module.id }],
      ['meetings', { title: 'x', minutes_page_id: it.page.id }], ['agenda-items', { meeting_id: meeting.id, title: 'x', projects: [it.secret.id] }],
      ['components', { name: 'x', line_id: it.line.id }], ['shares', { kind: 'tasks', project_id: open.id, view_id: it.view.id, name: 'x' }],
      ...['cycles', 'modules', 'budgets', 'kpis', 'fields'].map((path): [string, Record<string, unknown>] => [path, { name: 'x', kind: 'text', projects: [it.secret.id] }]),
    ];
    const changes: [string, Record<string, unknown>][] = [
      [`tasks/${mine.id}`, { parent_id: it.card.id }], [`tasks/${mine.id}`, { cycle_id: it.cycle.id }], [`pages/${page.id}`, { parent_id: it.page.id }],
      [`decisions/${decision.id}`, { task_id: it.card.id }], [`projects/${open.id}`, { default_view_id: it.view.id }], [`kpis/${kpi.id}`, { projects: [open.id, it.secret.id] }],
    ];
    const taken: string[] = [];
    for (const [path, body] of news) if (![403, 404].includes((await raw(lin, all(path), body)).status)) taken.push(`${path} ${Object.keys(body).join()}`);
    for (const [path, body] of changes) if ((await raw(lin, `/api/${path}`, body, 'PATCH')).status !== 404) taken.push(`${path} ${Object.keys(body).join()}`);
    assert.deepEqual(taken, []);
    assert.equal((await raw(lin, all('relations'), { task_id: mine.id, related_task_id: it.card.id, kind: 'blocks' })).body.message, 'There is no such task');
  });

  it('nor is a new project put under one, by hand or as a copy', async () => {
    const [secret, open] = [await project({ visibility: 'private' }), await project()];
    assert.equal((await api(lin, all('projects'), { name: 'Under it', parent_id: secret.id })).parent_id, null);
    assert.equal((await api(lin, all(`projects/${open.id}/copy`), { name: 'Copy', parentId: secret.id })).project.parent_id, null);
    assert.equal((await api(ada, all(`projects/${open.id}/copy`), { name: 'Copy two', parentId: secret.id })).project.parent_id, secret.id);
  });

  it('moves no dates in it, by a new link or by one that somebody in it has made', async () => {
    const it = await inside();
    const mine = await task(await project(), { due_date: '2030-01-05' }, lin);
    const dates = () => { const { start_date, due_date } = read(it.card.id); return [start_date, due_date]; };
    assert.equal((await raw(lin, all('relations'), { task_id: mine.id, related_task_id: it.card.id, kind: 'blocks' })).status, 404);
    await patch(mine.id, { due_date: '2030-03-05' }, lin);
    assert.deepEqual(dates(), ['2030-01-09', '2030-01-10']);

    const link = await api(ada, all('relations'), { task_id: mine.id, related_task_id: it.card.id, kind: 'relates_to' });
    for (const change of [{ kind: 'blocks' }, { lag: 30 }]) assert.equal((await raw(lin, `/api/relations/${link.id}`, change, 'PATCH')).status, 404);
    assert.deepEqual(dates(), ['2030-01-09', '2030-01-10']);
    // Taken off and put back as it was, the link says nothing new about the other end.
    await api(lin, `/api/relations/${link.id}`, undefined, 'DELETE');
    assert.equal((await raw(lin, `/api/relations/${link.id}`, { kind: 'relates_to', task_id: mine.id }, 'PATCH')).status, 200);
  });

  it('loses nothing written on a train: the part of a task that has gone there meanwhile is filed by itself', async () => {
    const [secret, open] = [await project({ visibility: 'private' }), await project()];
    const whole = await task(open);
    await patch(whole.id, { project_id: secret.id });
    const id = crypto.randomUUID();
    const answer = (await push(lin, 'task', { title: 'Two hours of notes', project_id: open.id, parent_id: whole.id }, id)).body;
    assert.deepEqual(answer.rejected, []);
    assert.equal(answer.patched.task[0].parent_id, null, 'and the device is told');
    assert.deepEqual([read(id).title, read(id).parent_id], ['Two hours of notes', null]);
  });

  it('is still edited by somebody who cannot see what another has put there', async () => {
    const it = await inside();
    const open = await project();
    const card = await task(open, { title: 'Part of it' });
    await patch(card.id, { parent_id: it.card.id });
    const kpi = await api(ada, all('kpis'), { name: 'Both', projects: [open.id, it.secret.id] });
    assert.equal((await raw(lin, `/api/tasks/${card.id}`, { title: 'Still part of it', parent_id: it.card.id }, 'PATCH')).status, 200);
    assert.equal((await raw(lin, `/api/kpis/${kpi.id}`, { name: 'Both of them', projects: [open.id, it.secret.id] }, 'PATCH')).status, 200);
  });

  it('is still written where it is the part of a task somebody has just made and a rule has taken there', async () => {
    const [secret, open] = [await project({ visibility: 'private' }), await project()];
    await rule(open, { when: { on: 'created' }, if: [{ priority: ['urgent'] }], then: [{ do: 'move', project: secret.id }] });
    const whole = await task(open, { title: 'Whole', priority: 'urgent' }, lin);
    assert.equal(read(whole.id).project_id, secret.id);
    assert.equal((await raw(lin, all('tasks'), { project_id: open.id, title: 'Part', parent_id: whole.id })).status, 200);
    run(`UPDATE tasks SET created_at = created_at - 3600000 WHERE id = ?`, whole.id);
    assert.equal((await raw(lin, all('tasks'), { project_id: open.id, title: 'An hour later', parent_id: whole.id })).status, 404);
  });
});
