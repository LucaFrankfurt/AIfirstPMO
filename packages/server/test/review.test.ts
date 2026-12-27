/**
 * A review has one named person.
 *
 * Four things: the shared question "does this wait for somebody", who may be
 * asked, what they are told and how often, and what an assistant sees of it.
 * The answers themselves are given on a device and are in
 * `packages/web/test/review.test.ts`; what the server makes of the two changes
 * they consist of is here.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-review-${process.pid}`;

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { approvedInto, Clock, isImportantFor, isReviewColumn, SENT_BACK, sentBackInto, waitsForReview } from '@kolibri/shared';

const { server } = await import('../src/index.ts');
const { all, get, run } = await import('../src/kernel/platform/db/index.ts');
const { translate } = await import('../src/kernel/i18n/i18n.ts');

/* ------------------------------------------------------------ the question */

const column = (id: string, group_key: string, sort_order: string, name = id) => ({ id, name, group_key, sort_order });

describe('the column work waits in to be looked at', () => {
  const is = (name: string, group_key = 'started') => isReviewColumn({ name, group_key });

  it('is known by its name, in three languages', () => {
    for (const name of [
      'In Review', 'To Be Reviewed', 'Code Review', 'Review', 'QA review', 'Waiting for approval', 'Sign-off',
      'Abnahme', 'Prüfung', 'In Prüfung', 'Zu prüfen', 'Codeprüfung', 'Wird geprüft', 'Endabnahme', 'Freigabe', 'IN PRUEFUNG',
      'Relecture', 'À relire', 'En revue', 'En révision', 'À valider', 'Validation', 'Approbation',
    ]) assert.equal(is(name), true, name);
    for (const locale of ['en', 'de', 'fr'] as const) {
      const seeded = translate(locale, 'seed.stateInReview');
      assert.equal(is(seeded), true, `what a new project is given in ${locale}: ${seeded}`);
      for (const other of ['seed.stateBacklog', 'seed.stateTodo', 'seed.stateInProgress', 'seed.stateDone'] as const) {
        assert.equal(is(translate(locale, other)), false, translate(locale, other));
      }
    }
  });

  it('is not one that sounds like it, and not where the looking is over', () => {
    for (const name of ['Preview', 'In Progress', 'Reviewed', 'Review done', 'Geprüft', 'Prüfung abgeschlossen', 'Needs revision', 'Testing', 'Freitag', '', 'Interview']) {
      assert.equal(is(name), false, name);
    }
    assert.equal(is('In Review', 'completed'), false, 'a finished column is not one, whatever it is called');
    assert.equal(is('To Be Reviewed', 'unstarted'), true, 'a column somebody added counts as not started until they say otherwise');
    assert.equal(isReviewColumn(undefined), false);
  });
});

describe('what waits for somebody', () => {
  const flow = [column('todo', 'unstarted', 'A'), column('doing', 'started', 'B'), column('In Review', 'started', 'C'), column('done', 'completed', 'D')];
  const task = (over: object = {}) => ({ state_id: 'In Review', reviewer_id: 'ada', archived: 0, ...over });

  it('is a task with a name on it, in the column for it', () => {
    assert.equal(waitsForReview(task(), flow), true);
    assert.equal(waitsForReview(task({ reviewer_id: null }), flow), false);
    assert.equal(waitsForReview(task({ reviewer_id: undefined }), flow), false, 'a row from before the field');
    assert.equal(waitsForReview(task({ state_id: 'doing' }), flow), false, 'still being worked on');
    assert.equal(waitsForReview(task({ state_id: 'done' }), flow), false);
    assert.equal(waitsForReview(task({ archived: 1 }), flow), false);
    assert.equal(waitsForReview(task({ state_id: 'elsewhere' }), flow), false);
  });

  it('is any open one where the project has no such column', () => {
    const plain = flow.filter((one) => one.id !== 'In Review');
    assert.equal(waitsForReview(task({ state_id: 'doing' }), plain), true);
    assert.equal(waitsForReview(task({ state_id: 'done' }), plain), false);
  });
});

describe('where an answer sends it', () => {
  const into = (columns: ReturnType<typeof column>[], from: string) => sentBackInto(columns, from)?.id;

  it('is back to the last column of work before the review', () => {
    const flow = [
      column('In Review', 'started', 'D'), column('done', 'completed', 'E'), column('released', 'completed', 'F'), column('doing', 'started', 'B'),
      column('testing', 'started', 'C'), column('todo', 'unstarted', 'A'),
    ];
    assert.equal(into(flow, 'In Review'), 'testing');
    assert.equal(approvedInto(flow)?.id, 'done', 'and approved work goes to the first finished one, in the board’s order');
  });

  it('is the first column of work where none stands before it, and the one before it where there is none', () => {
    assert.equal(into([column('To Be Reviewed', 'unstarted', 'A'), column('doing', 'started', 'B'), column('polish', 'started', 'C')], 'To Be Reviewed'), 'doing');
    assert.equal(into([column('todo', 'unstarted', 'A'), column('In Review', 'started', 'B'), column('done', 'completed', 'C')], 'In Review'), 'todo');
    assert.equal(into([column('In Review', 'started', 'B'), column('done', 'completed', 'C')], 'In Review'), undefined, 'nowhere to go back to');
    assert.equal(approvedInto([column('todo', 'unstarted', 'A')]), undefined);
  });

  it('is where the work is done, in a project without a column for reviews', () => {
    const plain = [column('todo', 'unstarted', 'A'), column('doing', 'started', 'B'), column('testing', 'started', 'C')];
    assert.equal(into(plain, 'testing'), 'doing');
    assert.equal(into(plain, 'doing'), 'doing', 'which may be where it is');
    assert.equal(into([column('todo', 'unstarted', 'A')], 'todo'), 'todo');
  });
});

/* -------------------------------------------------------------- the server */

type Person = { id: string; cookie: string };
type Caller = { cookie?: string; token?: string };
let base = '';
let ws = '';
let project = '';
let closed = '';
let states: Record<string, string> = {};
let ada: Person;
let grace: Person;
let lin: Person;
let guest: Person;
let token = '';

async function call<T = any>(who: Caller, path: string, body?: unknown, method?: string): Promise<T> {
  const response = await fetch(`${base}${path}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(who.cookie ? { cookie: who.cookie } : {}),
      ...(who.token ? { authorization: `Bearer ${who.token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = response.headers.get('set-cookie');
  if (set) who.cookie = set.split(';')[0];
  const text = await response.text();
  if (!response.ok) throw new Error(`${response.status} ${path}: ${text}`);
  return (text ? JSON.parse(text) : null) as T;
}

const join = async (name: string, role = 'member'): Promise<Person> => {
  const invite = await call(ada, `/api/workspaces/${ws}/invites`, { role });
  const who: Person = { id: '', cookie: '' };
  who.id = (await call(who, '/api/auth/register', { email: `${name}@review.test`, name, password: 'correct horse battery' })).user.id;
  await call(who, `/api/invites/${invite.code}/accept`, {});
  return who;
};

/** A tool call, as Ada's assistant. */
async function assistant(name: string, args: Record<string, unknown> = {}): Promise<any> {
  const answer = await call({ token }, '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  if (answer.error || answer.result?.isError) throw new Error(answer.error?.message ?? answer.result.content[0].text);
  return answer.result.structuredContent;
}

const make = (fields: Record<string, unknown> = {}, who: Caller = ada) =>
  call(who, `/api/workspaces/${ws}/tasks`, { project_id: project, title: 'Pricing page', state_id: states.Todo, ...fields });
const patch = (who: Caller, id: string, fields: Record<string, unknown>) => call(who, `/api/tasks/${id}`, fields, 'PATCH');
const move = (who: Caller, id: string, to: string) => patch(who, id, { state_id: states[to] });

const heard = (who: Person) =>
  all<any>(`SELECT kind, title, body, actor_id, task_id FROM notifications WHERE user_id = ? ORDER BY created_at, rowid`, who.id);
const forget = () => run(`DELETE FROM notifications`);

/** What a device sends when somebody presses "Send back": the sentence and the move, both marked. */
// A step ahead, so that what was changed a moment ago by hand is never the later of the two.
const device = new Clock('phone', () => Date.now() + 20);
const marked = (entity: string, entityId: string, fields: Record<string, unknown>) =>
  ({ id: crypto.randomUUID(), entity, entityId, op: 'upsert', patch: fields, hlc: device.now(), button: SENT_BACK });
const pushAs = (who: Person, mutations: unknown[]) => call(who, '/api/sync/push', { workspaceId: ws, clientId: 'phone', mutations });
async function sendBack(who: Person, task: any, sentence: string, to: Record<string, unknown>): Promise<any> {
  const answer = await pushAs(who, [
    marked('comment', crypto.randomUUID(), { task_id: task.id, body: sentence, author_id: who.id }), marked('task', task.id, to),
  ]);
  assert.deepEqual(answer.rejected, []);
  return answer;
}

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  ada = { id: '', cookie: '' };
  const session = await call(ada, '/api/auth/register', { email: 'ada@review.test', name: 'Ada', password: 'correct horse battery' });
  ada.id = session.user.id;
  ws = session.workspaces[0].id;
  [grace, lin] = [await join('Grace'), await join('Lin')];
  guest = await join('Greta', 'guest');
  project = (await call(ada, `/api/workspaces/${ws}/projects`, { name: 'Website', key: 'WEB' })).id;
  closed = (await call(ada, `/api/workspaces/${ws}/projects`, { name: 'Closed', key: 'CLO', visibility: 'private' })).id;
  // The seeded rule files a task of its own on the way into In Review.
  run(`UPDATE automations SET enabled = 0`);
  states = Object.fromEntries((await call(ada, `/api/workspaces/${ws}/states?project_id=${project}`)).map((s: any) => [s.name, s.id]));
  token = (await call(ada, '/api/tokens', { name: 'assistant', workspaceId: ws })).token;
});
after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});
beforeEach(forget);

describe('who can be asked', () => {
  it('is somebody who can open the project, on a new task and on one that is there', async () => {
    const it_ = await make({ project_id: closed, state_id: undefined });
    for (const who of [guest, grace]) {
      await assert.rejects(patch(ada, it_.id, { reviewer_id: who.id }), /reviewer_outside/, 'not on a private project they are not in');
      await assert.rejects(make({ project_id: closed, state_id: undefined, reviewer_id: who.id }), /reviewer_outside/);
    }
    await assert.rejects(patch(ada, it_.id, { reviewer_id: 'nobody-at-all' }), /reviewer_outside/);
    await call(ada, `/api/workspaces/${ws}/project-members`, { project_id: closed, user_id: guest.id, role: 'member' });
    assert.equal((await patch(ada, it_.id, { reviewer_id: guest.id })).reviewer_id, guest.id, 'a client on the project may be asked');
    assert.equal((await patch(ada, it_.id, { reviewer_id: null })).reviewer_id, null);
  });

  it('is asked of the change: a task sent back whole keeps a name that has left since', async () => {
    const away = await join('Away');
    const it_ = await make({ assignees: [away.id], reviewer_id: away.id, state_id: states['In Review'] });
    await call(ada, `/api/workspaces/${ws}/members/${away.id}`, undefined, 'DELETE');
    // Like the people on it: the row still says so, and nobody is written over.
    const now = await patch(ada, it_.id, { title: 'Pricing page, again', reviewer_id: away.id });
    assert.deepEqual([now.reviewer_id, now.assignees], [away.id, [away.id]]);
    await assert.rejects(patch(ada, (await make()).id, { reviewer_id: away.id }), /reviewer_outside/, 'and cannot be asked again');
  });

  it('stays with the task when it is filed elsewhere, unless they cannot follow it there', async () => {
    const it_ = await make({ reviewer_id: grace.id });
    assert.equal((await patch(ada, it_.id, { project_id: closed })).reviewer_id, null);
    const other = await make({ reviewer_id: ada.id });
    assert.equal((await patch(ada, other.id, { project_id: closed })).reviewer_id, ada.id);
  });
});

describe('being asked', () => {
  it('is told to the one who was asked, by whoever asked, and counts as something that needs them', async () => {
    const it_ = await make({ state_id: states['In Review'] });
    forget();
    await patch(ada, it_.id, { reviewer_id: grace.id });
    assert.deepEqual(heard(grace).map((one) => [one.kind, one.title, one.actor_id, one.task_id]),
      [['review_requested', `Ada asks you to look at ${it_.identifier} Pricing page`, ada.id, it_.id]]);
    assert.deepEqual(heard(lin), []);
    assert.ok(isImportantFor('email', 'review_requested') && isImportantFor('instant', 'review_requested'));
    forget();
    await patch(ada, it_.id, { title: 'Pricing page, again', reviewer_id: grace.id });
    assert.deepEqual(heard(grace), [], 'once');
  });

  it('is not told to somebody who put themselves down for it', async () => {
    const it_ = await make({ state_id: states['In Review'], reviewer_id: ada.id });
    await patch(ada, it_.id, { reviewer_id: null });
    await patch(ada, it_.id, { reviewer_id: ada.id });
    assert.deepEqual(heard(ada), []);
  });

  it('says so ahead of time while the work is still going on, and again when it is there', async () => {
    const it_ = await make({ reviewer_id: grace.id });
    await move(lin, it_.id, 'In Progress');
    await move(lin, it_.id, 'In Review');
    await move(lin, it_.id, 'In Progress');
    await move(lin, it_.id, 'In Review');
    assert.deepEqual(heard(grace).map((one) => one.title), [
      `Yours to review once it is ready: ${it_.identifier} Pricing page`,
      `Waiting for your review: ${it_.identifier} Pricing page`,
      `Waiting for your review: ${it_.identifier} Pricing page`,
    ], 'the second round goes to the same person');
  });

  it('is one notice for one write, whatever else it says about them', async () => {
    await make({ state_id: states['In Review'], reviewer_id: grace.id, assignees: [grace.id], description: 'For @grace' });
    assert.deepEqual(heard(grace).map((one) => one.kind), ['review_requested']);
  });

  it('wears no name where nobody asked: somebody’s own assistant did', async () => {
    const it_ = await make({ state_id: states['In Review'] });
    await assistant('update_task', { task: it_.identifier, reviewer: 'Ada' });
    assert.deepEqual(heard(ada).map((one) => [one.title, one.body, one.actor_id]),
      [[`Waiting for your review: ${it_.identifier} Pricing page`, 'Ada, through an assistant', null]]);
  });

  it('has its words in three languages', () => {
    const said = (locale: 'en' | 'de' | 'fr') => (['notify.reviewAsked', 'notify.reviewWaiting', 'notify.reviewNamed'] as const)
      .map((key) => translate(locale, key, { name: 'Ada', identifier: 'WEB-1', title: 'x' }));
    for (const locale of ['de', 'fr'] as const) {
      said(locale).forEach((sentence, at) => { assert.notEqual(sentence, said('en')[at]); assert.match(sentence, /WEB-1/); });
    }
  });
});

describe('sent back', () => {
  it('is told once to whoever is on it, with the sentence', async () => {
    const it_ = await make({ state_id: states['In Review'], assignees: [lin.id], reviewer_id: grace.id });
    forget();
    await sendBack(grace, it_, 'The prices are missing, @lin', { state_id: states['In Progress'] });
    assert.deepEqual(heard(lin).map((one) => [one.kind, one.title, one.body, one.actor_id]),
      [['sent_back', `Sent back to In Progress: ${it_.identifier} Pricing page`, 'The prices are missing, @lin', grace.id]]);
    assert.deepEqual(heard(ada).map((one) => [one.kind, one.body]), [['comment', 'The prices are missing, @lin']], 'who filed it hears of a comment');
    assert.deepEqual(heard(grace), []);
    const row = get<any>(`SELECT reviewer_id FROM tasks WHERE id = ?`, it_.id);
    assert.equal(row.reviewer_id, grace.id, 'the next round is hers as well');
  });

  it('is off everybody’s list again when the reviewer takes it back, sentence and all', async () => {
    const it_ = await make({ state_id: states['In Review'], assignees: [lin.id], reviewer_id: grace.id });
    forget();
    await sendBack(grace, it_, 'The prices are missing', { state_id: states['In Progress'] });
    const said = get<any>(`SELECT id FROM comments WHERE task_id = ?`, it_.id).id;
    // What the app's Undo sends: two ordinary writes that say nothing about being one.
    const plain = (mutation: Record<string, unknown>) => ({ id: crypto.randomUUID(), op: 'upsert', patch: {}, hlc: device.now(), ...mutation });
    await pushAs(grace, [
      plain({ entity: 'task', entityId: it_.id, patch: { state_id: states['In Review'] } }), plain({ entity: 'comment', entityId: said, op: 'delete' }),
    ]);
    assert.equal(all(`SELECT 1 FROM notifications WHERE deleted_at IS NULL`).length, 0);
  });

  it('is told where the card moved on in the line, or did not move at all', async () => {
    const plain = (await call(ada, `/api/workspaces/${ws}/projects`, { name: 'Plain', key: 'PLA' })).id;
    run(`UPDATE automations SET enabled = 0`);
    const its = Object.fromEntries((await call(ada, `/api/workspaces/${ws}/states?project_id=${plain}`)).map((s: any) => [s.name, s.id]));
    await call(ada, `/api/states/${its['In Review']}`, undefined, 'DELETE');
    const it_ = await make({ project_id: plain, state_id: its['In Progress'], assignees: [lin.id], reviewer_id: grace.id });
    forget();
    await sendBack(grace, it_, 'Not yet', { state_id: its['In Progress'], reviewer_id: null });
    assert.deepEqual(heard(lin).map((one) => [one.kind, one.body]), [['sent_back', 'Not yet']]);
  });

  it('reaches whoever is on it when the move beside it is refused, once', async () => {
    const it_ = await make({ state_id: states['In Review'], assignees: [lin.id, grace.id], reviewer_id: grace.id });
    forget();
    // Since Grace last saw the board, work in progress has become the administrators' to hand out.
    await call(ada, `/api/states/${states['In Progress']}`, { allowed_roles: ['admin'] }, 'PATCH');
    try {
      const both = [
        marked('comment', crypto.randomUUID(), { task_id: it_.id, body: 'The totals are wrong', author_id: grace.id }),
        marked('task', it_.id, { state_id: states['In Progress'] }),
      ];
      assert.equal((await pushAs(grace, both)).rejected.length, 1);
      // The answer got lost on the way, so the device sends it again.
      await pushAs(grace, both);
      assert.deepEqual(heard(lin).map((one) => [one.kind, one.body]), [['comment', 'The totals are wrong']]);
      assert.deepEqual([heard(ada).length, heard(grace).length], [1, 0], 'who filed it heard of the comment, who wrote it did not');
    } finally {
      await call(ada, `/api/states/${states['In Progress']}`, { allowed_roles: [] }, 'PATCH');
    }
  });

  it('reaches them too when a device marks a sentence and moves nothing', async () => {
    const it_ = await make({ state_id: states['In Progress'], assignees: [lin.id] });
    forget();
    await pushAs(grace, [marked('comment', crypto.randomUUID(), { task_id: it_.id, body: 'Quietly, @lin', author_id: grace.id })]);
    assert.deepEqual(heard(lin).map((one) => [one.kind, one.body]), [['mention', 'Quietly, @lin']]);
  });

  it('an ordinary comment and an ordinary move are two things, as they were', async () => {
    const it_ = await make({ state_id: states['In Review'], assignees: [lin.id], reviewer_id: grace.id });
    forget();
    await call(grace, `/api/workspaces/${ws}/comments`, { task_id: it_.id, body: 'Not yet' });
    await move(grace, it_.id, 'In Progress');
    assert.deepEqual(heard(lin).map((one) => [one.kind, one.body]), [['comment', 'Not yet'], ['sent_back', null]]);
  });
});

describe('what an assistant sees', () => {
  it('is who reviews a task, and it can say who', async () => {
    const it_ = await make();
    assert.deepEqual((await assistant('get_task', { task: it_.identifier })).reviewer, null);
    for (const ref of ['Grace', 'Grace@review.test', grace.id]) {
      assert.equal((await assistant('update_task', { task: it_.identifier, reviewer: ref })).reviewer_id, grace.id, ref);
    }
    assert.deepEqual((await assistant('get_task', { task: it_.identifier })).reviewer, { id: grace.id, name: 'Grace' });
    await assert.rejects(assistant('update_task', { task: it_.identifier, reviewer: 'Nobody Special' }), /Nobody in this workspace matches/);
    assert.equal((await assistant('update_task', { task: it_.identifier, reviewer: null })).reviewer_id, null);
    const shut = await make({ project_id: closed, state_id: undefined });
    await assert.rejects(assistant('update_task', { task: shut.identifier, reviewer: 'Grace' }), /can open this project/);
  });

  it('is what waits for its owner, longest first, and not what they are only down for', async () => {
    run(`UPDATE tasks SET reviewer_id = NULL`);
    const first = await make({ title: 'first', state_id: states['In Review'], reviewer_id: ada.id });
    const second = await make({ title: 'second', state_id: states['In Review'], assignees: [grace.id], reviewer_id: ada.id });
    await make({ title: 'not yet', reviewer_id: ada.id });
    await make({ title: 'somebody else', state_id: states['In Review'], reviewer_id: grace.id });
    run(`UPDATE tasks SET state_since = 1000 WHERE id = ?`, second.id);
    run(`UPDATE tasks SET state_since = 2000 WHERE id = ?`, first.id);
    const { review } = await assistant('my_work');
    assert.deepEqual(review.map((task: any) => [task.title, task.waiting_since]), [['second', 1000], ['first', 2000]]);
    assert.deepEqual((await assistant('my_work', { only: 'review', project: 'CLO' })), { review: [] });
    // Asked by somebody else, later than it came to the column: since then.
    await patch(ada, second.id, { reviewer_id: null });
    await patch(grace, second.id, { reviewer_id: ada.id });
    assert.deepEqual((await assistant('my_work', { only: 'review' })).review.map((task: any) => task.title), ['first', 'second']);
  });
});

it('the change of a reviewer leaves a line in the trail', async () => {
  const it_ = await make();
  await patch(ada, it_.id, { reviewer_id: grace.id });
  const [line] = all<any>(`SELECT * FROM activities WHERE task_id = ? AND field = 'reviewer_id'`, it_.id);
  assert.deepEqual([line.old_value, line.new_value], [null, grace.id]);
});
