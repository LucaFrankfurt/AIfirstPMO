/**
 * Writing back to somebody who reported something.
 *
 * Mostly about what must not happen: nothing leaves without a person reading
 * it, nothing goes to an address the report does not hold, and the address goes
 * nowhere the report does not.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-reporter-${process.pid}`;
process.env.KOLIBRI_SMTP_HOST = 'localhost';

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { reportOutcome } from '@kolibri/shared';

const { server } = await import('../src/index.ts');
const { all, get, run } = await import('../src/kernel/platform/db/index.ts');
const { suppress, unsuppress } = await import('../src/adapters/mail/mail.ts');
const { resetRateLimits } = await import('../src/kernel/identity/ratelimit.ts');

let base = '';
let ws = '';
type Who = { cookie: string; id: string };
const ada: Who = { cookie: '', id: '' };
const lin: Who = { cookie: '', id: '' };
const gus: Who = { cookie: '', id: '' };

async function raw(who: Who, path: string, body?: unknown, method?: string, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  resetRateLimits();
  const response = await fetch(`${base}${path}`, {
    method: method ?? (body !== undefined ? 'POST' : 'GET'),
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(who.cookie ? { cookie: who.cookie } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const cookie = response.headers.get('set-cookie');
  if (cookie && !who.cookie) who.cookie = cookie.split(';')[0];
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}
async function api(who: Who, path: string, body?: unknown, method?: string): Promise<any> {
  const answer = await raw(who, path, body, method);
  if (answer.status >= 400) throw new Error(`${answer.status} ${path}: ${JSON.stringify(answer.body)}`);
  return answer.body;
}

let p: { id: string; states: Record<string, string> };
let token = '';
const form = (language?: string) => fetch(`${base}/s/${token}`, { headers: language ? { 'accept-language': language } : {} }).then((answer) => answer.text());
async function report(fields: Record<string, string>, language = 'de-DE,de;q=0.9,en;q=0.8'): Promise<any> {
  resetRateLimits();
  const answer = await fetch(`${base}/s/${token}`, {
    method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'accept-language': language },
    body: new URLSearchParams(fields).toString(),
  });
  assert.equal(answer.status, 303);
  return get(`SELECT * FROM intakes ORDER BY created_at DESC, rowid DESC LIMIT 1`);
}
const accept = async (intake: any): Promise<any> => (await api(ada, `/api/intakes/${intake.id}/accept`, {})).task;
const mails = (): any[] => all(`SELECT * FROM email_queue WHERE kind = 'intake' ORDER BY created_at, rowid`);

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const session = await api(ada, '/api/auth/register', { email: 'ada@example.com', name: 'Ada', password: 'correct horse battery' });
  ada.id = session.user.id;
  ws = session.workspaces[0].id;
  for (const [who, name, role] of [[lin, 'Lin', 'member'], [gus, 'Gus', 'guest']] as const) {
    const invite = await api(ada, `/api/workspaces/${ws}/invites`, { role });
    who.id = (await api(who, '/api/auth/register', { email: `${name}@example.com`, name, password: 'another good pass' })).user.id;
    await api(who, `/api/invites/${invite.code}/accept`, {});
  }
  const row = await api(ada, `/api/workspaces/${ws}/projects`, { name: 'Shop', key: 'SHP', visibility: 'private' });
  const states: any[] = await api(ada, `/api/workspaces/${ws}/states?project_id=${row.id}`);
  p = { id: row.id, states: Object.fromEntries(states.map((state) => [state.name, state.id])) };
  token = (await api(ada, `/api/workspaces/${ws}/shares`, { kind: 'intake', project_id: p.id, name: '' })).token;
});
after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});
beforeEach(() => { run(`DELETE FROM email_queue`); });

describe('the form', () => {
  it('is in the reader’s language, says what the address is for, and remembers the language', async () => {
    assert.match(await form('de-AT,de;q=0.9'), /<html lang="de">[\s\S]*Nur das Team sieht deine Adresse/);
    assert.match(await form('fr'), /Seule l’équipe voit votre adresse/);
    assert.match(await form('pt-BR'), /Only the team can see your address/, 'one Kolibri does not speak gets the instance’s');
    assert.equal((await report({ title: 'Kaputt' })).locale, 'de');
    assert.equal((await report({ title: 'Kaputt', lang: 'fr' })).locale, 'fr', 'what the form was in, over what the browser says');
  });
});

describe('what has become of a report', () => {
  const intake = { status: 'accepted' as const, project_id: 'home' };
  it('is read off where the task is', () => {
    const at = (project_id: string, state_id: string) => ({ project_id, state_id });
    assert.equal(reportOutcome({ ...intake, status: 'new' }, undefined, undefined, undefined), null);
    assert.equal(reportOutcome(intake, at('home', 'in'), 'backlog', { arrival_state_id: 'in' }), null, 'taken in, and nothing decided');
    assert.equal(reportOutcome(intake, at('home', 'todo'), 'unstarted', { arrival_state_id: 'in' }), 'accepted');
    assert.equal(reportOutcome(intake, at('other', 'in'), 'backlog', { arrival_state_id: 'in' }), 'accepted', 'handed to another project');
    assert.equal(reportOutcome(intake, at('home', 'x'), 'completed', {}), 'finished');
    assert.equal(reportOutcome(intake, at('home', 'x'), 'cancelled', {}), 'dropped');
    assert.equal(reportOutcome(intake, { ...at('home', 'x'), deleted_at: 1 }, 'completed', {}), null);
  });
});

describe('an answer', () => {
  it('is prepared in the language of the form, sent when somebody says so, and written down', async () => {
    const intake = await report({ title: 'Suche findet nichts', reporter: 'Grace', email: 'grace@example.org' });
    const task = await accept(intake);
    assert.equal(mails().length, 0, 'accepting sends nothing by itself');
    const draft = await api(ada, `/api/intakes/${intake.id}/answer`);
    assert.equal(draft.about, 'accepted');
    assert.equal(draft.to, 'grace@example.org');
    assert.equal(draft.subject, 'Deine Meldung: Suche findet nichts');
    assert.match(draft.text, /^Hallo Grace,\n\ndanke für deine Meldung „Suche findet nichts“\. Wir haben sie angenommen\.[\s\S]*Ada, Shop$/);
    assert.equal(mails().length, 0, 'reading it over sends nothing either');

    await api(ada, `/api/intakes/${intake.id}/answer`, { text: 'Hallo Grace, wir sind dran.', to: 'somebody@else.example' });
    const [mail, ...more] = mails();
    assert.equal(more.length, 0);
    assert.equal(mail.to_email, 'grace@example.org', 'the address stored with the report, whatever the request names');
    assert.equal(mail.body_text, 'Hallo Grace, wir sind dran.');
    const [answer] = JSON.parse(get<any>(`SELECT answers FROM intakes WHERE id = ?`, intake.id).answers);
    assert.deepEqual([answer.by, answer.about, answer.text], [ada.id, 'accepted', 'Hallo Grace, wir sind dran.']);
    const line = get<any>(`SELECT * FROM activities WHERE task_id = ? AND field = 'reporter'`, task.id);
    assert.equal(line.actor_id, ada.id);
    assert.equal(line.new_value, 'accepted');

    await api(ada, `/api/tasks/${task.id}`, { state_id: p.states.Done }, 'PATCH');
    assert.equal(mails().length, 1, 'finishing it sends nothing by itself');
    assert.match((await api(ada, `/api/intakes/${intake.id}/answer`)).text, /ist erledigt/);
    await api(ada, `/api/intakes/${intake.id}/answer`, { text: 'Fertig.' });
    assert.equal(JSON.parse(get<any>(`SELECT answers FROM intakes WHERE id = ?`, intake.id).answers).length, 2);
  });

  it('keeps the address with the report', async () => {
    const intake = await report({ title: 'Teurer Fehler', reporter: 'Grace', email: 'grace@example.org' });
    const task = await accept(intake);
    assert.match(task.description, /reported by Grace/);
    assert.doesNotMatch(JSON.stringify(get(`SELECT * FROM tasks WHERE id = ?`, task.id)), /grace@example/, 'a task goes where the report does not');
    await api(ada, `/api/intakes/${intake.id}/answer`, { text: 'Danke.' });
    assert.doesNotMatch(JSON.stringify(all(`SELECT * FROM activities WHERE task_id = ?`, task.id)), /grace@example/);
    assert.equal((await raw(lin, `/api/intakes/${intake.id}/answer`)).status, 403, 'not somebody outside the project');
    assert.equal((await raw(lin, `/api/intakes/${intake.id}/answer`, { text: 'Hi' })).status, 403);
  });

  it('is no guest’s to read, nor is the report: not on a device, not over the API', async () => {
    await api(ada, `/api/workspaces/${ws}/project-members`, { project_id: p.id, user_id: gus.id });
    const intake = await report({ title: 'Kaputt', reporter: 'Grace', email: 'grace@example.org' });
    await accept(intake);
    await api(ada, `/api/intakes/${intake.id}/answer`, { text: 'Danke.' });
    const pull = async (who: Who) => (await api(who, `/api/sync/pull?workspace=${ws}&since=0&knows=rules`)).changes;
    assert.ok((await pull(gus)).task.length, 'the work is in the project they are on');
    assert.equal((await pull(gus)).intake, undefined);
    assert.ok((await pull(ada)).intake.some((row: any) => row.email === 'grace@example.org'));
    for (const path of [`/api/intakes/${intake.id}`, `/api/workspaces/${ws}/intakes?project_id=${p.id}`, `/api/intakes/${intake.id}/answer`]) {
      assert.equal((await raw(gus, path)).status, 403, path);
    }
  });

  it('is not sent over and over: three about one report, and none over a colleague’s', async () => {
    const intake = await report({ title: 'Immer wieder', email: 'grace@example.org' });
    await accept(intake);
    const send = (body: unknown) => fetch(`${base}/api/intakes/${intake.id}/answer`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie: ada.cookie }, body: JSON.stringify(body),
    });
    const draft = await api(ada, `/api/intakes/${intake.id}/answer`);
    assert.equal((await send({ text: 'Wir sind dran.', seen: draft.answers.length })).status, 200);
    const second = await send({ text: 'Ich schaue es mir an.', seen: draft.answers.length });
    assert.deepEqual([second.status, (await second.json() as any).error], [409, 'answered_meanwhile'], 'the other one, who had the sheet open as well');
    assert.equal((await send({ text: 'Noch etwas.', seen: 1 })).status, 200);
    assert.equal((await send({ text: 'Und noch etwas.', seen: 2 })).status, 429);
    assert.equal(mails().length, 2);
  });

  it('is a person’s to send, about something that has been decided, in some words', async () => {
    const intake = await report({ title: 'Noch offen', email: 'grace@example.org' });
    assert.equal((await api(ada, `/api/intakes/${intake.id}/answer`)).about, null);
    assert.equal((await raw(ada, `/api/intakes/${intake.id}/answer`, { text: 'Hi' })).status, 400);
    await accept(intake);
    assert.equal((await raw(ada, `/api/intakes/${intake.id}/answer`, { text: '   ' })).status, 400);
    const key = (await api(ada, '/api/tokens', { name: 'script', workspaceId: ws })).token;
    const nobody: Who = { cookie: '', id: '' };
    assert.equal((await raw(nobody, `/api/intakes/${intake.id}/answer`, { text: 'Hi' }, 'POST', { authorization: `Bearer ${key}` })).status, 403);
    assert.equal(mails().length, 0);
  });

  it('is refused where no mail can go: no address, a bounced one, mail switched off', async () => {
    const nameless = await report({ title: 'Ohne Adresse' });
    await accept(nameless);
    assert.equal((await raw(ada, `/api/intakes/${nameless.id}/answer`)).body.error, 'no_address');
    const odd = await report({ title: 'Zwei Zeilen', email: 'a@b.example\r\nBcc: c@d.example' });
    await accept(odd);
    assert.equal((await raw(ada, `/api/intakes/${odd.id}/answer`, { text: 'Hi' })).body.error, 'no_address');

    const bounced = await report({ title: 'Kommt zurück', email: 'gone@example.org' });
    await accept(bounced);
    suppress('gone@example.org', 'bounce');
    assert.equal((await raw(ada, `/api/intakes/${bounced.id}/answer`, { text: 'Hi' })).body.error, 'address_refused');
    assert.equal(get<any>(`SELECT answers FROM intakes WHERE id = ?`, bounced.id).answers, '[]', 'what was not sent is not written down as sent');
    unsuppress('gone@example.org');

    const host = process.env.KOLIBRI_SMTP_HOST;
    delete process.env.KOLIBRI_SMTP_HOST;
    try {
      const { env } = await import('../src/kernel/platform/env.ts');
      if (!env.mailEnabled) assert.equal((await raw(ada, `/api/intakes/${bounced.id}/answer`, { text: 'Hi' })).body.error, 'mail_off');
    } finally {
      process.env.KOLIBRI_SMTP_HOST = host;
    }
    assert.equal(mails().length, 0);
  });
});
