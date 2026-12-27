/**
 * A button pressed in the browser, with a server that answers.
 *
 * `press.test.ts` has nobody to ask. These are about the order of things: what
 * the server hears, when, and how often. The letters are the review's.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { RuleDefinition, RuleStep, Task } from '@kolibri/shared';
import { installBrowser } from './browser.ts';

installBrowser();
const asked: string[] = [];
const pushed: any[] = [];
globalThis.fetch = (async (input: any, init: RequestInit = {}) => {
  const path = String(input?.url ?? input).replace(/^https?:\/\/[^/]+/, '').split('?')[0];
  asked.push(path);
  const body = init.body ? JSON.parse(String(init.body)) : {};
  if (body.mutations) pushed.push(...body.mutations);
  const answer = path === '/api/sync/pull' ? { changes: {}, cursor: 1, hasMore: false, now: Date.now(), reset: false }
    : path === '/api/sync/push' ? { accepted: body.mutations.map((one: any) => one.id), rejected: [], patched: {}, cursor: 1 }
      : { results: (body.task_ids ?? []).map((task_id: string) => ({ task_id, outcome: { skipped: '', detail: {} } })) };
  return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
}) as typeof fetch;

const { applyChanges, byId, reset } = await import('../src/kernel/sync/store');
const { start, stop } = await import('../src/kernel/sync/sync');
const { updateTasks } = await import('../src/kernel/sync/mutations');
const { buttonsFor, press } = await import('../src/modules/automation/press');

const row = (over: Record<string, unknown>) => ({ workspace_id: 'w', created_at: 1, updated_at: 1, seq: 1, sort_order: 'V', ...over });
const button = (id: string, then: RuleStep[], ask?: unknown) => row({
  id, name: id, project_id: 'p', enabled: 1, trigger_kind: 'definition',
  definition: { v: 1, when: { on: 'button', ...(ask ? { ask } : {}) }, if: [], then, options: {} } as RuleDefinition,
});
const one = (id: string) => byId('task', id) as Task;

beforeEach(async () => {
  await start('w', 'ada');
  reset();
  applyChanges({
    project: [row({ id: 'p', name: 'P', key: 'P', visibility: 'public', archived: 0, is_container: 0 })],
    state: [row({ id: 's', project_id: 'p', name: 'New', group_key: 'backlog' })],
    label: [row({ id: 'bug', project_id: 'p', name: 'Bug' }), row({ id: 'legal', project_id: 'p', name: 'Legal' })],
    member: [row({ id: 'm', user_id: 'ada', role: 'member' })], user: [row({ id: 'ada', name: 'Ada' })],
    task: [row({ id: 't', identifier: 'P-1', title: 'Till', project_id: 'p', state_id: 's', priority: 'none', assignees: [], labels: [], archived: 0, created_by: 'ada' })],
  } as never);
  asked.length = 0;
});

describe('pressing a button', () => {
  it('W1 the server hears what is still in the queue before it hears the press', async () => {
    applyChanges({ automation: [button('Tell', [{ do: 'tell', who: [{ kind: 'lead' }], text: '{title}' }])] } as never);
    const { rule, definition } = buttonsFor([one('t')])[0];
    updateTasks([one('t')], { title: 'Till is on fire' });
    await press(rule, definition, [one('t')], 'ada', {});
    const at = (path: string) => asked.findIndex((entry) => entry.endsWith(path));
    stop();
    assert.ok(at('/sync/push') >= 0 && at('/sync/push') < at('/press'), `asked in this order: ${asked.join(', ')}`);
  });
  it('W2 a label a colleague added while the question was open is still there afterwards', async () => {
    applyChanges({ automation: [button('Bug', [{ do: 'label', add: ['bug'] }], [{ id: 'why', kind: 'text', label: 'Why?' }])] } as never);
    // `askToPress(rule, tasks)` puts these rows into the dialog's request …
    const opened = [one('t')];
    const { rule, definition } = buttonsFor(opened)[0];
    // … a pull arrives while somebody types …
    applyChanges({ task: [{ ...one('t'), labels: ['legal'], seq: 9 }] } as never);
    // … and `onAnswer` runs with the request's rows.
    await press(rule, definition, opened, 'ada', { why: 'x' });
    stop();
    assert.deepEqual(one('t').labels, ['legal', 'bug']);
  });
  it('W3 is one change of the task, as it is when the server does it', async () => {
    applyChanges({
      project: [row({ id: 'q', name: 'Q', key: 'Q', visibility: 'public', archived: 0, is_container: 0 })],
      state: [row({ id: 'q-back', project_id: 'q', name: 'Backlog', group_key: 'backlog', sort_order: 'A' }), row({ id: 'q-todo', project_id: 'q', name: 'To do', group_key: 'unstarted', sort_order: 'B' })],
      automation: [button('Accept', [{ do: 'move', project: 'q', state: 'q-todo' }])],
    } as never);
    const { rule, definition } = buttonsFor([one('t')])[0];
    pushed.length = 0;
    await press(rule, definition, [one('t')], 'ada', {});
    assert.equal(one('t').state_id, 'q-todo');
    const { flush } = await import('../src/kernel/sync/sync');
    await flush();
    stop();
    assert.deepEqual(pushed.filter((entry) => entry.entity === 'task').map((entry) => entry.patch.state_id), ['q-todo'], 'the columns the server hears of, in order');
  });
  it('E21 is all of it or nothing: a column that is shut stops the comment beside the move', async () => {
    applyChanges({
      state: [row({ id: 'done', project_id: 'p', name: 'Done', group_key: 'completed', allowed_roles: ['admin'] })],
      automation: [button('Finish', [{ do: 'move', state: 'done' }, { do: 'comment', text: 'Finished' }])],
    } as never);
    const { rule, definition } = buttonsFor([one('t')])[0];
    const { flush } = await import('../src/kernel/sync/sync');
    pushed.length = 0;
    const refused = await press(rule, definition, [one('t')], 'ada', {});
    await flush();
    assert.deepEqual([refused.count, refused.shut, one('t').state_id, pushed.length], [0, 'Done', 's', 0]);
    applyChanges({ member: [row({ id: 'm', user_id: 'ada', role: 'owner', seq: 9 })] } as never);
    assert.equal((await press(rule, definition, [one('t')], 'ada', {})).count, 1);
    await flush();
    stop();
    assert.deepEqual(pushed.map((entry) => entry.entity), ['task', 'comment']);
  });
});
