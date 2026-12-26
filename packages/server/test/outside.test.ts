/**
 * What somebody who is not here can cause: whose name their words may call, how
 * often they are heard, and where what they set off may go.
 */
import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import { quoting } from '@kolibri/shared';
import { base } from './doors-kit.ts';
import { ada, all, api, get, guest, lin, max, place, project, raw, rule, run, task, template, told, type Project } from './rules-kit.ts';

const { resetRateLimits } = await import('../src/kernel/identity/ratelimit.ts');
const { mailFetcher, pollMailbox, registerMailFetcher } = await import('../src/modules/mail/poll.ts');
const { setPassword } = await import('../src/modules/mail/mailboxes.ts');
const { conversationFor, postVisitorMessage } = await import('../src/modules/support/support.ts');

const WORDS = 'Hello @lin and @max. Write to lin@example.com or see @media.';
const at = (path: string) => `/api/workspaces/${place.ws}${path}`;
const named = (): number => [lin, max, guest].reduce((sum, who) => sum + told(who, 'mention').length, 0);
/** What a reader sees, without the mark that keeps a handle from being one. */
const seen = (text: string): string => text.replaceAll('\u2060', '');

/** Somebody fills in the public form of a project. */
async function report(p: Project, fields: Record<string, string>): Promise<void> {
  const share = await api(ada, at('/shares'), { kind: 'intake', project_id: p.id, name: 'Report' });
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
