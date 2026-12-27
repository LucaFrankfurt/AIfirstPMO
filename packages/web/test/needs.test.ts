/**
 * What a column asks of a task, asked by the screen before it moves one.
 *
 * The server refuses the same moves (`column-needs.test.ts` there), and the
 * mirror has to answer as it does: a card the board lets go of and the server
 * sends back is a card that jumps, and offline it jumps an hour later. So this
 * is over the mirror, with the sentence somebody reads about it.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { Task } from '@kolibri/shared';
import { installBrowser } from './browser.ts';

installBrowser();

const { applyChanges, byId, reset } = await import('../src/kernel/sync/store');
const { update, vocabularyOf } = await import('../src/kernel/sync/mutations');
const { loadLocale, translate } = await import('../src/kernel/i18n/i18n');
const { gate, gateNew, gateSentence } = await import('../src/modules/planning/needs');
const { planContext } = await import('../src/modules/automation/mirror');
const { planSteps } = await import('@kolibri/shared');

await loadLocale('de');
const en = (key: never, vars?: never) => translate('en', key, vars);
const de = (key: never, vars?: never) => translate('de', key, vars);

const task = (id: string, extra: object = {}) => ({
  id, identifier: `WEB-${id}`, title: id, workspace_id: 'w', project_id: 'web', state_id: 'todo', archived: 0, sort_order: 'V',
  assignees: [], labels: [], due_date: null, estimate: null, reviewer_id: null, parent_id: null, ...extra,
});
const state = (id: string, group: string, order: string, extra: object = {}) =>
  ({ id, name: id, project_id: 'web', group_key: group, sort_order: order, allowed_roles: [], ...extra });
const into = (stateId: string, ...ids: string[]) =>
  gate(ids.map((id) => byId('task', id) as Task), () => ({ state_id: stateId }));

beforeEach(() => {
  reset();
  applyChanges({
    project: [{ id: 'web', name: 'web', workspace_id: 'w', archived: 0, default_state_id: 'todo' }],
    state: [
      state('todo', 'unstarted', 'A', { needs: ['assignee'], needs_mode: 'refuse' }),
      state('doing', 'started', 'B', { needs: ['assignee', 'due_date', 'unblocked'], needs_mode: 'refuse' }),
      state('done', 'completed', 'C', { needs: ['subtasks'], needs_mode: 'warn' }),
      // As a device holds one it had before there were any: without the fields.
      state('old', 'started', 'D'),
    ],
    member: [{ id: 'm', user_id: 'me', workspace_id: 'w', role: 'member' }],
    task: [task('bare'), task('ready', { assignees: ['me'], due_date: '2027-01-01' }), task('part', { parent_id: 'ready' })],
  } as any);
});

describe('what a column asks of a card', () => {
  it('keeps out the ones that lack something, and lets the rest go', () => {
    const asked = into('doing', 'bare', 'ready');
    assert.deepEqual(asked.go.map((row) => row.id), ['ready']);
    assert.deepEqual(asked.kept.map((row) => row.id), ['bare']);
    assert.deepEqual(asked.needs, ['assignee', 'due_date']);
    assert.deepEqual(into('old', 'bare').kept, [], 'a column from before asks for nothing');
    assert.deepEqual(into('todo', 'bare').kept, [], 'a card that is there already is not asked again');
  });

  it('counts what the change brings along', () => {
    const bare = byId('task', 'bare') as Task;
    assert.equal(gate([bare], () => ({ state_id: 'doing', assignees: ['me'], due_date: '2027-01-01' })).go.length, 1);
  });

  it('asks the mirror what is open and what stands in the way', () => {
    assert.deepEqual(into('done', 'ready').still, ['subtasks'], 'let in, and said');
    update('task', 'part', { state_id: 'done' });
    assert.deepEqual(into('done', 'ready').still, []);
    applyChanges({ relation: [{ id: 'r', kind: 'blocks', task_id: 'bare', related_task_id: 'ready', workspace_id: 'w' }] } as any);
    assert.deepEqual(into('doing', 'ready').needs, ['unblocked']);
  });

  it('takes anything in the column where new work starts, and asks in every other', () => {
    assert.equal(gateNew('web', 'todo').kept.length, 0);
    assert.equal(gateNew('web', undefined).kept.length, 0);
    assert.deepEqual(gateNew('web', 'doing', { assignees: ['me'] }).needs, ['due_date']);
  });

  it('says which column, and what it needs, in the reader’s words', () => {
    const words = (asked: ReturnType<typeof gate>, t = en, locale: 'en' | 'de' = 'en') => gateSentence(asked, t as never, locale);
    assert.equal(words(into('doing', 'bare')), '“doing” needs something first: somebody on it and a due date');
    assert.equal(words(into('doing', 'bare'), de, 'de'), '„doing“ braucht vorher noch: eine zuständige Person und ein Fälligkeitsdatum');
    assert.match(words(into('doing', 'bare', 'ready')), /^1 task stayed where it is\. /);
    assert.equal(words(into('done', 'ready')), 'Now in “done”. Still missing: every sub-task finished');
    assert.equal(words(into('old', 'ready')), '');
  });
});

describe('a button that moves a task into such a column', () => {
  const definition = { v: 1, when: { on: 'button' }, if: [], options: {}, then: [] } as any;
  const plan = (id: string, then: any[]) =>
    planSteps(then, byId('task', id) as Task, planContext({ ...definition, then }, byId('task', id) as Task, 'me', {}, vocabularyOf));

  it('leaves the task where it is and names what is missing, and moves one it has completed itself', () => {
    const kept = plan('bare', [{ do: 'move', state: 'doing' }, { do: 'priority', to: 'high' }]);
    assert.equal(kept.patch.state_id, undefined);
    assert.equal(kept.patch.priority, 'high', 'the other steps go on');
    assert.deepEqual(kept.skipped.map((skip) => [skip.index, skip.why, skip.needs]), [[0, 'needs', ['assignee', 'due_date']]]);

    const brought = plan('bare', [{ do: 'move', state: 'doing' }, { do: 'assign', how: 'add', who: [{ kind: 'actor' }] }, { do: 'due', in_days: 3 }]);
    assert.equal(brought.patch.state_id, 'doing');
    assert.deepEqual(brought.skipped, []);
  });
});
