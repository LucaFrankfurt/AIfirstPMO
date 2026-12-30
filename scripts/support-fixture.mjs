/**
 * The setup the browser checks need before a support screen exists at all.
 *
 * A seeded workspace has support switched off, so `/support` is a screen that
 * says so and nothing else — and the inbox, the widget settings and the
 * visitor's window would all go unrendered by every check. The mail fixture
 * says the rest of this better; see `mail-fixture.mjs`.
 *
 * Idempotent, like that one: the walkthrough may already have left the switch
 * on and a widget behind.
 */
import { createServer } from 'node:http';

/**
 * Switch support on, leave an anonymous widget, and a conversation in it with
 * one line from a visitor. Returns the widget's and the conversation's ids.
 *
 * The conversation is opened the way a visitor opens one — through the
 * widget's own routes — because nothing else can make one: a member is not
 * allowed to.
 */
export async function switchOnSupport(page) {
  return page.evaluate(async () => {
    const json = { 'content-type': 'application/json' };
    const session = await (await fetch('/api/session')).json();
    const workspace = session.workspaces[0].id;
    await fetch(`/api/workspaces/${workspace}`, { method: 'PATCH', headers: json, body: JSON.stringify({ features: { support: true } }) });

    const widgets = await (await fetch(`/api/workspaces/${workspace}/widgets`)).json();
    let widget = (Array.isArray(widgets) ? widgets : []).find((row) => row.identity === 'anonymous');
    if (!widget) {
      const projects = await (await fetch(`/api/workspaces/${workspace}/projects`)).json();
      const project = (projects.projects ?? projects)[0];
      widget = await (await fetch(`/api/workspaces/${workspace}/widgets`, {
        method: 'POST',
        headers: json,
        body: JSON.stringify({
          project_id: project.id,
          name: 'Website visitors',
          identity: 'anonymous',
          origins: ['example.com'],
          greeting: 'Hi! How can we help?',
        }),
      })).json();
    }

    const conversations = await (await fetch(`/api/workspaces/${workspace}/conversations`)).json();
    let conversation = (Array.isArray(conversations) ? conversations : []).find((row) => row.widget_id === widget.id);
    if (!conversation) {
      const opened = await (await fetch(`/w/${widget.id}/session`, {
        method: 'POST',
        headers: json,
        body: JSON.stringify({ name: 'Grace Visitor', email: 'grace@example.com' }),
      })).json();
      await fetch(`/w/${widget.id}/messages`, {
        method: 'POST',
        headers: { ...json, 'x-widget-session': opened.session },
        body: JSON.stringify({ body: 'Hello — is there a way to export my invoices as a spreadsheet?' }),
      });
      conversation = opened.conversation;
    }
    return { widgetId: widget.id, conversationId: conversation.id };
  });
}

/**
 * A widget with a small knowledge base under it, for the screen that draws
 * one: a page that brings two, one of which brings a third, and one nobody
 * marked for visitors. Signed, so that `switchOnSupport` goes on finding its
 * own. Idempotent, by its name. Returns its id.
 */
export async function switchOnKnowledge(page) {
  await switchOnSupport(page);
  return page.evaluate(async () => {
    const send = async (path, body) => {
      const answer = await fetch(path, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!answer.ok) throw new Error(`${path} answered ${answer.status}`);
      return answer.json();
    };
    const at = `/api/workspaces/${(await send('/api/session')).workspaces[0].id}`;
    const there = (await send(`${at}/widgets`)).find((row) => row.name === 'Help centre');
    if (there) return there.id;
    const write = (title, more = {}) => send(`${at}/pages`, { title, content: `${title}, in a sentence.`, public_knowledge: true, ...more });
    const top = await write('Help for customers');
    const billing = await write('Paying and invoices', { parent_id: top.id });
    await write('A refund step by step', { parent_id: billing.id });
    await write('What we never tell a customer', { parent_id: top.id, public_knowledge: false });
    const projects = await send(`${at}/projects`);
    return (await send(`${at}/widgets`, {
      project_id: (projects.projects ?? projects)[0].id, name: 'Help centre', identity: 'signed', origins: ['example.com'], assistant: 'suggest',
      knowledge: [top.id], knowledge_subpages: 1, assistant_style: 'Say du in German.', app_screens: [{ name: 'Staff', path: '/staff' }],
      terms: { de: { Staff: 'Mitarbeiter' } }, context_fields: [{ key: 'plan', label: 'Plan' }],
    })).id;
  });
}

/**
 * A widget whose assistant answers, and the model behind it.
 *
 * The model is a server of our own that the instance is told is Anthropic's,
 * in its settings, for as long as a step runs. There and not by answering the
 * window's requests in the browser: what a visitor taps, rates and presses is
 * kept by the server and read in the inbox, and a window that is told
 * everything by the test shows neither. `replies` is what it says, one for
 * each question, in order; past the last it says nothing, which hands over.
 *
 * `close` takes all of it back: an instance with no model is what a later step
 * is about.
 */
export async function switchOnAssistant(page, replies, options = {}) {
  const model = createServer((request, response) => {
    request.resume();
    const text = JSON.stringify({ sources: ['Prices'], handover: false, person: false, suggestions: [], ...replies.shift() });
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text }] }));
  });
  // `unref`, so that a setup which fails half-way does not keep the script from ending.
  await new Promise((done) => model.unref().listen(0, '127.0.0.1', done));
  const settings = {
    KOLIBRI_AI_PROVIDER: 'anthropic', KOLIBRI_AI_API_KEY: 'nobody', KOLIBRI_AI_BASE_URL: `http://127.0.0.1:${model.address().port}`,
  };
  const made = await page.evaluate(async ({ settings, options }) => {
    const send = async (path, body, method = 'POST') => {
      const answer = await fetch(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!answer.ok) throw new Error(`${method} ${path} answered ${answer.status}`);
      return answer.json();
    };
    const { id: workspace, features } = (await (await fetch('/api/session')).json()).workspaces[0];
    await send('/api/instance/settings', { settings });
    await send(`/api/workspaces/${workspace}`, { features: { support: true, ai: true } }, 'PATCH');
    const projects = await (await fetch(`/api/workspaces/${workspace}/projects`)).json();
    const prices = await send(`/api/workspaces/${workspace}/pages`, { title: 'Prices', content: 'The shop plan costs 29 EUR a month.', public_knowledge: true });
    const widget = await send(`/api/workspaces/${workspace}/widgets`, {
      project_id: (projects.projects ?? projects)[0].id, name: 'Answers first', identity: 'anonymous', origins: ['example.com'],
      assistant: 'answer', assistant_budget: 100, knowledge: [prices.id], ...options,
    });
    return { workspace, ai: !!features?.ai, pageId: prices.id, widgetId: widget.id };
  }, { settings, options });
  return {
    widgetId: made.widgetId,
    close: async () => {
      await page.evaluate(async ({ workspace, ai, pageId, widgetId, settings }) => {
        const json = { 'content-type': 'application/json' };
        await fetch(`/api/widgets/${widgetId}`, { method: 'DELETE' });
        await fetch(`/api/pages/${pageId}`, { method: 'DELETE' });
        await fetch(`/api/workspaces/${workspace}`, { method: 'PATCH', headers: json, body: JSON.stringify({ features: { ai } }) });
        await fetch('/api/instance/settings', { method: 'POST', headers: json, body: JSON.stringify({ settings }) });
      }, { ...made, settings: Object.fromEntries(Object.keys(settings).map((key) => [key, null])) });
      model.close();
    },
  };
}
