/**
 * Commits that reach the task they name.
 *
 * The URL is the authorisation, so the cases are: an unknown token gets
 * nothing, a payload nobody recognises is accepted and ignored rather than
 * refused, a mention links, "fixes" closes on the main branch and nowhere else,
 * a hook scoped to one project cannot touch another, and the same delivery
 * twice is one.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-inbound-${process.pid}`;

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';

const { server } = await import('../src/index.ts');
const { all, get, run } = await import('../src/kernel/platform/db/index.ts');
const { resetRateLimits } = await import('../src/kernel/identity/ratelimit.ts');
const { deliveryKey, pruneArrivals, receive } = await import('../src/adapters/webhooks/arrivals.ts');

let base = '';
let cookie = '';
let workspaceId = '';
let projectId = '';
let otherProjectId = '';
let hookUrl = '';
let hookId = '';
let adaId = '';
let tasks: Record<string, any> = {};

async function ok(path: string, body?: unknown, method?: string): Promise<any> {
  const response = await fetch(`${base}${path}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = response.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const text = await response.text();
  if (response.status >= 400) throw new Error(`${response.status} ${path}: ${text}`);
  return text ? JSON.parse(text) : null;
}

/** A push, as GitHub would send it — no session, only the token in the URL. */
const push = (url: string, commits: unknown[]) => fetch(url, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ ref: 'refs/heads/main', commits }),
});

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.KOLIBRI_PUBLIC_URL = base;

  const session = await ok('/api/auth/register', { email: 'ada@example.com', name: 'Ada', password: 'correct horse battery' });
  workspaceId = session.workspaces[0].id;
  adaId = session.user.id;
  const project = await ok(`/api/workspaces/${workspaceId}/projects`, { name: 'Server', key: 'SRV' });
  projectId = project.id;
  const other = await ok(`/api/workspaces/${workspaceId}/projects`, { name: 'Elsewhere', key: 'ELS' });
  otherProjectId = other.id;

  tasks.one = await ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: projectId, title: 'Rate limit the API' });
  tasks.two = await ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: projectId, title: 'Cache the responses' });
  tasks.away = await ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: otherProjectId, title: 'Not this one' });

  const hook = await ok(`/api/workspaces/${workspaceId}/webhooks`, {
    name: 'GitHub', direction: 'in', project_id: projectId, events: '', enabled: 1,
  });
  hookId = hook.id;
  const secret = await ok(`/api/webhooks/${hook.id}/secret`);
  // The instance has no public URL configured here, so the endpoint hands back
  // a path — which is the honest answer rather than a guessed hostname.
  hookUrl = secret.url.startsWith('http') ? secret.url : `${base}${secret.url}`;
  resetRateLimits();
});

after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});

describe('the hook itself', () => {
  it('gets a secret of its own, which is the URL', () => {
    assert.match(hookUrl, /\/api\/hooks\/[A-Za-z0-9_-]{20,}$/);
  });

  it('refuses the secret to somebody who is not an admin here', async () => {
    const hooks = await ok(`/api/workspaces/${workspaceId}/webhooks`);
    const anonymous = await fetch(`${base}/api/webhooks/${hooks[0].id}/secret`);
    assert.equal(anonymous.status, 401);
  });

  it('is not synced to anybody’s device', async () => {
    const hooks = await ok(`/api/workspaces/${workspaceId}/webhooks`);
    assert.equal(hooks[0].secret, undefined, 'the token stays on the server until an admin asks');
    assert.equal(hooks[0].direction, 'in');
  });

  it('answers a token nobody issued with a plain not-found', async () => {
    const response = await push(`${base}/api/hooks/definitely-not-a-token`, [{ message: 'SRV-1 whatever' }]);
    assert.equal(response.status, 404);
  });
});

describe('a push', () => {
  it('comments on the task a commit names', async () => {
    const response = await push(hookUrl, [{
      message: 'SRV-1 add a token bucket\n\nMore detail here.',
      url: 'https://example.com/commit/abc123',
      author: { name: 'Grace Hopper' },
    }]);
    const result = await response.json() as any;
    assert.equal(result.linked, 1);
    assert.equal(result.closed, 0, 'a mention links; it does not finish anything');

    const comments = await ok(`/api/workspaces/${workspaceId}/comments?task_id=${tasks.one.id}`);
    assert.equal(comments.length, 1);
    assert.match(comments[0].body, /Grace Hopper/);
    assert.match(comments[0].body, /add a token bucket/);
    assert.match(comments[0].body, /example\.com\/commit\/abc123/);
    assert.equal(comments[0].body.includes('More detail here'), false, 'the subject line, not the whole message');
  });

  it('moves a task the commit says it fixed', async () => {
    const before = await ok(`/api/tasks/${tasks.two.id}`);
    const response = await push(hookUrl, [{ message: 'fixes SRV-2 — cache for a minute', url: 'https://example.com/c/2' }]);
    const result = await response.json() as any;
    assert.equal(result.closed, 1);

    const after = await ok(`/api/tasks/${tasks.two.id}`);
    assert.notEqual(after.state_id, before.state_id);
    const state = get<any>(`SELECT group_key FROM states WHERE id = ?`, after.state_id);
    assert.equal(state.group_key, 'completed');
    assert.ok(after.completed_at, 'and the completion date comes with it, as for any other move');
  });

  it('leaves a task in another project alone', async () => {
    const response = await push(hookUrl, [{ message: 'fixes ELS-1 while we are here' }]);
    const result = await response.json() as any;
    assert.equal(result.linked, 0, 'the hook is scoped to its project');
    const untouched = await ok(`/api/tasks/${tasks.away.id}`);
    assert.equal(untouched.completed_at, null);
  });

  it('accepts a payload it does not understand rather than refusing it', async () => {
    // A ping, a branch deletion, a release event. Answering with an error
    // trains people to turn the integration off.
    const response = await fetch(hookUrl, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ zen: 'Non-blocking is better than blocking.', hook_id: 1 }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json() as any).ignored, true);
  });

  it('comments once when three commits mention the same task', async () => {
    const before = (await ok(`/api/workspaces/${workspaceId}/comments?task_id=${tasks.one.id}`)).length;
    await push(hookUrl, [
      { message: 'SRV-1 first go', url: 'https://example.com/c/a' },
      { message: 'SRV-1 second go', url: 'https://example.com/c/a' },
      { message: 'SRV-1 third go', url: 'https://example.com/c/a' },
    ]);
    const after = (await ok(`/api/workspaces/${workspaceId}/comments?task_id=${tasks.one.id}`)).length;
    assert.equal(after - before, 1, 'one push, one comment — a rebase should not flood the thread');
  });
});

/** Anything, with any headers: what the services out there really send. */
const post = async (body: unknown, headers: Record<string, string> = {}): Promise<any> => {
  const response = await fetch(hookUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: response.status, ...(await response.json() as object) };
};
const file = (title: string, more: object = {}) =>
  ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: projectId, title, ...more });
const comments = (taskId: string) => ok(`/api/workspaces/${workspaceId}/comments?task_id=${taskId}`);
const groupOf = (taskId: string) =>
  get<any>(`SELECT s.group_key FROM tasks t JOIN states s ON s.id = t.state_id WHERE t.id = ?`, taskId).group_key;

describe('which branch a push is on', () => {
  const github = (branch: string, message: string, url: string) =>
    ({ ref: `refs/heads/${branch}`, repository: { default_branch: 'main' }, commits: [{ message, url }] });

  it('finishes a task on the main branch only, and says a merged commit once', async () => {
    const task = await file('Reviewed before it is done');
    const url = 'https://example.com/commit/branch';
    const early = await post(github('feature/limit', `fixes ${task.identifier}`, url));
    assert.deepEqual([early.linked, early.closed, early.held], [1, 0, 1]);
    assert.equal(groupOf(task.id), 'backlog', 'work on a branch is not finished work');

    const merged = await post(github('main', `fixes ${task.identifier}`, url));
    assert.deepEqual([merged.linked, merged.closed], [0, 1]);
    assert.equal(groupOf(task.id), 'completed');
    assert.equal((await comments(task.id)).length, 1, 'the merge brings the commit again, not a second comment');
  });

  it('reads GitLab the same way, where the name is under the project', async () => {
    const task = await file('From GitLab');
    const push = (branch: string) => ({
      object_kind: 'push', ref: `refs/heads/${branch}`, project: { default_branch: 'trunk' },
      repository: { name: 'app' }, commits: [{ message: `closes ${task.identifier}`, url: `https://gitlab.example/${branch}` }],
    });
    assert.equal((await post(push('main'))).closed, 0);
    assert.equal((await post(push('trunk'))).closed, 1);
  });

  it('takes a sender that says nothing about branches at its word', async () => {
    const task = await file('From a script');
    assert.equal((await post({ commits: [{ message: `fixes ${task.identifier}` }] })).closed, 1);
  });

  it('closes on the closing word wherever it stands in the message', async () => {
    const task = await file('Named twice');
    const { linked, closed } = await post(github('main', `${task.identifier} add a limit\n\nFixes ${task.identifier}`, 'https://example.com/c/twice'));
    assert.deepEqual([linked, closed], [1, 1]);
  });

  it('leaves a task that is already finished in the column it is in', async () => {
    const { id: shipped } = await ok(`/api/workspaces/${workspaceId}/states`, { project_id: projectId, name: 'Shipped', group_key: 'completed', sort_order: 'zz' });
    const task = await file('Shipped already', { state_id: shipped });
    assert.equal((await post(github('main', `fixes ${task.identifier}`, 'https://example.com/c/shipped'))).closed, 0);
    assert.equal(get<any>(`SELECT state_id FROM tasks WHERE id = ?`, task.id).state_id, shipped);
  });
});

describe('who hears that a commit finished a task', () => {
  let benId = '';
  let outgoing = '';
  before(async () => {
    const invite = await ok(`/api/workspaces/${workspaceId}/invites`, { role: 'member' });
    resetRateLimits();
    const registered = await fetch(`${base}/api/auth/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'ben@example.com', name: 'Ben', password: 'correct horse battery' }),
    });
    const ben = registered.headers.get('set-cookie')!.split(';')[0];
    benId = (await registered.json() as any).user.id;
    await fetch(`${base}/api/invites/${invite.code}/accept`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: ben }, body: '{}' });
    outgoing = (await ok(`/api/workspaces/${workspaceId}/webhooks`, {
      name: 'n8n', url: 'http://127.0.0.1:9/', events: 'task.completed,comment.created', enabled: 1,
    })).id;
    await ok(`/api/workspaces/${workspaceId}/automations`, {
      project_id: projectId, name: 'Done is low', trigger_kind: 'state_group_entered', trigger_group: 'completed',
      action_kind: 'set_fields', action_patch: JSON.stringify({ priority: 'low' }),
    });
  });

  async function finishByCommit(url: string) {
    const task = await file('Everybody hears', { assignees: [benId], priority: 'high' });
    run(`DELETE FROM notifications`);
    run(`DELETE FROM webhook_deliveries`);
    assert.equal((await post({ commits: [{ message: `fixes ${task.identifier}`, url }] })).closed, 1);
    return {
      task,
      trail: all<any>(`SELECT actor_id, via, cause_id, cause_name FROM activities WHERE task_id = ? AND field = 'state_id'`, task.id).map((row) => ({ ...row })),
      told: all<any>(`SELECT user_id FROM notifications WHERE task_id = ?`, task.id).map((row) => row.user_id),
      sent: all<any>(`SELECT event, body FROM webhook_deliveries WHERE webhook_id = ? ORDER BY rowid`, outgoing)
        .map((row) => [row.event, JSON.parse(row.body).data.cause]),
      priority: get<any>(`SELECT priority FROM tasks WHERE id = ?`, task.id).priority,
    };
  }

  it('is the trail, the people on the task, the outgoing hooks and the rules', async () => {
    const heard = await finishByCommit('https://example.com/c/heard');
    assert.deepEqual(heard.trail, [{ actor_id: adaId, via: 'hook', cause_id: hookId, cause_name: 'GitHub' }]);
    assert.ok(heard.told.includes(benId), 'nobody told the person it was assigned to');
    const cause = { door: 'hook', name: 'GitHub' };
    assert.deepEqual(heard.sent, [['comment.created', cause], ['task.completed', cause]]);
    assert.equal(heard.priority, 'low', 'a rule waiting for a finished task did not hear it');
  });

  it('is the same for a hook from before anybody was written down as its maker', async () => {
    run(`UPDATE webhooks SET created_by = NULL WHERE id = ?`, hookId);
    try {
      const heard = await finishByCommit('https://example.com/c/nobody');
      assert.deepEqual(heard.trail, [{ actor_id: 'system', via: 'hook', cause_id: hookId, cause_name: 'GitHub' }]);
      assert.ok(heard.told.includes(benId));
      assert.equal(heard.sent.length, 2);
      assert.equal(heard.priority, 'low');
      assert.equal((await comments(heard.task.id)).length, 1);
    } finally {
      run(`UPDATE webhooks SET created_by = ? WHERE id = ?`, adaId, hookId);
    }
  });
});

describe('the same delivery twice', () => {
  for (const header of ['x-github-delivery', 'x-gitlab-event-uuid', 'webhook-id', 'idempotency-key']) {
    it(`has one effect when ${header} says so`, async () => {
      const task = await file(`Once by ${header}`);
      // No address on the commit, so nothing but the delivery's id can tell.
      const body = { commits: [{ message: `${task.identifier} by ${header}` }] };
      assert.equal((await post(body, { [header]: 'abc-1' })).linked, 1);
      const again = await post(body, { [header]: 'abc-1' });
      assert.deepEqual([again.status, again.linked, again.repeat], [200, 0, true]);
      assert.equal((await comments(task.id)).length, 1);
      assert.equal((await post(body, { [header]: 'abc-2' })).linked, 1, 'another delivery is another delivery');
    });
  }

  it('is told by the body where there is no id, for ten minutes', async () => {
    const task = await file('Once by its body');
    const body = { commits: [{ message: `${task.identifier} no id at all` }] };
    assert.equal((await post(body)).linked, 1);
    assert.equal((await post(body)).repeat, true);

    const hook = get<any>(`SELECT * FROM webhooks WHERE id = ?`, hookId);
    const key = deliveryKey({}, Buffer.from(JSON.stringify(body)));
    assert.equal(receive(hook, body, key, Date.now() + 9 * 60_000).outcome, 'repeat');
    assert.equal(receive(hook, body, key, Date.now() + 11 * 60_000).linked, 1);
  });

  it('does not take two events of one GitLab chain for the same one', async () => {
    const one = await file('First of a chain');
    const two = await file('Second of a chain');
    const chain = { 'x-gitlab-event-uuid': 'chain-1' };
    assert.equal((await post({ commits: [{ message: one.identifier }] }, chain)).linked, 1);
    assert.equal((await post({ commits: [{ message: two.identifier }] }, chain)).linked, 1);
  });

  it('may be tried again when it did nothing the first time', async () => {
    const next = Number(get<any>(`SELECT next_number AS n FROM projects WHERE id = ?`, projectId).n);
    const body = { commits: [{ message: `SRV-${next} before the task was filed` }] };
    assert.equal((await post(body, { 'x-github-delivery': 'early' })).linked, 0);
    await file('Filed a minute later');
    assert.equal((await post(body, { 'x-github-delivery': 'early' })).linked, 1);
  });

  it('forgets what is too old to come again', () => {
    run(`DELETE FROM webhook_arrivals`);
    const put = (delivery: string, days: number) => run(
      `INSERT INTO webhook_arrivals (webhook_id, delivery, arrived_at) VALUES (?, ?, ?)`, hookId, delivery, Date.now() - days * 86_400_000,
    );
    put('id:x-github-delivery:last-week', 7);
    put('id:x-github-delivery:last-year', 300);
    put('body:yesterday', 1);
    assert.equal(pruneArrivals(), 2);
    assert.equal(get<any>(`SELECT delivery FROM webhook_arrivals`).delivery, 'id:x-github-delivery:last-week');
  });
});

describe('the form GitHub offers first', () => {
  it('is read like the JSON it carries', async () => {
    const task = await file('Sent as a form');
    const payload = JSON.stringify({ commits: [{ message: `fixes ${task.identifier}`, url: 'https://example.com/c/form' }] });
    const answer = await post(new URLSearchParams({ payload }).toString(), { 'content-type': 'application/x-www-form-urlencoded' });
    assert.deepEqual([answer.status, answer.linked, answer.closed], [200, 1, 1]);
  });

  it('is accepted and ignored when there is nothing in it, and refused when it is not JSON', async () => {
    const form = { 'content-type': 'application/x-www-form-urlencoded' };
    assert.equal((await post('hello=there', form)).ignored, true);
    assert.equal((await post('payload=%7Bnot', form)).status, 400);
    assert.equal((await post('plain words', { 'content-type': 'text/plain' })).status, 415);
  });
});

describe('what the card says', () => {
  it('is when something last arrived and what came of it, on every device', async () => {
    const row = async () => (await ok(`/api/workspaces/${workspaceId}/webhooks`)).find((hook: any) => hook.id === hookId);
    const task = await file('On the card');
    run(`UPDATE webhooks SET last_received_at = NULL, last_result = NULL WHERE id = ?`, hookId);
    const outcomes: [unknown, object][] = [
      [{ zen: 'Keep it logically awesome.' }, { outcome: 'no-commits', linked: 0, closed: 0, held: 0 }],
      [{ commits: [{ message: 'tidy up' }] }, { outcome: 'no-task', linked: 0, closed: 0, held: 0 }],
      [{ commits: [{ message: `fixes ${task.identifier}` }] }, { outcome: 'done', linked: 1, closed: 1, held: 0 }],
      [{ commits: [{ message: `fixes ${task.identifier}` }] }, { outcome: 'repeat', linked: 0, closed: 0, held: 0 }],
    ];
    for (const [body, result] of outcomes) {
      const before = (await row()).seq;
      await post(body);
      const after = await row();
      assert.deepEqual(after.last_result, result);
      assert.ok(Date.now() - after.last_received_at < 5_000);
      assert.ok(after.seq > before, 'the row did not move, so no device would ever pull it');
    }
    assert.equal((await row()).last_sent_at, null, 'nothing was sent: it is the other direction');
  });

  it('does not send the row out again for the same answer in the same minute', async () => {
    const seq = () => get<any>(`SELECT seq FROM webhooks WHERE id = ?`, hookId).seq;
    await post({ zen: 'one' });
    const before = seq();
    await post({ zen: 'two' });
    assert.equal(seq(), before);
  });
});

describe('how much a hook may be sent', () => {
  it('is a lot with the right token, and refusing it does not push it further away', async () => {
    resetRateLimits();
    const burst = await Promise.all(Array.from({ length: 140 }, () => push(hookUrl, [])));
    const refused = burst.filter((response) => response.status === 429);
    assert.ok(refused.length >= 1 && refused.length <= 20, `${refused.length} of 140 refused`);
    assert.equal(refused[0].headers.get('retry-after'), '1', 'a whole number of seconds, or it says nothing');
    // The strict limit went on for minutes after this. Two seconds are four posts.
    await new Promise((done) => setTimeout(done, 1_100));
    assert.equal((await push(hookUrl, [])).status, 200);
    resetRateLimits();
  });

  it('is little without one, and a guesser does not use up what a real hook may have', async () => {
    resetRateLimits();
    const guesses = await Promise.all(Array.from({ length: 30 }, (_, i) => push(`${base}/api/hooks/guess-${i}`, [])));
    assert.equal(guesses.filter((response) => response.status === 404).length, 20);
    assert.equal(guesses.filter((response) => response.status === 429).length, 10);
    assert.equal((await push(hookUrl, [])).status, 200);
    resetRateLimits();
  });
});
