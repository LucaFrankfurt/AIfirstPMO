/**
 * What one change sets off: which rules hear it, in which order, and what each
 * of them finds when its turn comes.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ada, all, api, lin, patch, place, project, read, rule, runs, task, template, told, type Project } from './rules-kit.ts';

const comment = (id: string, who = ada) => api(who, `/api/workspaces/${place.ws}/comments`, { task_id: id, body: 'go' });
const press = (id: string, taskIds: string[]) => api(ada, `/api/rules/${id}/press`, { task_ids: taskIds });
const blocks = (blocker: string, waiting: string) =>
  api(ada, `/api/workspaces/${place.ws}/relations`, { task_id: blocker, related_task_id: waiting, kind: 'blocks' });
const column = async (p: Project, name: string): Promise<string> =>
  (await api(ada, `/api/workspaces/${place.ws}/states`, { project_id: p.id, name, group_key: 'started' })).id;
const label = (p: Project, name: string): string => Object.entries(p.labels).find(([known]) => known.toLowerCase() === name)![1];

describe('one change that is news to several tasks', () => {
  it('sets a rule off for each task that was waiting for it', async () => {
    const p = await project();
    const made = await rule(p, { when: { on: 'unblocked' }, then: [{ do: 'priority', to: 'high' }] });
    const blocker = await task(p);
    const waiting = [await task(p), await task(p), await task(p)];
    for (const one of waiting) await blocks(blocker.id, one.id);
    await patch(blocker.id, { state_id: p.states.Done });
    assert.deepEqual(waiting.map((one) => read(one.id).priority), ['high', 'high', 'high']);
    assert.equal(runs(made.id).length, 3, 'and has a line for each in its log');
  });

  it('is one thing to a rule that could have heard of it in two ways', async () => {
    const p = await project();
    const made = await rule(p, { when: { on: 'entered', states: [p.states['In Progress']], groups: ['started'] }, then: [{ do: 'priority', to: 'low' }] });
    const mine = await task(p);
    await patch(mine.id, { state_id: p.states['In Progress'], priority: 'high' });
    assert.equal(runs(made.id).length, 1);
  });
});

describe('the order of the list', () => {
  it('decides which of two rules moves a task, also when an earlier rule sets the later one off', async () => {
    const p = await project();
    const [x, y] = [await column(p, 'X'), await column(p, 'Y')];
    await rule(p, { when: { on: 'commented' }, then: [{ do: 'priority', to: 'high' }] }, { name: 'only a priority' });
    await rule(p, { when: { on: 'commented' }, then: [{ do: 'move', state: x }] }, { name: 'to X' });
    const late = await rule(p, { when: { on: 'changed', field: 'priority' }, then: [{ do: 'move', state: y }] }, { name: 'to Y' });
    const mine = await task(p);
    await comment(mine.id);
    assert.equal(read(mine.id).state_id, x);
    assert.deepEqual(runs(late.id).map((run) => run.detail.skipped), [[{ index: 0, why: 'moved' }]], 'the other one says that it came second');
  });

  it('leaves nothing of a rule that failed for the rules after it to hear', async () => {
    const p = await project();
    const long = await template({ project_id: p.id, title: 'Long', as_subtasks: 1, subtasks: Array.from({ length: 60 }, (_, i) => `Step ${i}`) });
    const greedy = await rule(p, { when: { on: 'commented' }, then: [{ do: 'priority', to: 'urgent' }, { do: 'file', template: long.id, who: [{ kind: 'user', ref: ada.id }] }] });
    const set = await rule(p, { when: { on: 'changed', field: 'priority' }, then: [{ do: 'due', in_days: 1 }] });
    const mine = await task(p);
    await comment(mine.id);
    assert.equal(runs(greedy.id)[0].skipped, 'limit');
    assert.deepEqual([read(mine.id).priority, runs(set.id).length], ['none', 0]);
  });
});

describe('a rule that wants to write too much', () => {
  it('is stopped alone, and the next one still does its small thing', async () => {
    const p = await project();
    const long = await template({ project_id: p.id, title: 'Long', as_subtasks: 1, subtasks: Array.from({ length: 60 }, (_, i) => `Step ${i}`) });
    const greedy = await rule(p, { when: { on: 'commented' }, then: [{ do: 'file', template: long.id, who: [{ kind: 'user', ref: ada.id }] }] });
    const small = await rule(p, { when: { on: 'commented' }, then: [{ do: 'priority', to: 'high' }] });
    const mine = await task(p);
    await comment(mine.id);
    assert.equal(runs(greedy.id)[0].skipped, 'limit');
    assert.equal(read(mine.id).priority, 'high', JSON.stringify(runs(small.id)[0]));
  });
});

describe('a button on the server', () => {
  it('does to the second task what it does to the first, whatever the rules made of the first', async () => {
    const p = await project();
    await rule(p, { when: { on: 'unblocked' }, then: [{ do: 'move', state: p.states['In Progress'] }] });
    const button = await rule(p, { when: { on: 'button' }, then: [{ do: 'move', state: p.states.Done }, { do: 'tell', who: [{ kind: 'user', ref: lin.id }], text: '{identifier} done' }] });
    const [a, b] = [await task(p), await task(p)];
    await blocks(a.id, b.id);
    await press(button.id, [a.id, b.id]);
    assert.deepEqual([a, b].map((one) => read(one.id).state_id), [p.states.Done, p.states.Done]);
  });

  it('may be answered by a rule that moves the task on, as the same press in the app is', async () => {
    const [ideas, app] = [await project(), await project()];
    await rule(app, { when: { on: 'assigned' }, if: [{ group: ['backlog'] }], then: [{ do: 'move', state: app.states.Todo }] });
    const accept = await rule(ideas, { when: { on: 'button' }, then: [
      { do: 'move', project: app.id, state: app.states.Backlog }, { do: 'assign', how: 'add', who: [{ kind: 'user', ref: lin.id }] },
      { do: 'tell', who: [{ kind: 'user', ref: lin.id }], text: 'Yours: {title}' },
    ] });
    const idea = await task(ideas);
    await press(accept.id, [idea.id]);
    assert.equal(read(idea.id).state_id, app.states.Todo);
  });

  it('pressed on a task and its part ends the same, in whichever order the two are named', async () => {
    const p = await project();
    const lab = await column(p, 'Lab');
    const button = await rule(p, { when: { on: 'button' }, then: [{ do: 'move', state: lab }, { do: 'finish_subtasks' }] });
    const ends = async (partFirst: boolean) => {
      const parent = await task(p);
      const part = await task(p, { parent_id: parent.id });
      await press(button.id, partFirst ? [part.id, parent.id] : [parent.id, part.id]);
      return [read(parent.id).state_id, read(part.id).state_id];
    };
    assert.deepEqual([await ends(true), await ends(false)], [[lab, p.states.Done], [lab, p.states.Done]]);
  });
});

describe('a rule that finishes the sub-tasks', () => {
  it('gets into a column that asks for them finished, in whatever order its steps stand', async () => {
    const p = await project();
    await api(ada, `/api/states/${p.states.Done}`, { needs: ['subtasks'], needs_mode: 'refuse' }, 'PATCH');
    const [finish, move] = [{ do: 'finish_subtasks' }, { do: 'move', state: p.states.Done }];
    for (const then of [[finish, move], [move, finish]]) {
      const made = await rule(p, { when: { on: 'commented' }, then });
      const parent = await task(p, { state_id: p.states['In Progress'] });
      const part = await task(p, { parent_id: parent.id });
      await comment(parent.id);
      const [run] = runs(made.id);
      assert.deepEqual([read(part.id).state_id, read(parent.id).state_id], [p.states.Done, p.states.Done], JSON.stringify(run.detail));
      assert.equal(run.detail.skipped, undefined);
      assert.deepEqual(run.detail.changed.map((change: any) => change.field), ['state_id', `subtask:${part.id}`]);
      await api(ada, `/api/automations/${made.id}`, { enabled: 0 }, 'PATCH');
    }
  });

  it('stays outside when one of them may not be finished, and says what is missing', async () => {
    const p = await project();
    await api(ada, `/api/states/${p.states.Done}`, { needs: ['subtasks', 'assignee'], needs_mode: 'refuse' }, 'PATCH');
    const made = await rule(p, { when: { on: 'commented' }, then: [{ do: 'finish_subtasks' }, { do: 'move', state: p.states.Done }] });
    const parent = await task(p, { state_id: p.states['In Progress'], assignees: [ada.id] });
    const [taken, free] = [await task(p, { parent_id: parent.id, assignees: [lin.id] }), await task(p, { parent_id: parent.id })];
    await comment(parent.id);
    assert.deepEqual([taken, free, parent].map((one) => read(one.id).state_id === p.states.Done), [true, false, false]);
    assert.deepEqual(runs(made.id)[0].detail.skipped, [{ index: 1, why: 'needs', needs: ['subtasks'] }]);
  });

  it('leaves one alone that another rule has moved in the same chain', async () => {
    const p = await project();
    await rule(p, { when: { on: 'unblocked' }, if: [{ priority: ['low'] }], then: [{ do: 'move', state: p.states['In Progress'] }] });
    const made = await rule(p, { when: { on: 'unblocked' }, if: [{ priority: ['high'] }], then: [{ do: 'finish_subtasks' }] });
    const blocker = await task(p);
    const parent = await task(p, { priority: 'high' });
    const [part, other] = [await task(p, { parent_id: parent.id, priority: 'low' }), await task(p, { parent_id: parent.id })];
    for (const one of [part, parent]) await blocks(blocker.id, one.id);
    await patch(blocker.id, { state_id: p.states.Done });
    assert.deepEqual([read(part.id).state_id, read(other.id).state_id], [p.states['In Progress'], p.states.Done]);
    assert.equal(runs(made.id).find((run) => run.task_id === parent.id)?.skipped, '');
  });
});

describe('the steps before a move to another project', () => {
  it('are still done after it: a word in the title that became a label', async () => {
    const [ideas, app] = [await project(), await project()];
    await rule(ideas, { when: { on: 'commented' }, then: [{ do: 'label_prefix' }, { do: 'move', project: app.id }] });
    const mine = await task(ideas, { title: '[Bug] Till is slow' });
    await comment(mine.id);
    const now = read(mine.id);
    assert.deepEqual([now.project_id, now.title, JSON.parse(now.labels)], [app.id, 'Till is slow', [label(app, 'bug')]]);
  });

  it('and a label that was put on it, or taken off', async () => {
    const [ideas, app] = [await project(), await project()];
    await rule(ideas, { when: { on: 'commented' }, then: [{ do: 'label', add: [label(ideas, 'bug')], remove: [label(ideas, 'feature')] }, { do: 'move', project: app.id }] });
    const mine = await task(ideas, { labels: [label(ideas, 'feature')] });
    await comment(mine.id);
    assert.deepEqual(JSON.parse(read(mine.id).labels), [label(app, 'bug')]);
  });

  it('do not count a reviewer who cannot open the project it goes to', async () => {
    const [from, to] = [await project(), await project({ visibility: 'private' })];
    await api(ada, `/api/states/${to.states['In Progress']}`, { needs: ['reviewer'], needs_mode: 'refuse' }, 'PATCH');
    const made = await rule(from, { when: { on: 'commented' }, then: [{ do: 'move', project: to.id, state: to.states['In Progress'] }] });
    const [strange, known] = [await task(from, { reviewer_id: lin.id }), await task(from, { reviewer_id: ada.id })];
    for (const one of [strange, known]) await comment(one.id);
    assert.deepEqual([strange, known].map((one) => read(one.id).project_id), [from.id, to.id]);
    assert.deepEqual(runs(made.id)[0].detail.skipped, [{ index: 0, why: 'needs', needs: ['reviewer'] }]);
    assert.equal(told(lin, 'rule_problem').length, 0, 'which is no failure of the rule');
    assert.equal(all(`SELECT 1 FROM tasks WHERE project_id = ? AND reviewer_id IS NULL`, to.id).length, 0);
  });
});
