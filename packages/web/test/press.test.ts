/**
 * Pressing a button on this device, with nobody to ask.
 *
 * The server's half is `rules.test.ts` over there: the same button, pressed
 * through the API. Here nothing answers — what is on the screen afterwards is
 * the plan this device made, and what it queued is what the server will be told.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { Automation, RuleDefinition, RuleStep, RuleWhen, Task } from '@kolibri/shared';
import type { Pressed } from '../src/modules/automation/press';
import { installBrowser } from './browser.ts';

installBrowser();

const { applyChanges, byId, list, reset } = await import('../src/kernel/sync/store');
const { buttonsFor, press } = await import('../src/modules/automation/press');
const { STARTERS, startFrom } = await import('../src/modules/automation/starters');
const { translate } = await import('../src/kernel/i18n/i18n');
const { findMentions, problemsOf, unfinished } = await import('@kolibri/shared');
const { tidy } = await import('../src/modules/automation/tidy');
const { look, projectsWithout } = await import('../src/modules/automation/mirror');
const { pressSaid, tone } = await import('../src/modules/automation/outcome');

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

describe('a comment a button writes', () => {
  it('names whom its own sentence names, and nobody the title of the task happens to', async () => {
    applyChanges({ task: [task('2', { title: 'Offer for @lin' })], automation: [button('Say', [{ do: 'comment', text: '@ada look: {title}' }])] } as never);
    const { rule, definition } = buttonsFor([one('2')])[0];
    await press(rule, definition, [one('2')], 'ada', {});
    const body = String(list('comment')[0]?.body);
    assert.deepEqual([body.replaceAll('\u2060', ''), findMentions(list('user'), body)], ['@ada look: Offer for @lin', ['ada']]);
  });
});

describe('a move to another project', () => {
  it('takes along what the steps before it did to the task', async () => {
    applyChanges({
      label: [row({ id: 'l-bug-here', project_id: 'ideas', name: 'Bug' })],
      automation: [button('Accept', [{ do: 'label_prefix' }, { do: 'label', remove: ['l-idea'] }, { do: 'move', project: 'app' }])],
    } as never);
    const { rule, definition } = buttonsFor([one('1')])[0];
    await press(rule, definition, [one('1')], 'ada', {});
    assert.deepEqual([one('1').title, one('1').project_id, one('1').labels], ['Till is slow', 'app', ['l-bug']]);
  });

  it('does not count a reviewer who is not on the project it goes to', async () => {
    applyChanges({
      project: [project('app', { visibility: 'private' })],
      projectMember: [row({ id: 'pm-ada', project_id: 'app', user_id: 'ada' })],
      state: [{ ...state('a-look', 'app', 'Checked', 'started', 'D'), needs: ['reviewer'], needs_mode: 'refuse' }],
      task: [task('1', { reviewer_id: 'lin' }), task('2', { reviewer_id: 'ada' })],
      automation: [button('Check', [{ do: 'move', project: 'app', state: 'a-look' }])],
    } as never);
    const { rule, definition } = buttonsFor([one('1')])[0];
    const done = await press(rule, definition, [one('1'), one('2')], 'ada', {});
    assert.deepEqual([one('1').project_id, one('2').project_id, done.short.flatMap((step) => step.needs ?? [])], ['ideas', 'app', ['reviewer']]);
  });
});

describe('the rules to start from', () => {
  it('can be saved as they come, or say what is left to choose', () => {
    for (const starter of STARTERS) {
      const seed = startFrom(starter, 'ideas', t);
      const problems = problemsOf(seed.definition, { project: 'ideas', admin: true, look }).map((problem) => problem.code);
      // No column for planned work here, and no address to listen on.
      // Where accepted ideas go is somebody's to say, however much work there is in the other project.
      const open: Record<string, string[]> = { accept: ['project_needed'], pick: ['nothing'], merged: ['hook_needed', 'nothing'], alert: ['hook_needed'] };
      assert.deepEqual(problems, open[starter.id] ?? [], starter.id);
    }
  });

  const built = (id: string, project: string | null) => startFrom(STARTERS.find((entry) => entry.id === id)!, project, t).definition;
  const pressed = (definition: RuleDefinition, answers: Record<string, string>, id = '1') => {
    applyChanges({ automation: [button('it', definition.then, { definition, project_id: null })] } as never);
    return press(byId('automation', 'it') as Automation, definition, [one(id)], 'ada', answers);
  };

  it('take an accepted idea to the backlog of the project somebody chooses, whichever column it was in', async () => {
    const definition = built('accept', 'ideas');
    definition.then = definition.then.map((step) => (step.do === 'move' ? { ...step, project: 'app' } : step));
    applyChanges({ task: [task('1', { state_id: 'i-look' })] } as never);
    await pressed(definition, { who: 'lin' });
    assert.deepEqual([one('1').project_id, one('1').state_id, one('1').assignees], ['app', 'a-back', ['lin']]);
  });

  it('write a whole sentence when somebody defers with only a day, only a reason, or neither', async () => {
    const said: string[] = [];
    for (const answers of [{ reason: 'No budget' }, { until: '2027-03-01' }, {}] as Record<string, string>[]) {
      await pressed(built('defer', 'ideas'), answers);
      said.push(...list('comment').map((entry) => String(entry.body)));
      applyChanges({ comment: list('comment').map((entry) => ({ ...entry, deleted_at: 9 })) } as never);
    }
    assert.deepEqual(said, ['Deferred. Until: not said. Why: No budget', 'Deferred. Until: March 1, 2027. Why: not said', 'Deferred. Until: not said. Why: not said']);
  });

  it('name the kind of column for every project, because the next one calls its own something else', async () => {
    applyChanges({ state: [state('a-no', 'app', 'Abgebrochen', 'cancelled', 'D')] } as never);
    for (const id of ['defer', 'reject', 'pick', 'merged']) {
      const move = built(id, null).then.find((step) => step.do === 'move')!;
      assert.ok('group' in move && move.group && !move.state, id);
    }
    for (const [id, column] of [['1', 'i-no'], ['3', 'a-no']]) {
      const done = await pressed(built('reject', null), { reason: 'no budget' }, id);
      assert.deepEqual([one(id).state_id, done.short], [column, []]);
    }
  });
});

describe('a button whose step comes to nothing', () => {
  const said = (done: Pressed, definition: RuleDefinition, count = 1) =>
    pressSaid({ name: 'Reject', definition }, done, Array.from({ length: count }, (_, at) => ({ identifier: `IDEA-${at + 1}` })), 'en', t as never);
  const give = (then: RuleStep[]) => {
    applyChanges({ automation: [button('Reject', then, { project_id: null })] } as never);
    const rule = byId('automation', 'Reject') as Automation;
    return { rule, definition: rule.definition as RuleDefinition };
  };

  it('says so, and which one, instead of looking like a success', async () => {
    // Picked in "ideas"; the task is in "app", which has no column of that name.
    const { rule, definition } = give([{ do: 'move', state: 'i-no' }, { do: 'comment', text: 'Rejected' }]);
    const done = await press(rule, definition, [one('3')], 'ada', {});
    assert.deepEqual([done.count, done.shortOn, one('3').state_id], [1, 1, 'a-review']);
    assert.equal(said(done, definition), 'Reject: IDEA-1. Not done: “Move it”, no such column in this project');
    assert.equal(said({ ...done, count: 3, shortOn: 2 }, definition, 3), 'Reject: 3 tasks. Not done on 2 tasks: “Move it”, no such column in this project');
  });

  it('does not mention what was so already, or a title without a word in brackets', async () => {
    const { rule, definition } = give([{ do: 'priority', to: 'none' }, { do: 'label_prefix' }, { do: 'comment', text: 'Seen' }]);
    const done = await press(rule, definition, [one('3')], 'ada', {});
    assert.deepEqual(done.short, []);
    assert.equal(said(done, definition), 'Reject: IDEA-1');
  });

  it('does nothing at all when the task would go where this person cannot put it', async () => {
    const { rule, definition } = give([{ do: 'move', project: 'secret' }, { do: 'comment', text: 'Handed over' }]);
    const done = await press(rule, definition, [one('1')], 'lin', {});
    assert.deepEqual([done.count, done.closed, one('1').project_id, list('comment').length], [0, true, 'ideas', 0]);
    assert.match(said(done, definition), /Nothing was changed/);
  });

  it('is told apart in the log from one that did all of it', () => {
    const skipped = (why: string) => ({ commented: true, skipped: [{ index: 0, why }] });
    assert.deepEqual([tone('', { commented: true }), tone('', skipped('already')), tone('', skipped('no_column')), tone('nothing', skipped('no_column')), tone('failed')], ['ok', 'ok', 'part', 'off', 'bad']);
  });

  it('is said while the rule is being written: which projects have no such column', () => {
    applyChanges({ project: [project('secret', { visibility: 'private' })] } as never);
    const names = (definition: Partial<RuleDefinition>, step: Extract<RuleStep, { do: 'move' }>) => projectsWithout({ when: { on: 'created' }, if: [], ...definition }, step).map((entry) => entry.name);
    assert.deepEqual(names({}, { do: 'move', state: 'i-no' }), ['app']);
    assert.deepEqual(names({}, { do: 'move', state: 'i-look' }), [], 'called the same but for the capital');
    assert.deepEqual(names({}, { do: 'move', group: 'backlog' }), []);
    assert.deepEqual(names({ when: { on: 'entered', states: ['i-new'] } }, { do: 'move', state: 'i-no' }), [], 'never set off there');
    assert.deepEqual(names({ if: [{ not: { project: ['app'] } }] }, { do: 'move', state: 'i-no' }), [], 'left out by name');
  });
});

describe('a parent and its last part, pressed together', () => {
  it('are both finished, whichever was ticked first', async () => {
    applyChanges({
      state: [row({ id: 'i-done', project_id: 'ideas', name: 'Done', group_key: 'completed', sort_order: 'D', needs: ['subtasks'], needs_mode: 'refuse' })],
      task: [task('2', { parent_id: '1' })],
      automation: [button('Done', [{ do: 'move', state: 'i-done' }])],
    } as never);
    const { rule, definition } = buttonsFor([one('1'), one('2')])[0];
    const done = await press(rule, definition, [one('1'), one('2')], 'ada', {});
    assert.deepEqual([one('1').state_id, one('2').state_id, done.count, done.short], ['i-done', 'i-done', 2, []]);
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
