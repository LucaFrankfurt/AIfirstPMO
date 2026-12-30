/**
 * What stands under an assistant's answer, and what the visitor makes of it:
 * questions to go on with, "not quite", who closed the chat and how.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-support-answers-${process.pid}`;
process.env.KOLIBRI_SMTP_HOST = 'localhost';
process.env.ANTHROPIC_API_KEY = 'test-key';

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';

const { server } = await import('../src/index.ts');
const { all, get, run } = await import('../src/kernel/platform/db/index.ts');
const { resetRateLimits } = await import('../src/kernel/identity/ratelimit.ts');
const { provideModel } = await import('../src/modules/ai-review/model.ts');
const { appActionsText, cleanAppActions } = await import('@kolibri/shared');
const { closeQuiet } = await import('../src/modules/support/support.ts');
const { answersToday, parseAnswer, settled } = await import('../src/modules/support/assistant.ts');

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
    // Nothing is open, so there is nothing to draft: the model would answer the same question again.
    const calls = asked.length;
    assert.deepEqual(await ok(`/api/conversations/${chat.id}/suggest`, {}), { answer: '', sources: [], source_ids: [], handover: false, nothing_open: true });
    assert.equal(asked.length, calls);
    replies = [answer({ answer: 'A person will reply here.', sources: [], handover: true })];
    await says(chat, 'Can I pay in Bitcoin?');
    await says(chat, 'And what does it cost?');
    await ok(`/api/conversations/${chat.id}/suggest`, {});
    assert.doesNotMatch(asked.at(-1)!.system, /ask back|may want to ask next/);
    assert.match(asked.at(-1)!.user, /"text":"Can I pay in Bitcoin\?","open":1/, 'the one that waits, and not the one answered since');
    assert.doesNotMatch(asked.at(-1)!.user, /"text":"And what does it cost\?","open"/);
    // Far back, behind more answers than a visitor's prompt reads, it still waits.
    for (let at = 0; at < 7; at++) await says(chat, `And for ${at + 2} shops?`);
    await ok(`/api/conversations/${chat.id}/suggest`, {});
    assert.match(asked.at(-1)!.user, /"text":"Can I pay in Bitcoin\?","open":1/);
  });

  it('is drafted for every line nobody has answered, whoever has the chat', async () => {
    const opened = async () => [...asked.at(-1)!.user.matchAll(/"text":"([^"]*)","open":\d+/g)].map((line) => line[1]);
    const held = await opens();
    await says(held, 'What does it cost?');
    await member(held, 'I will look.');
    for (const line of ['And by invoice?', 'Thank you already']) await says(held, line);
    await ok(`/api/conversations/${held.id}/suggest`, {});
    assert.deepEqual(await opened(), ['And by invoice?', 'Thank you already'], 'a member has it, so nothing was handed over');
    await ok(`/api/conversations/${held.id}`, { status: 'resolved' }, 'PATCH');
    assert.equal((await ok(`/api/conversations/${held.id}/suggest`, {})).nothing_open, undefined, 'closed is not answered');
    // The provider was down for a line, and the next answer covered it; a person asked for by the button leaves no question.
    const chat = await opens();
    replies = [() => { throw new Error('down'); }, () => { throw new Error('down'); }];
    await says(chat, 'What does it cost?');
    replies = [];
    await says(chat, 'Hello?');
    await visit('/handover', {}, chat.session);
    await settled();
    assert.equal((await ok(`/api/conversations/${chat.id}/suggest`, {})).nothing_open, true);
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

  it('names a question that says itself what it is about alone, and the first one through two asked back', async () => {
    const refused = answer({ answer: 'A person will reply here.', sources: [], handover: true });
    const [tapped, rated, twice] = [await opens(), await opens(), await opens()];
    replies = [answer({ suggestions: ['Can I pay by invoice?'] }), refused];
    await says(tapped, 'What does it cost?');
    await says(tapped, 'Can I pay by invoice?');
    replies = [answer(), refused];
    await says(rated, 'What does it cost?');
    await visit('/rate', { message: linesOf(rated).at(-1).id, rating: 'incomplete' }, rated.session);
    await says(rated, 'Can I pay in Bitcoin?');
    replies = [answer({ answer: 'One shop or several?', suggestions: ['Several'] }), answer({ answer: 'Hair or nails?', suggestions: ['Both'] }), refused];
    await says(twice, 'What about the discount?');
    await says(twice, 'Several');
    await says(twice, 'Both');
    const { unanswered } = await ok(`/api/workspaces/${workspaceId}/knowledge-coverage`);
    const asks = (of: Chat) => unanswered.filter((one: any) => one.conversation_id === of.id).map((one: any) => one.question);
    assert.deepEqual([asks(tapped), asks(rated), asks(twice)], [['Can I pay by invoice?'], ['Can I pay in Bitcoin?'], ['What about the discount? Several Both']]);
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
  const summary = (wants: string, tried = '') => JSON.stringify({ wants, tried });
  const LONG = `We run three studios and want to move all of our customers over from another system before the first of March. ${'There are about four thousand of them. '.repeat(5)}Can you do that for us?`;

  it('comes with what the visitor wants and what was tried, where that is not read as fast', async () => {
    const short = await opens();
    replies = [REFUSED];
    await says(short, 'Can I pay in Bitcoin?');
    assert.equal(rowOf(short).handover_note, null);
    const chat = await opens();
    replies = [REFUSED, '```json\n{"wants":"Move 4,000 customers\\nof three studios before 1 March.","tried":"Has the export file."}\n```'];
    await says(chat, LONG);
    assert.equal(rowOf(chat).handover_note, 'Move 4,000 customers of three studios before 1 March.\nHas the export file.', 'a line each, whatever the model put between them');
    assert.match(asked.at(-1)!.system, /its texts in English/);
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
    // And one that cannot be read is none.
    const third = await opens();
    replies = [REFUSED, 'They want to move | nothing tried'];
    await says(third, LONG);
    assert.equal(rowOf(third).handover_note, null);
  });

  it('stays deleted, whatever was still being written about it', async () => {
    const gone = await opens();
    let release = () => {};
    const held = new Promise<void>((done) => { release = done; });
    replies = [REFUSED, async () => { await held; return summary('Wants to move.'); }];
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
    assert.ok(!(rowOf(chat).agent_read_at >= linesOf(chat).at(-1).created_at), 'and one nobody of them has read');
  });

  it('is off the list once the fact is out, where the assistant answered what came in meanwhile', async () => {
    const chat = await opens();
    await visit('/contact', { email: 'grace@example.com' }, chat.session);
    replies = [REFUSED];
    await says(chat, 'Can the trial be longer?');
    let release = () => {};
    const held = new Promise<void>((done) => { release = done; });
    replies = [async () => { await held; return answer({ answer: 'No, always 14 days.', sources: [] }); }];
    const fact = ok(`/api/conversations/${chat.id}/fact`, { fact: 'No' });
    while (replies.length) await new Promise((done) => setTimeout(done, 5));
    await visit('/messages', { body: 'And what does it cost?' }, chat.session);
    while (linesOf(chat).at(-1).author !== 'bot') await new Promise((done) => setTimeout(done, 5));
    release();
    await fact;
    assert.deepEqual([rowOf(chat).handover_by, rowOf(chat).waiting_since], [null, null], 'nothing is open any more');
    assert.match(get<any>(`SELECT body_text FROM email_queue WHERE to_email = 'grace@example.com'`)?.body_text, /always 14 days/, 'and a visitor who has left hears of it');
    run(`DELETE FROM email_queue WHERE to_email = 'grace@example.com'`);
    // A person asked for in the same seconds is still asked for.
    const pressed = await opens();
    replies = [REFUSED];
    await says(pressed, 'Can the trial be longer?');
    let go = () => {};
    const wait = new Promise<void>((done) => { go = done; });
    replies = [async () => { await wait; return answer({ answer: 'No, always 14 days.', sources: [] }); }];
    const other = ok(`/api/conversations/${pressed.id}/fact`, { fact: 'No' });
    while (replies.length) await new Promise((done) => setTimeout(done, 5));
    await visit('/handover', {}, pressed.session);
    go();
    await other;
    assert.equal(rowOf(pressed).handover_by, 'visitor');
  });

  /** Whether the team is still waited for, once a fact has been given and the model has said which lines are answered. */
  const waitsAfter = async (chat: Chat, answered?: number[]) => {
    replies = [answer({ answer: 'Yes, it takes two days.', sources: [], ...(answered ? { answered } : {}) })];
    await ok(`/api/conversations/${chat.id}/fact`, { fact: 'Yes, two days' });
    return rowOf(chat).handover_by !== null;
  };

  it('goes on waiting where a fact answered another one, and is over with its own', async () => {
    const chat = await opens();
    replies = [REFUSED, answer({ answer: 'It costs 29 EUR. Whether we move your customers a person will tell you.', handover: true, partly: true })];
    await says(chat, 'Is there a branch in Kiel?');
    await says(chat, 'What does it cost, and do you move our customers?');
    const since = rowOf(chat).waiting_since;
    assert.equal(await waitsAfter(chat, [2]), true, 'nobody has said anything of Kiel yet');
    assert.match(asked.at(-1)!.user, /"text":"Is there a branch in Kiel\?","open":1.*"open":2/);
    assert.match(asked.at(-1)!.user, /nothing that has been said in this conversation already.*Add "answered"/);
    assert.equal(rowOf(chat).waiting_since, since);
    // To the visitor's next question the answered one is no longer the team's, and Kiel is.
    await says(chat, 'And for a year?');
    assert.match(asked.at(-1)!.user, /"text":"Is there a branch in Kiel\?","passed_on":true/);
    assert.doesNotMatch(asked.at(-1)!.user, /move our customers\?","passed_on"/);
    await ok(`/api/conversations/${chat.id}/suggest`, {});
    assert.match(asked.at(-1)!.user, /"text":"Is there a branch in Kiel\?","open":1/);
    assert.doesNotMatch(asked.at(-1)!.user, /"open":2/);
    assert.equal(await waitsAfter(chat, [1]), false);
    assert.equal(rowOf(chat).waiting_since, null);
  });

  it('is not lost beside another, however few lines the assistant wrote about them', async () => {
    // Two in one round and one refusal; and a model that names none, or says nothing of it, leaves them waiting.
    for (const answered of [[2], [], undefined, [7]]) {
      const chat = await opens();
      let release = () => {};
      const held = new Promise<void>((done) => { release = done; });
      replies = [async () => { await held; return answer({ answer: 'Hello! What can I do for you?', sources: [] }); }, REFUSED];
      await visit('/messages', { body: 'Hi' }, chat.session);
      await visit('/messages', { body: 'Is there a branch in Kiel?' }, chat.session);
      await visit('/messages', { body: 'And do you move our customers?' }, chat.session);
      release();
      await settled();
      assert.equal(await waitsAfter(chat, answered), true, JSON.stringify(answered));
      assert.equal(await waitsAfter(chat, answered?.[0] === 2 ? [1] : [1, 2]), false);
    }
    // Alone, a fact is its answer; with a second question in the same line, the model says that it is not.
    const alone = await opens();
    replies = [REFUSED];
    await says(alone, 'Is there a branch in Kiel?');
    assert.equal(await waitsAfter(alone), false);
    const quoted = await opens();
    replies = [REFUSED];
    await says(quoted, 'Is there a branch in Kiel?');
    assert.equal(await waitsAfter(quoted, ['1'] as unknown as number[]), false, 'a number in quotes is one');
    // Asked before a visitor's line was marked as the team's.
    const old = await opens();
    replies = [answer({ answer: '', handover: true }), answer({ answer: '', handover: true })];
    await says(old, 'Is there a branch in Kiel?');
    await says(old, 'Do you move our customers?');
    run(`UPDATE conversation_messages SET handover = NULL WHERE conversation_id = ?`, old.id);
    assert.equal(await waitsAfter(old, [2]), true);
    assert.equal(await waitsAfter(old, [1]), false);
    const two = await opens();
    replies = [REFUSED];
    await says(two, 'Is there a branch in Kiel, and do you move our customers?');
    assert.equal(await waitsAfter(two, []), true);
    // The provider was down for one, and another was answered since: the first was promised a person.
    const missed = await opens();
    replies = [() => { throw new Error('down'); }, () => { throw new Error('down'); }];
    await says(missed, 'Is there a branch in Kiel?');
    replies = [answer(), REFUSED];
    await says(missed, 'What does it cost?');
    await says(missed, 'Do you move our customers?');
    assert.equal(await waitsAfter(missed, [2]), true);
    assert.equal(await waitsAfter(missed, [1]), false);
  });

  it('refused while a fact for another is being written goes on waiting, and unread', async () => {
    const chat = await opens();
    replies = [REFUSED];
    await says(chat, 'Is there a branch in Kiel?');
    let refuse = () => {};
    const thinking = new Promise<void>((done) => { refuse = done; });
    let release = () => {};
    const held = new Promise<void>((done) => { release = done; });
    replies = [async () => { await thinking; return REFUSED; }, async () => { await held; return answer({ answer: 'No, none.', sources: [], answered: [1] }); }];
    await visit('/messages', { body: 'Do you move our customers?' }, chat.session);
    while (replies.length > 1) await new Promise((done) => setTimeout(done, 5));
    const fact = ok(`/api/conversations/${chat.id}/fact`, { fact: 'No' });
    while (replies.length) await new Promise((done) => setTimeout(done, 5));
    const read = rowOf(chat).agent_read_at;
    refuse();
    await settled();
    release();
    await fact;
    assert.equal(rowOf(chat).handover_by, 'model');
    assert.equal(rowOf(chat).agent_read_at, read);
  });

  it('is over with the chat it was asked in, and not waited for when the visitor comes back', async () => {
    const chat = await opens();
    replies = [REFUSED];
    await says(chat, 'Is there a branch in Kiel?');
    await ok(`/api/conversations/${chat.id}`, { status: 'resolved' }, 'PATCH');
    replies = [REFUSED];
    await says(chat, 'Do you move our customers?');
    assert.match(asked.at(-1)!.user, /"text":"Is there a branch in Kiel\?","passed_on":true/, 'over is not answered: nothing to take up again');
    assert.equal(await waitsAfter(chat, [1]), false);
    assert.match(asked.at(-1)!.user, /"text":"Do you move our customers\?","open":1/);
  });

  it('is summed up with what came in meanwhile, and never from what the visitors have left of the day', async () => {
    const chat = await opens();
    let release = () => {};
    const held = new Promise<void>((done) => { release = done; });
    replies = [REFUSED, async () => { await held; return summary('The move.'); }, REFUSED, summary('The move, and invoice 4711.')];
    await visit('/messages', { body: LONG }, chat.session);
    while (replies.length > 2) await new Promise((done) => setTimeout(done, 5));
    await visit('/messages', { body: 'And our invoice 4711 is wrong, please correct it today' }, chat.session);
    while (replies.length > 1) await new Promise((done) => setTimeout(done, 5));
    await new Promise((done) => setTimeout(done, 20));
    release();
    await settled();
    await settled();
    assert.equal(rowOf(chat).handover_note, 'The move, and invoice 4711.');
    const calls = asked.length;
    replies = [REFUSED];
    await says(chat, 'Hello?');
    assert.equal(asked.length, calls + 1, 'nothing new in that');
    const spent = answersToday(widget.id);
    run(`UPDATE widgets SET assistant_budget = ? WHERE id = ?`, spent + 2, widget.id);
    const last = await opens();
    replies = [REFUSED];
    await says(last, LONG);
    await says(last, 'What does it cost?');
    run(`UPDATE widgets SET assistant_budget = 1000 WHERE id = ?`, widget.id);
    assert.equal(linesOf(last).at(-1).body, 'It costs 29 EUR.', 'the last answer of the day is the visitor\'s');
  });

  it('half of which was answered keeps that half, with its page', async () => {
    const chat = await opens();
    const half = 'It costs 29 EUR. Whether you can pay in Bitcoin a person will tell you here.';
    replies = [answer({ answer: half, handover: true, partly: true })];
    await says(chat, 'What does it cost, and can I pay in Bitcoin?');
    assert.deepEqual(JSON.parse(linesOf(chat).at(-1).sources), ['Prices']);
    await says(chat, 'And for a year?');
    assert.ok(asked.at(-1)!.user.includes(half));
    // A page named with a plain refusal makes no half answer of it: read back, refusals teach refusing.
    const refused = await opens();
    const refusal = 'The pages say nothing about Bitcoin. A person will reply here.';
    replies = [answer({ answer: refusal, handover: true })];
    await says(refused, 'Can I pay in Bitcoin?');
    assert.deepEqual(JSON.parse(linesOf(refused).at(-1).sources), []);
    await says(refused, 'What does it cost?');
    assert.ok(!asked.at(-1)!.user.includes(refusal));
  });

  it('is answered by the assistant from one fact, which says whose word it is and goes on', async () => {
    const chat = await opens();
    replies = [REFUSED];
    await says(chat, 'Can the trial be longer?');
    replies = [answer({ answer: 'No, the trial is always 14 days.', sources: [] })];
    const { message } = await ok(`/api/conversations/${chat.id}/fact`, { fact: 'No. Always 14 days.' });
    assert.match(asked.at(-1)!.user, /"fact":"No\. Always 14 days\."/);
    assert.match(asked.at(-1)!.user, /"text":"Can the trial be longer\?","open":1/);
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

describe('pictures from the help pages', () => {
  /** A stored file, as the page editor leaves it: its hash, and the image it writes into the page. */
  const upload = async (name: string, mime = 'image/png') => {
    const response = await fetch(`${base}/api/workspaces/${workspaceId}/files`, {
      method: 'POST', headers: { cookie, 'content-type': mime, 'x-filename': encodeURIComponent(name) }, body: Buffer.from(`${name} ${mime}`),
    });
    const { hash, url } = await response.json() as { hash: string; url: string };
    return { hash, url, address: `/files/${hash}` };
  };
  const page = (title: string, content: string, more: object = {}) =>
    ok(`/api/workspaces/${workspaceId}/pages`, { title, content, public_knowledge: true, ...more });
  const reads = (...pages: { id: string }[]) => ok(`/api/widgets/${widget.id}`, { knowledge: pages.map((one) => one.id) }, 'PATCH');
  const shownIn = (chat: Chat) => JSON.parse(linesOf(chat).at(-1).files ?? '[]').map((file: any) => file.name);
  let calendar: Awaited<ReturnType<typeof upload>>;
  let help: { id: string };

  before(async () => {
    calendar = await upload('Screenshot 1.png');
    help = await page('Calendar', `Open the calendar.\n\n![The calendar settings](${calendar.url})\n\nThen press **Save**.`);
  });
  beforeEach(() => reads(help));
  after(() => reads({ id: get<any>(`SELECT id FROM pages WHERE title = 'Prices'`).id }));

  it('come with the answer that names one, for the visitor, the team, a task and an email', async () => {
    const chat = await opens();
    // An address nobody but the host's site vouched for is emailed no answer of the model's.
    run(`UPDATE conversations SET visitor_email = 'grace@example.com', verified = 1 WHERE id = ?`, chat.id);
    replies = [answer({ answer: 'Open the calendar.', sources: ['Calendar'], pictures: [calendar.address, calendar.url] })];
    await says(chat, 'Where are the settings?');
    assert.match(asked.at(-1)!.user, new RegExp(`!\\[The calendar settings\\]\\(${calendar.address}\\)`), 'its words and its address, without the file name');
    assert.match(asked.at(-1)!.system, /"pictures":\["an address"\]/);
    const line = linesOf(chat).at(-1);
    assert.deepEqual(JSON.parse(line.files).map((file: any) => [file.hash, file.name, file.type]), [[calendar.hash, 'The calendar settings', 'image/png']]);
    const fetched = (session: string) => fetch(`${base}/w/${widget.id}${calendar.address}`, { headers: { 'x-widget-session': session } });
    assert.equal((await fetched(chat.session)).status, 200);
    assert.equal((await fetched((await opens()).session)).status, 404, 'and nobody who was not shown it reads it here');
    const mail = get<any>(`SELECT body_text FROM email_queue WHERE to_email = 'grace@example.com'`);
    assert.match(mail.body_text, /Open the calendar\.\n\nShown with it in the chat: The calendar settings\n/);
    const { task } = await ok(`/api/conversations/${chat.id}/task`, {});
    assert.match(task.description, new RegExp(`Open the calendar\\.\\n\\n!\\[The calendar settings\\]\\(${calendar.address}/The%20calendar%20settings\\)`));
  });

  it('are only the ones on a page it was given, three at most, and none with a hand-over', async () => {
    const inside = await upload('inside.png');
    const drawing = await upload('drawing.svg', 'image/svg+xml');
    const more = await Promise.all(['a', 'b', 'c'].map((name) => upload(`${name}.png`)));
    const steps = await page('Steps', [...more, drawing].map((one) => `![](${one.url})`).join('\n'));
    const secret = await page('Secret', `![Inside](${inside.url})`, { public_knowledge: false });
    await reads(help, steps, secret);
    const chat = await opens();
    replies = [answer({ pictures: [inside.address, `/files/${'0'.repeat(64)}`, drawing.address, 'https://evil.example/x.png', 7, more[0].address] })];
    await says(chat, 'What does it look like?');
    assert.deepEqual(shownIn(chat), ['a.png'], 'not a private page\'s, not one that is nowhere, not one no browser draws');
    replies = [answer({ pictures: [...more, calendar].map((one) => one.address) })];
    await says(chat, 'All of them?');
    assert.deepEqual(shownIn(chat), ['a.png', 'b.png', 'c.png']);
    replies = [answer({ answer: 'A person will reply here.', handover: true, pictures: [calendar.address] })];
    await says(chat, 'Can I pay in Bitcoin?');
    assert.deepEqual(shownIn(chat), []);
  });

  it('are said nothing of where no page has one, nor to a member who wants a draft', async () => {
    const chat = await opens();
    replies = [answer({ answer: 'A person will reply here.', sources: [], handover: true })];
    await says(chat, 'Where are the settings?');
    const withOne = asked.at(-1)!.system;
    await ok(`/api/conversations/${chat.id}/suggest`, {});
    assert.doesNotMatch(asked.at(-1)!.system, /"pictures"/);
    await reads({ id: get<any>(`SELECT id FROM pages WHERE title = 'Prices'`).id });
    await says(chat, 'What does it cost?');
    const without = asked.at(-1)!.system;
    assert.doesNotMatch(without, /"pictures"|A picture in the knowledge/);
    const rule = withOne.split('\n').find((line) => line.startsWith('- A picture in the knowledge'))!;
    assert.equal(withOne.replace(`${rule}\n`, '').replace(',"pictures":["an address"]', ''), without, 'one rule and one field, and nothing else');
  });
});
