/**
 * Who is in a private project, as this device knows and changes it.
 *
 * Over the real store and the real outbox: somebody is invited on a train as
 * often as at a desk, and what is queued then has to be what the server takes.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { Mutation, User } from '@kolibri/shared';
import { installBrowser, net, settle } from './browser.ts';

installBrowser();
net.online = false;

const { applyChanges, byId, reset } = await import('../src/kernel/sync/store');
const idb = await import('../src/kernel/sync/idb');
const { outsideOf, peopleIn, peopleOf } = await import('../src/kernel/identity/who-is-in');
const { close, ifClosed, invite, openReviewsOf, openTasksOf, stays, takeOut } = await import('../src/modules/planning/membership');

const seen = new Set<string>();
async function queued(): Promise<string[]> {
  await settle();
  const fresh = ((await idb.readAll(idb.OUTBOX)) as Mutation[]).filter((one) => !seen.has(one.id));
  for (const one of fresh) seen.add(one.id);
  return fresh.map((one) => `${one.op} ${one.entity} ${one.patch.user_id ?? one.patch.visibility ?? ''}`.trim());
}
const member = (id: string, role = 'member', over: object = {}) => ({ id: `m-${id}`, workspace_id: 'w', user_id: id, role, ...over });
const task = (id: string, project_id: string, over: object = {}) => ({ id, project_id, workspace_id: 'w', state_id: 'doing', archived: 0, assignees: [], ...over });
const people = (project: string) => [...peopleOf(project)].sort();

beforeEach(async () => {
  reset();
  await queued();
  applyChanges({
    user: ['ada', 'lin', 'grace', 'gus'].map((id) => ({ id, name: id })),
    member: [member('ada', 'owner'), member('lin'), member('grace'), member('gus', 'guest')],
    project: [
      { id: 'open', name: 'Open', workspace_id: 'w', visibility: 'public', lead_id: 'lin' },
      { id: 'closed', name: 'Closed', workspace_id: 'w', visibility: 'private', lead_id: 'ada' },
    ],
    projectMember: [
      { id: 'pm1', project_id: 'closed', user_id: 'ada' }, { id: 'pm2', project_id: 'closed', user_id: 'lin', deleted_at: 1 },
      { id: 'pm3', project_id: 'open', user_id: 'ada' },
    ],
    state: [{ id: 'doing', group_key: 'started' }, { id: 'done', group_key: 'completed' }],
  } as never);
});

describe('who is offered', () => {
  const names = (projects: string[]) => peopleIn(['ada', 'lin', 'grace'].map((id) => ({ id, name: id })) as User[], projects).map((one) => one.id);

  it('is everybody who can open every one of the projects', () => {
    assert.deepEqual(names([]), ['ada', 'lin', 'grace']);
    assert.deepEqual(names(['open']), ['ada', 'lin', 'grace'], 'An open project has a list too, and it keeps nobody out');
    assert.deepEqual(names(['open', 'closed']), ['ada'], 'Lin was taken off it');
  });

  it('and whoever was named already is said to be missing from a private one alone', () => {
    assert.deepEqual(outsideOf(['ada', 'lin', 'grace'], 'closed'), ['lin', 'grace']);
    assert.deepEqual(outsideOf(['ada', 'lin', 'grace'], 'open'), []);
  });
});

describe('putting somebody in and taking them out', () => {
  it('is one row, written once, and holds on this device at once', async () => {
    invite('closed', 'lin');
    invite('closed', 'lin');
    assert.deepEqual(people('closed'), ['ada', 'lin']);
    assert.deepEqual(await queued(), ['upsert projectMember lin']);
    takeOut('closed', 'lin');
    assert.deepEqual(people('closed'), ['ada']);
  });

  it('takes out every row there is of them', () => {
    applyChanges({ projectMember: [{ id: 'one', project_id: 'closed', user_id: 'grace' }, { id: 'two', project_id: 'closed', user_id: 'grace' }] } as never);
    takeOut('closed', 'grace');
    assert.deepEqual(people('closed'), ['ada']);
  });

  it('is not offered for the last one who can invite, nor for the lead', () => {
    assert.equal(stays('closed', 'ada'), 'last');
    invite('closed', 'gus');
    assert.equal(stays('closed', 'ada'), 'last', 'a guest invites nobody');
    assert.equal(stays('closed', 'gus'), null);
    invite('closed', 'grace');
    assert.equal(stays('closed', 'ada'), 'lead');
    assert.equal(stays('closed', 'grace'), null);
  });

  it('does not count on somebody who has left the workspace', () => {
    invite('closed', 'grace');
    applyChanges({ member: [member('grace', 'member', { deleted_at: 5 })] } as never);
    assert.equal(stays('closed', 'ada'), 'last');
    assert.equal(stays('closed', 'grace'), null, 'and they can go');
  });

  it('says how much open work still has their name on it', () => {
    applyChanges({ task: [
      task('a', 'closed', { assignees: ['lin'] }), task('b', 'closed', { assignees: ['lin'], state_id: 'done' }), task('c', 'open', { assignees: ['lin'] }),
    ] } as never);
    assert.equal(openTasksOf('closed', 'lin'), 1);
  });

  it('and how much waits for them to look at it', () => {
    applyChanges({ task: [
      task('a', 'closed', { reviewer_id: 'lin' }), task('b', 'closed', { reviewer_id: 'lin', state_id: 'done' }), task('c', 'open', { reviewer_id: 'lin' }),
      task('d', 'closed', { reviewer_id: 'ada', assignees: ['lin'] }),
    ] } as never);
    assert.deepEqual([openReviewsOf('closed', 'lin'), openTasksOf('closed', 'lin')], [1, 1]);
  });
});

describe('closing an open project', () => {
  it('keeps whoever closes it, its lead and the people on its list', () => {
    assert.deepEqual(ifClosed('open', 'grace').inside, ['grace', 'lin', 'ada']);
  });

  it('names who is in the middle of something and will be outside', () => {
    applyChanges({ task: [
      task('a', 'open', { assignees: ['gus', 'lin'] }), task('b', 'open', { assignees: ['grace'], state_id: 'done' }), task('c', 'open', { reviewer_id: 'grace' }),
    ] } as never);
    assert.deepEqual(ifClosed('open', 'ada').losing.sort(), ['grace', 'gus']);
  });

  it('puts them in before it closes the door', async () => {
    close('open', 'grace');
    assert.deepEqual(people('open'), ['ada', 'grace', 'lin']);
    assert.equal(byId('project', 'open')!.visibility, 'private');
    assert.deepEqual(await queued(), ['upsert projectMember grace', 'upsert projectMember lin', 'upsert project private']);
  });
});
