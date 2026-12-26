/**
 * The rule for moving a task between projects, on its own.
 *
 * `relocate.test.ts` in the server package drives this through the API and is
 * where the behaviour is proved. This is the other half: the shapes a real
 * workspace makes it awkward to arrange — a project with one column, a project
 * with none, two projects that share no vocabulary at all.
 *
 * The second half of the file is the client's own move, over the local mirror.
 * That path exists so the board reacts before any round trip, which is exactly
 * what a server test cannot see: there, the answer has already been through the
 * rules once. Here, nothing has run but the client.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import {
  carryAnswers, fieldValueId, leftBehind, relocate, type CarriedField, type ProjectVocabulary, type Scoped, type Task,
} from '@kolibri/shared';
import { installBrowser } from './browser.ts';

installBrowser();

const { applyChanges, byId, list, reset } = await import('../src/kernel/sync/store');
const { moveTasksToProject, update, updateTasks } = await import('../src/kernel/sync/mutations');
const { movedSentence, nextListed } = await import('../src/modules/work/refile');
const { loadLocale, translate } = await import('../src/kernel/i18n/i18n');

const state = (id: string, group: string, order = 'V', name = id) => ({ id, name, group_key: group as never, sort_order: order });
const label = (id: string, name: string, project_id: string | null) => ({ id, name, project_id });

/** What both projects can see: one of everything that is shared, and one that is not. */
const SHARED = {
  cycles: [
    { id: 'sprint-12', project_id: 'web', projects: [] },
    { id: 'fortnight', project_id: null, projects: [] },
    { id: 'web-and-api', project_id: null, projects: ['web', 'api'] },
    { id: 'web-and-ops', project_id: null, projects: ['web', 'ops'] },
  ],
  modules: [{ id: 'checkout', project_id: 'web', projects: [] }, { id: 'platform', project_id: null, projects: ['web', 'api'] }],
};
const CUSTOMER = label('customer', 'customer', null);

const WEB: ProjectVocabulary = {
  ...SHARED,
  id: 'web',
  states: [state('w-todo', 'unstarted', 'A'), state('w-doing', 'started', 'B'), state('w-done', 'completed', 'C')],
  labels: [label('w-reg', 'Regression', 'web'), label('w-photo', 'needs-photography', 'web'), CUSTOMER],
};

const API: ProjectVocabulary = {
  ...SHARED,
  id: 'api',
  states: [state('a-backlog', 'backlog', 'A'), state('a-wip', 'started', 'B'), state('a-shipped', 'completed', 'C')],
  labels: [label('a-reg', 'regression', 'api'), CUSTOMER],
};

const carrying = (over: Partial<Scoped> = {}): Scoped =>
  ({ state_id: null, labels: [], cycle_id: null, module_id: null, ...over });

describe('what changes when a task is filed elsewhere', () => {
  it('lands in the column with the same meaning, whatever it is called', () => {
    assert.equal(relocate(carrying({ state_id: 'w-doing' }), WEB, API).state_id, 'a-wip');
  });

  it('falls back to the column the project names, when nothing matches by meaning', () => {
    const noBacklog: ProjectVocabulary = { ...API, states: [state('a-wip', 'started', 'B')], defaultStateId: 'a-wip' };
    // Coming from "unstarted", which this project simply does not have.
    assert.equal(relocate(carrying({ state_id: 'w-todo' }), WEB, noBacklog).state_id, 'a-wip');
  });

  it('takes the first column when the project names none', () => {
    assert.equal(relocate(carrying({ state_id: 'w-todo' }), WEB, API).state_id, 'a-backlog');
  });

  it('ignores a named default that is not a column of the destination', () => {
    // A stale `default_state_id` — the state it pointed at was deleted, or it
    // belongs to a project this one was copied from.
    const stale: ProjectVocabulary = { ...API, defaultStateId: 'w-todo' };
    assert.equal(relocate(carrying({ state_id: 'w-todo' }), WEB, stale).state_id, 'a-backlog');
  });

  it('answers null rather than an id from the wrong project when there are no columns', () => {
    const empty: ProjectVocabulary = { ...API, states: [], labels: [] };
    assert.equal(relocate(carrying({ state_id: 'w-doing' }), WEB, empty).state_id, null);
  });

  it('carries the labels that exist on both sides and drops the rest', () => {
    const landed = relocate(carrying({ labels: ['w-reg', 'w-photo'] }), WEB, API);
    assert.deepEqual(landed.labels, ['a-reg']);
  });

  it('keeps no labels at all when the two projects share no words', () => {
    assert.deepEqual(relocate(carrying({ labels: ['w-photo'] }), WEB, API).labels, []);
  });

  // It used to say "always leaves the cycle and the module behind", and the
  // server went back and asked whether they covered the destination. So one
  // move had two answers, and the screen's was the one that lost the sprint.
  it('leaves a cycle and a module behind that do not cover the destination', () => {
    for (const cycle_id of ['sprint-12', 'web-and-ops', 'deleted-since']) {
      assert.equal(relocate(carrying({ cycle_id }), WEB, API).cycle_id, null, cycle_id);
    }
    assert.equal(relocate(carrying({ module_id: 'checkout' }), WEB, API).module_id, null);
  });

  it('brings a cycle and a module along that do', () => {
    for (const cycle_id of ['fortnight', 'web-and-api']) {
      assert.equal(relocate(carrying({ cycle_id }), WEB, API).cycle_id, cycle_id);
    }
    assert.equal(relocate(carrying({ module_id: 'platform' }), WEB, API).module_id, 'platform');
  });

  it('prefers the column of the same name among those that mean the same', () => {
    const from = { ...WEB, states: [...WEB.states, state('w-review', 'started', 'BB', 'In Review')] };
    const to = { ...API, states: [...API.states, state('a-review', 'started', 'BB', 'in review ')] };
    assert.equal(relocate(carrying({ state_id: 'w-review' }), from, to).state_id, 'a-review', 'a review stays a review');
    assert.equal(relocate(carrying({ state_id: 'w-review' }), from, API).state_id, 'a-wip', 'and is work under way where there is none');
  });

  it('does not follow a name into a column that means something else', () => {
    const from = { ...WEB, states: [state('w-review', 'started', 'A', 'Review')] };
    const to = { ...API, states: [state('a-wip', 'started', 'B', 'Doing'), state('a-review', 'completed', 'A', 'Review')] };
    assert.equal(relocate(carrying({ state_id: 'w-review' }), from, to).state_id, 'a-wip');
  });

  it('goes where the project says arrivals go, whatever it was before', () => {
    const takesIdeas: ProjectVocabulary = { ...API, arrivalStateId: API.states[0].id };
    for (const from of WEB.states) {
      assert.equal(relocate(carrying({ state_id: from.id }), WEB, takesIdeas).state_id, API.states[0].id, from.name);
    }
    const last = API.states.at(-1)!.id;
    assert.equal(relocate(carrying({ state_id: last }), WEB, takesIdeas).state_id, last, 'a column of its own is still a choice');
    const stale: ProjectVocabulary = { ...API, arrivalStateId: 'deleted' };
    assert.equal(relocate(carrying({ state_id: 'w-doing' }), WEB, stale).state_id, relocate(carrying({ state_id: 'w-doing' }), WEB, API).state_id);
  });

  it('does not send a sub-task there that only follows', () => {
    const takesIdeas: ProjectVocabulary = { ...API, arrivalStateId: API.states[0].id };
    for (const from of WEB.states) {
      const task = carrying({ state_id: from.id });
      assert.equal(relocate(task, WEB, takesIdeas, true).state_id, relocate(task, WEB, API).state_id, from.name);
    }
  });

  it('keeps a column that is already one of the destination’s', () => {
    assert.equal(relocate(carrying({ state_id: 'a-shipped' }), WEB, API).state_id, 'a-shipped');
  });

  it('keeps a label of the whole workspace, beside the ones found by name', () => {
    assert.deepEqual(relocate(carrying({ labels: ['customer', 'w-reg'] }), WEB, API).labels, ['customer', 'a-reg']);
  });

  it('finds a project’s word among the workspace’s, but takes the destination’s own first', () => {
    const shared = label('all-reg', 'Regression', null);
    const only = { ...API, labels: [shared] };
    assert.deepEqual(relocate(carrying({ labels: ['w-reg'] }), WEB, only).labels, ['all-reg']);
    const both = { ...API, labels: [shared, label('a-reg', 'regression', 'api')] };
    assert.deepEqual(relocate(carrying({ labels: ['w-reg'] }), WEB, both).labels, ['a-reg']);
  });

  it('decides the same whatever order the rows were read in', () => {
    // A Map in the browser, whatever SQLite returns on the server.
    const tied = [state('a-one', 'started', 'B', 'One'), state('a-two', 'started', 'B', 'Two')];
    const twins = [label('l-1', 'Regression', 'api'), label('l-2', 'regression', 'api')];
    const task = carrying({ state_id: 'w-doing', labels: ['w-reg'] });
    assert.deepEqual(
      relocate(task, WEB, { ...API, states: tied, labels: twins }),
      relocate(task, WEB, { ...API, states: [...tied].reverse(), labels: [...twins].reverse() }),
    );
  });

  it('says what it could not bring, and nothing about what it could', () => {
    assert.deepEqual(
      leftBehind(carrying({ labels: ['w-reg', 'customer', 'w-photo', 'gone'], cycle_id: 'sprint-12', module_id: 'platform' }), WEB, API),
      { labels: ['w-photo'], cycle_id: 'sprint-12', module_id: null },
      'a label nobody can name any more was not lost by this move',
    );
  });

  it('is not upset by a task pointing at things the source project no longer has', () => {
    // A state deleted while somebody was offline, say. It has to land
    // somewhere, and the top of the destination is somewhere.
    const landed = relocate(carrying({ state_id: 'gone', labels: ['gone'] }), WEB, API);
    assert.equal(landed.state_id, 'a-backlog');
    assert.deepEqual(landed.labels, []);
  });
});

/**
 * The same move, performed by the client on its own mirror.
 *
 * A sub-task is part of the work above it, so it goes where its parent goes.
 * The server does this too — it has to, for a `PATCH` that never came from a
 * screen — but a client that waited for the answer would show the parent gone
 * from the board and its three children still sitting on it, which is the
 * half-move nobody would attribute to the drag.
 */
describe('what the client moves when a task is refiled', () => {
  const project = (id: string, extra: Record<string, unknown> = {}) =>
    ({ id, name: id, workspace_id: 'w', archived: 0, is_container: 0, ...extra });
  const task = (id: string, extra: Record<string, unknown> = {}) =>
    ({ id, title: id, workspace_id: 'w', project_id: 'web', parent_id: null, labels: [], sort_order: 'V', ...extra });

  beforeEach(() => {
    reset();
    applyChanges({
      project: [project('web'), project('api'), project('folder', { is_container: 1 }), project('old', { archived: 1 })],
      state: [
        { id: 'w-doing', project_id: 'web', group_key: 'started', sort_order: 'B' },
        { id: 'a-backlog', project_id: 'api', group_key: 'backlog', sort_order: 'A' },
        { id: 'a-wip', project_id: 'api', group_key: 'started', sort_order: 'B' },
      ],
      label: [
        { id: 'w-reg', project_id: 'web', name: 'Regression' },
        { id: 'a-reg', project_id: 'api', name: 'regression' },
      ],
    } as any);
  });

  it('takes the sub-tree and says how many rows that was', () => {
    applyChanges({
      task: [task('parent'), task('child', { parent_id: 'parent' }), task('grandchild', { parent_id: 'child' })],
    } as any);

    assert.equal(moveTasksToProject(['parent'], 'api').ids.length, 3, 'the parent and two below it');
    for (const id of ['parent', 'child', 'grandchild']) {
      assert.equal(byId('task', id)!.project_id, 'api', id);
    }
  });

  it('leaves everything that is not under it alone', () => {
    applyChanges({ task: [task('parent'), task('child', { parent_id: 'parent' }), task('stranger')] } as any);

    moveTasksToProject(['parent'], 'api');

    assert.equal(byId('task', 'stranger')!.project_id, 'web');
  });

  it('puts them in at the top, parent first', () => {
    applyChanges({
      task: [
        task('sitting', { project_id: 'api', sort_order: 'V' }),
        task('parent'), task('child', { parent_id: 'parent' }),
      ],
    } as any);

    moveTasksToProject(['parent'], 'api');

    const order = list('task', (row) => row.project_id === 'api')
      .sort((a, b) => (a.sort_order! < b.sort_order! ? -1 : 1))
      .map((row) => row.id);
    assert.deepEqual(order, ['parent', 'child', 'sitting'],
      'the tree arrives in its own order, above what was already there');
  });

  it('puts each row through the rule, not only the one that was dragged', () => {
    applyChanges({
      task: [
        task('parent', { state_id: 'w-doing' }),
        task('child', { parent_id: 'parent', state_id: 'w-doing', labels: ['w-reg'] }),
      ],
    } as any);

    moveTasksToProject(['parent'], 'api');

    const child = byId('task', 'child')!;
    assert.equal(child.state_id, 'a-wip', 'the column that means the same thing in the new project');
    assert.deepEqual(child.labels, ['a-reg'], 'and the destination’s row for the same word');
  });

  it('sends the task to the column for arrivals, and its sub-tasks where theirs match', () => {
    applyChanges({
      project: [project('api', { arrival_state_id: 'a-backlog' })],
      state: [{ id: 'w-done', project_id: 'web', group_key: 'completed', sort_order: 'C' }, { id: 'a-done', project_id: 'api', group_key: 'completed', sort_order: 'C' }],
      task: [
        task('idea', { state_id: 'w-done' }),
        task('drawn', { parent_id: 'idea', state_id: 'w-done' }),
        task('drawing', { parent_id: 'idea', state_id: 'w-doing' }),
        task('alone', { state_id: 'w-doing' }),
      ],
    } as any);
    const at = () => Object.fromEntries(['idea', 'drawn', 'drawing', 'alone'].map((id) => [id, byId('task', id)!.state_id]));
    const before = at();

    // The sub-task ticked as well is still a part of the one above it.
    const moved = moveTasksToProject(['drawing', 'idea', 'alone'], 'api');
    assert.deepEqual(at(), { idea: 'a-backlog', drawn: 'a-done', drawing: 'a-wip', alone: 'a-backlog' });
    moved.undo();
    assert.deepEqual(at(), before);

    // On its own it follows the task above it, which is already there.
    moveTasksToProject(['idea'], 'api');
    update('task', 'drawing', { project_id: 'web', state_id: 'w-doing' });
    moveTasksToProject(['drawing'], 'api');
    assert.equal(byId('task', 'drawing')!.state_id, 'a-wip');
  });

  it('reaches past a row that was already filed there', () => {
    applyChanges({
      task: [
        task('parent'),
        task('child', { parent_id: 'parent', project_id: 'api' }),
        task('grandchild', { parent_id: 'child' }),
      ],
    } as any);

    assert.equal(moveTasksToProject(['parent'], 'api').ids.length, 2, 'the parent and the grandchild; the child was there');
    assert.equal(byId('task', 'grandchild')!.project_id, 'api');
  });

  it('refuses a container, an archived project and the one it is already in', () => {
    applyChanges({ task: [task('lonely')] } as any);
    const row = () => byId('task', 'lonely')!;

    assert.deepEqual(moveTasksToProject(['lonely'], 'folder').ids, [], 'a container holds projects, not tasks');
    assert.deepEqual(moveTasksToProject(['lonely'], 'old').ids, [], 'an archived project is not a destination');
    assert.deepEqual(moveTasksToProject(['lonely'], 'web').ids, [], 'and a drop onto its own project is not a move');
    assert.equal(row().project_id, 'web');
  });

  it('terminates on a tree that arrived looped from two offline devices', () => {
    // Each write was legal where it was made; together they are a ring. The
    // walk is bounded by `seen`, so this returns rather than hanging.
    applyChanges({
      task: [task('a', { parent_id: 'b' }), task('b', { parent_id: 'a' })],
    } as any);

    assert.equal(moveTasksToProject(['a'], 'api').ids.length, 2);
    assert.equal(byId('task', 'b')!.project_id, 'api');
  });
});

/**
 * Custom-field answers on a move (KOL-15).
 *
 * They used to stay on the row, unread by a screen that shows only the current
 * project's fields — which looked exactly like losing them. The first half is
 * the rule that decides how each answer arrives; the second is what the client
 * writes over its own mirror, before any round trip, so the task shows its
 * answers in the new project the moment it is dropped there.
 */
describe('how a task’s answers arrive in another project', () => {
  const field = (id: string, over: Partial<CarriedField> = {}): CarriedField =>
    ({ id, name: id, kind: 'text', options: [], archived: 0, project_id: 'web', projects: [], ...over });

  it('needs nothing for a field the destination already asks', () => {
    const shared = field('impact', { project_id: null, projects: ['web', 'api'] });
    const everywhere = field('owner', { project_id: null });
    assert.deepEqual(
      carryAnswers([{ field_id: 'impact', value: 'high' }, { field_id: 'owner', value: 'ops' }], [shared, everywhere], 'api'),
      { copies: [], widened: [], options: [] },
    );
  });

  it('copies into the destination’s own field of the same name and kind, adding a choice it lacks', () => {
    const mine = field('w-impact', { name: 'Impact', kind: 'select', options: ['low', 'high'] });
    const theirs = field('a-impact', { name: ' impact ', kind: 'select', options: ['low'], project_id: 'api' });
    assert.deepEqual(carryAnswers([{ field_id: 'w-impact', value: 'high' }], [mine, theirs], 'api'), {
      copies: [{ from: 'w-impact', to: 'a-impact', value: 'high' }],
      widened: [],
      options: [{ field: 'a-impact', options: ['low', 'high'] }],
    });
  });

  it('adds each missing choice of a several-of answer once', () => {
    const mine = field('w-tags', { name: 'Tags', kind: 'multi_select', options: ['a', 'b', 'c'] });
    const theirs = field('a-tags', { name: 'Tags', kind: 'multi_select', options: ['a'], project_id: 'api' });
    const move = carryAnswers([{ field_id: 'w-tags', value: '["a","b","c"]' }], [mine, theirs], 'api');
    assert.deepEqual(move.options, [{ field: 'a-tags', options: ['a', 'b', 'c'] }]);
  });

  it('does not treat a same-named field of another kind as the same question', () => {
    const mine = field('w-due', { name: 'Due', kind: 'date' });
    const theirs = field('a-due', { name: 'Due', kind: 'text', project_id: 'api' });
    const move = carryAnswers([{ field_id: 'w-due', value: '2026-12-24' }], [mine, theirs], 'api');
    assert.deepEqual(move.copies, []);
    assert.deepEqual(move.widened, [{ field: 'w-due', scope: { project_id: null, projects: ['web', 'api'] } }]);
  });

  it('otherwise brings the field along, widened to cover the destination', () => {
    const listed = field('risk', { project_id: null, projects: ['web', 'ops'] });
    assert.deepEqual(carryAnswers([{ field_id: 'risk', value: '3' }], [listed], 'api').widened,
      [{ field: 'risk', scope: { project_id: null, projects: ['web', 'ops', 'api'] } }]);
  });

  it('leaves alone a cleared answer, an archived field and one it cannot find', () => {
    const move = carryAnswers(
      [{ field_id: 'empty', value: '' }, { field_id: 'unset', value: null }, { field_id: 'old', value: 'x' }, { field_id: 'gone', value: 'x' }],
      [field('empty'), field('unset'), field('old', { archived: 1 })],
      'api',
    );
    assert.deepEqual(move, { copies: [], widened: [], options: [] });
  });

  it('does not widen a field to a twin it would be copied into instead', () => {
    // A twin that exists but is archived is not one: the answer would land in
    // a question nobody is shown.
    const mine = field('w-impact', { name: 'Impact' });
    const archived = field('a-impact', { name: 'Impact', project_id: 'api', archived: 1 });
    const move = carryAnswers([{ field_id: 'w-impact', value: 'high' }], [mine, archived], 'api');
    assert.deepEqual(move.copies, []);
    assert.equal(move.widened[0]?.field, 'w-impact');
  });
});

describe('what the client writes for the answers when a task is refiled', () => {
  const project = (id: string) => ({ id, name: id, workspace_id: 'w', archived: 0, is_container: 0 });
  const task = (id: string, extra: Record<string, unknown> = {}) =>
    ({ id, title: id, workspace_id: 'w', project_id: 'web', parent_id: null, labels: [], sort_order: 'V', ...extra });
  const field = (id: string, extra: Record<string, unknown> = {}) =>
    ({ id, workspace_id: 'w', name: id, kind: 'text', options: [], archived: 0, show_in_table: 0, sort_order: 'V', project_id: 'web', projects: [], ...extra });
  const answer = (taskId: string, fieldId: string, value: string) =>
    ({ id: fieldValueId(taskId, fieldId), workspace_id: 'w', project_id: 'web', task_id: taskId, field_id: fieldId, value });

  beforeEach(() => {
    reset();
    applyChanges({ project: [project('web'), project('api')] } as any);
  });

  it('re-files an answer to a field both projects ask under the destination', () => {
    applyChanges({
      field: [field('impact', { project_id: null, projects: ['web', 'api'] })],
      task: [task('t')],
      fieldValue: [answer('t', 'impact', 'high')],
    } as any);

    moveTasksToProject(['t'], 'api');

    const row = byId('fieldValue', fieldValueId('t', 'impact'))!;
    assert.equal(row.project_id, 'api', 'filed where the devices that show it will be sent it');
    assert.equal(row.value, 'high');
  });

  it('widens a field the destination does not ask', () => {
    applyChanges({ field: [field('risk')], task: [task('t')], fieldValue: [answer('t', 'risk', '3')] } as any);

    moveTasksToProject(['t'], 'api');

    const risk = byId('field', 'risk')!;
    assert.equal(risk.project_id, null);
    assert.deepEqual(risk.projects, ['web', 'api']);
    assert.equal(byId('fieldValue', fieldValueId('t', 'risk'))!.project_id, 'api');
  });

  it('copies into the destination’s twin at the id the server derives too, and keeps the original', () => {
    applyChanges({
      field: [
        field('w-impact', { name: 'Impact', kind: 'select', options: ['low', 'high'] }),
        field('a-impact', { name: 'Impact', kind: 'select', options: ['low'], project_id: 'api' }),
      ],
      task: [task('t')],
      fieldValue: [answer('t', 'w-impact', 'high')],
    } as any);

    moveTasksToProject(['t'], 'api');

    const copy = byId('fieldValue', fieldValueId('t', 'a-impact'))!;
    assert.equal(copy.value, 'high');
    assert.equal(copy.project_id, 'api');
    assert.deepEqual(byId('field', 'a-impact')!.options, ['low', 'high'], 'the choice it lacked');
    assert.equal(byId('fieldValue', fieldValueId('t', 'w-impact'))!.value, 'high',
      'copied, not moved: still there if the task is filed back');
    assert.equal(byId('field', 'w-impact')!.project_id, 'web', 'and the original field is not widened');
  });

  it('carries the answers of the sub-tasks that follow it', () => {
    applyChanges({
      field: [field('risk')],
      task: [task('parent'), task('child', { parent_id: 'parent' })],
      fieldValue: [answer('child', 'risk', '5')],
    } as any);

    moveTasksToProject(['parent'], 'api');

    assert.equal(byId('fieldValue', fieldValueId('child', 'risk'))!.project_id, 'api');
    assert.deepEqual(byId('field', 'risk')!.projects, ['web', 'api']);
  });
});

/**
 * The way back (daily work: a wrong project is one slip away from the right
 * one, and what it cost had to be put back from memory).
 *
 * The undo is not a second move. A second move decides everything again and
 * arrives near where it began; this has to arrive exactly there.
 */
describe('taking a move back', () => {
  const project = (id: string) => ({ id, name: id, workspace_id: 'w', archived: 0, is_container: 0 });
  const task = (id: string, extra: Record<string, unknown> = {}) => ({
    id, title: id, identifier: id.toUpperCase(), workspace_id: 'w', project_id: 'web', parent_id: null, state_id: 'w-review',
    labels: ['w-photo', 'customer'], cycle_id: 'sprint-12', module_id: 'checkout', assignees: [], sort_order: 'M',
    state_since: 900, touched_at: 1000, ...extra,
  });
  const field = (id: string, extra: Record<string, unknown> = {}) =>
    ({ id, workspace_id: 'w', name: id, kind: 'text', options: [], archived: 0, sort_order: 'V', project_id: 'web', projects: [], ...extra });
  const answer = (taskId: string, fieldId: string, value: string, project_id = 'web') =>
    ({ id: fieldValueId(taskId, fieldId), workspace_id: 'w', project_id, task_id: taskId, field_id: fieldId, value });
  /** Every field a move or its undo could have touched. */
  const snapshot = () => ({
    tasks: list('task').map(({ updated_at: _at, ...row }) => row).sort((a, b) => a.id.localeCompare(b.id)),
    fields: list('field').map(({ updated_at: _at, ...row }) => row).sort((a, b) => a.id.localeCompare(b.id)),
    answers: list('fieldValue').map(({ updated_at: _at, ...row }) => row).sort((a, b) => a.id.localeCompare(b.id)),
  });

  beforeEach(() => {
    reset();
    applyChanges({
      project: [project('web'), project('api'), project('ops')],
      state: [
        { ...state('w-doing', 'started', 'A', 'In Progress'), project_id: 'web' },
        { ...state('w-review', 'started', 'B', 'In Review'), project_id: 'web' },
        { ...state('a-backlog', 'backlog', 'A', 'Backlog'), project_id: 'api' },
        { ...state('a-wip', 'started', 'B', 'In Progress'), project_id: 'api' },
      ],
      label: [label('w-photo', 'needs-photography', 'web'), CUSTOMER],
      cycle: [{ id: 'sprint-12', name: 'Sprint 12', project_id: 'web', projects: [] }],
      module: [{ id: 'checkout', name: 'Checkout', project_id: 'web', projects: [] }],
    } as any);
  });

  it('puts back the project, column, labels, cycle, module, parent and place in the list', () => {
    applyChanges({ task: [task('above'), task('t', { parent_id: 'above' }), task('under', { parent_id: 't', sort_order: 'N' })] } as any);
    const before = snapshot();

    const moved = moveTasksToProject(['t'], 'api');
    assert.deepEqual(moved.ids, ['t', 'under']);
    assert.deepEqual(byId('task', 't')!.labels, ['customer'], 'the workspace’s label came along');
    assert.notDeepEqual(snapshot(), before);

    moved.undo();
    assert.deepEqual(snapshot(), before);
  });

  it('puts back the answers, and the fields the move changed for them', () => {
    applyChanges({
      field: [
        field('risk'),
        field('w-impact', { name: 'Impact', kind: 'select', options: ['low', 'high'] }),
        field('a-impact', { name: 'Impact', kind: 'select', options: ['low'], project_id: 'api' }),
        field('w-tags', { name: 'Tags', kind: 'multi_select', options: ['a', 'b'] }),
        field('a-tags', { name: 'Tags', kind: 'multi_select', options: ['a'], project_id: 'api' }),
      ],
      task: [task('t'), task('u'), task('sitting', { project_id: 'api', state_id: 'a-wip', labels: [], cycle_id: null, module_id: null })],
      fieldValue: [
        answer('t', 'risk', '3'), answer('t', 'w-impact', 'high'), answer('u', 'risk', '5'), answer('u', 'w-tags', '["b"]'),
        // From an earlier stay in the other project, and about to be written over.
        answer('t', 'a-impact', 'low'),
        answer('sitting', 'a-impact', 'low', 'api'),
      ],
    } as any);
    const before = snapshot();

    const moved = moveTasksToProject(['t', 'u'], 'api');
    assert.equal(byId('fieldValue', fieldValueId('t', 'a-impact'))!.value, 'high');
    assert.deepEqual(byId('field', 'a-tags')!.options, ['a', 'b']);
    assert.deepEqual(byId('field', 'risk')!.projects, ['web', 'api']);

    moved.undo();
    assert.deepEqual(snapshot(), before);
  });

  it('leaves a field asked where somebody else’s answer needs it by now', () => {
    applyChanges({ field: [field('risk')], task: [task('t'), task('u')], fieldValue: [answer('t', 'risk', '3'), answer('u', 'risk', '5')] } as any);

    const first = moveTasksToProject(['t'], 'api');
    moveTasksToProject(['u'], 'api');
    first.undo();

    assert.equal(byId('task', 't')!.project_id, 'web');
    assert.deepEqual(byId('field', 'risk')!.projects, ['web', 'api'], 'narrowing it would hide the other task’s answer');
  });

  it('is one move for a selection, parent and child both ticked, whichever came first', () => {
    applyChanges({ task: [task('parent'), task('child', { parent_id: 'parent', sort_order: 'N' }), task('other', { sort_order: 'O' })] } as any);
    const before = snapshot();

    const moved = moveTasksToProject(['child', 'parent', 'other'], 'api');
    assert.deepEqual(moved.ids, ['parent', 'child', 'other'], 'each once, a parent before its child');

    moved.undo();
    assert.deepEqual(snapshot(), before);
  });

  it('leaves a task that has gone on to a third project where it went', () => {
    applyChanges({ task: [task('t'), task('u')] } as any);
    const moved = moveTasksToProject(['t', 'u'], 'api');
    update('task', 't', { project_id: 'ops' });

    moved.undo();
    assert.equal(byId('task', 't')!.project_id, 'ops');
    assert.equal(byId('task', 'u')!.project_id, 'web');
  });
});

describe('changing a selection, and taking it back', () => {
  const task = (id: string, extra: Record<string, unknown> = {}) =>
    ({ id, title: id, workspace_id: 'w', project_id: 'web', assignees: ['ada'], priority: 'low', sort_order: 'V', ...extra });
  const rows = (...ids: string[]): Task[] => ids.map((id) => byId('task', id)!);
  const adding = (id: string) => (row: Task) => ({ assignees: [...new Set([...(row.assignees ?? []), id])] });

  beforeEach(() => reset());

  it('gives every task back what it had', () => {
    applyChanges({ task: [task('one'), task('two', { assignees: ['alan', 'grace'] }), task('three', { assignees: undefined })] } as any);

    const { count, undo } = updateTasks(rows('one', 'two', 'three'), { assignees: ['alan'] });
    assert.equal(count, 3);
    assert.deepEqual(byId('task', 'two')!.assignees, ['alan']);

    undo();
    assert.deepEqual(rows('one', 'two', 'three').map((row) => row.assignees), [['ada'], ['alan', 'grace'], []],
      'a list this device never received comes back as an empty one, not as nothing');
  });

  it('adds somebody without taking anybody off', () => {
    applyChanges({ task: [task('one'), task('two', { assignees: ['alan'] })] } as any);
    const { count, undo } = updateTasks(rows('one', 'two'), adding('alan'));

    assert.deepEqual(rows('one', 'two').map((row) => row.assignees), [['ada', 'alan'], ['alan']]);
    assert.equal(count, 1, 'the one that already had him is not counted as changed');

    undo();
    assert.deepEqual(rows('one', 'two').map((row) => row.assignees), [['ada'], ['alan']]);
  });

  it('says when a finished task had been finished, not only that it was', () => {
    applyChanges({ task: [task('one', { state_id: 'done', completed_at: 1000 })] } as any);
    const { undo } = updateTasks(rows('one'), { state_id: 'doing' });
    // What the server answers a reopened task with.
    applyChanges({ task: [{ id: 'one', completed_at: null }] } as any);

    undo();
    assert.equal(byId('task', 'one')!.state_id, 'done');
    assert.equal(byId('task', 'one')!.completed_at, 1000);
  });

  it('does not take back what somebody has decided since', () => {
    applyChanges({ task: [task('one'), task('two')] } as any);
    const { undo } = updateTasks(rows('one', 'two'), { priority: 'urgent' });
    update('task', 'one', { priority: 'high' });

    undo();
    assert.equal(byId('task', 'one')!.priority, 'high');
    assert.equal(byId('task', 'two')!.priority, 'low');
  });
});

describe('what the toast says about a move', () => {
  const task = (id: string, extra: Record<string, unknown> = {}) => ({
    id, title: id, identifier: id.toUpperCase(), workspace_id: 'w', project_id: 'web', parent_id: null, state_id: 'w-doing',
    labels: [], cycle_id: null, module_id: null, sort_order: 'M', ...extra,
  });
  const say = (locale: 'en' | 'de' | 'fr', ids: string[]): string =>
    movedSentence((key, vars) => translate(locale, key, vars), locale, ids, 'api', moveTasksToProject(ids, 'api'));

  beforeEach(async () => {
    await Promise.all([loadLocale('de'), loadLocale('fr')]);
    reset();
    applyChanges({
      project: ['web', 'api'].map((id) => ({ id, name: id === 'web' ? 'Website' : 'Public API', workspace_id: 'w', archived: 0, is_container: 0 })),
      state: [
        { ...state('w-doing', 'started', 'A'), project_id: 'web' },
        { ...state('w-idea', 'backlog', 'B'), project_id: 'web' },
        { ...state('a-backlog', 'backlog', 'A', 'Backlog'), project_id: 'api' },
        { ...state('a-wip', 'started', 'B', 'In Progress'), project_id: 'api' },
      ],
      label: ['legal', 'design', 'print', 'video', 'audio'].map((name) => label(name, name, 'web')),
      cycle: [{ id: 'sprint-12', name: 'Sprint 12', project_id: 'web', projects: [] }],
      module: [{ id: 'checkout', name: 'Checkout', project_id: 'web', projects: [] }],
    } as any);
  });

  it('names the column it landed in', () => {
    applyChanges({ task: [task('idea-1'), task('idea-2')] } as any);
    assert.equal(say('en', ['idea-1']), 'IDEA-1 moved to Public API, In Progress');
    assert.equal(say('de', ['idea-2']), 'IDEA-2 nach Public API (In Progress) verschoben');
  });

  it('names what did not come along', () => {
    const lost = { state_id: 'w-idea', labels: ['legal'] };
    applyChanges({ task: [task('idea-1', lost), task('idea-2', lost), task('idea-3', { ...lost, cycle_id: 'sprint-12' })] } as any);
    assert.equal(say('en', ['idea-1']), 'IDEA-1 moved to Public API, Backlog. Label legal did not come along.');
    assert.equal(say('de', ['idea-2']), 'IDEA-2 nach Public API (Backlog) verschoben. Label legal ist nicht mitgekommen.');
    assert.equal(say('fr', ['idea-3']),
      'IDEA-3 déplacée vers Public API, Backlog. Étiquette legal et cycle Sprint 12 n’ont pas suivi.');
  });

  it('is one line for a selection, with each loss named once', () => {
    applyChanges({
      task: [
        task('one', { labels: ['legal', 'design'], module_id: 'checkout' }), task('two', { labels: ['legal'] }),
        task('part', { parent_id: 'two', state_id: 'w-idea' }),
      ],
    } as any);
    assert.equal(say('en', ['one', 'two']),
      'Moved 3 tasks to Public API, In Progress. Labels legal and design and module Checkout did not come along.');
  });

  it('names no column when they landed in several, and counts what is too long to list', () => {
    applyChanges({ task: [task('one', { labels: ['legal', 'design', 'print', 'video', 'audio'] }), task('two', { state_id: 'w-idea' })] } as any);
    assert.equal(say('en', ['one', 'two']), 'Moved 2 tasks to Public API. Labels legal, design, print, and 2 more did not come along.');
  });
});

describe('where the pane goes after the open task was moved', () => {
  it('is the next one in the list, past the sub-tasks that went too', () => {
    assert.equal(nextListed(['a', 'b', 'c'], 'b', ['b']), 'c');
    assert.equal(nextListed(['a', 'b', 'b1', 'c'], 'b', ['b', 'b1']), 'c');
  });

  it('is nowhere for the last one, or for a task that was not opened from a list', () => {
    assert.equal(nextListed(['a', 'b'], 'b', ['b']), undefined);
    assert.equal(nextListed(['a', 'b'], 'elsewhere', ['elsewhere']), undefined);
  });
});
