/**
 * What happened to somebody's work, told to them.
 *
 * Two questions run through every case. *Is this news?* — finished, dropped,
 * sent back, free to start, moved by the schedule, and no other change of
 * column. And *did they do it themselves?* — asked of the door a write came
 * through rather than of whose name is on it, because an assistant, a token, a
 * hook and a rule all work under somebody's name.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-task-news-${process.pid}`;

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';

const { server } = await import('../src/index.ts');
const { all, get, run, tx } = await import('../src/kernel/platform/db/index.ts');
const { onWrite, writeEntity } = await import('../src/kernel/write-path/repo.ts');
const { subscribeUser } = await import('../src/kernel/platform/bus.ts');
const { createNotification } = await import('../src/modules/notifications/notify.ts');
const { serverClock } = await import('../src/kernel/write-path/bootstrap.ts');

type Person = { id: string; cookie: string };
let base = '';
let ws = '';
let project = '';
let states: Record<string, string> = {};
let ada: Person;
let grace: Person;
let lin: Person;
let token = '';

async function call<T = any>(who: { cookie?: string; token?: string }, path: string, body?: unknown, method?: string): Promise<T> {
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

const join = async (name: string): Promise<Person> => {
  const invite = await call(ada, `/api/workspaces/${ws}/invites`, { role: 'member' });
  const who: Person = { id: '', cookie: '' };
  who.id = (await call(who, '/api/auth/register', { email: `${name}@news.test`, name, password: 'correct horse battery' })).user.id;
  await call(who, `/api/invites/${invite.code}/accept`, {});
  return who;
};

/** A tool call, as Ada's assistant. */
async function assistant(name: string, args: Record<string, unknown>): Promise<any> {
  const answer = await call({ token }, '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  if (answer.error || answer.result?.isError) throw new Error(answer.error?.message ?? answer.result.content[0].text);
  return answer.result.structuredContent;
}

const task = (fields: Record<string, unknown> = {}, who: Person = ada) =>
  call(who, `/api/workspaces/${ws}/tasks`, { project_id: project, title: 'Pricing page', state_id: states.Todo, ...fields });
const patch = (who: { cookie?: string; token?: string }, id: string, fields: Record<string, unknown>) =>
  call(who, `/api/tasks/${id}`, fields, 'PATCH');
const move = (who: { cookie?: string; token?: string }, id: string, column: string) => patch(who, id, { state_id: states[column] });
const blocks = (blocker: any, waiting: any) =>
  call(ada, `/api/workspaces/${ws}/relations`, { task_id: blocker.id, related_task_id: waiting.id, kind: 'blocks' });

/** What one person has been told since the test began, oldest first. */
const heard = (who: Person) =>
  all<any>(`SELECT kind, title, body, actor_id, task_id FROM notifications WHERE user_id = ? ORDER BY created_at, rowid`, who.id);
const kinds = (who: Person) => heard(who).map((one) => one.kind);
const forget = () => run(`DELETE FROM notifications`);

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  ada = { id: '', cookie: '' };
  const session = await call(ada, '/api/auth/register', { email: 'ada@news.test', name: 'Ada', password: 'correct horse battery' });
  ada.id = session.user.id;
  ws = session.workspaces[0].id;
  grace = await join('Grace');
  lin = await join('Lin');
  const made = await call(ada, `/api/workspaces/${ws}/projects`, { name: 'Website', key: 'NWS' });
  project = made.id;
  await call(ada, `/api/projects/${project}`, { lead_id: lin.id, working_days: [0, 1, 2, 3, 4, 5, 6] }, 'PATCH');
  // The seeded rule files a review task on the way into In Review, which is
  // somebody else's news.
  run(`UPDATE automations SET enabled = 0`);
  states = Object.fromEntries((await call(ada, `/api/workspaces/${ws}/states?project_id=${project}`)).map((s: any) => [s.name, s.id]));
  token = (await call(ada, '/api/tokens', { name: 'assistant', workspaceId: ws })).token;
});
after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});
beforeEach(forget);

describe('a task that was finished, dropped or sent back', () => {
  it('tells who is on it, who filed it and who asked to be told — not who did it', async () => {
    const it_ = await task({ assignees: [grace.id], subscribers: [lin.id] });
    forget();
    await move(grace, it_.id, 'Done');
    assert.deepEqual(kinds(grace), [], 'Grace pressed the button');
    assert.deepEqual([kinds(ada), kinds(lin)], [['finished'], ['finished']]);
    const [told] = heard(ada);
    assert.equal(told.title, `Finished: ${it_.identifier} Pricing page`);
    assert.equal(told.task_id, it_.id, 'and it leads to the task');
    assert.equal(told.actor_id, grace.id);

    const other = await task({ assignees: [grace.id] });
    forget();
    await move(ada, other.id, 'Cancelled');
    assert.deepEqual([kinds(ada), kinds(grace)], [[], ['dropped']]);
  });

  it('sent back is for whoever is on it, and names the column it came back to', async () => {
    const it_ = await task({ assignees: [grace.id], subscribers: [lin.id], state_id: states['In Review'] });
    forget();
    await move(ada, it_.id, 'In Progress');
    assert.deepEqual([kinds(ada), kinds(grace), kinds(lin)], [[], ['sent_back'], []]);
    assert.equal(heard(grace)[0].title, `Sent back to In Progress: ${it_.identifier} Pricing page`);
  });

  it('says nothing about a card on its way, nor about one finish twice', async () => {
    const it_ = await task({ assignees: [grace.id] });
    forget();
    await move(ada, it_.id, 'In Progress');
    await move(ada, it_.id, 'In Review');
    await move(ada, it_.id, 'Done');
    await patch(ada, it_.id, { title: 'Pricing page, again' });
    assert.deepEqual(kinds(grace), ['finished']);
  });

  it('does not read a new project as a step back', async () => {
    const other = await call(ada, `/api/workspaces/${ws}/projects`, { name: 'Elsewhere', key: 'ELS' });
    const there = (await call(ada, `/api/workspaces/${ws}/states?project_id=${other.id}`)).find((s: any) => s.name === 'Todo');
    const it_ = await task({ assignees: [grace.id], state_id: states['In Review'] });
    forget();
    await patch(ada, it_.id, { project_id: other.id, state_id: there.id });
    assert.deepEqual(kinds(grace), []);
  });

  it('is not told to somebody who may no longer open the task', async () => {
    const closed = await call(ada, `/api/workspaces/${ws}/projects`, { name: 'Closed', key: 'CLO', visibility: 'private' });
    const its = await call(ada, `/api/workspaces/${ws}/states?project_id=${closed.id}`);
    const it_ = await task({ project_id: closed.id, state_id: its[0].id, subscribers: [grace.id] });
    forget();
    await patch(ada, it_.id, { state_id: its.find((s: any) => s.group_key === 'completed').id });
    assert.deepEqual(kinds(grace), []);
  });
});

describe('a change somebody takes back themselves', () => {
  /** What is still on somebody's list. */
  const list = (who: Person) => all<any>(`SELECT kind FROM notifications WHERE user_id = ? AND deleted_at IS NULL ORDER BY created_at, rowid`, who.id).map((one) => one.kind);

  it('is gone from the lists of those it was told to, and is not told as sent back', async () => {
    const mine = await task({ assignees: [grace.id], subscribers: [lin.id], state_id: states['In Progress'] });
    forget();
    await move(ada, mine.id, 'Done');
    assert.deepEqual([list(grace), list(lin)], [['finished'], ['finished']]);
    run(`UPDATE notifications SET read_at = 1 WHERE user_id = ?`, lin.id);
    const since = Number(get<any>(`SELECT max(seq) AS seq FROM notifications`).seq);
    await move(ada, mine.id, 'In Progress');
    assert.deepEqual([list(grace), list(lin)], [[], ['finished', 'put_back']], 'what somebody has read they know, and hear that it is not so any more');
    assert.deepEqual(heard(lin).map((one) => [one.title, one.body]).at(-1), [`${mine.identifier} was moved back to In Progress`, mine.title]);
    assert.deepEqual(kinds(grace), ['finished'], 'and nothing about the way back');
    const { changes } = await call(grace, `/api/sync/pull?workspace=${ws}&since=${since}&knows=rules`);
    assert.deepEqual(changes.notification.map((row: any) => !!row.deleted_at), [true], 'a device that has it is told to let go of it');
  });

  it('and done again is news again', async () => {
    const mine = await task({ assignees: [grace.id] });
    forget();
    for (const column of ['Done', 'Todo', 'Done']) await move(ada, mine.id, column);
    assert.deepEqual(list(grace), ['finished']);
  });

  it('is told once to whoever had read where it had gone, whatever that was, and never to whoever moved it', async () => {
    const mine = await task({ assignees: [grace.id, ada.id], reviewer_id: lin.id, state_id: states['In Progress'] });
    const reads = (...who: Person[]) => { for (const one of who) run(`UPDATE notifications SET read_at = 1 WHERE user_id = ?`, one.id); };
    forget();
    await move(ada, mine.id, 'In Review');
    assert.deepEqual([list(grace), list(lin)], [[], ['review_requested']]);
    reads(lin);
    await move(ada, mine.id, 'In Progress');
    assert.deepEqual([list(grace), list(lin)], [[], ['review_requested', 'put_back']]);
    // Twice in a row, and only the first was seen: the last thing Grace reads is where it is.
    forget();
    await move(ada, mine.id, 'Done');
    reads(grace);
    for (const column of ['In Progress', 'Done', 'In Progress']) await move(ada, mine.id, column);
    assert.deepEqual([list(grace), list(ada)], [['finished', 'put_back'], []]);
    // Waiting for a review again says where it is by itself.
    await move(ada, mine.id, 'In Review');
    forget();
    await patch(ada, mine.id, { subscribers: [lin.id] });
    await move(ada, mine.id, 'Done');
    reads(lin);
    await move(ada, mine.id, 'In Review');
    assert.deepEqual(list(lin), ['finished', 'review_requested']);
  });

  it('is sent back when somebody else does it, or says so', async () => {
    const mine = await task({ assignees: [grace.id], state_id: states['In Progress'] });
    await move(ada, mine.id, 'In Review');
    forget();
    await move(lin, mine.id, 'In Progress');
    assert.deepEqual(list(grace), ['sent_back']);
    await move(ada, mine.id, 'In Review');
    forget();
    await call(ada, '/api/sync/push', { workspaceId: ws, clientId: 'd', mutations: [{
      id: 'answer', entity: 'task', entityId: mine.id, op: 'upsert', patch: { state_id: states['In Progress'] }, hlc: serverClock.now(), button: 'sent_back',
    }] });
    assert.deepEqual(list(grace), ['sent_back'], 'pressing Send back is an answer, whoever had put it there');
  });

  it('takes along what it had set free, whom it had asked and whom it had put on it', async () => {
    const [mine, waits] = [await task({ state_id: states['In Progress'] }), await task({ assignees: [grace.id] })];
    await blocks(mine, waits);
    forget();
    await move(ada, mine.id, 'Done');
    assert.deepEqual(list(grace), ['unblocked']);
    await move(ada, mine.id, 'In Progress');
    assert.deepEqual(list(grace), []);

    await patch(ada, mine.id, { assignees: [grace.id], reviewer_id: lin.id });
    assert.deepEqual([list(grace), list(lin)], [['assigned'], ['review_requested']]);
    await patch(ada, mine.id, { assignees: [], reviewer_id: null });
    assert.deepEqual([list(grace), list(lin)], [[], []]);
    // Asked for by itself, it is not part of the move that is undone.
    await move(ada, mine.id, 'In Review');
    await patch(ada, mine.id, { reviewer_id: lin.id });
    await move(ada, mine.id, 'In Progress');
    assert.deepEqual(list(lin), ['review_requested']);
  });

  it('and a comment that is gone is nothing to go and read', async () => {
    const mine = await task({ assignees: [grace.id] });
    forget();
    const say = (body: string) => call(ada, `/api/workspaces/${ws}/comments`, { task_id: mine.id, body });
    await say('We do this next week');
    const said = await say('No budget, @lin');
    assert.deepEqual([list(grace), list(lin)], [['comment', 'comment'], ['mention']]);
    await call(ada, `/api/comments/${said.id}`, undefined, 'DELETE');
    assert.deepEqual([list(grace), list(lin)], [['comment'], []]);
  });

  it('and takes no notice along but its own, whoever else wrote the same words', async () => {
    const mine = await task({ assignees: [grace.id], subscribers: [lin.id] });
    const say = (who: Person) => call(who, `/api/workspaces/${ws}/comments`, { task_id: mine.id, body: 'Done' });
    const from = (who: Person) => all<any>(`SELECT actor_id FROM notifications WHERE user_id = ? AND deleted_at IS NULL ORDER BY created_at, rowid`, who.id).map((one) => one.actor_id);
    forget();
    const [first, , last] = [await say(ada), await say(lin), await say(ada)];
    assert.deepEqual([from(grace), from(lin)], [[ada.id, lin.id, ada.id], [ada.id, ada.id]]);
    await call(ada, `/api/comments/${first.id}`, undefined, 'DELETE');
    assert.deepEqual([from(grace), from(lin)], [[lin.id, ada.id], [ada.id]]);
    await call(ada, `/api/comments/${last.id}`, undefined, 'DELETE');
    assert.deepEqual([from(grace), from(lin)], [[lin.id], []]);
  });
});

describe('who did it themselves', () => {
  it('is not the person whose assistant did', async () => {
    const it_ = await task({ assignees: [ada.id] });
    assert.deepEqual(kinds(ada), [], 'she put herself on it, at a screen');
    await assistant('update_task', { task: it_.identifier, state: 'Done' });
    const [told] = heard(ada);
    assert.equal(told.kind, 'finished');
    assert.equal(told.body, 'Ada, through an assistant');
    assert.equal(told.actor_id, null, 'her own face beside the news would read as a mistake');
  });

  it('nor whose token did, over REST', async () => {
    const it_ = await task({ assignees: [ada.id], state_id: states['In Review'] });
    await move({ token }, it_.id, 'In Progress');
    assert.deepEqual(heard(ada).map((one) => [one.kind, one.body]), [['sent_back', 'Ada, through an API token']]);
  });

  it('nor whoever set a rule or a hook off, and neither wears a face', async () => {
    for (const [door, name, said] of [
      ['rule', 'Close what is approved', 'Rule “Close what is approved”'], ['hook', 'main', 'Commit hook “main”'], ['hook', null, 'Commit hook'],
    ] as const) {
      const it_ = await task({ assignees: [ada.id, grace.id] });
      forget();
      writeEntity('task', it_.id, { state_id: states.Done }, {
        workspaceId: ws, actorId: ada.id, hlc: serverClock.now(), system: true, announce: true, cause: { door, ref: 'x', name },
      });
      for (const who of [ada, grace]) assert.deepEqual(heard(who).map((one) => [one.kind, one.body, one.actor_id]), [['finished', said, null]]);
    }
  });

  it('is asked of an assignment and of a name as well', async () => {
    const made = await assistant('create_task', { project: 'NWS', title: 'For its owner', assignees: ['Ada'] });
    assert.deepEqual(heard(ada).map((one) => [one.kind, one.body]), [['assigned', 'Ada, through an assistant']]);
    forget();
    await assistant('comment_task', { task: made.identifier, body: 'Stuck on the keys, @ada' });
    assert.deepEqual(kinds(ada), ['mention']);
  });

  it('but her assistant’s plain comment is not news to her — what it did is', async () => {
    const it_ = await task({ assignees: [ada.id, grace.id] });
    forget();
    await assistant('comment_task', { task: it_.identifier, body: 'Shipped, and measured.' });
    await assistant('update_task', { task: it_.identifier, state: 'Done' });
    assert.deepEqual(kinds(ada), ['finished'], 'one act, one notice');
    assert.deepEqual(kinds(grace), ['comment', 'finished']);
  });

  it('and an import tells nobody', async () => {
    await call(ada, `/api/workspaces/${ws}/import`, {
      project_id: project, dry_run: false, csv: 'Title,Assignee,Status\nFrom the old tool,Grace,Todo\n',
    });
    const landed = get<any>(`SELECT assignees FROM tasks WHERE title = 'From the old tool'`);
    assert.deepEqual(JSON.parse(landed.assignees), [grace.id], 'it did land on her');
    assert.deepEqual(kinds(grace), []);
  });
});

describe('the last blocker out of the way', () => {
  it('tells who is on the waiting task, once the last one is finished', async () => {
    const waiting = await task({ title: 'Launch', assignees: [grace.id] });
    const [one, two] = [await task({ title: 'Copy' }), await task({ title: 'Legal' })];
    await blocks(one, waiting);
    await blocks(two, waiting);
    forget();
    await move(ada, one.id, 'Done');
    assert.deepEqual(kinds(grace), [], 'there is still one in the way');
    await move(ada, two.id, 'Cancelled');
    const [told] = heard(grace);
    assert.equal(told.kind, 'unblocked');
    assert.equal(told.title, `${waiting.identifier} can start: ${two.identifier} was dropped`);
    assert.equal(told.body, 'Launch');
    assert.equal(told.task_id, waiting.id, 'it leads to what can start, not to what ended');
    await move(ada, two.id, 'Done');
    assert.equal(heard(grace).length, 1, 'from cancelled to done frees nobody a second time');
  });

  it('tells the project’s lead when nobody is on it, and reads the link either way round', async () => {
    const waiting = await task({ title: 'Launch' });
    const blocker = await task({ title: 'Copy' });
    await call(ada, `/api/workspaces/${ws}/relations`, { task_id: waiting.id, related_task_id: blocker.id, kind: 'blocked_by' });
    forget();
    await move(ada, blocker.id, 'Done');
    assert.deepEqual(heard(lin).map((one) => one.title), [`${waiting.identifier} can start: ${blocker.identifier} is finished`]);
  });

  it('says "go on" to work that had already begun', async () => {
    const [waiting, blocker] = [await task({ assignees: [grace.id], state_id: states['In Progress'] }), await task()];
    await blocks(blocker, waiting);
    forget();
    await move(ada, blocker.id, 'Done');
    assert.deepEqual(heard(grace).map((told) => told.title), [`${waiting.identifier} can go on: ${blocker.identifier} is finished`]);
  });

  it('leaves finished and archived work alone, and says it once for two finished together', async () => {
    const [over, away, waiting] = [
      await task({ assignees: [grace.id], state_id: states.Done }), await task({ assignees: [grace.id], archived: 1 }),
      await task({ title: 'Launch', assignees: [grace.id] }),
    ];
    const [one, two] = [await task(), await task()];
    for (const each of [over, away, waiting]) { await blocks(one, each); await blocks(two, each); }
    forget();
    tx(() => {
      for (const each of [one, two]) {
        writeEntity('task', each.id, { state_id: states.Done }, { workspaceId: ws, actorId: ada.id, hlc: serverClock.now() });
      }
    });
    assert.deepEqual(heard(grace).map((told) => told.title), [`${waiting.identifier} can start: ${two.identifier} is finished`]);
  });

  it('tells whoever’s assistant finished it, and not whoever did it at the screen', async () => {
    const pair = async () => {
      const [waiting, blocker] = [await task({ assignees: [ada.id] }), await task()];
      await blocks(blocker, waiting);
      forget();
      return blocker;
    };
    await move(ada, (await pair()).id, 'Done');
    assert.deepEqual(kinds(ada), []);
    await assistant('update_task', { task: (await pair()).identifier, state: 'Done' });
    // The blocker was hers as well — she filed it — so that is news of its own.
    assert.deepEqual(kinds(ada).sort(), ['finished', 'unblocked']);
  });
});

describe('a date the schedule moved', () => {
  const day = (start: string, due: string) => ({ start_date: start, due_date: due });
  const trail = (id: string) => all<any>(
    `SELECT field, old_value, new_value, via, cause_id, cause_name, actor_id FROM activities
      WHERE task_id = ? AND verb = 'updated' ORDER BY created_at, rowid`, id,
  ).map((row) => ({ ...row }));

  it('leaves one line and one notice per task, each naming what blocks it', async () => {
    const a = await task({ title: 'Foundation', ...day('2027-01-04', '2027-01-05') });
    const b = await task({ title: 'Walls', assignees: [grace.id], ...day('2027-01-06', '2027-01-07') });
    const c = await task({ title: 'Roof', assignees: [grace.id, ada.id], ...day('2027-01-08', '2027-01-08') });
    await blocks(a, b);
    await blocks(b, c);
    forget();
    const started: string[] = [];
    onWrite((_entity, row) => started.push(String(row.id)));
    await patch(ada, a.id, { due_date: '2027-01-12' });

    assert.deepEqual(trail(b.id), [{
      field: 'due_date', old_value: '2027-01-07', new_value: '2027-01-14',
      via: 'cascade', cause_id: a.id, cause_name: a.identifier, actor_id: ada.id,
    }]);
    assert.deepEqual(trail(c.id).map((line) => [line.new_value, line.cause_name]), [['2027-01-15', b.identifier]], 'the one before it, not the one that was dragged');
    assert.deepEqual(heard(grace).map((told) => [told.kind, told.title, told.body, told.task_id]), [
      ['date_moved', `${b.identifier} is now due 2027-01-14, because ${a.identifier} blocks it`, 'Walls', b.id],
      ['date_moved', `${c.identifier} is now due 2027-01-15, because ${b.identifier} blocks it`, 'Roof', c.id],
    ]);
    assert.deepEqual(kinds(ada), [], 'she moved the bar the others hang on');
    const week = await assistant('changes_since', { project: 'NWS' });
    const lines = Number(get<any>(`SELECT count(*) AS n FROM activities WHERE project_id = ? AND actor_id = ?`, project, ada.id)!.n);
    assert.equal(week.by_person.Ada, lines - 2, 'and the two it pushed are not two changes of hers');
    // Still nothing for a rule or a webhook to act on: only the edit is.
    assert.deepEqual([...new Set(started)], [a.id]);
  });

  it('says so for a link that is new, and to whoever’s assistant drew it', async () => {
    const a = await task(day('2027-02-01', '2027-02-05'));
    const b = await task({ assignees: [ada.id], start_date: '2027-02-02' });
    forget();
    await assistant('create_task_relation', { source_task: a.identifier, target_task: b.identifier, type: 'blocks' });
    // It never had a due date, so it is not told it has a new one.
    assert.deepEqual(heard(ada).map((told) => told.title), [`${b.identifier} now starts 2027-02-06, because ${a.identifier} blocks it`]);
    assert.deepEqual(trail(b.id).map((line) => [line.field, line.old_value, line.new_value]), [['start_date', '2027-02-02', '2027-02-06']]);
  });

  it('hands the pushed task to nobody, even when the write behind it was announced', async () => {
    const a = await task(day('2027-03-01', '2027-03-02'));
    const b = await task({ assignees: [grace.id], ...day('2027-03-03', '2027-03-03') });
    await blocks(a, b);
    const seen: string[] = [];
    onWrite((_entity, row) => seen.push(String(row.id)));
    writeEntity('task', a.id, { due_date: '2027-03-09' }, {
      workspaceId: ws, actorId: ada.id, hlc: serverClock.now(), system: true, announce: true, cause: { door: 'rule', ref: 'r', name: 'Slip' },
    });
    assert.deepEqual(seen, [a.id]);
    assert.equal(trail(b.id).length, 1, 'and still one line, not two');
  });

  it('is quiet about a copied project, whose dates were settled long ago', async () => {
    const a = await task(day('2027-04-01', '2027-04-02'));
    const b = await task({ assignees: [grace.id], ...day('2027-04-05', '2027-04-05') });
    await blocks(a, b);
    run(`UPDATE tasks SET due_date = '2027-04-20' WHERE id = ?`, a.id); // out of step, behind the schedule's back
    forget();
    await call(ada, `/api/workspaces/${ws}/projects/${project}/copy`, { name: 'Again', key: 'AGN' });
    assert.deepEqual(kinds(grace), []);
  });
});

describe('a task filed with nobody on it', () => {
  it('says so, and whom to ask', async () => {
    const alone = await assistant('create_task', { project: 'NWS', title: 'Who does this' });
    assert.equal(alone.note, `Nobody is on ${alone.identifier} in Website, led by Lin. Ask who takes it, then set \`assignees\` with update_task.`);
    const taken = await assistant('create_task', { project: 'NWS', title: 'Hers', assignees: ['Grace'] });
    assert.equal(taken.note, undefined);
  });

  it('once for a batch, naming the ones that are', async () => {
    const some = await assistant('create_tasks_batch', { project: 'NWS', tasks: [{ title: 'One' }, { title: 'Two', assignees: ['Grace'] }, { title: 'Three' }] });
    assert.equal(some.note, `Nobody is on ${some.tasks[0].identifier}, ${some.tasks[2].identifier} in Website, led by Lin. Ask who takes them, then set \`assignees\` with update_task.`);
    const plan = await assistant('create_tasks_batch', { project: 'NWS', tasks: Array.from({ length: 9 }, (_, i) => ({ title: `Step ${i}` })) });
    assert.match(plan.note, /^Nobody is on 9 tasks in Website/);
  });
});

describe('a notice nobody’s edit stands beside', () => {
  it('reaches the device that is open, and nobody else’s', async () => {
    const pinged: string[] = [];
    // What is published within a few hundredths of a second rings as one, so the last test's may still be on its way.
    await new Promise((done) => setTimeout(done, 100));
    const stops = [ada, lin].map((who) => subscribeUser(who.id, () => pinged.push(who.id)));
    try {
      // What the hourly look at the calendar does: a notice, and no write that would have been published with it.
      createNotification({ workspaceId: ws, userId: lin.id, kind: 'due_soon', title: 'Due tomorrow' });
      await new Promise((done) => setTimeout(done, 100));
      assert.deepEqual(pinged, [lin.id]);
      assert.throws(() => tx(() => {
        createNotification({ workspaceId: ws, userId: ada.id, kind: 'due_soon', title: 'Taken back' });
        throw new Error('the save it belongs to failed');
      }));
      await new Promise((done) => setTimeout(done, 100));
      assert.deepEqual(pinged, [lin.id], 'one that was taken back rings nowhere');
    } finally {
      for (const stop of stops) stop();
    }
  });
});
