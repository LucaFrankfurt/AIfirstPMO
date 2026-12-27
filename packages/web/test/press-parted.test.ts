/**
 * A button that also tells somebody, pressed without a connection.
 *
 * What the task itself needs is done here and at once. The rest stands in the
 * queue behind it as one entry, and that entry has to be all somebody needs to
 * know that it goes out once. The server's half is `press-queue.test.ts` there.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { Mutation, RuleDefinition, RuleStep, Task } from '@kolibri/shared';
import { installBrowser, net, settle } from './browser.ts';

installBrowser();

/** What the server is like for the next request: there, away, or there with an answer that gets lost, to a press or to a push. */
let line: 'up' | 'down' | 'lost' | 'unheard' = 'up';
const pushed: Mutation[] = [];
const asked: { path: string; body: any }[] = [];
/** A pull that hangs until this is over. */
let tunnel: Promise<void> | null = null;
globalThis.fetch = (async (input: any, init: RequestInit = {}) => {
  const path = String(input?.url ?? input).replace(/^https?:\/\/[^/]+/, '').split('?')[0];
  if (line === 'down') throw new TypeError('Failed to fetch');
  const body = init.body ? JSON.parse(String(init.body)) : {};
  asked.push({ path, body });
  if (body.mutations) pushed.push(...body.mutations);
  if (line === 'lost' && path.endsWith('/press')) throw new TypeError('Failed to fetch');
  if (line === 'unheard' && path === '/api/sync/push') throw new TypeError('Failed to fetch');
  if (path === '/api/sync/pull') await tunnel;
  const answer = path === '/api/sync/pull' ? { changes: {}, cursor: 1, hasMore: false, now: Date.now(), reset: false }
    : path === '/api/sync/push' ? { accepted: body.mutations.map((one: any) => one.id), rejected: [], patched: {}, cursor: 1 }
      : { results: (body.task_ids ?? []).map((task_id: string) => ({ task_id, outcome: { skipped: '', detail: {} } })) };
  return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
}) as typeof fetch;

const { applyChanges, byId, list, reset } = await import('../src/kernel/sync/store');
const { connected, flush, getStatus, pull, start, stop, subscribeSync } = await import('../src/kernel/sync/sync');
const { updateTasks } = await import('../src/kernel/sync/mutations');
const { press } = await import('../src/modules/automation/press');

const row = (over: Record<string, unknown>) => ({ workspace_id: 'w', created_at: 1, updated_at: 1, seq: 1, sort_order: 'V', ...over });
const one = () => byId('task', 't') as Task;
const button = (then: RuleStep[]) => {
  const definition: RuleDefinition = { v: 1, when: { on: 'button' }, if: [], then, options: {} };
  applyChanges({ automation: [row({ id: 'r', name: 'Not now', project_id: 'p', enabled: 1, saved_at: 7, trigger_kind: 'definition', definition })] } as never);
  return () => press(byId('automation', 'r') as never, definition, [one()], 'ada', {});
};
const REJECT: RuleStep[] = [{ do: 'move', state: 'no' }, { do: 'comment', text: 'Not now' }, { do: 'tell', who: [{ kind: 'creator' }], text: '{title}' }];
/** Everything that has left this device, in the order the server hears of it. */
const heard = async () => { net.online = true; line = 'up'; pushed.length = 0; await flush(); return pushed; };

beforeEach(async () => {
  line = 'up';
  await start('w', 'ada');
  reset();
  applyChanges({
    project: [row({ id: 'p', name: 'P', key: 'P', visibility: 'public', archived: 0, is_container: 0 })],
    state: [row({ id: 's', project_id: 'p', name: 'New', group_key: 'backlog', sort_order: 'A' }), row({ id: 'no', project_id: 'p', name: 'Rejected', group_key: 'cancelled', sort_order: 'B' })],
    member: [row({ id: 'm', user_id: 'ada', role: 'member' })], user: [row({ id: 'ada', name: 'Ada' })],
    task: [row({ id: 't', identifier: 'P-1', title: 'Till', project_id: 'p', state_id: 's', priority: 'none', assignees: [], labels: [], archived: 0, created_by: 'ada' })],
  } as never);
  asked.length = 0;
});
afterEach(async () => { await heard(); stop(); });

describe('a button that tells somebody, without a connection', () => {
  it('changes the task at once and leaves the rest to the queue, behind its own edits', async () => {
    const pressIt = button(REJECT);
    net.online = false;
    const done = await pressIt();
    assert.deepEqual([one().state_id, list('comment').length, done.count, done.later], ['no', 1, 1, true]);
    const sent = await heard();
    assert.deepEqual(sent.map((entry) => entry.entity), ['task', 'comment', 'automation']);
    const [edit, said, rest] = sent;
    assert.deepEqual(said.after, [edit.id], 'and the sentence does not stand beside a move that was refused');
    assert.deepEqual([rest.entityId, rest.patch, rest.press?.task_id, rest.press?.saved_at], ['r', {}, 't', 7]);
    assert.deepEqual(rest.press?.after, [edit.id], 'what it goes out with, or not at all');
    assert.deepEqual(rest.press?.steps, [2], 'the message, and neither the move nor the comment again');
  });

  it('says for the log what came to nothing, on whatever it does send', async () => {
    const pressIt = button([{ do: 'move', state: 'elsewhere' }, { do: 'comment', text: 'Not now' }, { do: 'priority', to: 'none' }]);
    const done = await pressIt();
    assert.deepEqual(done.short, [{ index: 0, why: 'no_column' }]);
    assert.deepEqual((await heard()).map((entry) => entry.short), [[{ index: 0, why: 'no_column' }, { index: 2, why: 'already' }]]);
  });

  it('is under one name when the answer got lost and not the question', async () => {
    const pressIt = button(REJECT);
    line = 'lost';
    const done = await pressIt();
    const first = asked.find((entry) => entry.path.endsWith('/press'))!.body;
    assert.deepEqual([one().state_id, done.later], ['no', true]);
    assert.equal(list('comment').length, 0, 'the server may have written it already');
    const rest = (await heard()).at(-1)!;
    assert.deepEqual([rest.id, rest.press?.steps], [`${first.id}:t`, [1, 2]]);
  });

  it('is not undone by an edit that comes after it', async () => {
    const pressIt = button(REJECT);
    net.online = false;
    await pressIt();
    updateTasks([one()], { state_id: 's' });
    const sent = (await heard()).filter((entry) => entry.entity !== 'comment');
    assert.deepEqual(sent.map((entry) => entry.press ? 'press' : entry.patch.state_id), ['no', 'press', 's']);
  });

  it('can be taken back for as long as it has not left', async () => {
    const pressIt = button(REJECT);
    net.online = false;
    const done = await pressIt();
    await flush();
    assert.equal(done.undo!(), true);
    assert.equal(one().state_id, 's');
    assert.ok((await heard()).every((entry) => !entry.press));

    net.online = false;
    const again = await pressIt();
    await heard();
    assert.equal(again.undo!(), false, 'the message is out, and that is said');
    assert.equal(one().state_id, 's');
  });

  it('taken back in time, is a move the server never hears of', async () => {
    const pressIt = button(REJECT);
    net.online = false;
    (await pressIt()).undo!();
    assert.equal(list('comment').length, 0);
    const sent = await heard();
    assert.deepEqual(sent.map((entry) => entry.entity), ['task'], 'and what was said with it is a comment nobody is told of');
    assert.equal(sent[0].patch.state_id, 's');
  });

  it('may be out when the answer to it got lost, and an undo says so', async () => {
    const pressIt = button(REJECT);
    line = 'lost';
    const done = await pressIt();
    line = 'down';
    assert.equal(done.undo!(), false);
    assert.equal(one().state_id, 's');
  });

  it('may be out as well when it was the answer to the queue that got lost, until there is one', async () => {
    const pressIt = button(REJECT);
    const lost = async () => {
      net.online = false;
      const done = await pressIt();
      [net.online, line, pushed.length] = [true, 'unheard', 0];
      await flush();
      assert.deepEqual(pushed.map((entry) => entry.entity), ['task', 'comment', 'automation'], 'the server has heard all of it');
      return done;
    };
    const done = await lost();
    line = 'down';
    assert.equal(done.undo!(), false);
    assert.deepEqual([one().state_id, list('comment').length], ['s', 0]);
    const sent = (await heard()).map((entry) => [entry.entity, entry.op, entry.patch.state_id]);
    assert.deepEqual(sent, [['comment', 'delete', undefined], ['task', 'upsert', 's']], 'what it said is deleted there and not forgotten here');

    // The same press again, whose answer comes with the second attempt: now it is known to be out.
    const again = await lost();
    await heard();
    assert.equal(again.undo!(), false);
    assert.deepEqual((await heard()).map((entry) => [entry.entity, entry.op]), [['comment', 'delete'], ['task', 'upsert']]);
  });

  it('may be out when a page that was being left has sent it off without waiting', async () => {
    const pressIt = button(REJECT);
    net.online = false;
    const done = await pressIt();
    net.online = true;
    const beacons: unknown[] = [];
    Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: (...args: unknown[]) => { beacons.push(args); return true; } });
    window.dispatchEvent(new Event('pagehide'));
    assert.equal(beacons.length, 1);
    assert.equal(done.undo!(), false);
  });

  it('has not left while it is something else that is being answered', async () => {
    const pressIt = button(REJECT);
    let out!: () => void;
    tunnel = new Promise<void>((resolve) => { out = resolve; });
    updateTasks([one()], { priority: 'high' });
    const flight = flush();
    while (!asked.some((entry) => entry.path === '/api/sync/pull')) await settle(1);
    net.online = false;
    const done = await pressIt();
    assert.equal(done.undo!(), true);
    tunnel = null;
    out();
    await flight;
    assert.ok((await heard()).every((entry) => !entry.press));
  });

  it('is said to have none until something is answered, and not only between two attempts', async () => {
    const seen: boolean[] = [];
    line = 'down';
    await pull();
    const leave = subscribeSync(() => seen.push(connected()));
    updateTasks([one()], { priority: 'high' });
    await flush();
    await pull();
    assert.ok(seen.length > 3, 'it has tried');
    assert.ok(!seen.includes(true));
    line = 'up';
    await flush();
    leave();
    assert.equal(connected(), true);
  });

  it('counts among what is waiting', async () => {
    const pressIt = button([REJECT[2]]);
    line = 'down';
    await pressIt();
    assert.equal(getStatus().pending, 1);
  });
});
