/**
 * Asking somebody to look at a task, and what their answer does here.
 *
 * Over the real store and the real outbox: an answer is given on a train as
 * often as at a desk, so what is pinned is what this device shows then, what
 * it queues for the server, and what taking it back leaves behind.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { Mutation, User } from '@kolibri/shared';
import { installBrowser, net, settle } from './browser.ts';

installBrowser();
net.online = false;

const { applyChanges, byId, list, reset } = await import('../src/kernel/sync/store');
const idb = await import('../src/kernel/sync/idb');
const { moveTasksToProject, update, updateTasks } = await import('../src/kernel/sync/mutations');
const { answersFor, askable, inReview, openReviews, reviewsFor, sendBack } = await import('../src/modules/work/review');

const column = (id: string, group_key: string, sort_order: string) =>
  ({ id, name: id.split('/')[1], project_id: id.split('/')[0], group_key, sort_order, allowed_roles: [] });
const task = (id: string, over: object = {}) => ({
  id, identifier: id, title: id, workspace_id: 'w', project_id: 'web', state_id: 'web/In Review', archived: 0, sort_order: 'V',
  assignees: ['lin'], reviewer_id: 'ada', state_since: 1000, created_at: 1, ...over,
});

/** What is waiting to be sent since the last time somebody asked. */
const seen = new Set<string>();
async function queued(): Promise<Mutation[]> {
  await settle();
  const fresh = ((await idb.readAll(idb.OUTBOX)) as Mutation[]).filter((one) => !seen.has(one.id));
  for (const one of fresh) seen.add(one.id);
  return fresh;
}

beforeEach(async () => {
  reset();
  await queued();
  applyChanges({
    project: [
      { id: 'web', name: 'Web', workspace_id: 'w', visibility: 'public' }, { id: 'plain', name: 'Plain', workspace_id: 'w', visibility: 'public' },
      { id: 'closed', name: 'Closed', workspace_id: 'w', visibility: 'private' },
    ],
    projectMember: [{ id: 'pm1', project_id: 'closed', user_id: 'ada' }, { id: 'pm2', project_id: 'closed', user_id: 'lin', deleted_at: 1 }],
    state: [
      column('web/Todo', 'unstarted', 'A'), column('web/Doing', 'started', 'B'), column('web/In Review', 'started', 'C'),
      column('web/Done', 'completed', 'D'), column('web/Dropped', 'cancelled', 'E'),
      column('plain/Doing', 'started', 'B'), column('plain/Polish', 'started', 'C'), column('plain/Done', 'completed', 'D'),
      column('closed/Doing', 'started', 'B'),
    ],
  } as never);
});

const at = (id: string) => byId('task', id)!;

describe('what waits for somebody', () => {
  it('is what stands in the column for it, whoever waited longest first', () => {
    applyChanges({
      task: [
        task('late', { state_since: 5000 }), task('early', { state_since: 2000 }), task('grace', { reviewer_id: 'grace' }), task('nobody', { reviewer_id: null }),
        task('before', { reviewer_id: undefined }), task('doing', { state_id: 'web/Doing' }), task('done', { state_id: 'web/Done' }),
        task('elsewhere', { workspace_id: 'other' }),
      ],
    } as never);
    assert.deepEqual([...openReviews().keys()].sort(), ['early', 'elsewhere', 'grace', 'late']);
    assert.deepEqual(reviewsFor('ada', 'w').map((one) => [one.task.id, one.since]), [['early', 2000], ['late', 5000]]);
  });

  it('has waited since they were asked, where that was later', () => {
    applyChanges({
      task: [task('late', { state_since: 5000 }), task('early', { state_since: 2000 })],
      notification: [
        { id: 'n1', kind: 'review_requested', task_id: 'early', user_id: 'ada', created_at: 9000 },
        { id: 'n2', kind: 'comment', task_id: 'late', user_id: 'ada', created_at: 9999 },
      ],
    } as never);
    assert.deepEqual(reviewsFor('ada', 'w').map((one) => [one.task.id, one.since]), [['late', 5000], ['early', 9000]]);
  });

  it('is anything open with a name on it in a project without such a column', () => {
    applyChanges({ task: [task('a', { project_id: 'plain', state_id: 'plain/Doing' }), task('b', { project_id: 'plain', state_id: 'plain/Done' })] } as never);
    assert.deepEqual([...openReviews()], [['a', 'ada']]);
    assert.equal(inReview(at('a')), false);
  });
});

describe('who can be asked', () => {
  it('is everybody who can open every one of the projects', () => {
    const people = ['ada', 'lin', 'grace'].map((id) => ({ id, name: id })) as User[];
    const names = (projects: string[]) => askable(people, projects).map((one) => one.id);
    assert.deepEqual(names(['web', 'plain']), ['ada', 'lin', 'grace']);
    assert.deepEqual(names(['web', 'closed']), ['ada'], 'Lin was taken off it');
    assert.deepEqual(names([]), ['ada', 'lin', 'grace']);
  });
});

describe('the two answers', () => {
  const into = (id: string, role = 'member') => {
    const answers = answersFor(at(id), role);
    return answers && [answers.approve?.name, answers.back?.name];
  };

  it('are offered on what waits, and in the column for it with nobody asked', () => {
    applyChanges({
      task: [
        task('asked'), task('open', { reviewer_id: null }), task('doing', { state_id: 'web/Doing' }), task('done', { state_id: 'web/Done' }),
        task('away', { archived: 1 }), task('plain', { project_id: 'plain', state_id: 'plain/Polish' }),
      ],
    } as never);
    assert.deepEqual(into('asked'), ['Done', 'Doing']);
    assert.deepEqual(into('open'), ['Done', 'Doing']);
    assert.deepEqual(into('plain'), ['Done', 'Doing']);
    for (const id of ['doing', 'done', 'away']) assert.equal(into(id), null, id);
  });

  it('pass over a column this person may not move work into, and are not for a guest', () => {
    applyChanges({ task: [task('asked')] } as never);
    update('state', 'web/Done', { allowed_roles: ['admin'] });
    assert.deepEqual(into('asked'), [undefined, 'Doing']);
    assert.deepEqual(into('asked', 'admin'), ['Done', 'Doing']);
    assert.equal(into('asked', 'guest'), null);
  });

  it('approve moves it to the finished column, and can be taken back', async () => {
    applyChanges({ task: [task('asked')] } as never);
    const { undo } = updateTasks([at('asked')], { state_id: answersFor(at('asked'), 'member')!.approve!.id });
    assert.equal(at('asked').state_id, 'web/Done');
    assert.equal(at('asked').reviewer_id, 'ada', 'the task goes on saying who looked at it');
    assert.equal(openReviews().size, 0);
    undo();
    assert.equal(at('asked').state_id, 'web/In Review');
    assert.deepEqual((await queued()).map((one) => [one.entity, one.patch, one.button]),
      [['task', { state_id: 'web/Done' }, undefined], ['task', { state_id: 'web/In Review' }, undefined]]);
  });

  it('send back leaves the sentence and moves it, as two changes the server knows to be one answer', async () => {
    applyChanges({ task: [task('asked')] } as never);
    const undo = sendBack(at('asked'), byId('state', 'web/Doing')!, '  The prices are missing ', 'ada');
    assert.equal(at('asked').state_id, 'web/Doing');
    assert.equal(at('asked').reviewer_id, 'ada', 'the next round goes to the same person');
    const [said] = list('comment');
    assert.deepEqual([said.task_id, said.author_id, said.body], ['asked', 'ada', 'The prices are missing']);
    assert.deepEqual((await queued()).map((one) => [one.entity, one.button]), [['comment', 'sent_back'], ['task', 'sent_back']], 'the sentence first');
    undo();
    assert.equal(at('asked').state_id, 'web/In Review');
    assert.deepEqual(list('comment'), []);
    assert.deepEqual((await queued()).map((one) => [one.entity, one.button]), [['task', undefined]], 'and taking it back is not another answer');
    const left = (await idb.readAll(idb.OUTBOX)) as Mutation[];
    assert.ok(!left.some((one) => one.entityId === said.id), 'nor is anybody told of a sentence that never left');
  });

  it('send back takes the name off where nothing else says that something waits', () => {
    applyChanges({ task: [task('here', { project_id: 'plain', state_id: 'plain/Doing' })] } as never);
    const undo = sendBack(at('here'), answersFor(at('here'), 'member')!.back!, 'Not yet', 'ada');
    assert.deepEqual([at('here').state_id, at('here').reviewer_id], ['plain/Doing', null]);
    assert.equal(openReviews().size, 0, 'it has been answered');
    undo();
    assert.equal(at('here').reviewer_id, 'ada');
  });

  it('a move to another project that cost the task its reviewer gives them back', () => {
    applyChanges({ task: [task('asked', { reviewer_id: 'grace' })] } as never);
    const { undo } = moveTasksToProject(['asked'], 'closed');
    // What the server answers: Grace cannot open the project it went to.
    applyChanges({ task: [{ ...at('asked'), reviewer_id: null }] } as never);
    undo();
    assert.deepEqual([at('asked').project_id, at('asked').reviewer_id], ['web', 'grace']);
  });
});
