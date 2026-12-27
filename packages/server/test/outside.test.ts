/**
 * What somebody who is not here can cause: whose name their words may call, how
 * often they are heard, and where what they set off may go.
 */
import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import { quoting } from '@kolibri/shared';
import { base } from './doors-kit.ts';
import { ada, all, api, get, guest, input, lin, max, place, project, raw, row, rule, run, runs, task, template, told, type Project, type Who } from './rules-kit.ts';

const { resetRateLimits } = await import('../src/kernel/identity/ratelimit.ts');
const { mailFetcher, pollMailbox, registerMailFetcher } = await import('../src/modules/mail/poll.ts');
const { setPassword } = await import('../src/modules/mail/mailboxes.ts');
const { runWaits } = await import('../src/modules/automation/clock.ts');
const { conversationFor, postVisitorMessage } = await import('../src/modules/support/support.ts');

const WORDS = 'Hello @lin and @max. Write to lin@example.com or see @media.';
const at = (path: string) => `/api/workspaces/${place.ws}${path}`;
const named = (): number => [lin, max, guest].reduce((sum, who) => sum + told(who, 'mention').length, 0);
/** What a reader sees, without the mark that keeps a handle from being one. */
const seen = (text: string): string => text.replaceAll('\u2060', '');

/** Somebody fills in the public form of a project. */
async function report(p: Project, fields: Record<string, string>, who = ada): Promise<void> {
  const share = await api(who, at('/shares'), { kind: 'intake', project_id: p.id, name: 'Report' });
  const answer = await fetch(`${base()}/s/${share.token}`, {
    method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString(),
  });
  assert.equal(answer.status, 303);
}

let uid = 0;
let boxes = 0;
let folder: unknown[] = [];
const was = mailFetcher();
/** So many mails arrive in a mailbox every member may read. */
async function mails(many: number, message: Record<string, unknown> = {}): Promise<void> {
  const address = `info${++boxes}@acme.test`;
  const box = await api(ada, at('/mailboxes'), { address, host: 'imap.acme.test', port: 993, encryption: 'tls', username: address, folders: ['INBOX'] });
  setPassword(box.id, 'secret', ada.id);
  folder = Array.from({ length: many }, () => {
    uid += 1;
    return {
      uid, messageId: `<${uid}@x>`, references: [], subject: `Offer ${uid}`, fromName: 'Grace', fromAddress: 'grace@example.com', to: [address], cc: [],
      sentAt: Date.now(), seen: false, size: 10, body: 'Dear all', attachments: [], ...message,
    };
  });
  assert.equal((await pollMailbox(get<any>(`SELECT * FROM mailboxes WHERE id = ?`, box.id))).error, undefined);
}

registerMailFetcher({ ...was, fetch: async () => folder } as never);
after(() => { registerMailFetcher(was!); });
beforeEach(async () => {
  resetRateLimits();
  await api(ada, `/api/workspaces/${place.ws}`, { features: { support: true, budget: true, mail: true } }, 'PATCH');
  run(`DELETE FROM notifications`);
});

describe('a name in somebody else’s words', () => {
  const people = [{ id: 'l', name: 'Lin Yao', email: 'lin@example.com' }, { id: 'm', name: 'Max', email: 'max@example.com' }];

  it('is quoted, and the rest of the text stays as it was', () => {
    const quoted = quoting(WORDS, people);
    assert.equal(quoted, 'Hello @\u2060lin and @\u2060max. Write to lin@example.com or see @media.');
    assert.equal(quoting(quoted, people), quoted, 'once is enough');
  });

  it('is one where the text around it names the same person', () => {
    assert.equal(quoting('@lin look: @LinYao and @max wrote', people, '@lin look: {title} wrote'), '@lin look: @LinYao and @\u2060max wrote');
  });
});

describe('words from outside, written into a task', () => {
  it('ring nobody when a rule files a report', async () => {
    const p = await project();
    await rule(p, { when: { on: 'moment', moment: 'report_arrived' }, then: [{ do: 'task', title: '{title}', body: '{details}\n\nOver to you, @max' }] });
    await report(p, { title: 'It is broken', body: WORDS });
    const filed = get<any>(`SELECT * FROM tasks WHERE project_id = ?`, p.id);
    assert.equal(seen(filed.description), `${WORDS}\n\nOver to you, @max`);
    assert.deepEqual([told(lin, 'mention').length, told(max, 'mention').length], [0, 1], 'the rule’s own sentence names whom it names');
  });

  it('nor when a rule puts a mail into a comment, or its title', async () => {
    const p = await project();
    await rule(p, { when: { on: 'moment', moment: 'mail_arrived' }, then: [{ do: 'task', title: '{title}', body: '{details}' }] });
    await rule(p, { when: { on: 'created' }, then: [{ do: 'comment', text: 'New: {title}' }] });
    await mails(1, { subject: 'Offer for @lin', body: WORDS });
    const filed = get<any>(`SELECT * FROM tasks WHERE project_id = ?`, p.id);
    assert.equal(filed.title, 'Offer for @lin', 'a title names nobody anyway, and stays as it was');
    assert.equal(seen(get<any>(`SELECT body FROM comments WHERE task_id = ?`, filed.id).body), 'New: Offer for @lin');
    assert.equal(named(), 0);
  });

  it('nor when a rule fills a template with them, whose own sentence still names people', async () => {
    const p = await project();
    const review = await template({ project_id: p.id, title: 'Look at {title}', description: '@max please: {title}', as_subtasks: 0, subtasks: ['Ask about {title}'] });
    await rule(p, { when: { on: 'commented' }, then: [{ do: 'file', template: review.id, who: [{ kind: 'user', ref: ada.id }] }] });
    const mine = await task(p, { title: 'Offer for @lin' });
    await api(ada, at('/comments'), { task_id: mine.id, body: 'go' });
    const filed = get<any>(`SELECT * FROM tasks WHERE project_id = ? AND rule_id IS NOT NULL`, p.id);
    assert.equal(filed.title, 'Look at Offer for @lin');
    assert.equal(seen(filed.description), '@max please: Offer for @lin\n\n- [ ] Ask about Offer for @lin');
    assert.deepEqual([told(lin, 'mention').length, told(max, 'mention').length], [0, 1]);
  });

  it('nor when somebody accepts the report', async () => {
    const p = await project();
    await report(p, { title: 'It is broken', body: WORDS, reporter: '@max' });
    const waiting = get<any>(`SELECT * FROM intakes WHERE project_id = ?`, p.id);
    const { task: made } = await api(ada, `/api/intakes/${waiting.id}/accept`, {});
    assert.equal(seen(made.description), `${WORDS}\n\n— reported by @max`);
    assert.equal(named(), 0);
  });

  it('nor when the handle is taken apart, by a line’s owner written into it', async () => {
    const p = await project();
    await report(p, { title: 'It is broken', body: 'Ask @{@x}lin about it, or @li{@x}n' });
    await api(ada, `/api/intakes/${get<any>(`SELECT id FROM intakes WHERE project_id = ?`, p.id).id}/accept`, {});
    assert.equal(named(), 0);
  });

  it('nor when somebody makes a task from a mail, or from a chat', async () => {
    const p = await project();
    await mails(1, { body: WORDS });
    const mail = get<any>(`SELECT id FROM mail_messages ORDER BY rowid DESC LIMIT 1`);
    await api(ada, at(`/mail/${mail.id}/task`), { project_id: p.id });
    const widget = await api(ada, at('/widgets'), { project_id: p.id, name: 'Help', identity: 'anonymous', agents: [ada.id] });
    const chat = conversationFor(get(`SELECT * FROM widgets WHERE id = ?`, widget.id)!, { id: 'v', name: 'Grace', email: null, verified: false });
    postVisitorMessage(chat, WORDS);
    await api(ada, `/api/conversations/${chat.id}/task`, {});
    const written = all<any>(`SELECT description FROM tasks WHERE project_id = ?`, p.id).map((row) => seen(row.description));
    assert.equal(written.filter((text) => text.includes(WORDS)).length, 2);
    assert.equal(named(), 0);
  });

  it('nor when a commit names a task and an account of its host', async () => {
    const p = await project();
    const mine = await task(p);
    const hook = await api(ada, at('/webhooks'), { name: 'Git', direction: 'in', events: '', url: '', enabled: 1, project_id: p.id });
    const { secret } = await api(ada, `/api/webhooks/${hook.id}/secret`);
    const pushed = await raw({ cookie: '', id: '' }, `/api/hooks/${secret}`, {
      ref: 'refs/heads/main', repository: { default_branch: 'main' }, commits: [{ id: 'a', message: `${mine.identifier} thanks @lin`, url: 'https://git.example/a', author: { name: 'Grace' } }],
    });
    assert.equal(pushed.status, 200);
    assert.match(seen(get<any>(`SELECT body FROM comments WHERE task_id = ?`, mine.id).body), /thanks @lin\n\nhttps:\/\/git\.example\/a$/);
    assert.equal(named(), 0);
  });
});

describe('a report from outside', () => {
  const heard = (who: Who) => told(who, 'intake').map(({ body }) => body);

  it('is told to those of the team who may read it, and to no guest who leads', async () => {
    const p = await project();
    await api(ada, `/api/projects/${p.id}`, { lead_id: guest.id }, 'PATCH');
    // Nor by a rule that is told of it, whoever its author names.
    await rule(p, { when: { on: 'moment', moment: 'report_arrived' }, then: [{ do: 'tell', who: [{ kind: 'user', ref: guest.id }, { kind: 'user', ref: max.id }], text: 'Look: {title}' }] });
    await report(p, { title: 'My salary slip is online' });
    assert.deepEqual([heard(guest), heard(ada), told(guest).length, told(max).length], [[], ['My salary slip is online'], 0, 1]);
  });

  it('is told in a private project to its own people, and to an administrator only as one of them', async () => {
    const p = await project({ visibility: 'private' }, lin);
    const now = () => { const all = [ada, lin, max].map(heard); run(`DELETE FROM notifications`); return all.map((one) => one.length); };
    await report(p, { title: 'One' }, lin);
    assert.deepEqual(now(), [0, 1, 0], 'Lin leads it');
    await api(lin, `/api/projects/${p.id}`, { lead_id: null }, 'PATCH');
    await api(lin, at('/project-members'), { project_id: p.id, user_id: max.id });
    await report(p, { title: 'Two' }, lin);
    assert.deepEqual(now(), [0, 1, 1], 'nobody does, and no administrator is in it');
    await api(lin, at('/project-members'), { project_id: p.id, user_id: ada.id });
    await report(p, { title: 'Three' }, lin);
    assert.deepEqual(now(), [1, 0, 0]);
  });
});

describe('a rule anybody can set off', () => {
  it('is held back when it runs too often, writes that down once and tells its author', async () => {
    const heard = await rule(null, { when: { on: 'moment', moment: 'mail_arrived' }, then: [{ do: 'tell', who: [{ kind: 'user', ref: lin.id }], text: '{title}' }] });
    await mails(70);
    assert.equal(told(lin).length, 60);
    assert.deepEqual(runs(heard.id).filter((run) => run.skipped).map((run) => [run.skipped, run.detail.often]), [['limit', 60]]);
    const [held, ...more] = told(ada, 'rule_problem');
    assert.equal(more.length, 0);
    assert.match(held.body, /^Offer \d+$/, 'and names the first it did nothing about');
    assert.match(held.title, /The rest waits and follows$/);
  });

  /** Ten minutes go by, and the minute's timer comes round. */
  const later = (minutes = 11) => {
    run(`UPDATE automation_runs SET created_at = created_at - ?`, minutes * 60_000);
    run(`UPDATE rule_waits SET due_at = due_at - ?`, minutes * 60_000);
    return runWaits();
  };

  it('takes up every mail it had not got to, once each and in their order', async () => {
    const p = await project();
    await rule(p, { when: { on: 'moment', moment: 'mail_arrived' }, then: [{ do: 'task', title: '{title}', body: '{actor}: {details}' }] });
    const first = uid + 1;
    await mails(150);
    const filed = () => all<any>(`SELECT title, description FROM tasks WHERE project_id = ? ORDER BY number`, p.id);
    assert.equal(filed().length, 60);
    assert.equal(runWaits(), 0, 'not before its time');
    assert.equal(later(), 60);
    assert.equal(later(), 30);
    assert.equal(later(), 0);
    assert.deepEqual(filed().map((one) => one.title), Array.from({ length: 150 }, (_, at) => `Offer ${first + at}`));
    assert.equal(filed()[149].description, 'Grace: Dear all');
  });

  it('takes up nothing of a mailbox that has been closed to the others since, and nothing once it is off or waits for something else', async () => {
    const p = await project();
    const files = { when: { on: 'moment', moment: 'mail_arrived' }, then: [{ do: 'task', title: '{title}' }] };
    const [on, off, other] = [await rule(p, files), await rule(p, files), await rule(p, files)];
    const filed = () => Number(get<any>(`SELECT count(*) AS n FROM tasks WHERE project_id = ?`, p.id).n);
    const waiting = () => Number(get<any>(`SELECT count(*) AS n FROM rule_waits`).n);
    await mails(61);
    assert.deepEqual([filed(), waiting()], [180, 3]);
    await api(ada, `/api/automations/${off.id}`, { enabled: 0 }, 'PATCH');
    await api(ada, `/api/rules/${other.id}`, { ...input(p, { when: { on: 'commented' }, then: [{ do: 'priority', to: 'high' }] }), base: row(other.id).saved_at }, 'PUT');
    assert.equal(later(), 1, 'only the one that is as it was');
    assert.deepEqual([filed(), waiting()], [181, 0]);
    assert.equal(runs(other.id).filter((one) => one.skipped === 'failed').length, 0);
    await mails(62);
    run(`UPDATE mailboxes SET access = 'private'`);
    assert.equal(runs(on.id).at(-1).skipped, 'limit');
    assert.equal(later(), 0);
    assert.equal(waiting(), 0);
  });

  it('does the same for the form and for a chat, and leaves out what somebody has dealt with', async () => {
    const p = await project();
    for (const moment of ['report_arrived', 'support_opened']) {
      const made = await rule(p, { when: { on: 'moment', moment }, then: [{ do: 'tell', who: [{ kind: 'user', ref: lin.id }], text: '{title}|{actor}|{details}' }] });
      // As if it had been busy already.
      for (let at = 0; at < 60; at++) {
        run(`INSERT INTO automation_runs (id, workspace_id, automation_id, task_id, actor_id, skipped, created_at) VALUES (?, ?, ?, '', '', '', ?)`, crypto.randomUUID(), place.ws, made.id, Date.now());
      }
    }
    for (const title of ['Broken', 'Solved']) await report(p, { title, body: WORDS, reporter: 'Grace' });
    const widget = await api(ada, at('/widgets'), { project_id: p.id, name: 'Help', identity: 'anonymous', agents: [ada.id] });
    postVisitorMessage(conversationFor(get(`SELECT * FROM widgets WHERE id = ?`, widget.id)!, { id: 'late', name: 'Heidi', email: null, verified: false }), 'Hello');
    assert.equal(told(lin).length, 0);
    await api(ada, `/api/intakes/${get<any>(`SELECT id FROM intakes WHERE title = 'Solved'`).id}/accept`, {});
    assert.equal(later(), 2);
    assert.deepEqual(told(lin).map((notice) => notice.title), [`Broken|Grace|${WORDS}`, 'Heidi|Heidi|Hello']);
  });
});

describe('what a moment says about money', () => {
  it('is written the way whoever wrote the rule reads it', async () => {
    run(`UPDATE users SET locale = 'de' WHERE id = ?`, ada.id);
    await rule(null, { when: { on: 'moment', moment: 'budget_over' }, then: [{ do: 'tell', who: [{ kind: 'user', ref: max.id }], text: '{title}: {details}' }] });
    const budget = await api(ada, at('/budgets'), { name: 'Hosting', approved: 100_000, currency: 'EUR' });
    await api(ada, at('/budget-actuals'), { budget_id: budget.id, label: 'Bill', amount: 123_456, spent_on: new Date().toISOString().slice(0, 10) });
    run(`UPDATE users SET locale = NULL WHERE id = ?`, ada.id);
    assert.deepEqual(told(max).map((notice) => notice.title.replaceAll('\u00a0', ' ')), ['Hosting: 1.234,56 € / 1.000,00 €']);
  });
});

describe('a rule of one project that is set off from outside', () => {
  const problems = async (p: Project | null, when: unknown, then: unknown[]) => {
    const answer = await raw(ada, at('/rules'), input(p, { when, then } as never));
    return answer.status === 200 ? [] : answer.body.problems.map((problem: any) => problem.code);
  };
  const incoming = async (p: Project | null) => {
    const hook = await api(ada, at('/webhooks'), { name: 'Alerts', direction: 'in', events: '', url: '', enabled: 1, project_id: p?.id ?? null });
    const { secret } = await api(ada, `/api/webhooks/${hook.id}/secret`);
    return { id: String(hook.id), send: (body: unknown) => raw({ cookie: '', id: '' }, `/api/hooks/${secret}`, body) };
  };

  it('is refused when it names another one, whichever step does', async () => {
    const [a, b] = [await project(), await project()];
    const hook = await incoming(a);
    const elsewhere = await template({ project_id: a.id, target_project_id: b.id, title: 'T' });
    const [call, merged] = [{ on: 'call', hook: hook.id }, { on: 'pull_request', hook: hook.id, what: 'merged' }];
    const who = [{ kind: 'user', ref: ada.id }];
    assert.deepEqual(await problems(a, call, [{ do: 'task', project: b.id, title: 'x' }]), ['outside']);
    assert.deepEqual(await problems(a, { on: 'moment', moment: 'report_arrived' }, [{ do: 'task', project: b.id, title: '{title}' }]), ['outside']);
    assert.deepEqual(await problems(a, merged, [{ do: 'move', project: b.id }]), ['outside']);
    assert.deepEqual(await problems(a, merged, [{ do: 'file', template: elsewhere.id, who }]), ['outside']);
    assert.deepEqual(await problems(a, call, [{ do: 'task', project: a.id, title: 'x' }]), []);
    assert.deepEqual(await problems(a, { on: 'created' }, [{ do: 'move', project: b.id }]), [], 'somebody here may carry work wherever they may');
    assert.deepEqual(await problems(null, call, [{ do: 'task', project: b.id, title: 'x' }]), [], 'a rule for every project names the one it means');
  });

  it('steps over what a rule from before still names, and does the rest', async () => {
    const [a, b] = [await project(), await project()];
    const hook = await incoming(a);
    const made = await rule(a, { when: { on: 'call', hook: hook.id }, then: [{ do: 'task', title: 'Here' }, { do: 'task', title: 'There' }] });
    const moves = await rule(a, { when: { on: 'pull_request', hook: hook.id, what: 'merged' }, then: [{ do: 'move', project: a.id, state: a.states.Done }, { do: 'comment', text: 'Merged' }] });
    for (const [id, index] of [[made.id, 1], [moves.id, 0]] as const) {
      const stored = JSON.parse(get<any>(`SELECT definition FROM automations WHERE id = ?`, id).definition);
      stored.then[index].project = b.id;
      delete stored.then[index].state;
      run(`UPDATE automations SET definition = ? WHERE id = ?`, JSON.stringify(stored), id);
    }
    const mine = await task(a);
    await hook.send({ x: 1 });
    await hook.send({ action: 'closed', pull_request: { merged: true, title: mine.identifier, html_url: 'https://git.example/pr/1', head: { ref: 'x' }, base: { ref: 'main' }, user: { login: 'g' } }, repository: { default_branch: 'main' } });
    assert.deepEqual(all<any>(`SELECT title FROM tasks WHERE project_id = ?`, b.id), []);
    assert.deepEqual(runs(made.id).map((run) => [run.detail.filed.length, run.detail.skipped]).at(0), [1, [{ index: 1, why: 'outside' }]]);
    assert.deepEqual(runs(moves.id).map((run) => [run.detail.commented, run.detail.skipped]), [[true, [{ index: 0, why: 'outside' }]]]);
  });
});
