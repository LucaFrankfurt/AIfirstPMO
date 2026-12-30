/**
 * What stands under an assistant's answer, and what the visitor makes of it:
 * questions to go on with, "not quite", who closed the chat and how.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-support-answers-${process.pid}`;
process.env.ANTHROPIC_API_KEY = 'test-key';

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';

const { server } = await import('../src/index.ts');
const { all, get } = await import('../src/kernel/platform/db/index.ts');
const { resetRateLimits } = await import('../src/kernel/identity/ratelimit.ts');
const { provideModel } = await import('../src/modules/ai-review/model.ts');
const { appActionsText, cleanAppActions } = await import('@kolibri/shared');
const { closeQuiet } = await import('../src/modules/support/support.ts');
const { parseAnswer, settled } = await import('../src/modules/support/assistant.ts');

let base = '';
let cookie = '';
let workspaceId = '';
let projectId = '';
let widget: any;

/** What the fake model was asked, newest last, and what it says to each. */
const asked: { system: string; user: string; images?: { type: string; data: string }[] }[] = [];
type Reply = string | (() => string | Promise<string>);
let replies: Reply[] = [];
const ANSWER = JSON.stringify({ answer: 'It costs 29 EUR.', sources: ['Prices'], handover: false, person: false });
provideModel('anthropic', () => ({
  model: 'fake',
  ask: async (request) => {
    asked.push({ system: request.system, user: request.user, images: request.images });
    const next = replies.shift() ?? ANSWER;
    return typeof next === 'string' ? next : next();
  },
}));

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

async function visit(path: string, body: unknown, session = ''): Promise<any> {
  resetRateLimits();
  const response = await fetch(`${base}/w/${widget.id}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(session ? { 'x-widget-session': session } : {}) }, body: JSON.stringify(body),
  });
  const json = await response.json();
  if (!response.ok) throw new Error(`${response.status} ${path}: ${JSON.stringify(json)}`);
  return json;
}

interface Chat { session: string; id: string }
const opens = async (): Promise<Chat> => {
  const opened = await visit('/session', { name: 'Grace' });
  return { session: opened.session, id: opened.conversation.id };
};
const says = async (chat: Chat, body: string, files: unknown[] = []) => {
  await visit('/messages', { body, files }, chat.session);
  await settled();
};
const member = (chat: Chat, body: string) => ok(`/api/workspaces/${workspaceId}/conversation-messages`, { conversation_id: chat.id, body });
const rowOf = (chat: Chat) => get<any>(`SELECT * FROM conversations WHERE id = ?`, chat.id);
const linesOf = (chat: Chat) => all<any>(`SELECT * FROM conversation_messages WHERE conversation_id = ? ORDER BY created_at, rowid`, chat.id);
before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const session = await ok('/api/auth/register', { email: 'ada@example.com', name: 'Ada', password: 'correct horse battery' });
  workspaceId = session.workspaces[0].id;
  projectId = (await ok(`/api/workspaces/${workspaceId}/projects`, { name: 'Support', key: 'SUP' })).id;
  await ok(`/api/workspaces/${workspaceId}`, { features: { support: true, ai: true } }, 'PATCH');
  const prices = await ok(`/api/workspaces/${workspaceId}/pages`, { title: 'Prices', content: 'The shop plan costs 29 EUR.', public_knowledge: true });
  widget = await ok(`/api/workspaces/${workspaceId}/widgets`, {
    project_id: projectId, name: 'Shop', identity: 'anonymous', origins: ['example.com'], assistant: 'answer', knowledge: [prices.id], assistant_budget: 1000,
  });
});
beforeEach(() => { replies = []; });
after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});

const answer = (more: Record<string, unknown> = {}) =>
  JSON.stringify({ answer: 'It costs 29 EUR.', sources: ['Prices'], handover: false, person: false, suggestions: [], repeated: false, ...more });

describe('what can be tapped under an answer', () => {
  it('is what the model named, short and once each', () => {
    const { suggestions } = parseAnswer(answer({ suggestions: ['How do I cancel?', ' how do I cancel? ', '', 7, 'x'.repeat(200), 'Is there a trial?', 'A?', 'B?', 'C?'] }), ['Prices']);
    assert.deepEqual(suggestions, ['how do I cancel?', 'Is there a trial?', 'A?', 'B?']);
  });

  it('reaches the window, and nothing the visitor asked or passed over does twice', async () => {
    const chat = await opens();
    replies = [answer({ suggestions: ['How do I cancel?', 'What does it cost?', 'Is there a trial?'] })];
    await says(chat, 'What does it cost?');
    const seen = async () => (await (await fetch(`${base}/w/${widget.id}/messages`, { headers: { 'x-widget-session': chat.session } })).json() as any).messages;
    assert.deepEqual((await seen()).at(-1).suggestions, ['How do I cancel?', 'Is there a trial?']);
    replies = [answer({ suggestions: ['Is there a trial?', 'Can I pay by invoice?'] })];
    await says(chat, 'How do I cancel?');
    assert.deepEqual((await seen()).at(-1).suggestions, ['Can I pay by invoice?']);
    // The answers to a question asked back are not questions, and may have been said before.
    replies = [answer({ answer: 'For one shop or for several?', suggestions: ['One', 'Several'] }), answer({ answer: 'Booking or reward card?', suggestions: ['One', 'Both'] })];
    await says(chat, 'And for me?');
    await says(chat, 'One');
    assert.deepEqual((await seen()).at(-1).suggestions, ['One', 'Both']);
  });

  it('is asked for in the visitor\'s prompt and not in a member\'s draft', async () => {
    const chat = await opens();
    await says(chat, 'What does it cost?');
    assert.match(asked.at(-1)!.system, /up to three short questions the visitor may want to ask next/);
    assert.match(asked.at(-1)!.system, /never write that you understand, that you are sorry/);
    assert.match(asked.at(-1)!.system, /Several questions in one message are each answered/);
    await ok(`/api/conversations/${chat.id}/suggest`, {});
    assert.doesNotMatch(asked.at(-1)!.system, /ask back|may want to ask next/);
  });
});

describe('what the visitor makes of an answer', () => {
  it('is kept on the line, for the team and over MCP, and only on an answer of theirs', async () => {
    const chat = await opens();
    await says(chat, 'What does it cost?');
    const line = linesOf(chat).at(-1);
    await visit('/rate', { message: line.id, rating: 'incomplete' }, chat.session);
    assert.equal(linesOf(chat).at(-1).rating, 'incomplete');
    await assert.rejects(visit('/rate', { message: line.id, rating: 'awful' }, chat.session), /400 .*is one of/);
    await assert.rejects(visit('/rate', { message: linesOf(chat)[0].id, rating: 'wrong' }, chat.session), /404/, 'their own line is no answer');
    const other = await opens();
    await assert.rejects(visit('/rate', { message: line.id, rating: 'wrong' }, other.session), /404/, 'nor is one in somebody else\'s chat');
  });

  it('names the question where only a tap or "that is not right" went to the team', async () => {
    const refused = answer({ answer: 'A person will reply here.', sources: [], handover: true });
    const chat = await opens();
    replies = [answer(), refused];
    await says(chat, 'How long is the notice period?');
    await visit('/rate', { message: linesOf(chat).at(-1).id, rating: 'wrong' }, chat.session);
    await says(chat, 'That is not right.');
    const other = await opens();
    replies = [answer({ answer: 'For one shop or for several?', suggestions: ['For one', 'For several'] }), refused];
    await says(other, 'What about the discount?');
    await says(other, 'For several');
    const { unanswered } = await ok(`/api/workspaces/${workspaceId}/knowledge-coverage`);
    const asks = (of: Chat) => unanswered.filter((one: any) => one.conversation_id === of.id).map((one: any) => one.question);
    assert.deepEqual([asks(chat), asks(other)], [['How long is the notice period? That is not right.'], ['What about the discount? For several']]);
  });

  it('is noticed where they had to ask again, and their own word stands', async () => {
    const chat = await opens();
    await says(chat, 'What does it cost?');
    replies = [answer({ repeated: true })];
    await says(chat, 'I mean how much is it?');
    assert.deepEqual(linesOf(chat).filter((line) => line.author === 'bot').map((line) => line.rating), ['again', null]);
    await visit('/rate', { message: linesOf(chat).at(-1).id, rating: 'helped' }, chat.session);
    replies = [answer({ repeated: true })];
    await says(chat, 'Once more?');
    assert.deepEqual(linesOf(chat).filter((line) => line.author === 'bot').map((line) => line.rating), ['again', 'helped', null]);
  });
});

describe('something the site can do', () => {
  const actions = [{ name: 'campaign', label: 'Create a campaign', saves: false, fields: [{ key: 'text', label: 'Message' }, { key: 'channel', label: 'Channel' }] }];

  const does = async (chat: Chat, body: string) => { await visit('/messages', { body, actions: ['campaign', 'delete_everything'] }, chat.session); await settled(); };

  it('is offered with the values it takes, and what came of it is kept', async () => {
    await ok(`/api/widgets/${widget.id}`, { app_actions: actions }, 'PATCH');
    const chat = await opens();
    replies = [answer({ answer: 'The button opens the form.', action: 'campaign', values: [{ field: 'text', value: 'Welcome!' }, { field: 'price', value: '1' }] })];
    await does(chat, 'Set up a campaign for me');
    assert.match(asked.at(-1)!.system, /- campaign: Create a campaign \(opens a form they check and save\); values: text \(Message\), channel \(Channel\)/);
    const line = linesOf(chat).at(-1);
    assert.deepEqual(JSON.parse(line.action), { name: 'campaign', label: 'Create a campaign', saves: false, values: [{ key: 'text', label: 'Message', value: 'Welcome!' }] });
    await visit('/action', { message: line.id, outcome: 'done' }, chat.session);
    await says(chat, 'And now?');
    assert.match(asked.at(-1)!.user, /"action_offered":"Create a campaign","form_opened":true/, 'opened is not saved');
    await assert.rejects(visit('/action', { message: linesOf(chat)[0].id, outcome: 'done' }, chat.session), /404/);
    replies = [answer({ action: 'delete_everything', values: [] })];
    await does(chat, 'Delete my account');
    assert.equal(linesOf(chat).at(-1).action, null, 'only what the widget lists');
    await says(chat, 'Set up another');
    assert.doesNotMatch(asked.at(-1)!.system, /ACTIONS the visitor/, 'and nothing to a page that has not said it can');
    await ok(`/api/widgets/${widget.id}`, { app_actions: [] }, 'PATCH');
    await says(chat, 'Hello');
    assert.doesNotMatch(asked.at(-1)!.system, /ACTIONS the visitor|"field":/, 'and a widget with none says nothing of them');
  });

  it('is written one a line, and read back the same', () => {
    const text = 'campaign: Create a campaign (text: Message, channel: Channel)\nrewards!: Switch on the reward card';
    assert.deepEqual(cleanAppActions(text), [...actions, { name: 'rewards', label: 'Switch on the reward card', saves: true, fields: [] }]);
    assert.equal(appActionsText(cleanAppActions(text)), text);
    assert.deepEqual(cleanAppActions('no label\n: x\ncampaign: A\ncampaign: B'), [{ name: 'campaign', label: 'A', saves: false, fields: [] }]);
  });

  it('knows the screen a line was written on', async () => {
    const chat = await opens();
    await visit('/messages', { body: 'How does this work?', page: '  Marketing \n' }, chat.session);
    await settled();
    assert.equal(linesOf(chat)[0].page, 'Marketing');
    assert.match(asked.at(-1)!.user, /"text":"How does this work\?","page":"Marketing"/);
  });
});

describe('a question that went to the team', () => {
  const REFUSED = answer({ answer: 'The pages say nothing about that. A person will reply here.', sources: [], handover: true });
  const LONG = `We run three studios and want to move all of our customers over from another system before the first of March. ${'There are about four thousand of them. '.repeat(5)}Can you do that for us?`;

  it('comes with what the visitor wants and what was tried, where that is not read as fast', async () => {
    const short = await opens();
    replies = [REFUSED];
    await says(short, 'Can I pay in Bitcoin?');
    assert.equal(rowOf(short).handover_note, null);
    const chat = await opens();
    replies = [REFUSED, 'Move 4,000 customers of three studios before 1 March.\n—\nA third line nobody asked for'];
    await says(chat, LONG);
    assert.equal(rowOf(chat).handover_note, 'Move 4,000 customers of three studios before 1 March.\n—');
    assert.match(asked.at(-1)!.system, /Write two lines in English/);
    assert.doesNotMatch(asked.at(-1)!.user, /Write "answer"/, 'given what was said, and none of the rules for an answer');
    const calls = asked.length;
    await visit('/handover', {}, chat.session);
    await settled();
    assert.equal(asked.length, calls, 'the same words are summed up once');
    await member(chat, 'We can.');
    await ok(`/api/conversations/${chat.id}`, { status: 'resolved' }, 'PATCH');
    replies = [REFUSED, () => { throw new Error('down'); }];
    await says(chat, 'Can I pay in Bitcoin?');
    assert.equal(rowOf(chat).handover_note, null, 'what was said of the last question is not said of this one');
    // One that cannot be written costs nobody the hand-over.
    const other = await opens();
    replies = [REFUSED, () => { throw new Error('down'); }];
    await says(other, LONG);
    assert.equal(rowOf(other).handover_by, 'model');
  });

  it('stays deleted, whatever was still being written about it', async () => {
    const gone = await opens();
    let release = () => {};
    const held = new Promise<void>((done) => { release = done; });
    replies = [REFUSED, async () => { await held; return 'Wants to move.\n—'; }];
    await visit('/messages', { body: LONG }, gone.session);
    while (!rowOf(gone).handover_at) await new Promise((done) => setTimeout(done, 5));
    await ok(`/api/conversations/${gone.id}`, undefined, 'DELETE');
    release();
    await settled();
    assert.ok(rowOf(gone).deleted_at);
    assert.ok(linesOf(gone).every((line) => line.deleted_at));
  });

  it('that came in while a fact was being answered goes on waiting, and one fact is one answer', async () => {
    const chat = await opens();
    replies = [REFUSED];
    await says(chat, 'Can the trial be longer?');
    let release = () => {};
    const held = new Promise<void>((done) => { release = done; });
    const slow = async () => { await held; return answer({ answer: 'No, always 14 days.', sources: [], person: true }); };
    replies = [slow, slow, REFUSED];
    const first = ok(`/api/conversations/${chat.id}/fact`, { fact: 'No' });
    const second = ok(`/api/conversations/${chat.id}/fact`, { fact: 'Yes' });
    const outcomes = Promise.allSettled([first, second]);
    while (replies.length > 1) await new Promise((done) => setTimeout(done, 5));
    await visit('/messages', { body: 'And is there a branch in Kiel?' }, chat.session);
    while (replies.length) await new Promise((done) => setTimeout(done, 5));
    await new Promise((done) => setTimeout(done, 20));
    release();
    assert.deepEqual((await outcomes).map((one) => one.status).sort(), ['fulfilled', 'rejected']);
    assert.equal(rowOf(chat).handover_by, 'model', 'Kiel is still a question for the team');
  });

  it('half of which was answered keeps that half, with its page', async () => {
    const chat = await opens();
    const half = 'It costs 29 EUR. Whether you can pay in Bitcoin a person will tell you here.';
    replies = [answer({ answer: half, handover: true })];
    await says(chat, 'What does it cost, and can I pay in Bitcoin?');
    assert.deepEqual(JSON.parse(linesOf(chat).at(-1).sources), ['Prices']);
    await says(chat, 'And for a year?');
    assert.ok(asked.at(-1)!.user.includes(half));
  });

  it('is answered by the assistant from one fact, which says whose word it is and goes on', async () => {
    const chat = await opens();
    replies = [REFUSED];
    await says(chat, 'Can the trial be longer?');
    replies = [answer({ answer: 'No, the trial is always 14 days.', sources: [] })];
    const { message } = await ok(`/api/conversations/${chat.id}/fact`, { fact: 'No. Always 14 days.' });
    assert.match(asked.at(-1)!.user, /"fact":"No\. Always 14 days\."/);
    assert.equal(message.body, 'No, the trial is always 14 days.');
    const row = rowOf(chat);
    assert.deepEqual([row.handover_by, row.waiting_since, row.last_author], [null, null, 'bot'], 'nobody waits any more, and nobody has taken it over');
    const seen = await (await fetch(`${base}/w/${widget.id}/messages`, { headers: { 'x-widget-session': chat.session } })).json() as any;
    assert.equal(seen.messages.at(-1).confirmed_by, 'Ada');
    await says(chat, 'And after that?');
    assert.doesNotMatch(asked.at(-1)!.user, /passed_on|Do not say again/, 'the question is answered: nothing is left to the team');
    // What the model cannot make an answer of is said to the member, and nothing is written.
    replies = [REFUSED];
    await says(chat, 'Is there a branch in Kiel?');
    const lines = linesOf(chat).length;
    replies = [REFUSED];
    await assert.rejects(ok(`/api/conversations/${chat.id}/fact`, { fact: 'hm' }), /502/);
    assert.equal(linesOf(chat).length, lines);
    await assert.rejects(ok(`/api/conversations/${chat.id}/fact`, { fact: ' ' }), /400/);
  });

  it('can be talked about without the visitor ever seeing it', async () => {
    const chat = await opens();
    await says(chat, 'What does it cost?');
    await ok(`/api/conversations/${chat.id}/notes`, { body: 'Careful, @ada: they left us once.' });
    await ok(`/api/conversations/${chat.id}/notes`, { body: 'Second word' });
    assert.deepEqual(JSON.parse(rowOf(chat).notes).map((note: any) => note.body), ['Careful, @ada: they left us once.', 'Second word']);
    const headers = { 'x-widget-session': chat.session };
    for (const path of ['/messages', '/conversations']) {
      assert.doesNotMatch(await (await fetch(`${base}/w/${widget.id}${path}`, { headers })).text(), /Careful|Second word|notes/, path);
    }
    await says(chat, 'And for two?');
    assert.doesNotMatch(asked.at(-1)!.user, /Careful|Second word/, 'nor is the model told');
    await assert.rejects(ok(`/api/conversations/${chat.id}`, { notes: [] }, 'PATCH').then(() => { if (JSON.parse(rowOf(chat).notes).length) throw new Error('kept'); }), /kept/, 'and no client can empty them');
  });
});

describe('a chat that is closed', () => {
  it('says by whom, until it is opened again', async () => {
    const chat = await opens();
    await says(chat, 'What does it cost?');
    await visit('/resolve', {}, chat.session);
    assert.equal(rowOf(chat).resolved_by, 'visitor');
    await says(chat, 'One more thing');
    assert.equal(rowOf(chat).resolved_by, null);
    const left = await opens();
    await says(left, 'What does it cost?');
    await visit('/conversations', {}, left.session);
    assert.equal(rowOf(left).resolved_by, 'silence', 'beginning another chat does not say that this one helped');
    await ok(`/api/conversations/${chat.id}`, { status: 'resolved', resolved_by: 'visitor' }, 'PATCH');
    assert.equal(rowOf(chat).resolved_by, 'member', 'which is not a client\'s to say');
  });

  it('closes by itself days after it was answered, and never while somebody waits', async () => {
    const answered = await opens();
    await says(answered, 'What does it cost?');
    const waiting = await opens();
    replies = [answer({ answer: 'A person will reply here.', sources: [], handover: true })];
    await says(waiting, 'Can I pay in Bitcoin?');
    closeQuiet(Date.now() + 2 * 86_400_000);
    assert.equal(rowOf(answered).status, 'open');
    closeQuiet(Date.now() + 4 * 86_400_000);
    assert.deepEqual([rowOf(answered).status, rowOf(answered).resolved_by], ['resolved', 'silence']);
    assert.equal(rowOf(waiting).status, 'open');
    const held = await opens();
    await says(held, 'My invoice is wrong');
    await member(held, 'Which number does it have?');
    closeQuiet(Date.now() + 40 * 86_400_000);
    assert.equal(rowOf(held).status, 'open', 'a member who asked something back closes it themselves');
    await says(answered, 'One more thing');
    assert.equal(rowOf(answered).status, 'open');
  });
});
