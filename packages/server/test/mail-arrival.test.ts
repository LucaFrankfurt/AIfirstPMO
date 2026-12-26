/**
 * What counts as a mail that has arrived, for a rule that waits for one.
 *
 * Most of what a poll stores does not: the past, the thread going on, the
 * team's own, and everything a machine wrote back. The machines are asked about
 * over the wire, with the real fetcher against a small IMAP server, because
 * what says "a program answered" is a header that has to be requested.
 */
process.env.KOLIBRI_SMTP_HOST = 'localhost';
process.env.KOLIBRI_MAIL_FROM = 'info@acme.test';
import assert from 'node:assert/strict';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';

const { ada, all, api, DAY, get, lin, place, project, rule, run, runs } = await import('./rules-kit.ts');
const { env } = await import('../src/kernel/platform/env.ts');
const { batchNotifications } = await import('../src/adapters/mail/mail.ts');
const { installImapFetcher } = await import('../src/adapters/imap/fetcher.ts');
const { setPassword } = await import('../src/modules/mail/mailboxes.ts');
const { mailFetcher, pollMailbox, registerMailFetcher } = await import('../src/modules/mail/poll.ts');

installImapFetcher();
const real = mailFetcher();
beforeEach(() => api(ada, `/api/workspaces/${place.ws}`, { features: { mail: true } }, 'PATCH'));
after(() => registerMailFetcher(real));

const box = async (address: string, extra: Record<string, unknown> = {}): Promise<string> => {
  const row = await api(ada, `/api/workspaces/${place.ws}/mailboxes`, {
    address, host: 'imap.acme.test', port: 993, encryption: 'tls', username: address, folders: ['INBOX'], ...extra,
  });
  setPassword(row.id, 'secret', ada.id);
  return row.id;
};
const poll = async (id: string) => assert.equal((await pollMailbox(get(`SELECT * FROM mailboxes WHERE id = ?`, id)!)).error, undefined);
const waiting = (then = '{title}') => rule(null, { when: { on: 'moment', moment: 'mail_arrived' }, then: [{ do: 'tell', who: [{ kind: 'user', ref: lin.id }], text: then }] });
const heardBy = (id: string) => runs(id).filter((entry) => entry.skipped === '').length;

describe('a mail in a shared mailbox', () => {
  let uid = 0;
  /** What each folder of the mail server holds. */
  let folders: Record<string, unknown[]> = {};
  const mail = (extra: Record<string, unknown>) => ({
    uid: ++uid, messageId: `<${uid}@x>`, references: [], subject: 'Offer', fromName: 'Grace', fromAddress: 'grace@example.com', to: ['info@acme.test'], cc: [],
    sentAt: Date.now(), seen: false, size: 10, body: 'Dear all', attachments: [], ...extra,
  });
  before(() => registerMailFetcher({
    ...real, fetch: async (_config, folder, { sinceUid, limit }) => ((folders[folder] ?? []) as any[]).filter((one) => one.uid > sinceUid).slice(0, limit),
  }));
  after(() => registerMailFetcher(real));

  it('is heard although a colleague’s own mailbox had it first', async () => {
    const heard = await waiting();
    const [own, shared] = [await box('ada@acme.test', { access: 'members', members: [ada.id] }), await box('orders@acme.test')];
    folders = { INBOX: [mail({ to: ['orders@acme.test'], cc: ['ada@acme.test'], messageId: '<order-1@x>' })] };
    await poll(own);
    assert.equal(heardBy(heard.id), 0);
    await poll(shared);
    assert.equal(heardBy(heard.id), 1);
  });

  it('is not the customer’s answer to a mail the team sent, whichever folder is read first', async () => {
    const heard = await waiting();
    const shared = await box('offers@acme.test', { folders: ['INBOX', 'Sent'] });
    folders = {
      INBOX: [mail({ messageId: '<answer@x>', references: ['<ours@acme>'], subject: 'Re: Our offer' })],
      Sent: [mail({ messageId: '<ours@acme>', fromAddress: 'offers@acme.test', subject: 'Our offer', sentAt: Date.now() - 1000 })],
    };
    await poll(shared);
    assert.equal(heardBy(heard.id), 0);
  });

  it('is heard once when the answer to it came before the next look', async () => {
    const heard = await waiting();
    const shared = await box('quick@acme.test');
    folders = { INBOX: [
      mail({ messageId: '<again@x>', references: ['<quick@x>'], subject: 'Re: A question', sentAt: Date.now() + 1000 }),
      mail({ messageId: '<quick@x>', subject: 'A question' }),
    ] };
    await poll(shared);
    assert.equal(heardBy(heard.id), 1);
    assert.equal(all<any>(`SELECT title FROM notifications WHERE kind = 'rule' ORDER BY rowid DESC LIMIT 1`)[0].title, 'A question');
  });

  it('is not what a folder somebody has just added was full of, in however many batches it comes', async () => {
    const heard = await waiting();
    const shared = await box('office@acme.test');
    run(`UPDATE mailboxes SET created_at = ? WHERE id = ?`, Date.now() - 200 * DAY, shared);
    folders = { INBOX: [], Archive: Array.from({ length: 510 }, (_, i) => mail({ messageId: `<old-${i}@x>`, sentAt: Date.now() - (1 + i / 3) * DAY })) };
    await poll(shared);
    await api(ada, `/api/mailboxes/${shared}`, { folders: ['INBOX', 'Archive'] }, 'PATCH');
    await poll(shared);
    await poll(shared);
    assert.equal(get<any>(`SELECT count(*) AS n FROM mail_messages WHERE mailbox_id = ?`, shared).n, 510, 'all of it is read in');
    assert.equal(heardBy(heard.id), 0);
    folders.Archive.push(mail({ messageId: '<new@x>' }));
    folders.INBOX.push(mail({ messageId: '<first-ever@x>', sentAt: Date.now() - 1 }));
    await poll(shared);
    assert.equal(heardBy(heard.id), 2, 'and what arrives from now on is news, in both');
  });

  it('is heard in a mailbox that was read before it was written down since when', async () => {
    const heard = await waiting();
    const shared = await box('longtime@acme.test');
    folders = { INBOX: [mail({ messageId: '<known@x>', sentAt: Date.now() - DAY })] };
    run(`UPDATE mailboxes SET created_at = ? WHERE id = ?`, Date.now() - 200 * DAY, shared);
    await poll(shared);
    run(`UPDATE mailboxes SET folders_since = NULL WHERE id = ?`, shared);
    // Sent before the last look and delivered after it.
    folders.INBOX.push(mail({ messageId: '<slow@x>', sentAt: Date.now() - 600_000 }));
    await poll(shared);
    assert.equal(heardBy(heard.id), 2);
  });
});

describe('a mail a machine wrote', () => {
  interface Mail { subject: string; from: string; headers?: Record<string, string>; bounce?: boolean }
  const inbox: Mail[] = [];
  const stamp = () => new Date(Date.now() + 1000).toUTCString().replace(/^\w+, (\d+) (\w+) (\d+) (.*) GMT$/, '$1-$2-$3 $4 +0000');
  const TEXT = '("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "7BIT" 5 1 NIL NIL NIL NIL)';

  const imap = createServer((socket: Socket) => {
    socket.setEncoding('utf8');
    socket.on('error', () => undefined);
    socket.write('* OK ready\r\n');
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += String(chunk);
      for (let end = buffer.indexOf('\r\n'); end >= 0; end = buffer.indexOf('\r\n')) {
        const [tag, ...rest] = buffer.slice(0, end).split(' ');
        const command = rest.join(' ');
        buffer = buffer.slice(end + 2);
        if (/^UID SEARCH/i.test(command)) socket.write(`* SEARCH ${inbox.map((_, at) => at + 1).join(' ')}\r\n`);
        // A server answers with the headers it was asked for, and no others.
        const asked = /HEADER\.FIELDS \(([^)]*)\)/i.exec(command)?.[1];
        for (const [at, mail] of inbox.entries()) {
          if (!/^UID FETCH/i.test(command)) break;
          if (!asked) { socket.write(`* ${at + 1} FETCH (UID ${at + 1} BODY[1] {5}\r\nHello)\r\n`); continue; }
          const headers = Object.entries(mail.headers ?? {}).filter(([name]) => asked.split(' ').includes(name.toUpperCase())).map(([name, value]) => `${name}: ${value}\r\n`).join('');
          const [user, host] = mail.from.split('@');
          socket.write(`* ${at + 1} FETCH (UID ${at + 1} FLAGS () RFC822.SIZE 500 INTERNALDATE "${stamp()}"`
            + ` ENVELOPE (NIL "${mail.subject}" ((NIL NIL "${user}" "${host}")) NIL NIL ((NIL NIL "info" "acme.test")) NIL NIL NIL "<${at}@${host}>")`
            + ` BODYSTRUCTURE ${mail.bounce ? `(${TEXT}("MESSAGE" "DELIVERY-STATUS" NIL NIL NIL "7BIT" 300) "REPORT")` : TEXT}`
            + ` BODY[HEADER.FIELDS (${asked})] {${headers.length}}\r\n${headers})\r\n`);
        }
        socket.write(`${tag} OK done\r\n`);
      }
    });
  });

  before(async () => {
    await new Promise<void>((done) => imap.listen(0, '127.0.0.1', done));
    env.outbound.allowPrivate = true;
    registerMailFetcher({ ...real, fetch: (config, folder, options) => real.fetch({
      ...config, host: '127.0.0.1', port: (imap.address() as AddressInfo).port, encryption: 'none', credential: { kind: 'password', password: '' },
    }, folder, options) });
  });
  after(() => { registerMailFetcher(real); imap.close(); });
  beforeEach(() => { inbox.length = 0; });

  it('in answer to one starts no rule, and one it wrote of its own accord does', async () => {
    const heard = await waiting();
    const shared = await box('machines@acme.test');
    const answers = { 'In-Reply-To': '<notice@kolibri>' };
    inbox.push(
      { subject: 'Away', from: 'a@example.com', headers: { 'Auto-Submitted': 'auto-replied' } },
      { subject: 'Automatic reply', from: 'b@example.com', headers: { 'Auto-Submitted': 'auto-generated', 'X-Auto-Response-Suppress': 'All', ...answers } },
      { subject: 'On holiday', from: 'c@example.com', headers: { Precedence: 'bulk', ...answers } },
      { subject: 'Undeliverable', from: 'postmaster@example.com', bounce: true },
      { subject: 'Returned mail', from: 'MAILER-DAEMON@example.com' },
      { subject: 'Your contact form', from: 'website@example.com', headers: { 'Auto-Submitted': 'auto-generated' } },
      { subject: 'Re: Your notice', from: 'd@example.com', headers: { 'Auto-Submitted': 'no', 'In-Reply-To': '<another@kolibri>' } },
    );
    await poll(shared);
    assert.equal(get<any>(`SELECT count(*) AS n FROM mail_messages WHERE mailbox_id = ?`, shared).n, inbox.length, 'all of them are kept');
    const told = all<any>(`SELECT title FROM notifications WHERE kind = 'rule' AND user_id = ? ORDER BY rowid DESC LIMIT ?`, lin.id, heardBy(heard.id));
    assert.deepEqual(told.map((row) => row.title).sort(), ['Re: Your notice', 'Your contact form']);
  });

  it('back to Kolibri, each time it is told by mail, ends the matter', async () => {
    const p = await project();
    await api(ada, `/api/projects/${p.id}`, { rule_channels: ['inbox', 'email'] }, 'PATCH');
    const shared = await box('info@acme.test');
    const heard = await rule(p, { when: { on: 'moment', moment: 'mail_arrived' }, then: [{ do: 'tell', who: [{ kind: 'user', ref: lin.id }], text: 'Mail: {title}' }] });
    inbox.push({ subject: 'A question', from: 'grace@example.org' });
    let answered = 0;
    for (let round = 0; round < 3; round++) {
      await poll(shared);
      batchNotifications(Date.now() + env.mail.batchSeconds * 1000 + 1000);
      const sent = all<any>(`SELECT * FROM email_queue WHERE to_email = 'lin@example.com' ORDER BY created_at, rowid`);
      for (const mail of sent.slice(answered)) {
        inbox.push({ subject: 'Away until Monday', from: 'lin@example.com', headers: { 'Auto-Submitted': 'auto-replied', 'In-Reply-To': `<${mail.id}@kolibri>` } });
      }
      answered = sent.length;
    }
    assert.ok(answered >= 1, 'Lin was told by mail, and her server answered');
    assert.equal(heardBy(heard.id), 1, 'one customer wrote once');
  });
});
