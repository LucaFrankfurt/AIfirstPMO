/**
 * What the other areas say happened: to the rules that wait for it, and to the
 * people it matters to where no rule was ever written.
 *
 * Each case is driven the way the thing really happens — a visitor writes, an
 * incident is resolved, a day goes by — because the whole question is whether
 * the area notices. That a rule hears a moment once somebody says it is a
 * matter of one function; that somebody says it is ten places in the app.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-moments-${process.pid}`;

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { addDays, todayIn, type RuleDefinition, type RuleMoment } from '@kolibri/shared';

const { server } = await import('../src/index.ts');
const { all, get, run } = await import('../src/kernel/platform/db/index.ts');
const { env } = await import('../src/kernel/platform/env.ts');
const { resetRateLimits } = await import('../src/kernel/identity/ratelimit.ts');
const { sweep } = await import('../src/modules/automation/scheduler.ts');
const { mailFetcher, pollMailbox, registerMailFetcher } = await import('../src/modules/mail/poll.ts');
const { setPassword } = await import('../src/modules/mail/mailboxes.ts');
const { conversationFor, postVisitorMessage, resolveByVisitor } = await import('../src/modules/support/support.ts');

let base = '';
let ws = '';
type Who = { cookie: string; id: string };
const ada: Who = { cookie: '', id: '' };
const lin: Who = { cookie: '', id: '' };
const max: Who = { cookie: '', id: '' };
const gus: Who = { cookie: '', id: '' };

async function api(who: Who, path: string, body?: unknown, method?: string): Promise<any> {
  resetRateLimits();
  const response = await fetch(`${base}${path}`, {
    method: method ?? (body !== undefined ? 'POST' : 'GET'),
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(who.cookie ? { cookie: who.cookie } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const cookie = response.headers.get('set-cookie');
  if (cookie && !who.cookie) who.cookie = cookie.split(';')[0];
  const text = await response.text();
  if (response.status >= 400) throw new Error(`${response.status} ${path}: ${text}`);
  return text ? JSON.parse(text) : null;
}

let keys = 0;
async function project(extra: Record<string, unknown> = {}): Promise<{ id: string; states: Record<string, string> }> {
  const row = await api(ada, `/api/workspaces/${ws}/projects`, { name: `Project ${++keys}`, key: `M${keys}X`, ...extra });
  const states: any[] = await api(ada, `/api/workspaces/${ws}/states?project_id=${row.id}`);
  return { id: row.id, states: Object.fromEntries(states.map((state) => [state.name, state.id])) };
}

/** A rule that tells Lin, in a sentence using everything a moment brings. */
const waiting = (moment: RuleMoment, projectId: string | null = null, then?: RuleDefinition['then']) => api(ada, `/api/workspaces/${ws}/rules`, {
  name: `On ${moment}`, project_id: projectId,
  definition: {
    v: 1, if: [], options: {}, when: { on: 'moment', moment },
    then: then ?? [{ do: 'tell', who: [{ kind: 'user', ref: lin.id }], text: '{title}|{actor}|{url}|{details}' }],
  },
});
const told = (who: Who, kind: string): any[] => all<any>(`SELECT * FROM notifications WHERE user_id = ? AND kind = ? ORDER BY created_at, rowid`, who.id, kind);
const said = (who = lin): string[] => told(who, 'rule').map((row) => row.title);
const runsOf = (ruleId: string) => Number(get<any>(`SELECT count(*) AS n FROM automation_runs WHERE automation_id = ?`, ruleId).n);

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const session = await api(ada, '/api/auth/register', { email: 'ada@example.com', name: 'Ada', password: 'correct horse battery' });
  ada.id = session.user.id;
  ws = session.workspaces[0].id;
  for (const [who, name, role] of [[lin, 'Lin', 'member'], [max, 'Max', 'member'], [gus, 'Gus', 'guest']] as const) {
    const invite = await api(ada, `/api/workspaces/${ws}/invites`, { role });
    who.id = (await api(who, '/api/auth/register', { email: `${name}@example.com`, name, password: 'another good pass' })).user.id;
    await api(who, `/api/invites/${invite.code}/accept`, {});
  }
  await api(ada, `/api/workspaces/${ws}`, { features: { support: true, incidents: true, kpi: true, budget: true, mail: true, decisions: true } }, 'PATCH');
});
after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});
beforeEach(() => {
  run(`UPDATE automations SET enabled = 0`);
  run(`DELETE FROM notifications`);
});

describe('a report through the public form', () => {
  it('starts a rule, with the words of the report and nobody’s name on it', async () => {
    const p = await project();
    await waiting('report_arrived', p.id);
    const share = await api(ada, `/api/workspaces/${ws}/shares`, { kind: 'intake', project_id: p.id, name: 'Report' });
    const answer = await fetch(`${base}/s/${share.token}`, {
      method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ title: 'It is broken', body: 'Quite.', reporter: 'Grace', email: 'grace@example.com' }).toString(),
    });
    assert.equal(answer.status, 303);
    assert.deepEqual(said(), [`It is broken|Grace|${env.publicUrl || ''}/projects/${p.id}?tab=intake|Quite.`]);
    const [notice] = told(lin, 'rule');
    assert.equal(notice.link, `/projects/${p.id}?tab=intake`, 'and the message opens the queue');
    assert.doesNotMatch(JSON.stringify(all(`SELECT * FROM notifications`)), /grace@example/, 'the address stays with the report');
  });
});

describe('a support chat', () => {
  let p: { id: string; states: Record<string, string> };
  let widget: any;
  before(async () => {
    p = await project();
    widget = await api(ada, `/api/workspaces/${ws}/widgets`, { project_id: p.id, name: 'Help', identity: 'anonymous', agents: [max.id] });
  });
  const row = (id: string): any => get(`SELECT * FROM conversations WHERE id = ?`, id);
  const visitor = (id: string) => conversationFor(get(`SELECT * FROM widgets WHERE id = ?`, widget.id)!, { id, name: 'Grace', email: null, verified: false });

  it('is opened by its first line and not by the window being opened', async () => {
    const rule = await waiting('support_opened');
    const chat = visitor('v1');
    assert.equal(runsOf(rule.id), 0, 'nobody has said anything yet');
    postVisitorMessage(chat, 'The printer is on fire');
    postVisitorMessage(row(String(chat.id)), 'Really');
    assert.deepEqual(said(), [`Grace|Grace|${env.publicUrl || ''}/support/${chat.id}|The printer is on fire`], 'once, and not under the widget maker’s name');
    assert.equal(told(lin, 'rule')[0].link, `/support/${chat.id}`);
  });

  it('is given to somebody and resolved, by a member or by the visitor', async () => {
    const [given, over] = [await waiting('support_assigned'), await waiting('support_resolved')];
    const chat = visitor('v2');
    postVisitorMessage(chat, 'Hello');
    await api(ada, `/api/conversations/${chat.id}`, { assignee_id: max.id }, 'PATCH');
    await api(ada, `/api/conversations/${chat.id}`, { assignee_id: max.id }, 'PATCH');
    assert.equal(runsOf(given.id), 1);
    await api(ada, `/api/conversations/${chat.id}`, { status: 'resolved' }, 'PATCH');
    assert.equal(runsOf(over.id), 1);
    assert.match(said().at(-1)!, /^Grace\|Ada\|/);
    postVisitorMessage(row(String(chat.id)), 'One more thing');
    resolveByVisitor(get(`SELECT * FROM widgets WHERE id = ?`, widget.id)!, row(String(chat.id)));
    assert.match(said().at(-1)!, /^Grace\|Grace\|/, 'the visitor closed it, not whoever made the widget');
  });

  it('tells whoever looks after it when the task made from it is over, and tells the visitor nothing', async () => {
    const chat = visitor('v3');
    postVisitorMessage(chat, 'Please add dark mode');
    await api(ada, `/api/conversations/${chat.id}`, { assignee_id: lin.id }, 'PATCH');
    const made = await api(ada, `/api/conversations/${chat.id}/task`, {});
    const task = get<any>(`SELECT * FROM tasks WHERE id = ?`, row(String(chat.id)).task_id);
    assert.ok(made && task);
    run(`DELETE FROM notifications`);
    await api(ada, `/api/tasks/${task.id}`, { state_id: p.states['In Progress'] }, 'PATCH');
    assert.equal(told(lin, 'support_task').length, 0, 'a move is not the end of it');
    await api(ada, `/api/tasks/${task.id}`, { state_id: p.states.Done }, 'PATCH');
    const [notice] = told(lin, 'support_task');
    assert.equal(notice.title, `${task.identifier} from the chat with Grace is finished. Tell them?`);
    assert.equal(notice.conversation_id, chat.id);
    assert.equal(notice.task_id, null, 'it opens the chat, where the answer is written');
    assert.equal(told(lin, 'finished').length, 0, 'one notice about one thing');
    assert.equal(all(`SELECT 1 FROM conversation_messages WHERE conversation_id = ? AND author <> 'visitor'`, chat.id).length, 0);
    await api(ada, `/api/tasks/${task.id}`, { state_id: p.states['In Progress'] }, 'PATCH');
    assert.ok(told(lin, 'support_task')[0].deleted_at, 'taken back, there is nothing to tell them');
  });

  it('says with it what was written on the task by the rule that finished it', async () => {
    const chat = visitor('v6');
    postVisitorMessage(chat, 'Please add dark mode');
    await api(ada, `/api/conversations/${chat.id}`, { assignee_id: lin.id }, 'PATCH');
    await api(ada, `/api/conversations/${chat.id}/task`, {});
    const { task_id: taskId } = row(String(chat.id));
    await api(ada, `/api/tasks/${taskId}`, { assignees: [lin.id] }, 'PATCH');
    await api(ada, `/api/workspaces/${ws}/rules`, { name: 'Shipped', project_id: p.id, definition: {
      v: 1, if: [], options: {}, when: { on: 'changed', field: 'priority' }, then: [{ do: 'move', state: p.states.Done }, { do: 'comment', text: 'In the next release' }],
    } });
    run(`DELETE FROM notifications`);
    await api(ada, `/api/tasks/${taskId}`, { priority: 'high' }, 'PATCH');
    assert.deepEqual(told(lin, 'support_task').map((notice) => notice.body), ['In the next release']);
    assert.equal(told(lin, 'comment').length, 0);
  });

  it('asks whoever answered when nobody was given it, and the widget’s people when nobody has', async () => {
    const [answered, untouched] = [visitor('v4'), visitor('v5')];
    for (const chat of [answered, untouched]) {
      postVisitorMessage(chat, 'Hello');
      await api(ada, `/api/conversations/${chat.id}/task`, {});
    }
    await api(lin, `/api/workspaces/${ws}/conversation-messages`, { conversation_id: answered.id, body: 'On it' });
    run(`DELETE FROM notifications`);
    for (const chat of [answered, untouched]) await api(ada, `/api/tasks/${row(String(chat.id)).task_id}`, { state_id: p.states.Cancelled }, 'PATCH');
    assert.deepEqual(told(lin, 'support_task').map((notice) => notice.conversation_id), [answered.id]);
    assert.deepEqual(told(max, 'support_task').map((notice) => notice.conversation_id), [untouched.id]);
    assert.match(told(max, 'support_task')[0].title, /was dropped\. Tell them\?$/);
  });
});

describe('an incident', () => {
  const open = (body: Record<string, unknown>, who = ada) => api(who, `/api/workspaces/${ws}/incidents`, { summary: 'Down', ...body });

  it('starts a rule when it is opened and when it is over, once each', async () => {
    const [opened, over] = [await waiting('incident_opened'), await waiting('incident_resolved')];
    const incident = await open({ priority: 'p3', description: 'The shop answers 500' });
    assert.deepEqual(said(), [`${incident.identifier}: Down|Ada|${env.publicUrl || ''}/incidents/${incident.id}|The shop answers 500`]);
    for (const status of ['investigating', 'resolved', 'closed']) await api(ada, `/api/incidents/${incident.id}`, { status }, 'PATCH');
    assert.equal(runsOf(opened.id), 1);
    assert.equal(runsOf(over.id), 1, 'closing what is resolved is not a second end');
    await open({ status: 'resolved' });
    assert.equal(runsOf(opened.id), 1, 'one written down afterwards was not opened now');
  });

  it('is told to nobody who may not see one, whatever the rule says', async () => {
    await waiting('incident_opened', null, [{ do: 'tell', who: [{ kind: 'user', ref: gus.id }, { kind: 'user', ref: max.id }], text: '{title}' }]);
    await open({ priority: 'p4' });
    assert.equal(said(gus).length, 0, 'a guest is never sent an incident');
    assert.equal(said(max).length, 1);
  });

  it('can be waited for by a rule that lives in one project', async () => {
    const p = await project();
    await waiting('incident_opened', p.id, [{ do: 'task', title: 'Review {title}' }]);
    const incident = await open({ priority: 'p4' });
    assert.equal(get<any>(`SELECT project_id FROM tasks WHERE title = ?`, `Review ${incident.identifier}: Down`)?.project_id, p.id);
  });

  it('sends the all-clear to everybody who got the alarm, and to whoever raised it', async () => {
    const major = await open({ priority: 'p1' }, lin);
    assert.equal(told(max, 'incident_major').length, 1);
    await api(ada, `/api/incidents/${major.id}`, { status: 'resolved', resolution: 'Restarted it' }, 'PATCH');
    for (const who of [lin, max]) {
      const [notice] = told(who, 'incident_over');
      assert.equal(notice?.title, `${major.identifier} is resolved: Down`);
      assert.equal(notice.incident_id, major.id);
      assert.equal(notice.body, 'Restarted it');
    }
    assert.equal(told(ada, 'incident_over').length, 0, 'who resolved it knows');
    assert.equal(told(gus, 'incident_over').length, 0);
    await api(ada, `/api/incidents/${major.id}`, { status: 'closed' }, 'PATCH');
    assert.equal(told(max, 'incident_over').length, 1);
  });

  it('sends it to the people put on a small one, and to nobody else', async () => {
    const small = await open({ priority: 'p4', responders: [max.id] });
    await api(ada, `/api/incidents/${small.id}`, { status: 'cancelled' }, 'PATCH');
    assert.equal(told(max, 'incident_over')[0]?.title, `${small.identifier} was cancelled: Down`);
    assert.equal(told(lin, 'incident_over').length, 0);
  });
});

describe('a KPI', () => {
  const today = todayIn();
  const kpi = (extra: Record<string, unknown> = {}) => api(ada, `/api/workspaces/${ws}/kpis`, { name: 'Uptime', unit: 'percent', baseline: 90, cadence: 'yearly', owner_id: lin.id, ...extra });
  const target = (id: string, value: number, due: string | null = null) => api(ada, `/api/workspaces/${ws}/kpi-targets`, { kpi_id: id, value, due_on: due });
  const measure = (id: string, value: number, on = today, who = ada) => api(who, `/api/workspaces/${ws}/kpi-readings`, { kpi_id: id, value, measured_on: on });
  const aDayLater = (id: string) => run(`UPDATE kpis SET standing_told_at = standing_told_at - 86400000 WHERE id = ?`, id);

  it('tells its owner when it falls behind, once, and again only after it was fine in between', async () => {
    const rule = await waiting('kpi_missed');
    const { id } = await kpi();
    await target(id, 99);
    await measure(id, 99);
    assert.equal(told(lin, 'kpi_missed').length, 0);
    await measure(id, 95);
    await measure(id, 94);
    const [notice, ...more] = told(lin, 'kpi_missed');
    assert.equal(more.length, 0, 'still behind is not news');
    assert.equal(notice.title, 'Uptime is behind its target');
    assert.equal(notice.body, 'Measured: 95 %. Target: 99 %.');
    assert.equal(notice.link, `/kpis/${id}`);
    assert.equal(runsOf(rule.id), 1);
    aDayLater(id);
    await measure(id, 93);
    assert.equal(told(lin, 'kpi_missed').length, 1, 'nor a day later');
    await measure(id, 99);
    await measure(id, 93);
    assert.equal(told(lin, 'kpi_missed').length, 2);
    assert.equal(runsOf(rule.id), 2);
  });

  it('that swings around its line is said once a day, and once more where it ends up behind', async () => {
    const rule = await waiting('kpi_missed');
    const { id } = await kpi();
    await target(id, 99);
    await measure(id, 99);
    for (let i = 0; i < 5; i++) { await measure(id, 98); await measure(id, 99); }
    await measure(id, 98);
    assert.equal(told(lin, 'kpi_missed').length, 1);
    assert.equal(runsOf(rule.id), 1);
    sweep();
    assert.equal(told(lin, 'kpi_missed').length, 1);
    sweep(Date.now() + 86_400_000);
    assert.equal(told(lin, 'kpi_missed').length, 2, 'the turn that was held back is not lost');
    sweep(Date.now() + 3 * 86_400_000);
    assert.equal(told(lin, 'kpi_missed').length, 2);
  });

  it('that falls behind because its milestone was deleted is told to its owner', async () => {
    const rule = await waiting('kpi_missed');
    const p = await project();
    const milestone = await api(ada, `/api/workspaces/${ws}/modules`, { name: 'Launch', project_id: p.id, target_date: addDays(today, 200) });
    const { id } = await kpi({ baseline: 0 });
    await api(ada, `/api/workspaces/${ws}/kpi-targets`, { kpi_id: id, value: 100, module_id: milestone.id });
    await measure(id, 10);
    assert.equal(told(lin, 'kpi_missed').length, 0, 'there is time until then');
    await api(ada, `/api/modules/${milestone.id}`, undefined, 'DELETE');
    assert.equal(told(lin, 'kpi_missed').length, 1);
    assert.equal(runsOf(rule.id), 1);
  });

  it('is found by the clock when only a day went by', async () => {
    const { id } = await kpi({ baseline: 0, cadence: 'yearly' });
    await target(id, 100, addDays(today, 100));
    await measure(id, 0, today);
    assert.equal(told(lin, 'kpi_missed').length, 0, 'on day one it is where the line begins');
    sweep(Date.now());
    assert.equal(told(lin, 'kpi_missed').length, 0);
    sweep(Date.now() + 10 * 86_400_000);
    assert.equal(told(lin, 'kpi_missed').length, 1, 'ten days on, the line has moved and the number has not');
    sweep(Date.now() + 11 * 86_400_000);
    assert.equal(told(lin, 'kpi_missed').length, 1);
  });

  it('that was behind before anybody looked is settled without a word', async () => {
    const { id } = await kpi();
    await target(id, 99);
    await measure(id, 91, today, lin);
    run(`DELETE FROM notifications`);
    run(`UPDATE kpis SET standing = NULL, standing_told_at = NULL WHERE id = ?`, id);
    sweep();
    assert.equal(get<any>(`SELECT standing FROM kpis WHERE id = ?`, id).standing, 'behind');
    assert.equal(told(lin, 'kpi_missed').length, 0);
  });

  it('of a private project is told to nobody outside it, by no rule that was not let in', async () => {
    const secret = await project({ visibility: 'private' });
    const rule = await waiting('kpi_missed');
    const { id } = await kpi({ project_id: secret.id });
    await target(id, 99);
    await measure(id, 91);
    assert.equal(told(lin, 'kpi_missed').length, 0, 'its owner cannot open it');
    assert.equal(runsOf(rule.id), 0);
    const open = await project();
    const both = await kpi({ projects: [secret.id, open.id] });
    await target(both.id, 99);
    await measure(both.id, 91);
    assert.equal(runsOf(rule.id), 0, 'nor by one that covers an open project as well');
  });
});

describe('a budget', () => {
  it('tells its owner when it goes over, once per crossing', async () => {
    const rule = await waiting('budget_over');
    const budget = await api(ada, `/api/workspaces/${ws}/budgets`, { name: 'Hosting', approved: 100_000, currency: 'EUR', owner_id: lin.id });
    const aDayLater = () => run(`UPDATE budgets SET standing_told_at = standing_told_at - 86400000 WHERE id = ?`, budget.id);
    const spend = (amount: number, who = ada) => api(who, `/api/workspaces/${ws}/budget-actuals`, { budget_id: budget.id, label: 'Bill', amount, spent_on: todayIn() });
    await spend(90_000);
    assert.equal(told(lin, 'budget_over').length, 0);
    const second = await spend(20_000);
    await spend(5_000);
    const notices = told(lin, 'budget_over');
    assert.equal(notices.length, 1);
    assert.equal(notices[0].title, 'Hosting is over its limit');
    assert.equal(notices[0].body, 'Spent and promised: €1,100.00. Limit: €1,000.00.');
    assert.equal(notices[0].link, `/budgets/${budget.id}`);
    assert.equal(runsOf(rule.id), 1);
    aDayLater();
    await api(ada, `/api/budget-actuals/${second.id}`, undefined, 'DELETE');
    await spend(30_000);
    assert.equal(told(lin, 'budget_over').length, 2, 'an invoice taken back, and over again');
    aDayLater();
    await api(ada, `/api/budgets/${budget.id}`, { approved: 500_000 }, 'PATCH');
    await spend(400_000, lin);
    assert.equal(told(lin, 'budget_over').length, 2, 'who booked it has just seen it turn red');
    assert.equal(runsOf(rule.id), 3, 'and a rule hears it all the same');
  });

  it('tells its owner when it is over because the line its invoice was booked on was deleted', async () => {
    const rule = await waiting('budget_over');
    const budget = await api(ada, `/api/workspaces/${ws}/budgets`, { name: 'Office', currency: 'EUR', owner_id: lin.id });
    const line = (amount: number) => api(ada, `/api/workspaces/${ws}/budget-lines`, { budget_id: budget.id, name: 'Line', amount, starts_on: todayIn(), recurrence: 'once' });
    await line(10_000);
    const gone = await line(90_000);
    await api(ada, `/api/workspaces/${ws}/budget-actuals`, { budget_id: budget.id, amount: 50_000, spent_on: todayIn(), line_id: gone.id });
    assert.equal(told(lin, 'budget_over').length, 0);
    await api(ada, `/api/budget-lines/${gone.id}`, undefined, 'DELETE');
    assert.equal(told(lin, 'budget_over').length, 1);
    assert.equal(runsOf(rule.id), 1);
  });

  it('is weighed once for everything one change brings, and not once for each invoice', async () => {
    const { tx } = await import('../src/kernel/platform/db/index.ts');
    const { writeEntity } = await import('../src/kernel/write-path/repo.ts');
    const { serverClock } = await import('../src/kernel/write-path/bootstrap.ts');
    const rule = await waiting('budget_over');
    const budget = await api(ada, `/api/workspaces/${ws}/budgets`, { name: 'Ledger', approved: 1_000, currency: 'EUR', owner_id: lin.id });
    tx(() => {
      // Over with the second, and back within the limit before anybody could look.
      for (const amount of [900, 900, -900]) {
        writeEntity('budgetActual', `ledger-${amount}-${Math.random()}`, { budget_id: budget.id, amount, spent_on: todayIn() }, { workspaceId: ws, actorId: ada.id, hlc: serverClock.now() });
      }
    });
    assert.equal(told(lin, 'budget_over').length, 0);
    assert.equal(runsOf(rule.id), 0);
    assert.equal(get<any>(`SELECT standing FROM budgets WHERE id = ?`, budget.id).standing, 'within');
  });
});

describe('a mail', () => {
  it('starts a rule when it begins a conversation in a shared mailbox, and only then', async () => {
    const rule = await waiting('mail_arrived');
    const boxes: Record<string, any> = {};
    for (const [address, extra] of [['info@acme.test', {}], ['sales@acme.test', {}], ['payroll@acme.test', { access: 'members', members: [ada.id] }]] as const) {
      boxes[address] = await api(ada, `/api/workspaces/${ws}/mailboxes`, { address, host: 'imap.acme.test', port: 993, encryption: 'tls', username: address, folders: ['INBOX'], ...extra });
      setPassword(boxes[address].id, 'secret', ada.id);
    }
    let batch: any[] = [];
    let uid = 1;
    const wasFetching = mailFetcher();
    registerMailFetcher({ ...wasFetching, fetch: async () => batch });
    const arrive = async (address: string, message: Record<string, unknown>) => {
      batch = [{
        uid: ++uid, messageId: `<${uid}@x>`, references: [], subject: 'Offer', fromName: 'Grace', fromAddress: 'grace@example.com', to: [address], cc: [],
        sentAt: Date.now(), seen: false, size: 10, body: 'Dear all', attachments: [], ...message,
      }];
      const answer = await pollMailbox(get(`SELECT * FROM mailboxes WHERE id = ?`, boxes[address].id)!);
      assert.equal(answer.error, undefined);
    };
    try {
      await arrive('info@acme.test', { sentAt: Date.now() - 86_400_000 * 30, subject: 'Last month' });
      assert.equal(runsOf(rule.id), 0, 'a first poll brings the past, and the past is not news');
      await arrive('info@acme.test', { messageId: '<first@x>' });
      assert.equal(runsOf(rule.id), 1);
      const stored = get<any>(`SELECT id FROM mail_messages WHERE message_id = '<first@x>'`);
      assert.deepEqual(said(), [`Offer|Grace|${env.publicUrl || ''}/mail?open=${stored.id}|Dear all`]);
      assert.equal(told(lin, 'rule')[0].link, `/mail?open=${stored.id}`);
      await arrive('sales@acme.test', { messageId: '<first@x>' });
      await arrive('info@acme.test', { subject: 'Re: Offer', references: ['<first@x>'] });
      await arrive('info@acme.test', { fromAddress: 'sales@acme.test' });
      await arrive('info@acme.test', { fromAddress: env.mail.from });
      await arrive('payroll@acme.test', { subject: 'Salaries' });
      assert.equal(runsOf(rule.id), 1, 'the copy in Cc, the answer, our own mail and a mailbox that is not everybody’s are none of them one');
      await arrive('sales@acme.test', { subject: 'Another', references: ['<never-seen@x>'] });
      assert.equal(runsOf(rule.id), 2, 'an answer to something nobody here has is new here');
    } finally {
      registerMailFetcher(wasFetching);
    }
  });
});

describe('a page', () => {
  it('that changes its status starts a rule, with the page as its subject', async () => {
    const p = await project();
    const rule = await waiting('page_status', p.id, [{ do: 'tell', who: [{ kind: 'user', ref: lin.id }, { kind: 'user', ref: gus.id }], text: '{title} is {details}' }]);
    const statuses: any[] = await api(ada, `/api/workspaces/${ws}/page-statuses`);
    const page = await api(ada, `/api/workspaces/${ws}/pages`, { project_id: p.id, title: 'Plan', content: 'x' });
    const next = statuses.find((status) => status.id !== page.status_id);
    await api(ada, `/api/pages/${page.id}`, { title: 'The plan' }, 'PATCH');
    assert.equal(runsOf(rule.id), 0);
    await api(ada, `/api/pages/${page.id}`, { status_id: next.id }, 'PATCH');
    assert.deepEqual(said(), [`The plan is ${next.name}`]);
    assert.equal(told(lin, 'rule')[0].page_id, page.id);
    await api(ada, `/api/pages/${page.id}`, { access: 'private' }, 'PATCH');
    await api(ada, `/api/pages/${page.id}`, { status_id: page.status_id }, 'PATCH');
    assert.equal(runsOf(rule.id), 1, 'a private page is its author’s, and a rule is more people’s than that');
  });
});

describe('a decision', () => {
  const ask = (extra: Record<string, unknown> = {}) => api(ada, `/api/workspaces/${ws}/decisions`, { question: 'Which database?', ...extra });

  it('that is closed starts a rule once, with what came first, and closing it again after it was reopened is news again', async () => {
    const rule = await waiting('decision_closed');
    const { id } = await ask();
    for (const label of ['Postgres', 'SQLite']) await api(ada, `/api/workspaces/${ws}/decision-options`, { decision_id: id, label });
    const options: any[] = all(`SELECT * FROM decision_options WHERE decision_id = ? ORDER BY label`, id);
    const vote = (who: Who, at: number) => api(who, `/api/workspaces/${ws}/decision-votes`, { id: `${id}.${options[at].id}.${who.id}`, decision_id: id, option_id: options[at].id });
    await vote(ada, 0);
    await vote(max, 0);
    await vote(lin, 1);
    assert.equal(runsOf(rule.id), 0);
    await api(ada, `/api/decisions/${id}`, { status: 'closed' }, 'PATCH');
    assert.deepEqual(said(), [`Which database?|Ada|${env.publicUrl || ''}/decisions/${id}|Postgres (2/3)`]);
    await api(ada, `/api/decisions/${id}`, { description: 'Written down.' }, 'PATCH');
    sweep(Date.now() + 86_400_000);
    assert.equal(runsOf(rule.id), 1);
    await api(ada, `/api/decisions/${id}`, { status: 'open' }, 'PATCH');
    await vote(max, 1);
    await api(ada, `/api/decisions/${id}`, { status: 'closed' }, 'PATCH');
    assert.match(said().at(-1)!, /SQLite \(2\/3\)$/);
  });

  it('whose deadline passes is noticed by the clock, and nobody is named for it', async () => {
    const rule = await waiting('decision_closed');
    const { id } = await ask({ closes_at: Date.now() + 60_000 });
    sweep();
    assert.equal(runsOf(rule.id), 0);
    for (const hours of [1, 2]) sweep(Date.now() + hours * 3_600_000);
    assert.deepEqual(said(), [`Which database?||${env.publicUrl || ''}/decisions/${id}|`]);
  });

  it('that ended before anybody kept count is settled without a word', async () => {
    const rule = await waiting('decision_closed');
    const { id } = await ask({ closes_at: Date.now() + 60_000 });
    run(`UPDATE decisions SET standing = NULL WHERE id = ?`, id);
    sweep(Date.now() + 3_600_000);
    assert.equal(get<any>(`SELECT standing FROM decisions WHERE id = ?`, id).standing, 'closed');
    assert.equal(runsOf(rule.id), 0);
  });

  it('in a private project is told to nobody outside it', async () => {
    const secret = await project({ visibility: 'private' });
    const rule = await waiting('decision_closed', secret.id);
    const { id } = await ask({ project_id: secret.id });
    await api(ada, `/api/decisions/${id}`, { status: 'closed' }, 'PATCH');
    assert.equal(runsOf(rule.id), 1);
    assert.equal(said().length, 0);
  });
});

describe('an area that is switched off, and rows that only arrive', () => {
  it('starts nothing', async () => {
    const rule = await waiting('incident_opened');
    await api(ada, `/api/workspaces/${ws}`, { features: { support: true, incidents: false, kpi: true, budget: true, mail: true } }, 'PATCH');
    const { writeEntity } = await import('../src/kernel/write-path/repo.ts');
    const { serverClock } = await import('../src/kernel/write-path/bootstrap.ts');
    const opts = () => ({ workspaceId: ws, actorId: ada.id, hlc: serverClock.now() });
    writeEntity('incident', 'moments-off', { summary: 'Quiet' }, opts());
    assert.equal(runsOf(rule.id), 0);
    await api(ada, `/api/workspaces/${ws}`, { features: { support: true, incidents: true, kpi: true, budget: true, mail: true } }, 'PATCH');
    writeEntity('incident', 'moments-import', { summary: 'From a file' }, { ...opts(), cause: { door: 'import' } });
    writeEntity('incident', 'moments-system', { summary: 'From a backup' }, { ...opts(), system: true });
    assert.equal(runsOf(rule.id), 0);
  });
});
