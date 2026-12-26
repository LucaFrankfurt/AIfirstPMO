/**
 * Pressing a button on this device, with nobody to ask.
 *
 * The server's half is `rules.test.ts` over there: the same button, pressed
 * through the API. Here nothing answers — what is on the screen afterwards is
 * the plan this device made, and what it queued is what the server will be told.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { RuleDefinition, RuleStep, RuleWhen, Task } from '@kolibri/shared';
import { installBrowser } from './browser.ts';

installBrowser();

const { applyChanges, byId, list, reset } = await import('../src/kernel/sync/store');
const { buttonsFor, press } = await import('../src/modules/automation/press');
const { STARTERS, startFrom } = await import('../src/modules/automation/starters');
const { translate } = await import('../src/kernel/i18n/i18n');
const { problemsOf } = await import('@kolibri/shared');
const { tidy, unfinished } = await import('../src/modules/automation/tidy');
const { look } = await import('../src/modules/automation/mirror');

const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);
const row = (over: Record<string, unknown>) => ({ workspace_id: 'w', created_at: 1, updated_at: 1, seq: 1, sort_order: 'V', ...over });
const project = (id: string, over = {}) => row({ id, name: id, key: id.toUpperCase(), visibility: 'public', archived: 0, is_container: 0, lead_id: 'ada', ...over });
const state = (id: string, project_id: string, name: string, group_key: string, sort_order: string) => row({ id, project_id, name, group_key, sort_order });
const task = (id: string, over = {}) => row({
  id, identifier: `IDEA-${id}`, title: `Task ${id}`, project_id: 'ideas', state_id: 'i-new', priority: 'none', assignees: [], labels: [], archived: 0, created_by: 'lin', ...over,
});
const button = (id: string, then: RuleStep[], over: Record<string, unknown> = {}, when: Partial<RuleWhen> = {}, conditions: RuleDefinition['if'] = []) => row({
  id, name: id, project_id: 'ideas', enabled: 1, trigger_kind: 'definition',
  definition: { v: 1, when: { on: 'button', ...when }, if: conditions, then, options: {} }, ...over,
});
const one = (id: string) => byId('task', id) as Task;

beforeEach(() => {
  reset();
  applyChanges({
    project: [project('ideas'), project('app')],
    state: [
      state('i-new', 'ideas', 'New', 'backlog', 'A'), state('i-look', 'ideas', 'In Review', 'started', 'B'), state('i-no', 'ideas', 'Rejected', 'cancelled', 'C'),
      state('a-back', 'app', 'Backlog', 'backlog', 'A'), state('a-todo', 'app', 'To do', 'unstarted', 'B'), state('a-review', 'app', 'in review', 'started', 'C'),
    ],
    label: [row({ id: 'l-idea', project_id: 'ideas', name: 'idea' }), row({ id: 'l-bug', project_id: 'app', name: 'Bug' })],
    member: ['ada', 'lin'].map((id) => row({ id: `m-${id}`, user_id: id, role: 'member' })),
    user: ['ada', 'lin'].map((id) => row({ id, name: id === 'ada' ? 'Ada' : 'Lin' })),
    task: [task('1', { title: '[bug] Till is slow', labels: ['l-idea'], description: 'x' }), task('2'), task('3', { project_id: 'app', state_id: 'a-review' })],
  } as never);
});

describe('the buttons on a task', () => {
  it('are the ones of its project and of every project, where the conditions hold', () => {
    applyChanges({
      automation: [
        button('here', [{ do: 'archive' }]), button('there', [{ do: 'archive' }], { project_id: 'app' }), button('off', [{ do: 'archive' }], { enabled: 0 }),
        button('mine', [{ do: 'archive' }], {}, {}, [{ assignee: ['ada'] }]),
        // Picked in one project, and meant by its name in the other.
        button('in review', [{ do: 'archive' }], { project_id: null }, {}, [{ state: ['i-look'] }]),
        row({ id: 'rule', name: 'rule', project_id: 'ideas', enabled: 1, definition: { v: 1, when: { on: 'created' }, if: [], then: [{ do: 'archive' }] } }),
      ],
    } as never);
    const names = (...ids: string[]) => buttonsFor(ids.map(one)).map(({ rule }) => rule.name).sort();
    assert.deepEqual(names('1'), ['here']);
    assert.deepEqual(names('3'), ['in review', 'there']);
    assert.deepEqual(names('1', '3'), [], 'together, what every one of them offers');
  });
});

describe('pressing one', () => {
  const accept: RuleStep[] = [
    { do: 'move', project: 'app' }, { do: 'assign', how: 'add', who: [{ kind: 'answer', ref: 'who' }] }, { do: 'label_prefix' }, { do: 'comment', text: '{actor} gave it to {who}: {title}' },
  ];
  const setup = () => {
    applyChanges({ automation: [button('Accept', accept, {}, { ask: [{ id: 'who', kind: 'person', label: 'Who?' }] } as never)] } as never);
    const { rule, definition } = buttonsFor([one('1')])[0];
    return (ids: string[]) => press(rule, definition, ids.map(one), 'ada', { who: 'lin' });
  };

  it('does all of it at once, and puts all of it back', async () => {
    const before = [one('1'), one('2')].map((entry) => ({ ...entry }));
    const done = await setup()(['1', '2']);
    assert.deepEqual([done.count, done.left.sort()], [2, ['1', '2']]);
    assert.deepEqual([one('1').project_id, one('1').state_id, one('1').title, one('1').labels, one('1').assignees], ['app', 'a-back', 'Till is slow', ['l-bug'], ['lin']]);
    assert.deepEqual([one('2').project_id, one('2').title, one('2').labels], ['app', 'Task 2', []], 'a title with no word in brackets stays as it is');
    assert.deepEqual(list('comment').map((entry) => entry.body), ['Ada gave it to Lin: Till is slow', 'Ada gave it to Lin: Task 2']);

    done.undo!();
    const same = ['project_id', 'state_id', 'title', 'labels', 'assignees'] as const;
    for (const was of before) for (const field of same) assert.deepEqual(one(was.id)[field], was[field], `${was.id} ${field}`);
    assert.equal(list('comment').length, 0);
  });

  it('knows whether somebody is done with the task', async () => {
    applyChanges({ automation: [button('Look', [{ do: 'move', state: 'i-look' }]), button('Reject', [{ do: 'move', state: 'i-no' }])] } as never);
    const by = (name: string) => buttonsFor([one('1')]).find(({ rule }) => rule.name === name)!;
    assert.deepEqual((await press(by('Look').rule, by('Look').definition, [one('1')], 'ada', {})).left, []);
    assert.deepEqual((await press(by('Reject').rule, by('Reject').definition, [one('1')], 'ada', {})).left, ['1']);
  });
});

describe('the rules to start from', () => {
  it('can be saved as they come, or say what is left to choose', () => {
    for (const starter of STARTERS) {
      const seed = startFrom(starter, 'ideas', t);
      const problems = problemsOf(seed.definition, { project: 'ideas', admin: true, look }).map((problem) => problem.code);
      // No column for planned work here, no address to listen on, and nothing has arrived to take a title from.
      const open: Record<string, string[]> = { pick: ['nothing'], merged: ['hook_needed', 'nothing'], alert: ['hook_needed', 'title_needed'] };
      assert.deepEqual(problems, open[starter.id] ?? [], starter.id);
    }
  });
});

describe('a condition somebody has not finished', () => {
  it('is found, whatever stands beside it, and never quietly dropped', () => {
    const done = [{ not: { label: ['l'] }, priority: ['high' as const], field: { f: [''] } }, { text: 'till', blocked: false }];
    assert.equal(unfinished(done), false);
    assert.deepEqual(tidy(done), done);
    for (const open of [{ label: [] }, { not: { state: [] } }, { field: { f: [] } }, { text: ' ' }]) {
      assert.equal(unfinished([...done, { priority: ['low'], ...open }]), true, JSON.stringify(open));
      assert.deepEqual(tidy([{ priority: ['low'], ...open }]), [{ priority: ['low'] }]);
    }
  });
});
