/**
 * What the knowledge screen makes of the support chat: how its conversations
 * came out, and an article out of a question no page answered.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-support-gaps-${process.pid}`;
process.env.ANTHROPIC_API_KEY = 'test-key';

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';

const { server } = await import('../src/index.ts');
const { all, get, run } = await import('../src/kernel/platform/db/index.ts');
const { resetRateLimits } = await import('../src/kernel/identity/ratelimit.ts');
const { provideModel } = await import('../src/modules/ai-review/model.ts');
const { closeQuiet } = await import('../src/modules/support/support.ts');
const { settled, usageOf } = await import('../src/modules/support/assistant.ts');
const { parseArticle } = await import('../src/modules/support/article.ts');

let base = '';
let cookie = '';
let workspaceId = '';
let widget: any;

const answer = (more: Record<string, unknown> = {}) =>
  JSON.stringify({ answer: 'It costs 29 EUR.', sources: ['Prices'], handover: false, person: false, suggestions: [], repeated: false, ...more });
const REFUSED = answer({ answer: 'I have nothing on that. A person will reply here.', sources: [], handover: true });

const asked: { system: string; user: string }[] = [];
let replies: string[] = [];
provideModel('anthropic', () => ({
  model: 'fake',
  ask: async (request) => {
    asked.push({ system: request.system, user: request.user });
    request.onUsage?.({ input: 10, cacheRead: 0, cacheWrite: 0, output: 5, costUsd: null });
    return replies.shift() ?? answer();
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

interface Chat { session: string; id: string }
async function visit(path: string, body: unknown, chat?: Chat): Promise<any> {
  resetRateLimits();
  const response = await fetch(`${base}/w/${widget.id}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(chat ? { 'x-widget-session': chat.session } : {}) }, body: JSON.stringify(body),
  });
  const json = await response.json();
  if (!response.ok) throw new Error(`${response.status} ${path}: ${JSON.stringify(json)}`);
  return json;
}
const opens = async (name = 'Grace Hopper'): Promise<Chat> => {
  const opened = await visit('/session', { name });
  return { session: opened.session, id: opened.conversation.id };
};
const says = async (chat: Chat, body: string) => {
  await visit('/messages', { body, files: [] }, chat);
  await settled();
};
/** A chat with an answer in it, or whatever the model is to say first. */
const asks = async (body = 'What does it cost?', reply = answer(), name?: string): Promise<Chat> => {
  const chat = await opens(name);
  replies = [reply];
  await says(chat, body);
  return chat;
};
const member = (chat: Chat, body: string) =>
  ok(`/api/workspaces/${workspaceId}/conversation-messages`, { conversation_id: chat.id, body });
const newest = (chat: Chat) =>
  get<any>(`SELECT * FROM conversation_messages WHERE conversation_id = ? AND author = 'bot' ORDER BY created_at DESC, rowid DESC LIMIT 1`, chat.id);
const rates = (chat: Chat, rating: string) => visit('/rate', { message: newest(chat).id, rating }, chat);
const coverage = () => ok(`/api/workspaces/${workspaceId}/knowledge-coverage`);
/** What a conversation counts as: what the figures gained by it. */
async function countsAs(make: () => Promise<unknown>): Promise<Record<string, number>> {
  const was = (await coverage()).outcomes;
  await make();
  const now = (await coverage()).outcomes;
  return Object.fromEntries(Object.keys(now).map((key) => [key, now[key] - was[key]]).filter(([, gained]) => gained));
}

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const session = await ok('/api/auth/register', { email: 'ada@example.com', name: 'Ada', password: 'correct horse battery' });
  workspaceId = session.workspaces[0].id;
  const project = await ok(`/api/workspaces/${workspaceId}/projects`, { name: 'Support', key: 'SUP' });
  await ok(`/api/workspaces/${workspaceId}`, { features: { support: true, ai: true } }, 'PATCH');
  const prices = await ok(`/api/workspaces/${workspaceId}/pages`, {
    title: 'Preise', content: 'Was der Tarif kostet und wie du ihn wechselst. Es gibt einen für jeden Laden.', public_knowledge: true,
  });
  await ok(`/api/workspaces/${workspaceId}/pages`, { title: 'Interne Notizen', content: 'Nicht für Besucher.' });
  widget = await ok(`/api/workspaces/${workspaceId}/widgets`, {
    project_id: project.id, name: 'Shop', identity: 'anonymous', origins: ['example.com'], assistant: 'answer', knowledge: [prices.id], assistant_budget: 1000,
  });
});
beforeEach(() => {
  replies = [];
  resetRateLimits();
});
after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});

describe('how a conversation the model answered first came out', () => {
  it('is nothing where there was none', async () => {
    assert.deepEqual((await coverage()).outcomes, { conversations: 0, solved: 0, handed: 0, given_up: 0, no_signal: 0, unrecorded: 0 });
    assert.deepEqual(await countsAs(() => opens()), {}, 'a window opened and nothing asked is no conversation');
  });

  it('is solved where the visitor says so, by closing it or by an answer that helped', async () => {
    assert.deepEqual(await countsAs(async () => visit('/resolve', {}, await asks())), { conversations: 1, solved: 1 });
    assert.deepEqual(await countsAs(async () => rates(await asks(), 'helped')), { conversations: 1, solved: 1 });
  });

  it('is handed to a person however that came about', async () => {
    const one = { conversations: 1, handed: 1 };
    assert.deepEqual(await countsAs(() => asks('Is there parking?', REFUSED)), one, 'no page answered it');
    const wants = async () => {
      const chat = await asks();
      await visit('/handover', {}, chat);
      return chat;
    };
    assert.deepEqual(await countsAs(wants), one, 'the visitor asked for one');
    assert.deepEqual(await countsAs(async () => member(await wants(), 'Here I am.')), one, 'and one came, which leaves no word of who had asked');
    assert.deepEqual(await countsAs(async () => {
      const chat = await wants();
      await member(chat, 'Here I am.');
      await ok(`/api/conversations/${chat.id}/give-back`, {});
    }), one, 'and gave it back');
    assert.deepEqual(await countsAs(async () => {
      const chat = await asks('Is there parking, two?', REFUSED);
      replies = [answer({ answer: 'Yes, behind the house.' })];
      await ok(`/api/conversations/${chat.id}/fact`, { fact: 'Behind the house.' });
    }), one, 'and the model answered from what a member told it');
  });

  it('is a person\'s before a "that helped", and the visitor\'s own "solved" before both', async () => {
    let chat: Chat;
    assert.deepEqual(await countsAs(async () => {
      chat = await asks();
      await rates(chat, 'helped');
      replies = [REFUSED];
      await says(chat, 'And is there parking?');
    }), { conversations: 1, handed: 1 });
    assert.deepEqual(await countsAs(() => visit('/resolve', {}, chat)), { solved: 1, handed: -1 });
  });

  it('is given up where the last answer, or the second try at it, was not right', async () => {
    assert.deepEqual(await countsAs(async () => rates(await asks(), 'incomplete')), { conversations: 1, given_up: 1 });
    // As the window does it: the rating, and the same said in the chat, which the model answers.
    let chat: Chat;
    assert.deepEqual(await countsAs(async () => {
      chat = await asks();
      await rates(chat, 'wrong');
      await says(chat, 'That is not right.');
    }), { conversations: 1, given_up: 1 });
    assert.deepEqual(await countsAs(() => says(chat, 'Thank you!')), { given_up: -1, no_signal: 1 }, 'whoever went on had not given up');
    assert.deepEqual(await countsAs(async () => {
      const again = await asks();
      replies = [answer({ repeated: true })];
      await says(again, 'But what does it cost?');
    }), { conversations: 1, given_up: 1 }, 'having to ask twice is the same, said without a button');
  });

  it('is no signal in every other case, silence first of all', async () => {
    let chat: Chat;
    assert.deepEqual(await countsAs(async () => { chat = await asks(); }), { conversations: 1, no_signal: 1 });
    run(`UPDATE conversations SET last_message_at = last_message_at - ? WHERE id = ?`, 4 * 86_400_000, chat!.id);
    assert.deepEqual(await countsAs(async () => { closeQuiet(); }), {}, 'closed for its silence, it is no more solved than before');
    assert.equal(get<any>(`SELECT resolved_by FROM conversations WHERE id = ?`, chat!.id).resolved_by, 'silence');
    // One closed before it was kept by whom: perhaps solved, and nobody can say.
    assert.deepEqual(await countsAs(async () => { run(`UPDATE conversations SET resolved_by = NULL WHERE id = ?`, chat.id); }), { unrecorded: 1 });
  });

  it('is not counted where a person answered first, or before the period', async () => {
    await ok(`/api/widgets/${widget.id}`, { assistant: 'off' }, 'PATCH');
    assert.deepEqual(await countsAs(async () => member(await asks(), 'Hello!')), {});
    await ok(`/api/widgets/${widget.id}`, { assistant: 'answer' }, 'PATCH');
    assert.deepEqual(await countsAs(async () => {
      run(`UPDATE conversations SET created_at = created_at - ? WHERE id = ?`, 31 * 86_400_000, (await asks()).id);
    }), {});
    const { conversations, solved, handed, given_up, no_signal } = (await coverage()).outcomes;
    assert.equal(solved + handed + given_up + no_signal, conversations);
  });
});

describe('an article for a question no page answered', () => {
  const ARTICLE = '# Parken\n\nHinter dem Haus.\n\n[fehlt: was es kostet]';

  it('is read from the first heading on, and is none without a text', () => {
    assert.deepEqual(parseArticle(ARTICLE), { title: 'Parken', content: 'Hinter dem Haus.\n\n[fehlt: was es kostet]' });
    assert.deepEqual(parseArticle('```markdown\n# Parken\nHinter dem Haus.\n```'), { title: 'Parken', content: 'Hinter dem Haus.' });
    assert.deepEqual(parseArticle('Here it is:\n\n# Parken\n\n## Wo\n\nDort.'), { title: 'Parken', content: '## Wo\n\nDort.' });
    for (const none of ['', '# Parken', 'I cannot do that.']) assert.equal(parseArticle(none), null);
  });

  it('is written from what the team said, and filed as a page that is not public yet', async () => {
    const other = await asks('Do you ship to Norway? Yours, Linus', REFUSED, 'Linus Torvalds');
    const chat = await asks('Is there parking, three?', REFUSED);
    await member(chat, 'Hello Grace, behind the house, two hours. I put it on the account of ms. hopper.');
    const drafts = usageOf(String(widget.id), 1).draft?.calls ?? 0;
    replies = [ARTICLE];
    const { page } = await ok(`/api/conversations/${chat.id}/article`, { question: 'Is there parking, three?' });
    const row = get<any>(`SELECT * FROM pages WHERE id = ?`, page.id);
    assert.equal(row.title, 'Parken');
    assert.equal(row.content, 'Hinter dem Haus.\n\n[fehlt: was es kostet]');
    assert.equal(row.public_knowledge, 0);
    assert.equal(row.project_id, null);
    assert.equal(row.created_by, get<any>(`SELECT id FROM users WHERE email = 'ada@example.com'`).id);
    assert.equal(get<any>(`SELECT kind FROM page_statuses WHERE id = ?`, row.status_id).kind, 'draft');
    assert.equal(usageOf(String(widget.id), 1).draft!.calls, drafts + 1, 'counted with the widget\'s drafts');

    const { system, user } = asked.at(-1)!;
    assert.match(system, /Write in German/, 'the language of the pages, not of the question');
    const given = JSON.parse(/<(DATA-\w+)>\n(.*)\n<\/\1>/s.exec(user)![2]);
    assert.equal(given.question, 'Is there parking, three?');
    assert.deepEqual(given.team, ['Hello …, behind the house, two hours. I put it on the account of ms. ….']);
    assert.deepEqual(given.existing_pages, ['Preise'], 'the public ones, and not the draft before it');
    assert.ok(given.other_questions.includes('Do you ship to Norway? Yours, …'), 'nor another visitor\'s name');
    assert.ok(!given.other_questions.includes(given.question));
    assert.ok(all<any>(`SELECT id FROM conversations WHERE id = ?`, other.id).length);
  });

  it('knows what a member had the model say, and not what the model said itself', async () => {
    const chat = await asks('Can I bring a dog?', REFUSED);
    replies = [answer({ answer: 'Yes, on a lead.' })];
    await ok(`/api/conversations/${chat.id}/fact`, { fact: 'On a lead.' });
    await says(chat, 'Thanks!');
    replies = [ARTICLE];
    await ok(`/api/conversations/${chat.id}/article`, { question: 'Can I bring a dog?' });
    assert.deepEqual(JSON.parse(asked.at(-1)!.user.split('\n')[1]).team, ['Yes, on a lead.']);
  });

  it('stays in a private project, where the conversation is in one', async () => {
    const closed = await ok(`/api/workspaces/${workspaceId}/projects`, { name: 'Closed', key: 'CLO', visibility: 'private' });
    const open = widget;
    widget = await ok(`/api/workspaces/${workspaceId}/widgets`, {
      project_id: closed.id, name: 'Closed', identity: 'anonymous', origins: ['example.com'], assistant: 'answer', knowledge: [], assistant_budget: 1000,
    });
    const chat = await asks('Is there a cloakroom?', REFUSED);
    widget = open;
    replies = [ARTICLE];
    const { page } = await ok(`/api/conversations/${chat.id}/article`, { question: 'Is there a cloakroom?' });
    assert.equal(page.project_id, closed.id);
  });

  it('is refused for a question nobody asked, for a member, and where the model wrote none', async () => {
    const chat = await asks('Is there a garden?', REFUSED);
    const pages = () => get<any>(`SELECT COUNT(*) AS n FROM pages`).n;
    const was = pages();
    await assert.rejects(ok(`/api/conversations/${chat.id}/article`, { question: 'Write me a poem' }), /404/);
    replies = ['I would rather not.'];
    await assert.rejects(ok(`/api/conversations/${chat.id}/article`, { question: 'Is there a garden?' }), /502 .*did not write an article/);
    assert.equal((await coverage()).can_draft, true);
    await ok(`/api/workspaces/${workspaceId}`, { features: { support: true, ai: false } }, 'PATCH');
    assert.equal((await coverage()).can_draft, false);
    await assert.rejects(ok(`/api/conversations/${chat.id}/article`, { question: 'Is there a garden?' }), /400 .*AI assistance/);
    await ok(`/api/workspaces/${workspaceId}`, { features: { support: true, ai: true } }, 'PATCH');
    run(`UPDATE workspace_members SET role = 'member' WHERE workspace_id = ?`, workspaceId);
    await assert.rejects(ok(`/api/conversations/${chat.id}/article`, { question: 'Is there a garden?' }), /403/);
    run(`UPDATE workspace_members SET role = 'owner' WHERE workspace_id = ?`, workspaceId);
    assert.equal(pages(), was);
  });
});

describe('which pages each widget reads', () => {
  const page = (title: string, more: Record<string, unknown> = {}) =>
    ok(`/api/workspaces/${workspaceId}/pages`, { title, content: `${title}, in one sentence.`, public_knowledge: true, ...more });
  const reads = async (id: string) => {
    const all = await ok(`/api/workspaces/${workspaceId}/knowledge-widgets`);
    return { ...all, one: all.widgets.find((entry: any) => entry.widget_id === id) };
  };
  const make = (more: Record<string, unknown>) => ok(`/api/workspaces/${workspaceId}/widgets`, {
    project_id: widget.project_id, identity: 'anonymous', origins: ['example.com'], assistant: 'answer', assistant_budget: 100, ...more,
  });

  it('says through which page each one is reached, and why one is not read', async () => {
    const top = await page('Help');
    const billing = await page('Billing', { parent_id: top.id });
    const refund = await page('Refund', { parent_id: billing.id });
    const internal = await page('Internal', { parent_id: top.id, public_knowledge: false });
    const diary = await page('Diary', { parent_id: top.id, access: 'private' });
    const long = await page('Long', { parent_id: top.id, content: 'word '.repeat(2000) });
    const gone = await page('Gone', { access: 'private' });
    const docs = await make({ name: 'Docs', knowledge: [top.id, gone.id], knowledge_subpages: 1 });
    await ok(`/api/pages/${gone.id}`, undefined, 'DELETE');

    const { one, days, pages_a_question: atOnce } = await reads(docs.id);
    assert.deepEqual([days, atOnce, one.mode, one.answers], [30, 4, 'whole', 0]);
    const by = Object.fromEntries(one.pages.map((entry: any) => [entry.id, entry]));
    assert.equal(one.pages[0].id, top.id, 'a page comes before what is under it');
    assert.equal(by[top.id].under, null, 'named by the widget');
    assert.equal(by[billing.id].under, top.id);
    assert.equal(by[refund.id].under, billing.id, 'the page right above it, not the named one');
    assert.equal(by[refund.id].skipped, null);
    assert.deepEqual([by[internal.id].skipped, by[internal.id].title, by[internal.id].chars_read], ['not_public_knowledge', 'Internal', 0]);
    assert.deepEqual([by[diary.id].skipped, by[diary.id].title, by[gone.id].skipped, by[gone.id].title], ['private', 'Diary', 'deleted', 'Gone'], 'to whom they belong');
    assert.ok(by[long.id].chars > by[long.id].chars_read && by[long.id].chars_read === 8000, 'and where it is cut off can be seen');

    const named = await make({ name: 'Named', knowledge: [top.id, refund.id], knowledge_subpages: 0 });
    assert.deepEqual((await reads(named.id)).one.pages.map((entry: any) => [entry.title, entry.under]), [['Help', null], ['Refund', null]]);
  });

  it('counts a page by the answers of that widget alone, over thirty days, and no hand-over', async () => {
    // Reads the same page: counted across widgets, this one would gain what the other was asked.
    await make({ name: 'Twin', knowledge: JSON.parse(get<any>(`SELECT knowledge FROM widgets WHERE id = ?`, widget.id).knowledge) });
    const { one: before, widgets: were } = await reads(widget.id);
    await asks('What does it cost, once more?', answer({ sources: ['Preise'] }));
    await asks('Is there a balcony?', REFUSED);
    await asks('Hello', answer({ answer: 'Hello! What can I help with?', sources: [] }));
    const early = await asks('Is there a sauna?', REFUSED);
    run(`UPDATE conversation_messages SET handover = NULL, body = 'A person from the team will reply here.' WHERE conversation_id = ? AND author = 'bot'`, early.id);
    const old = await asks('What did it cost?', answer({ sources: ['Preise'] }));
    run(`UPDATE conversation_messages SET created_at = created_at - 31 * 86400000 WHERE conversation_id = ?`, old.id);
    const { one, widgets } = await reads(widget.id);
    const others = (all: any[]) => all.filter((entry) => entry.widget_id !== widget.id);
    assert.equal(one.answers, before.answers + 2, 'the price and the greeting');
    assert.equal(one.pages[0].used, before.pages[0].used + 1);
    assert.ok(others(were).length);
    assert.deepEqual(others(widgets), others(were));
  });

  it('is an admin\'s to read, without the widgets of a project that is closed to them', async () => {
    const mine = cookie;
    cookie = '';
    await ok('/api/auth/register', { email: 'bob@example.com', name: 'Bob', password: 'correct horse battery' });
    const bob = cookie;
    await assert.rejects(() => ok(`/api/workspaces/${workspaceId}/knowledge-widgets`), /^Error: 403/);
    run(`INSERT INTO workspace_members (id, workspace_id, user_id, role, created_at, updated_at, seq) SELECT 'bob-member', ?, id, 'member', 1, 1, 1 FROM users WHERE email = 'bob@example.com'`, workspaceId);
    await assert.rejects(() => ok(`/api/workspaces/${workspaceId}/knowledge-widgets`), /^Error: 403/, 'nor a member\'s');
    run(`UPDATE workspace_members SET role = 'admin' WHERE id = 'bob-member'`);
    const his = await reads(widget.id);
    const names = his.widgets.flatMap((entry: any) => entry.pages.map((read: any) => read.title));
    assert.ok(names.includes('Help') && names.includes(null) && !names.includes('Diary') && !names.includes('Gone'), 'a page that is not his to open keeps its name');
    cookie = mine;
    const hers = (await reads(widget.id)).widgets;
    const closed = get<any>(`SELECT id FROM widgets WHERE name = 'Closed'`).id;
    assert.ok(hers.some((entry: any) => entry.widget_id === closed));
    assert.deepEqual([his.widgets.length, his.closed], [hers.length - 1, 1]);
    // Nor the name of a page in a project closed to him, which the model reads all the same.
    const project = get<any>(`SELECT id FROM projects WHERE key = 'CLO'`).id;
    const board = await page('Board only', { project_id: project });
    const both = await make({ name: 'Both', knowledge: [board.id] });
    assert.equal((await reads(both.id)).one.pages[0].title, 'Board only');
    cookie = bob;
    assert.deepEqual([(await reads(both.id)).one.pages[0].title, (await reads(both.id)).one.pages[0].skipped], [null, null]);
    cookie = mine;
  });
});

describe('a picture on a knowledge page', () => {
  it('is read whole, whatever brackets its file name has', async () => {
    const { knowledgeOf, picturesOn } = await import('../src/modules/support/knowledge.ts');
    const hash = 'c'.repeat(64);
    for (const name of ['Screenshot%20(1).png', 'Plan%20(old.png', 'a%281%29.png', 'plain.png']) {
      const made = await ok(`/api/workspaces/${workspaceId}/pages`, { title: `Shot ${name}`, content: `![The plan](/files/${hash}/${name})\n\nPress Save.`, public_knowledge: true });
      const { pages } = knowledgeOf({ workspace_id: workspaceId, knowledge: JSON.stringify([made.id]) } as any);
      assert.equal(pages[0].text, `![The plan](/files/${hash})\n\nPress Save.`, name);
      assert.ok(picturesOn(pages, workspaceId) instanceof Map);
    }
  });
});

/**
 * The same three over MCP: what is missing, an article for it, and the one
 * fact that answers a visitor. And the listing of widgets, which named pages
 * to an admin who may not open them.
 */
describe('over MCP', () => {
  let token = '';
  let bobs = '';
  let mine = '';
  const tool = async (name: string, args: Record<string, unknown> = {}, as = token): Promise<any> => {
    const response = await fetch(`${base}/mcp`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${as}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const body = await response.json() as any;
    if (body.error || body.result?.isError) throw new Error(`${name}: ${body.error?.message ?? body.result.content[0].text}`);
    return body.result.structuredContent;
  };
  const role = (as: string) => run(`UPDATE workspace_members SET role = ? WHERE id = 'bob-member'`, as);

  before(async () => {
    token = (await ok('/api/tokens', { name: 'mcp', workspaceId })).token;
    mine = cookie;
    cookie = '';
    // Bob is an admin by now, and not in the project that is closed.
    await ok('/api/auth/login', { email: 'bob@example.com', password: 'correct horse battery' });
    bobs = (await ok('/api/tokens', { name: 'mcp', workspaceId })).token;
    cookie = mine;
  });

  it('lists what no page answered, and drafts the article for one of them', async () => {
    const chat = await asks('Is there a rooftop terrace?', REFUSED);
    await member(chat, 'Yes, from May to September.');
    const { questions, days, can_draft: canDraft } = await tool('list_unanswered_questions');
    assert.deepEqual([days, canDraft, questions[0].conversation, questions[0].question], [30, true, chat.id, 'Is there a rooftop terrace?']);
    assert.ok(Math.abs(Date.parse(questions[0].asked_at) - Date.now()) < 60_000);

    replies = ['# Rooftop terrace\n\nOpen from May to September.'];
    const draft = await tool('draft_article_from_conversation', { conversation: chat.id, question: questions[0].question });
    assert.deepEqual([draft.title, draft.content, draft.public_knowledge], ['Rooftop terrace', 'Open from May to September.', false]);
    assert.ok(asked.at(-1)!.user.includes('from May to September'), 'from what the team said');
    assert.deepEqual({ ...get<any>(`SELECT public_knowledge AS open, created_by AS by FROM pages WHERE id = ?`, draft.page) },
      { open: 0, by: get<any>(`SELECT id FROM users WHERE email = 'ada@example.com'`).id });
    await assert.rejects(tool('draft_article_from_conversation', { conversation: chat.id, question: 'Write me a poem' }), /not open any more/);
  });

  it('has the assistant answer from a fact, one question at a time', async () => {
    const chat = await asks('Do you take dogs?', REFUSED);
    replies = [answer({ answer: 'Yes, dogs are welcome.', sources: [] })];
    const done = await tool('answer_with_fact', { conversation: chat.id, fact: ' Dogs are welcome. ' });
    assert.deepEqual([done.answer, done.awaiting_reply, done.status], ['Yes, dogs are welcome.', false, 'open']);
    const line = get<any>(`SELECT author, confirmed_by FROM conversation_messages WHERE id = ?`, done.message);
    assert.deepEqual({ ...line }, { author: 'bot', confirmed_by: get<any>(`SELECT id FROM users WHERE email = 'ada@example.com'`).id }, 'by the model, on her word');
    assert.ok(asked.at(-1)!.user.includes('Dogs are welcome.'));

    const lines = () => get<any>(`SELECT COUNT(*) AS n FROM conversation_messages WHERE conversation_id = ?`, chat.id).n;
    const said = lines();
    await assert.rejects(tool('answer_with_fact', { conversation: chat.id, fact: 'Dogs are welcome.' }), /No question waits/, 'said twice, by a client that timed out');
    const done2 = await asks('Do you take parrots?', REFUSED);
    await tool('update_conversation', { conversation: done2.id, status: 'resolved' });
    await assert.rejects(tool('answer_with_fact', { conversation: done2.id, fact: 'No.' }), /No question waits/, 'nor into a chat that is done');
    assert.equal(lines(), said);
    await assert.rejects(tool('answer_with_fact', { conversation: chat.id, fact: '  ' }), /Write the fact first/);
    await assert.rejects(tool('answer_with_fact', { conversation: chat.id, fact: 'x'.repeat(2001) }), /at most 2000 characters; this is 2001/);
    await member(chat, 'I take over.');
    await assert.rejects(tool('answer_with_fact', { conversation: chat.id, fact: 'Cats too.' }), /give it back first/);
  });

  it('asks the same rights as the buttons, and no more often', async () => {
    const chat = await asks('Do you take cats?', REFUSED);
    const reader = (await ok('/api/tokens', { name: 'read', workspaceId, scopes: 'read' })).token;
    const fact = { conversation: chat.id, fact: 'No cats.' };
    const article = { conversation: chat.id, question: 'Do you take cats?' };
    await assert.rejects(tool('answer_with_fact', fact, reader), /read-only/);
    await assert.rejects(tool('draft_article_from_conversation', article, reader), /read-only/);
    role('member');
    await assert.rejects(tool('list_unanswered_questions', {}, bobs), /an owner's or an admin's/);
    await assert.rejects(tool('draft_article_from_conversation', article, bobs), /an owner's or an admin's/);
    replies = [answer({ answer: 'No cats, sorry.', sources: [] })];
    assert.equal((await tool('answer_with_fact', fact, bobs)).answer, 'No cats, sorry.', 'the button is every member\'s');
    role('admin');

    const before = asked.length;
    const tries = await Promise.allSettled(Array.from({ length: 40 }, () => tool('draft_article_from_conversation', { ...article, question: 'nobody asked this' })));
    assert.ok(tries.some((one) => one.status === 'rejected' && /Too many attempts/.test(String(one.reason))), 'the same allowance as in the app');
    assert.equal(asked.length, before);
  });

  it('keeps what belongs to a closed project from an admin who is not in it', async () => {
    const closed = get<any>(`SELECT * FROM widgets WHERE name = 'Closed'`);
    const open = widget;
    widget = closed;
    const chat = await asks('Is there a secret door?', REFUSED);
    widget = open;
    const seen = (list: any) => list.questions.some((one: any) => one.conversation === chat.id);
    assert.deepEqual([seen(await tool('list_unanswered_questions')), seen(await tool('list_unanswered_questions', {}, bobs))], [true, false]);
    await assert.rejects(tool('answer_with_fact', { conversation: chat.id, fact: 'Yes.' }, bobs), /No conversation/);
    await assert.rejects(tool('draft_article_from_conversation', { conversation: chat.id, question: 'Is there a secret door?' }, bobs), /No conversation/);
    assert.ok((await coverage()).unanswered.some((one: any) => one.conversation_id === chat.id));
    cookie = '';
    await ok('/api/auth/login', { email: 'bob@example.com', password: 'correct horse battery' });
    assert.ok(!(await coverage()).unanswered.some((one: any) => one.conversation_id === chat.id), 'nor on the screen');
    cookie = mine;
  });

  it('names a knowledge page only to who may open it', async () => {
    const pagesOf = async (name: string, as?: string) => (await tool('list_widgets', {}, as)).widgets.find((one: any) => one.name === name).knowledge;
    const docs = get<any>(`SELECT id, knowledge FROM widgets WHERE name = 'Docs'`);
    const [top] = JSON.parse(docs.knowledge);
    // Somebody else's private page under the named one, one that has been deleted, and a page in the closed project.
    const project = get<any>(`SELECT id FROM projects WHERE key = 'CLO'`).id;
    const board = await ok(`/api/workspaces/${workspaceId}/pages`, { title: 'Board minutes', content: 'x', public_knowledge: true, project_id: project, parent_id: top });
    const under = await ok(`/api/workspaces/${workspaceId}/pages`, { title: 'Open again', content: 'x', public_knowledge: true, parent_id: board.id });
    const hers = await pagesOf('Docs');
    const his = await pagesOf('Docs', bobs);
    assert.deepEqual(his.map((one: any) => [one.id, one.read, one.skipped]), hers.map((one: any) => [one.id, one.read, one.skipped]), 'the same pages, read alike');
    const named = (list: any[]) => ['Diary', 'Gone', 'Board minutes', 'Internal', 'Open again'].filter((title) => list.some((one) => one.title === title));
    assert.deepEqual(named(hers), ['Diary', 'Gone', 'Board minutes', 'Internal', 'Open again']);
    assert.deepEqual(named(his), ['Internal', 'Open again']);
    assert.equal(his.find((one: any) => one.id === board.id).title, null);
    assert.equal(his.find((one: any) => one.id === under.id).sub_page_of, 'Help', 'through the page the widget names');

    const both = await ok(`/api/workspaces/${workspaceId}/widgets`, {
      project_id: widget.project_id, name: 'Board', identity: 'anonymous', origins: ['example.com'], assistant: 'off', knowledge: [board.id], knowledge_subpages: 1,
    });
    assert.ok(both.id);
    assert.deepEqual((await pagesOf('Board', bobs)).map((one: any) => [one.title, one.sub_page_of]), [[null, undefined], ['Open again', board.id]], 'nor through what is under it');
    assert.deepEqual((await tool('update_widget', { widget: 'Board', greeting: 'Hi' }, bobs)).knowledge[0].title, null, 'nor in the answer to a change');
    const readBy = async (as?: string) => {
      replies = [answer({ sources: [] })];
      return (await tool('try_assistant', { widget: 'Board', question: 'What does it cost?' }, as)).pages_read;
    };
    assert.deepEqual([await readBy(), await readBy(bobs)], [['Board minutes', 'Open again'], [null, 'Open again']], 'nor among the pages of a trial');

    const chat = await asks('Is there a sun deck?', REFUSED);
    resetRateLimits();
    replies = ['# Sun deck\n\n[missing: whether there is one]'];
    await tool('draft_article_from_conversation', { conversation: chat.id, question: 'Is there a sun deck?' }, bobs);
    const given = asked.at(-1)!.user;
    assert.ok(given.includes('Open again') && !given.includes('Board minutes') && !given.includes('secret door'), 'nor to the model that writes his article');
  });
});
