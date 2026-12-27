/**
 * What an outgoing hook is told, and what a chat window reads of it.
 *
 * Read off the queue rather than off a receiver: what is asked here is which
 * events reach which hook and what they say, and a delivery is written down
 * before it is sent. `webhooks.test.ts` is about the sending.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-hook-events-${process.pid}`;

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { MOMENTS, RULE_MOMENTS, todayIn, WEBHOOK_EVENTS, type WebhookEvent } from '@kolibri/shared';

const { server } = await import('../src/index.ts');
const { all, get, run } = await import('../src/kernel/platform/db/index.ts');
const { resetRateLimits } = await import('../src/kernel/identity/ratelimit.ts');
const { withCause } = await import('../src/kernel/write-path/repo.ts');
const { writeEntity } = await import('../src/kernel/write-path/repo.ts');
const { serverClock } = await import('../src/kernel/write-path/bootstrap.ts');
const { sweep } = await import('../src/modules/automation/scheduler.ts');
const { mailFetcher, pollMailbox, registerMailFetcher } = await import('../src/modules/mail/poll.ts');
const { setPassword } = await import('../src/modules/mail/mailboxes.ts');
const { conversationFor, postVisitorMessage } = await import('../src/modules/support/support.ts');

let base = '';
let ada = '';
let ben = '';
let adaId = '';
let workspaceId = '';
let project = '';
let other = '';
let hook = '';

async function call(path: string, body?: unknown, method?: string, cookie = ada): Promise<any> {
  const response = await fetch(`${base}${path}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (response.status >= 400) throw new Error(`${response.status} ${path}: ${text}`);
  return text ? JSON.parse(text) : null;
}
const make = (collection: string, body: unknown) => call(`/api/workspaces/${workspaceId}/${collection}`, body);

const register = async (email: string, name: string) => {
  const response = await fetch(`${base}/api/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, name, password: 'correct horse battery' }),
  });
  return { cookie: response.headers.get('set-cookie')!.split(';')[0], session: await response.json() as any };
};

/** What has been queued for the hook since the last look. */
const heard = (): { event: string; body: any; subject: string | null }[] => {
  const rows = all<any>(`SELECT event, body, subject FROM webhook_deliveries WHERE webhook_id = ? ORDER BY rowid`, hook);
  run(`DELETE FROM webhook_deliveries`);
  return rows.map((row) => ({ event: row.event, body: JSON.parse(row.body), subject: row.subject }));
};
const state = (group: string) => String(get<any>(
  `SELECT id FROM states WHERE project_id = ? AND group_key = ? ORDER BY sort_order LIMIT 1`, project, group,
).id);

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const first = await register('ada@example.com', 'Ada');
  ada = first.cookie;
  adaId = first.session.user.id;
  workspaceId = first.session.workspaces[0].id;
  await call(`/api/workspaces/${workspaceId}`, { features: { budget: true, time: true, kpi: true, support: true, incidents: true, decisions: true, mail: true } }, 'PATCH');
  const invite = await make('invites', { role: 'admin' });
  resetRateLimits();
  ben = (await register('ben@example.com', 'Ben')).cookie;
  await call(`/api/invites/${invite.code}/accept`, {}, 'POST', ben);
  project = (await make('projects', { name: 'Website', key: 'WEB' })).id;
  other = (await make('projects', { name: 'Elsewhere', key: 'ELS' })).id;
  // Nothing listens there, and nothing has to: the queue is what is read.
  hook = (await make('webhooks', {
    name: 'Only the website', url: 'http://127.0.0.1:9/', events: WEBHOOK_EVENTS.join(','), enabled: 1, project_id: project,
  })).id;
});

after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});

describe('a hook limited to one project', () => {
  /** How to make each event happen in the project `where`. A new event needs a line here. */
  const happen: Record<WebhookEvent, (where: string) => Promise<unknown>> = {
    'task.created': (where) => make('tasks', { project_id: where, title: 'Ring the bell' }),
    'task.updated': async (where) => {
      const task = await make('tasks', { project_id: where, title: 'Change me' });
      await call(`/api/tasks/${task.id}`, { priority: 'urgent' }, 'PATCH');
    },
    'task.moved': (where) => finishOne(where),
    'task.completed': (where) => finishOne(where),
    'task.deleted': async (where) => {
      const task = await make('tasks', { project_id: where, title: 'Delete me' });
      await call(`/api/tasks/${task.id}`, undefined, 'DELETE');
    },
    'project.deleted': (where) => call(`/api/projects/${where}`, undefined, 'DELETE'),
    'comment.created': async (where) => {
      const task = await make('tasks', { project_id: where, title: 'Talk about me' });
      await make('comments', { task_id: task.id, body: 'What about the footer?' });
    },
    'page.created': (where) => make('pages', { project_id: where, title: 'Notes' }),
    'page.updated': async (where) => {
      const page = await make('pages', { project_id: where, title: 'Notes' });
      await call(`/api/pages/${page.id}`, { content: 'What we agreed.' }, 'PATCH');
    },
    'cycle.created': (where) => make('cycles', { project_id: where, name: 'Sprint 1' }),
    'cycle.updated': async (where) => {
      const cycle = await make('cycles', { project_id: where, name: 'Sprint 2' });
      await call(`/api/cycles/${cycle.id}`, { end_date: '2030-01-14' }, 'PATCH');
    },
    'module.created': (where) => make('modules', { project_id: where, name: 'Billing' }),
    'module.updated': async (where) => {
      const one = await make('modules', { project_id: where, name: 'Search' });
      await call(`/api/modules/${one.id}`, { target_date: '2030-02-01' }, 'PATCH');
    },
    'time.logged': async (where) => {
      const task = await make('tasks', { project_id: where, title: 'Bill me' });
      await make('time-entries', { project_id: where, task_id: task.id, minutes: 90, spent_on: '2030-01-02' });
    },
    'intake.created': async (where) => {
      const share = await make('shares', { kind: 'intake', project_id: where, name: 'Report a problem' });
      resetRateLimits();
      const answer = await fetch(`${base}/s/${share.token}`, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ title: 'The form is broken', reporter: 'Somebody outside' }), redirect: 'manual',
      });
      assert.equal(answer.status, 303);
    },
    'budget.created': (where) => make('budgets', { project_id: where, name: 'Launch' }),
    'budget.updated': async (where) => {
      const budget = await make('budgets', { project_id: where, name: 'Launch 2' });
      await call(`/api/budgets/${budget.id}`, { approved: 500_000 }, 'PATCH');
    },
    'budget.spent': async (where) => {
      const budget = await make('budgets', { project_id: where, name: 'Launch 3' });
      await make('budget-actuals', { budget_id: budget.id, amount: 1000, spent_on: '2030-01-02' });
    },
    'budget.exceeded': async (where) => {
      const budget = await make('budgets', { project_id: where, name: 'Launch 4', approved: 500, currency: 'EUR' });
      await make('budget-actuals', { budget_id: budget.id, amount: 1000, spent_on: todayIn() });
    },
    'kpi.missed': async (where) => {
      const kpi = await make('kpis', { project_id: where, name: 'Uptime', unit: 'percent', baseline: 90, cadence: 'yearly' });
      await make('kpi-targets', { kpi_id: kpi.id, value: 99 });
      await make('kpi-readings', { kpi_id: kpi.id, value: 95, measured_on: todayIn() });
    },
    'support.opened': (where) => chatIn(where),
    'support.assigned': async (where) => call(`/api/conversations/${await chatIn(where)}`, { assignee_id: adaId }, 'PATCH'),
    'support.resolved': async (where) => call(`/api/conversations/${await chatIn(where)}`, { status: 'resolved' }, 'PATCH'),
    'incident.opened': () => make('incidents', { summary: 'Down', description: 'The shop answers 500' }),
    'incident.resolved': async () => {
      const incident = await make('incidents', { summary: 'Down' });
      await call(`/api/incidents/${incident.id}`, { status: 'resolved' }, 'PATCH');
    },
    'decision.closed': async (where) => call(`/api/decisions/${(await make('decisions', { project_id: where, question: 'Which database?' })).id}`, { status: 'closed' }, 'PATCH'),
    'mail.arrived': () => mailArrives(),
    'page.status_changed': async (where) => {
      const page = await make('pages', { project_id: where, title: 'Plan' });
      const next = (await call(`/api/workspaces/${workspaceId}/page-statuses`)).find((status: any) => status.id !== page.status_id);
      await call(`/api/pages/${page.id}`, { status_id: next.id }, 'PATCH');
    },
  };
  /** What belongs to the workspace and to no project of it. */
  const EVERYBODYS = new Set<WebhookEvent>(['incident.opened', 'incident.resolved', 'mail.arrived']);
  /** Who set it off, where it was not somebody at a screen. */
  const DOOR: Partial<Record<WebhookEvent, [string, string | null]>> = {
    'intake.created': ['form', 'Report a problem'], 'support.opened': ['visitor', null], 'mail.arrived': ['visitor', null],
  };

  let chats = 0;
  async function chatIn(where: string): Promise<string> {
    const widget = await make('widgets', { project_id: where, name: 'Help', identity: 'anonymous' });
    const chat = conversationFor(get(`SELECT * FROM widgets WHERE id = ?`, widget.id)!, { id: `v${++chats}`, name: 'Grace', email: null, verified: false });
    postVisitorMessage(chat, 'The printer is on fire');
    return String(chat.id);
  }
  let mails = 0;
  async function mailArrives(): Promise<void> {
    const box = get<any>(`SELECT * FROM mailboxes WHERE workspace_id = ?`, workspaceId)
      ?? await make('mailboxes', { address: 'info@acme.test', host: 'imap.acme.test', port: 993, encryption: 'tls', username: 'info', folders: ['INBOX'] });
    setPassword(box.id, 'secret', adaId);
    const was = mailFetcher();
    registerMailFetcher({ ...was, fetch: async () => [{
      uid: ++mails, messageId: `<${mails}@x>`, references: [], subject: 'Offer', fromName: 'Grace', fromAddress: 'grace@example.com', to: [], cc: [],
      sentAt: Date.now(), seen: false, size: 10, body: 'Dear all', attachments: [],
    }] });
    try {
      assert.equal((await pollMailbox(get(`SELECT * FROM mailboxes WHERE id = ?`, box.id)!)).error, undefined);
    } finally {
      registerMailFetcher(was);
    }
  }

  async function finishOne(where: string) {
    const task = await make('tasks', { project_id: where, title: 'Finish me' });
    const done = get<any>(`SELECT id FROM states WHERE project_id = ? AND group_key = 'completed'`, where);
    await call(`/api/tasks/${task.id}`, { state_id: done.id }, 'PATCH');
  }

  for (const event of WEBHOOK_EVENTS.filter((name) => EVERYBODYS.has(name))) {
    it(`does not hear ${event}, which one for the whole workspace does`, async () => {
      heard();
      await happen[event](project);
      assert.deepEqual(heard(), []);
      run(`UPDATE webhooks SET project_id = NULL WHERE id = ?`, hook);
      await happen[event](project);
      const mine = heard().filter((entry) => entry.event === event);
      assert.equal(mine.length, 1);
      assert.equal(mine[0].body.data.project_id, null);
      assert.deepEqual([mine[0].body.data.cause.door, mine[0].body.data.cause.name], DOOR[event] ?? ['person', null]);
      run(`UPDATE webhooks SET project_id = ? WHERE id = ?`, project, hook);
    });
  }

  for (const event of WEBHOOK_EVENTS.filter((name) => !EVERYBODYS.has(name))) {
    it(`hears ${event} there, and not next door`, async () => {
      // A project of its own where the event takes the project with it.
      const own = event === 'project.deleted'
        ? (await make('projects', { name: 'Doomed', key: 'DM' })).id : project;
      const next = event === 'project.deleted'
        ? (await make('projects', { name: 'Doomed too', key: 'DT' })).id : other;
      run(`UPDATE webhooks SET project_id = ? WHERE id = ?`, own, hook);
      heard();

      await happen[event](own);
      const mine = heard().filter((entry) => entry.event === event);
      assert.ok(mine.length, `${event} happened in the project and the hook heard nothing`);
      assert.equal(mine[0].body.data.project_id, own);
      assert.doesNotMatch(JSON.stringify(mine[0].body), /=>/, 'words, and not the source of the function that writes them');
      const { door, name } = mine[0].body.data.cause;
      assert.deepEqual([door, name], DOOR[event] ?? ['person', null]);

      await happen[event](next);
      assert.deepEqual(heard(), [], 'and it heard about another project');
      run(`UPDATE webhooks SET project_id = ?, deleted_at = NULL WHERE id = ?`, project, hook);
    });
  }

  it('hears a budget, a cycle and a module that cover it among others', async () => {
    const third = (await make('projects', { name: 'Third', key: 'TRD' })).id;
    heard();
    const budget = await make('budgets', { projects: [project, other], name: 'Shared' });
    await make('budget-actuals', { budget_id: budget.id, amount: 1000, spent_on: '2030-01-02' });
    await make('cycles', { projects: [other, project], name: 'Both' });
    await make('modules', { projects: [project, other], name: 'Both' });
    const events = heard();
    assert.deepEqual(events.map((entry) => entry.event), ['budget.created', 'budget.spent', 'cycle.created', 'module.created']);
    assert.deepEqual(events[1].body.data.project_ids, [project, other]);
    assert.equal(events[1].body.data.project_id, null);

    const elsewhere = await make('budgets', { projects: [other, third], name: 'Not here' });
    await make('budget-actuals', { budget_id: elsewhere.id, amount: 1000, spent_on: '2030-01-02' });
    await make('budgets', { name: 'The whole workspace' });
    assert.deepEqual(heard(), []);
  });

  it('hears its own nested project go, when it is the one above that was deleted', async () => {
    const above = (await make('projects', { name: 'Above', key: 'ABV' })).id;
    const below = (await make('projects', { name: 'Below', key: 'BLW', parent_id: above })).id;
    run(`UPDATE webhooks SET project_id = ? WHERE id = ?`, below, hook);
    heard();
    await call(`/api/projects/${above}`, undefined, 'DELETE');
    assert.deepEqual(heard().map((entry) => [entry.event, entry.body.data.id]), [['project.deleted', below]]);
    run(`UPDATE webhooks SET project_id = ?, deleted_at = NULL WHERE id = ?`, project, hook);
  });

  it('hears that a private project is gone, though the deletion took its member list along', async () => {
    const own = (await make('projects', { name: 'Private', key: 'PRV', visibility: 'private' })).id;
    run(`UPDATE webhooks SET project_id = NULL WHERE id = ?`, hook);
    heard();
    await call(`/api/projects/${own}`, undefined, 'DELETE');
    assert.deepEqual(heard().map((entry) => [entry.event, entry.body.data.id]), [['project.deleted', own]]);
    run(`UPDATE webhooks SET project_id = ? WHERE id = ?`, project, hook);
  });

  it('is told which task a comment is on, and which page', async () => {
    const task = await make('tasks', { project_id: project, title: 'Fix the footer' });
    const page = await make('pages', { project_id: project, title: 'Style guide' });
    heard();
    await make('comments', { task_id: task.id, body: 'On the task' });
    await make('comments', { page_id: page.id, body: 'On the page' });
    const [onTask, onPage] = heard().map((entry) => entry.body.data);
    assert.deepEqual([onTask.identifier, onTask.title, onTask.task_id], [task.identifier, 'Fix the footer', task.id]);
    assert.deepEqual([onPage.identifier, onPage.title, onPage.project_id], [null, 'Style guide', project]);
  });
});

describe('what happens in the other areas', () => {
  it('is something to subscribe to, whatever of it a rule can wait for', () => {
    assert.deepEqual(MOMENTS.map((spec) => spec.moment).sort(), [...RULE_MOMENTS].sort());
    assert.equal(new Set(MOMENTS.map((spec) => spec.event)).size, MOMENTS.length, 'and each by a name of its own');
  });

  it('says what it is about, and names nobody where a deadline did it', async () => {
    heard();
    const decision = await make('decisions', { project_id: project, question: 'Which database?', closes_at: Date.now() + 60_000 });
    const [postgres, sqlite] = [await make('decision-options', { decision_id: decision.id, label: 'Postgres' }), await make('decision-options', { decision_id: decision.id, label: 'SQLite' })];
    assert.ok(postgres);
    await call(`/api/workspaces/${workspaceId}/decision-votes`, { id: `${decision.id}.${sqlite.id}.${adaId}`, decision_id: decision.id, option_id: sqlite.id });
    sweep();
    assert.deepEqual(heard(), [], 'it is still open');
    sweep(Date.now() + 3_600_000);
    sweep(Date.now() + 7_200_000);
    const [closed, ...more] = heard();
    assert.equal(more.length, 0);
    assert.equal(closed.event, 'decision.closed');
    const { title, details, actor, actor_id, cause, id } = closed.body.data;
    assert.deepEqual({ title, details, actor, actor_id, cause, id }, {
      title: 'Which database?', details: 'SQLite (1/1)', actor: null, actor_id: null, cause: { door: 'clock', name: null }, id: decision.id,
    });
  });
});

describe('what happens in the other areas, in figures', () => {
  const format = (as: string) => run(`UPDATE webhooks SET format = ? WHERE id = ?`, as, hook);
  let made = 0;
  /** A budget that goes over and a KPI that falls behind, and what the hook is told of each. */
  const both = async (): Promise<any[]> => {
    const budget = await make('budgets', { project_id: project, name: `Launch ${++made}`, approved: 500_000, currency: 'EUR' });
    const kpi = await make('kpis', { project_id: project, name: `Uptime ${made}`, unit: 'percent', baseline: 90, cadence: 'yearly' });
    await make('kpi-targets', { kpi_id: kpi.id, value: 99 });
    heard();
    await make('budget-actuals', { budget_id: budget.id, amount: 725_050, spent_on: todayIn() });
    await make('kpi-readings', { kpi_id: kpi.id, value: 95, measured_on: todayIn() });
    return heard().filter((entry) => ['budget.exceeded', 'kpi.missed'].includes(entry.event)).map((entry) => entry.body);
  };

  it('are written the way whoever set the hook up writes them', async () => {
    const said = (body: any) => body.data.details.replace(/\s/g, ' ');
    assert.deepEqual((await both()).map(said), ['€7,250.50 / €5,000.00', '95 % / 99 %']);
    run(`UPDATE users SET locale = 'de' WHERE id = ?`, adaId);
    try {
      assert.deepEqual((await both()).map(said), ['7.250,50 € / 5.000,00 €', '95 % / 99 %']);
      format('slack');
      assert.deepEqual((await both()).map((body) => body.text.split('\n')[1].replace(/\s/g, ' ')), ['7.250,50 € / 5.000,00 €', '95 % / 99 %']);
    } finally {
      format('kolibri');
      run(`UPDATE users SET locale = NULL WHERE id = ?`, adaId);
    }
  });
});

describe('how a change came about', () => {
  it('is on the payload: an assistant is not its owner, and a rule is nobody', async () => {
    const { token } = await call('/api/tokens', { name: 'claude', workspaceId });
    heard();
    await fetch(`${base}/mcp`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'create_task', arguments: { project: 'WEB', title: 'Filed by an assistant' } },
      }),
    });
    const [filed] = heard();
    assert.equal(filed.body.data.actor, 'Ada');
    assert.deepEqual(filed.body.data.cause, { door: 'assistant', name: null });

    withCause({ door: 'rule', ref: 'r1', name: 'Tidy up' }, () => writeEntity('task', String(filed.body.data.id), { priority: 'low' }, {
      workspaceId, actorId: adaId, hlc: serverClock.now(),
    }));
    assert.deepEqual(heard()[0].body.data.cause, { door: 'rule', name: 'Tidy up' });
  });
});

describe('what a chat window reads', () => {
  const as = (format: string) => run(`UPDATE webhooks SET format = ? WHERE id = ?`, format, hook);
  const texts = () => heard().map((entry) => String(entry.body.text ?? entry.body.content));

  it('says where a task went, what a comment said and what was spent', async () => {
    as('slack');
    const task = await make('tasks', { project_id: project, title: 'Fix the footer' });
    heard();
    await call(`/api/tasks/${task.id}`, { state_id: state('started') }, 'PATCH');
    const moved = texts().find((text) => text.startsWith('*Task moved*'));
    const { name } = get<any>(`SELECT name FROM states WHERE id = ?`, state('started'));
    assert.equal(moved, `*Task moved*: ${task.identifier} Fix the footer — Ada\nBacklog → ${name}`);

    await make('comments', { task_id: task.id, body: 'The **link** is wrong.\n\nSee [the list](https://example.com/a-b).' });
    assert.deepEqual(texts(), [
      `*New comment*: ${task.identifier} Fix the footer — Ada\n> The link is wrong.\n> See the list (https://example.com/a-b).`,
    ]);

    const budget = await make('budgets', { project_id: project, name: 'Launch', currency: 'EUR' });
    heard();
    await make('budget-actuals', {
      budget_id: budget.id, amount: 125_050, spent_on: '2030-01-02', stage: 'invoiced', description: 'Hosting', vendor: 'Hetzner',
    });
    assert.deepEqual(texts(), ['*Spending recorded*: Launch — Ada\n€1,250.50 · Invoiced · Hosting · Hetzner']);

    await call(`/api/tasks/${task.id}`, { priority: 'urgent', due_date: '2030-01-31', assignees: [adaId] }, 'PATCH');
    assert.deepEqual(texts(), [
      `*Task updated*: ${task.identifier} Fix the footer — Ada\nPriority: Urgent, Assignees: Ada, Due: Jan 31, 2030`,
    ]);
  });

  it('has readable words for every event, in the language of whoever set the hook up', async () => {
    const { chatMessage } = await import('../src/adapters/webhooks/wording.ts');
    const payload = { title: 'X', deleted: { tasks: 2, pages: 1 }, actor: 'Ada' };
    const say = () => WEBHOOK_EVENTS.map((event) => String(chatMessage({ created_by: adaId }, 'slack', event, payload).text));
    const english = say();
    for (const [at, text] of english.entries()) assert.equal(text.includes(WEBHOOK_EVENTS[at]), false, text);
    assert.equal(new Set(english).size, WEBHOOK_EVENTS.length, 'two events read the same');

    run(`UPDATE users SET locale = 'de' WHERE id = ?`, adaId);
    try {
      assert.match(say()[WEBHOOK_EVENTS.indexOf('task.moved')], /^\*Aufgabe verschoben\*/);
    } finally {
      run(`UPDATE users SET locale = NULL WHERE id = ?`, adaId);
    }
  });

  it('names the rule instead of the person it ran for', async () => {
    as('slack');
    const task = await make('tasks', { project_id: project, title: 'Fix the footer' });
    heard();
    withCause({ door: 'rule', ref: 'r1', name: 'Tidy up' }, () => writeEntity('task', task.id, { priority: 'low' }, {
      workspaceId, actorId: adaId, hlc: serverClock.now(),
    }));
    assert.match(texts()[0], /— the rule “Tidy up”\n/);
  });

  it('cannot be used to ring everybody in the channel', async () => {
    const task = await make('tasks', { project_id: project, title: 'Quiet' });
    const words = '<!channel> & @channel look';
    as('slack');
    heard();
    await make('comments', { task_id: task.id, body: words });
    const [slack] = texts();
    assert.ok(slack.includes('&lt;!channel&gt; &amp; @\u200bchannel look'), slack);

    as('discord');
    await make('comments', { task_id: task.id, body: '@everyone look' });
    const [discord] = heard();
    assert.match(discord.body.content, /^\*\*New comment\*\*: /);
    assert.deepEqual(discord.body.allowed_mentions, { parse: [] });
    as('kolibri');
  });
});

describe('the log', () => {
  it('says which task a line was about, to those who may read that task', async () => {
    const hidden = (await make('projects', { name: 'Ada only', key: 'ADA', visibility: 'private' })).id;
    const wide = (await make('webhooks', {
      name: 'Everything Ada sees', url: 'http://127.0.0.1:9/', events: 'task.created', enabled: 1,
    })).id;
    const secret = await make('tasks', { project_id: hidden, title: 'Terminate a contract' });
    const open = await make('tasks', { project_id: project, title: 'Fix the footer' });
    const lines = async (cookie: string) =>
      (await call(`/api/webhooks/${wide}/deliveries`, undefined, 'GET', cookie)).deliveries as any[];

    assert.deepEqual((await lines(ada)).map((line) => line.subject), [`${open.identifier} Fix the footer`, `${secret.identifier} Terminate a contract`]);
    // Ben runs the workspace too, and is not in that project. The call is his
    // to see; what it was about is not.
    const his = await lines(ben);
    assert.deepEqual(his.map((line) => line.subject), [`${open.identifier} Fix the footer`, null]);
    const replayed = await call(`/api/webhooks/${wide}/deliveries/${his[1].id}/replay`, {}, 'POST', ben);
    assert.doesNotMatch(JSON.stringify([his[1], replayed]), /Terminate|ADA-/);
    // And why it did not arrive, which the row always knew and never showed.
    assert.match((await lines(ada))[0].last_error, /not a public address/);
  });
});
