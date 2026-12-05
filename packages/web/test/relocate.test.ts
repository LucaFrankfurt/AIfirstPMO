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
import { carryAnswers, fieldValueId, relocate, type CarriedField, type ProjectVocabulary, type Scoped } from '@kolibri/shared';
import { installBrowser } from './browser.ts';

installBrowser();

const { applyChanges, byId, list, reset } = await import('../src/kernel/sync/store');
const { moveTaskToProject } = await import('../src/kernel/sync/mutations');

const state = (id: string, group: string, order = 'V') => ({ id, group_key: group as never, sort_order: order });

const WEB: ProjectVocabulary = {
  states: [state('w-todo', 'unstarted', 'A'), state('w-doing', 'started', 'B'), state('w-done', 'completed', 'C')],
  labels: [{ id: 'w-reg', name: 'Regression' }, { id: 'w-photo', name: 'needs-photography' }],
};

const API: ProjectVocabulary = {
  states: [state('a-backlog', 'backlog', 'A'), state('a-wip', 'started', 'B'), state('a-shipped', 'completed', 'C')],
  labels: [{ id: 'a-reg', name: 'regression' }],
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
    const empty: ProjectVocabulary = { states: [], labels: [] };
    assert.equal(relocate(carrying({ state_id: 'w-doing' }), WEB, empty).state_id, null);
  });

  it('carries the labels that exist on both sides and drops the rest', () => {
    const landed = relocate(carrying({ labels: ['w-reg', 'w-photo'] }), WEB, API);
    assert.deepEqual(landed.labels, ['a-reg']);
  });

  it('keeps no labels at all when the two projects share no words', () => {
    assert.deepEqual(relocate(carrying({ labels: ['w-photo'] }), WEB, API).labels, []);
  });

  it('always leaves the cycle and the module behind', () => {
    const landed = relocate(carrying({ cycle_id: 'sprint-12', module_id: 'checkout' }), WEB, API);
    assert.equal(landed.cycle_id, null);
    assert.equal(landed.module_id, null);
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

    assert.equal(moveTaskToProject(byId('task', 'parent')!, 'api'), 3, 'the parent and two below it');
    for (const id of ['parent', 'child', 'grandchild']) {
      assert.equal(byId('task', id)!.project_id, 'api', id);
    }
  });

  it('leaves everything that is not under it alone', () => {
    applyChanges({ task: [task('parent'), task('child', { parent_id: 'parent' }), task('stranger')] } as any);

    moveTaskToProject(byId('task', 'parent')!, 'api');

    assert.equal(byId('task', 'stranger')!.project_id, 'web');
  });

  it('puts them in at the top, parent first', () => {
    applyChanges({
      task: [
        task('sitting', { project_id: 'api', sort_order: 'V' }),
        task('parent'), task('child', { parent_id: 'parent' }),
      ],
    } as any);

    moveTaskToProject(byId('task', 'parent')!, 'api');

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

    moveTaskToProject(byId('task', 'parent')!, 'api');

    const child = byId('task', 'child')!;
    assert.equal(child.state_id, 'a-wip', 'the column that means the same thing in the new project');
    assert.deepEqual(child.labels, ['a-reg'], 'and the destination’s row for the same word');
  });

  it('reaches past a row that was already filed there', () => {
    applyChanges({
      task: [
        task('parent'),
        task('child', { parent_id: 'parent', project_id: 'api' }),
        task('grandchild', { parent_id: 'child' }),
      ],
    } as any);

    assert.equal(moveTaskToProject(byId('task', 'parent')!, 'api'), 2, 'the parent and the grandchild; the child was there');
    assert.equal(byId('task', 'grandchild')!.project_id, 'api');
  });

  it('refuses a container, an archived project and the one it is already in', () => {
    applyChanges({ task: [task('lonely')] } as any);
    const row = () => byId('task', 'lonely')!;

    assert.equal(moveTaskToProject(row(), 'folder'), 0, 'a container holds projects, not tasks');
    assert.equal(moveTaskToProject(row(), 'old'), 0, 'an archived project is not a destination');
    assert.equal(moveTaskToProject(row(), 'web'), 0, 'and a drop onto its own project is not a move');
    assert.equal(row().project_id, 'web');
  });

  it('terminates on a tree that arrived looped from two offline devices', () => {
    // Each write was legal where it was made; together they are a ring. The
    // walk is bounded by `seen`, so this returns rather than hanging.
    applyChanges({
      task: [task('a', { parent_id: 'b' }), task('b', { parent_id: 'a' })],
    } as any);

    assert.equal(moveTaskToProject(byId('task', 'a')!, 'api'), 2);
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

    moveTaskToProject(byId('task', 't')!, 'api');

    const row = byId('fieldValue', fieldValueId('t', 'impact'))!;
    assert.equal(row.project_id, 'api', 'filed where the devices that show it will be sent it');
    assert.equal(row.value, 'high');
  });

  it('widens a field the destination does not ask', () => {
    applyChanges({ field: [field('risk')], task: [task('t')], fieldValue: [answer('t', 'risk', '3')] } as any);

    moveTaskToProject(byId('task', 't')!, 'api');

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

    moveTaskToProject(byId('task', 't')!, 'api');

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

    moveTaskToProject(byId('task', 'parent')!, 'api');

    assert.equal(byId('fieldValue', fieldValueId('child', 'risk'))!.project_id, 'api');
    assert.deepEqual(byId('field', 'risk')!.projects, ['web', 'api']);
  });
});
