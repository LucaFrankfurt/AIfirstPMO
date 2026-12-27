/**
 * What was written without a connection, and names something its writer may not read by now.
 *
 * Lin writes on a train. While she is away the sprint, the page above hers or
 * the task her hours are for goes where she cannot look. What a row is about
 * decides whether it is taken; what it names beside that is left out of it, her
 * device is told, and everything else she wrote is there.
 */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { carryOver, Clock, ENTITIES, type EntityName } from '@kolibri/shared';
import { tokenOf, tool } from './doors-kit.ts';
import { ada, all, api, get, lin, max, patch, place, project, pull, raw, read, task, template, type Project } from './rules-kit.ts';

// A step ahead, so that what was changed a moment ago by hand is never the later of the two.
const clock = new Clock('train', () => Date.now() + 20);
const mut = (entity: EntityName, id: string, body: Record<string, unknown>) =>
  ({ id: crypto.randomUUID(), entity, entityId: id, op: 'upsert', patch: body, hlc: clock.now() });
const push = async (...mutations: unknown[]) => (await raw(lin, '/api/sync/push', { workspaceId: place.ws, clientId: 'train', mutations })).body;
const reasons = (answer: any): string[] => answer.rejected.map((entry: any) => entry.reason);
const at = (path: string) => `/api/workspaces/${place.ws}/${path}`;
const stored = (entity: EntityName, id: string): any => get(`SELECT * FROM ${ENTITIES[entity].table} WHERE id = ?`, id);

let secret: Project;
let open: Project;
/** One of everything in the private project, and a few rows of Lin's own beside it. */
let inside: Record<string, any>;
let own: Record<string, any>;

describe('what a row out of a device’s queue names', () => {
  before(async () => {
    await api(ada, `/api/workspaces/${place.ws}`, { features: { budget: true, kpi: true, decisions: true, infrastructure: true, incidents: true, meetings: true } }, 'PATCH');
    [secret, open] = [await project({ visibility: 'private' }), await project()];
    const make = (path: string, body: Record<string, unknown>) => api(ada, at(path), { name: 'Inside', project_id: secret.id, ...body });
    const [budget, kpi, decision] = [await make('budgets', {}), await make('kpis', {}), await make('decisions', { question: 'Who?' })];
    inside = {
      budget, kpi, decision, task: await task(secret), page: await make('pages', { title: 'Inside' }), cycle: await make('cycles', {}), module: await make('modules', {}),
      view: await make('views', { filters: {} }), field: await make('fields', { kind: 'text' }), line: await make('budget-lines', { budget_id: budget.id, amount: 1 }),
    };
    const mine = (path: string, body: Record<string, unknown> = {}) => api(lin, at(path), { name: 'Mine', project_id: open.id, ...body });
    own = {
      task: await task(open, {}, lin), budget: await mine('budgets'), kpi: await mine('kpis'), meeting: await mine('meetings', { title: 'Mine' }), other: await project(),
      cycle: await mine('cycles'),
    };
  });

  describe('a new row out of the queue', () => {
    it('is written without what it names in passing, and the device is told', async () => {
      const card = inside.task.id;
      const both = { projects: [open.id, own.other.id, secret.id] };
      const left = [open.id, own.other.id];
      const cases: [EntityName, Record<string, unknown>, Record<string, unknown>, Record<string, unknown>][] = [
        ['project', { name: 'Notes' }, { default_view_id: inside.view.id, default_state_id: secret.states.Todo }, { default_view_id: null, default_state_id: null }],
        ['task', { title: 'Notes', project_id: open.id }, { cycle_id: inside.cycle.id, module_id: inside.module.id, parent_id: card }, { cycle_id: null, module_id: null, parent_id: null }],
        ['timeEntry', { project_id: open.id, minutes: 240, spent_on: '2030-01-01' }, { task_id: card }, { task_id: null }],
        ['page', { title: 'Notes', content: 'Two hours of them' }, { parent_id: inside.page.id }, { parent_id: null }],
        ['decision', { question: 'Notes', project_id: open.id }, { task_id: card }, { task_id: null }],
        ['meeting', { title: 'Notes' }, { minutes_page_id: inside.page.id }, { minutes_page_id: null }],
        ['agendaItem', { title: 'Notes', meeting_id: own.meeting.id }, { projects: [secret.id, open.id] }, { projects: [open.id] }],
        ['incident', { summary: 'Notes' }, { tasks: [card, own.task.id], pages: [inside.page.id] }, { tasks: [own.task.id], pages: [] }],
        ['kpiTarget', { kpi_id: own.kpi.id, value: 1, due_on: '2030-01-01' }, { module_id: inside.module.id }, { module_id: null }],
        ['budgetLine', { budget_id: own.budget.id, name: 'Notes', amount: 1 }, { allocations: [{ project_id: secret.id, share: 5000 }, { project_id: open.id, share: 5000 }] }, { allocations: [] }],
        ['budgetActual', { budget_id: own.budget.id, description: 'Notes', amount: 1 }, { line_id: inside.line.id }, { line_id: null }],
        ['component', { name: 'Notes' }, { line_id: inside.line.id, projects: [secret.id] }, { line_id: null, projects: [] }],
        ['template', { name: 'Notes', title: 'Notes', kind: 'task', project_id: open.id }, { target_project_id: secret.id }, { target_project_id: null }],
        ...(['cycle', 'module', 'budget', 'kpi'] as const).map((entity): typeof cases[number] => [entity, { name: 'Notes' }, both, { projects: left }]),
        ['field', { name: 'Notes', kind: 'text' }, both, { projects: left }],
      ];
      const wrong: Record<string, unknown> = {};
      for (const [entity, body, beside, instead] of cases) {
        const id = crypto.randomUUID();
        const answer = await push(mut(entity, id, { id, ...body, ...beside }));
        const row = stored(entity, id);
        // In an open project the server names a first column itself, and says so.
        const plain = (value: any, from: any) => Object.fromEntries(Object.keys(instead).map((column) => [column, Array.isArray(from[column]) && typeof value?.[column] === 'string' ? JSON.parse(value[column]) : value?.[column]]));
        try {
          assert.deepEqual(reasons(answer), []);
          assert.deepEqual(plain(row, instead), instead, 'stored');
          assert.deepEqual(plain(answer.patched[entity]?.[0], instead), instead, 'told');
        } catch (error) { wrong[entity] = (error as Error).message; }
      }
      assert.deepEqual(wrong, {});
    });

    it('keeps everything that was said about it afterwards', async () => {
      const shared = await api(ada, at('cycles'), { name: 'Sprint', projects: [open.id, secret.id] });
      await api(ada, `/api/cycles/${shared.id}`, { projects: [secret.id] }, 'PATCH');
      const [id, note, hours] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
      const answer = await push(
        mut('task', id, { id, title: 'Two hours of notes', project_id: open.id, cycle_id: shared.id }), mut('comment', note, { id: note, task_id: id, body: 'and more' }),
        mut('timeEntry', hours, { id: hours, task_id: id, project_id: open.id, minutes: 120 }),
      );
      assert.deepEqual(reasons(answer), []);
      assert.deepEqual([read(id).title, stored('comment', note).body, stored('timeEntry', hours).task_id], ['Two hours of notes', 'and more', id]);
    });

    it('is refused where that is what it is about, and in the words for one that is not there', async () => {
      const card = inside.task.id;
      const cases: [EntityName, Record<string, unknown>, string][] = [
        ['page', { title: 'x', project_id: secret.id }, 'project'], ['timeEntry', { project_id: secret.id, minutes: 5 }, 'project'],
        // It would be nobody's project's then, and its note everybody's to read.
        ['timeEntry', { task_id: card, minutes: 5, note: 'Merger call' }, 'task'],
        ['relation', { task_id: own.task.id, related_task_id: card, kind: 'blocks' }, 'task'], ['fieldValue', { task_id: own.task.id, field_id: inside.field.id, project_id: open.id, value: 'x' }, 'field'],
        ['budgetLine', { budget_id: inside.budget.id, name: 'x', amount: 1 }, 'budget'], ['kpiReading', { kpi_id: inside.kpi.id, value: 1 }, 'kpi'],
        ['decisionOption', { decision_id: inside.decision.id, label: 'x' }, 'decision'], ['share', { kind: 'tasks', project_id: open.id, view_id: inside.view.id, name: 'x' }, 'view'],
        // Of a list that says who reads it nothing would be left, and nothing is everybody.
        ...(['cycle', 'module', 'budget', 'kpi'] as const).map((entity): typeof cases[number] => [entity, { name: 'x', projects: [secret.id] }, 'project']), ['field', { name: 'x', kind: 'text', projects: [secret.id] }, 'project'],
      ];
      const got = await Promise.all(cases.map(async ([entity, body]) => { const id = crypto.randomUUID(); return [...reasons(await push(mut(entity, id, { id, ...body }))), stored(entity, id)]; }));
      assert.deepEqual(got, cases.map(([, , what]) => [`There is no such ${what}`, undefined]));
      for (const [entity, body] of [['task', { title: 'x', project_id: secret.id }], ['comment', { task_id: card, body: 'x' }]] as const) {
        const id = crypto.randomUUID();
        const [refused] = (await push(mut(entity, id, { id, ...body }))).rejected;
        // By a code, so that the device can say it in its reader's language.
        assert.deepEqual([refused.status, refused.code, stored(entity, id)], [403, entity === 'task' ? 'project_closed' : 'out_of_reach', undefined]);
      }
    });
  });

  it('is filed with its task, where an hour names a task and no project', async () => {
    const booked = await api(ada, at('time-entries'), { task_id: inside.task.id, minutes: 5, note: 'Merger call' });
    assert.equal(booked.project_id, secret.id);
    assert.ok(!JSON.stringify(await api(lin, at('time-entries'))).includes(booked.id));
    const id = crypto.randomUUID();
    const answer = await push(mut('timeEntry', id, { id, task_id: own.task.id, minutes: 5 }));
    assert.deepEqual([reasons(answer), answer.patched.timeEntry[0].project_id], [[], open.id], 'and the device is told');
    const loose = await api(ada, at('time-entries'), { minutes: 5 });
    assert.equal(loose.project_id, null, 'one on no task is still nobody’s project’s');
    assert.equal((await api(ada, `/api/time-entries/${loose.id}`, { task_id: inside.task.id }, 'PATCH')).project_id, secret.id);
  });

  describe('an edit out of the queue', () => {
    it('leaves that column as it was, and changes the rest', async () => {
      const card = await task(open, { cycle_id: own.cycle.id }, lin);
      const answer = await push(mut('task', card.id, { title: 'Renamed', cycle_id: inside.cycle.id }));
      assert.deepEqual([reasons(answer), answer.patched.task[0].cycle_id], [[], own.cycle.id]);
      assert.deepEqual([read(card.id).title, read(card.id).cycle_id], ['Renamed', own.cycle.id]);
      // The column is as free to be changed as it was before.
      await patch(card.id, { cycle_id: null });
      assert.equal(read(card.id).cycle_id, null);
    });

    it('takes the rest of a list that still names what somebody has taken off it', async () => {
      const point = await api(ada, at('agenda-items'), { meeting_id: own.meeting.id, title: 'Budget', projects: [secret.id] });
      await api(ada, `/api/agenda-items/${point.id}`, { projects: [] }, 'PATCH');
      const answer = await push(mut('agendaItem', point.id, { projects: [secret.id, open.id] }));
      assert.deepEqual([reasons(answer), answer.patched.agendaItem[0].projects], [[], [open.id]]);
      assert.deepEqual(JSON.parse(stored('agendaItem', point.id).projects), [open.id]);
    });

    it('goes without a reviewer who cannot open the project any more', async () => {
      const id = crypto.randomUUID();
      const closed = await project({ visibility: 'private' });
      await api(ada, at('project-members'), { project_id: closed.id, user_id: lin.id, role: 'member' });
      const answer = await push(mut('task', id, { id, title: 'Two hours of notes', project_id: closed.id, reviewer_id: max.id }), mut('task', own.task.id, { title: 'Look', project_id: closed.id, reviewer_id: max.id }));
      assert.deepEqual([reasons(answer), answer.patched.task.map((row: any) => row.reviewer_id)], [[], [null, null]]);
      assert.deepEqual([read(id).title, read(own.task.id).title, read(own.task.id).reviewer_id], ['Two hours of notes', 'Look', null]);
      assert.equal((await push(mut('task', id, { reviewer_id: max.id }))).rejected[0].code, 'reviewer_outside');
      await patch(own.task.id, { project_id: open.id });
    });

    it('is refused when it was about nothing else, and stays with whoever wrote it', async () => {
      const card = await task(open, { cycle_id: own.cycle.id }, lin);
      const cost = await api(lin, at('budget-lines'), { budget_id: own.budget.id, name: 'Rent', amount: 1, allocations: [{ project_id: open.id, share: 10_000 }] });
      assert.deepEqual(reasons(await push(mut('task', card.id, { cycle_id: inside.cycle.id }))), ['There is no such cycle']);
      assert.deepEqual(reasons(await push(mut('budgetLine', cost.id, { allocations: [{ project_id: open.id, share: 5000 }, { project_id: secret.id, share: 5000 }] }))), ['There is no such project']);
      assert.deepEqual(JSON.parse(stored('budgetLine', cost.id).allocations), [{ project_id: open.id, share: 10_000 }]);
    });

    it('writes the words of a template whose project has become private', async () => {
      const own = await template({ name: 'Report', title: 'Report', project_id: open.id }, lin);
      assert.deepEqual(reasons(await push(mut('template', own.id, { title: 'Weekly report', target_project_id: secret.id }))), []);
      assert.deepEqual([stored('template', own.id).title, stored('template', own.id).target_project_id], ['Weekly report', null]);
    });
  });

  /** The new point says of its projects what the old one said, to the same people. */
  describe('an open point that names a project somebody cannot open', () => {
    const weekly = async () => {
      const [from, to] = [await api(ada, at('meetings'), { title: 'Weekly' }), await api(ada, at('meetings'), { title: 'Weekly' })];
      await api(ada, at('agenda-items'), { meeting_id: from.id, title: 'Rent' });
      const point = await api(ada, at('agenda-items'), { meeting_id: from.id, title: 'Budget for 2031', projects: [secret.id] });
      return { from, to, point };
    };
    const carried = (meeting: string) => all<any>(`SELECT title, projects FROM agenda_items WHERE meeting_id = ? ORDER BY sort_order`, meeting).map((row) => [row.title, JSON.parse(row.projects)]);

    it('goes into the next meeting with all it names, off a device', async () => {
      const { from, to, point } = await weekly();
      const plan = carryOver((await pull(lin)).agendaItem.filter((row: any) => row.meeting_id === from.id), to.id, []);
      const answer = await push(...plan.create.map((next) => mut('agendaItem', next.id, { id: next.id, ...next.patch })), ...plan.defer.map((id) => mut('agendaItem', id, { status: 'deferred' })));
      assert.deepEqual([reasons(answer), carried(to.id)], [[], [['Rent', []], ['Budget for 2031', [secret.id]]]]);
      assert.equal(stored('agendaItem', point.id).status, 'deferred');
    });

    it('and with an assistant', async () => {
      const { from, to } = await weekly();
      const answer = await tool(await tokenOf(lin), 'carry_over_agenda', { meeting: from.id, to: to.id });
      assert.deepEqual([answer.refused, answer.carried, carried(to.id)], [undefined, 2, [['Rent', []], ['Budget for 2031', [secret.id]]]]);
    });

    it('gives nobody another project to name', async () => {
      const { to, point } = await weekly();
      const other = await project({ visibility: 'private' });
      const next = { meeting_id: to.id, title: 'x', carried_from: point.id };
      assert.equal((await raw(lin, at('agenda-items'), { ...next, projects: [secret.id, other.id] })).status, 404);
      assert.equal((await raw(lin, at('agenda-items'), { ...next, projects: [secret.id] })).status, 200);
    });
  });
});
