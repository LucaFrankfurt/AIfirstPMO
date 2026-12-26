/** What a private project is called, and that there is one, by way of the new doors. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ada, all, api, get, guest, lin, max, patch, place, project, pull, raw, read, rule, run, task, template, told } from './rules-kit.ts';
import { tokenOf, tool } from './doors-kit.ts';

const lead = async (...ps: { id: string }[]) => { for (const p of ps) await api(ada, `/api/projects/${p.id}`, { lead_id: ada.id }, 'PATCH'); };

describe('the name of a private project', () => {
  it('is not told to an assistant whose new task a rule has carried off into it', async () => {
    const secret = await project({ visibility: 'private', name: 'Merger with Contoso' });
    const open = await project();
    await lead(secret, open);
    await rule(open, { when: { on: 'created' }, then: [{ do: 'move', project: secret.id }] });
    const answer = await tool(await tokenOf(lin), 'create_task', { project: open.id, title: 'A thing' });
    assert.ok(!JSON.stringify(answer).includes('Contoso'), JSON.stringify({ state: answer.state, project_id: answer.project_id, note: answer.note, refused: answer.refused }));
  });

  it('nor to one that changes a task, or makes one of a mail or a point on an agenda', async () => {
    await api(ada, `/api/workspaces/${place.ws}`, { features: { meetings: true } }, 'PATCH');
    const [secret, open] = [await project({ visibility: 'private' }), await project()];
    const hearing = await api(ada, `/api/workspaces/${place.ws}/states`, { project_id: secret.id, name: 'Dismissal hearing', group_key: 'started' });
    const into = [{ do: 'move', project: secret.id, state: hearing.id }, { do: 'assign', how: 'add', who: [{ kind: 'user', ref: ada.id }] }];
    await rule(open, { when: { on: 'changed', field: 'priority' }, then: into });
    await rule(open, { when: { on: 'created' }, if: [{ priority: ['high'] }], then: into });
    const field = await api(ada, `/api/workspaces/${place.ws}/fields`, { project_id: open.id, name: 'Customer', kind: 'text' });
    const [token, card] = [await tokenOf(lin), await task(open, {}, lin)];
    const meeting = await api(lin, `/api/workspaces/${place.ws}/meetings`, { title: 'Weekly' });
    const point = await api(lin, `/api/workspaces/${place.ws}/agenda-items`, { meeting_id: meeting.id, title: 'Desks', projects: [open.id] });
    const note = 'It is saved. A rule has taken it somewhere you cannot open.';
    const changed = await tool(token, 'update_task', { task: card.identifier, priority: 'low', fields: { [field.name]: 'ACME' } });
    assert.deepEqual(changed, { id: card.id, identifier: card.identifier, note: `${note} Its fields were not set.` });
    const filed = await tool(token, 'create_task_from_agenda_item', { item: point.id, priority: 'high' });
    assert.deepEqual(filed, { id: filed.id, identifier: filed.identifier, note });
    // And no more over REST.
    const second = await task(open, {}, lin);
    assert.deepEqual(await patch(second.id, { priority: 'low' }, lin), { id: second.id, workspace_id: place.ws, identifier: second.identifier });
    assert.equal(read(second.id).state_id, hearing.id);
  });

  it('is not written on a rule everybody reads, once the project is deleted', async () => {
    const secret = await project({ visibility: 'private', name: 'Merger with Fabrikam' });
    const open = await project();
    const made = await rule(open, { when: { on: 'entered', states: [open.states.Done] }, then: [{ do: 'move', project: secret.id }] });
    await api(ada, `/api/projects/${secret.id}`, undefined, 'DELETE');
    const [seen] = (await pull(lin)).automation.filter((entry: any) => entry.id === made.id);
    assert.ok(!JSON.stringify(seen).includes('Fabrikam'), `paused_reason reads ${JSON.stringify(seen.paused_reason)}`);
  });

  it('nor a column of it, when that is deleted', async () => {
    const secret = await project({ visibility: 'private' });
    const open = await project();
    const column = await api(ada, `/api/workspaces/${place.ws}/states`, { project_id: secret.id, name: 'Dismissals signed', group_key: 'started', sort_order: 'z' });
    const made = await rule(open, { when: { on: 'entered', states: [open.states.Done] }, then: [{ do: 'move', project: secret.id, state: column.id }] });
    const before = JSON.stringify((await pull(lin)).automation.filter((entry: any) => entry.id === made.id)).includes('Dismissals');
    await api(ada, `/api/states/${column.id}`, undefined, 'DELETE');
    const [seen] = (await pull(lin)).automation.filter((entry: any) => entry.id === made.id);
    assert.deepEqual([before, JSON.stringify(seen).includes('Dismissals')], [false, false], `paused_reason reads ${JSON.stringify(seen.paused_reason)}`);
  });
});

describe('that there is a private project', () => {
  it('is not said by the definition of a rule that files a template into it', async () => {
    const secret = await project({ visibility: 'private' });
    const open = await project();
    const made = await template({ project_id: open.id, title: 'Check', target_project_id: secret.id });
    const filed = await rule(open, { when: { on: 'created' }, then: [{ do: 'file', template: made.id, who: [{ kind: 'lead' }] }] });
    const changes = await pull(lin);
    const inTemplate = JSON.stringify(changes.template.filter((entry: any) => entry.id === made.id)).includes(secret.id);
    const inRule = JSON.stringify(changes.automation.filter((entry: any) => entry.id === filed.id)).includes(secret.id);
    assert.deepEqual({ inTemplate, inRule }, { inTemplate: false, inRule: false });
  });

  it('nor by what that rule said before, nor by the file its project is written into', async () => {
    const [secret, open] = [await project({ visibility: 'private' }), await project()];
    const made = await template({ project_id: open.id, title: 'Check', target_project_id: secret.id });
    const mine = await rule(open, { when: { on: 'created' }, then: [{ do: 'file', template: made.id, who: [{ kind: 'creator' }] }] });
    const handed = async (who: any) => [await api(who, `/api/rules/${mine.id}/versions`), await api(who, `/api/workspaces/${place.ws}/projects/${open.id}/export`)];
    const [versions, file] = await handed(lin);
    for (const one of [versions, file]) assert.ok(!JSON.stringify(one).includes(secret.id));
    assert.equal(JSON.parse(versions[0].snapshot.definition).then[0].template, made.id);
    assert.deepEqual([file.templates.length, file.automations.length], [1, 1]);
    // Somebody who is in both takes along where it files, as they did.
    assert.equal((await handed(ada))[1].templates[0].target_project_id, secret.id);
  });

  it('is not told by which templates a filter on their target finds', async () => {
    const secret = await project({ visibility: 'private' });
    const a = await template({ project_id: null, name: 'plain' });
    const b = await template({ project_id: null, name: 'into secret', target_project_id: secret.id });
    const list = async (query: string) => (await api(lin, `/api/workspaces/${place.ws}/templates?${query}`)).map((entry: any) => entry.id);
    const shown = await api(lin, `/api/templates/${b.id}`);
    assert.equal(shown.target_project_id, null, 'the row says it files nowhere in particular');
    const nowhere = await list('target_project_id=null&limit=1000');
    assert.deepEqual([nowhere.includes(a.id), nowhere.includes(b.id)], [true, true], 'and the filter says otherwise');
  });

  it('is not said by a task whose date moved because of one in it', async () => {
    const secret = await project({ visibility: 'private', key: 'LAYOFF' });
    const open = await project();
    const blocker = await task(secret, { start_date: '2027-01-04', due_date: '2027-01-05', title: 'hidden' });
    const mine = await task(open, { start_date: '2027-01-06', due_date: '2027-01-07', assignees: [lin.id] });
    await api(ada, `/api/workspaces/${place.ws}/relations`, { task_id: blocker.id, related_task_id: mine.id, kind: 'blocks' });
    const relations = JSON.stringify((await pull(lin)).relation ?? []).includes(blocker.id);
    await patch(blocker.id, { due_date: '2027-01-20' });
    const trail = JSON.stringify(await api(lin, `/api/tasks/${mine.id}/activity`));
    const notices = JSON.stringify(told(lin, 'date_moved'));
    assert.deepEqual({ relations, trail: trail.includes(blocker.identifier) || trail.includes(blocker.id), notice: notices.includes(blocker.identifier) },
      { relations: false, trail: false, notice: false }, `${blocker.identifier}: ${notices.slice(0, 400)}`);
  });

  it('is answered like one that does not exist, at the rules’ own doors', async () => {
    const secret = await project({ visibility: 'private' });
    await template({ project_id: secret.id });
    const made = await rule(secret, { when: { on: 'button' }, then: [{ do: 'priority', to: 'low' }] });
    const nowhere = '00000000-0000-4000-8000-000000000000';
    const ask = async (path: (id: string) => string, body?: unknown, method?: string) => {
      const [there, not] = [await raw(lin, path(made.id), body, method), await raw(lin, path(nowhere), body, method)];
      return [there.status, there.body?.message, not.status, not.body?.message];
    };
    const got = {
      runs: await ask((id) => `/api/automations/${id}/runs`),
      press: await ask((id) => `/api/rules/${id}/press`, { task_ids: ['x'] }),
      save: await ask((id) => `/api/rules/${id}`, { name: 'x', project_id: null, definition: {} }, 'PUT'),
      versions: await ask((id) => `/api/rules/${id}/versions`),
    };
    for (const [door, [a, am, b, bm]] of Object.entries(got)) assert.deepEqual([door, a, am], [door, b, bm], JSON.stringify(got, null, 1));
  });
});

describe('a template of a private project', () => {
  it('is not filed, and so read, by somebody who was taken off it', async () => {
    const secret = await project({ visibility: 'private' });
    const open = await project();
    await api(ada, `/api/workspaces/${place.ws}/project-members`, { project_id: secret.id, user_id: max.id, role: 'member' });
    const t = await template({ project_id: secret.id, title: 'Interview', description: 'first text' });
    assert.ok((await pull(max)).template.some((entry: any) => entry.id === t.id), 'Max had it');
    const [membership] = all<any>(`SELECT id FROM project_members WHERE project_id = ? AND user_id = ?`, secret.id, max.id);
    await api(ada, `/api/project-members/${membership.id}`, undefined, 'DELETE');
    await api(ada, `/api/templates/${t.id}`, { description: 'Written after Max left: the salary band is 90k' }, 'PATCH');
    assert.equal((await raw(max, `/api/templates/${t.id}`)).status, 403, 'reading it is refused');
    const overMcp = await tool(await tokenOf(max), 'apply_template', { template: t.id, project: open.id });
    assert.match(String(overMcp.refused), /No template/, 'so is filing it over MCP');
    const answer = await raw(max, `/api/templates/${t.id}/apply`, { project_id: open.id });
    assert.ok(!JSON.stringify(answer.body).includes('90k'), `${answer.status}: ${answer.body.description}`);
  });
});

describe('a rule’s log', () => {
  it('is no more a guest’s to read over MCP than it is over REST', async () => {
    const open = await project();
    const made = await rule(open, { when: { on: 'created' }, then: [{ do: 'priority', to: 'low' }] });
    await task(open, { title: 'Whose work' });
    assert.equal((await raw(guest, `/api/automations/${made.id}/runs`)).status, 403);
    const answer = await tool(await tokenOf(guest), 'get_rule', { rule: made.id });
    assert.deepEqual(answer.runs ?? [], [], JSON.stringify(answer.runs ?? answer));
  });
});

describe('a workspace’s button on work in a private project', () => {
  it('waits to be let in like a rule, and an assistant is told the same at every door', async () => {
    const secret = await project({ visibility: 'private' });
    const made = await rule(null, { when: { on: 'button' }, then: [{ do: 'priority', to: 'low' }] }, { name: 'Calm down' });
    const mine = await task(secret);
    const token = await tokenOf(ada);
    const listed = async () => (await tool(token, 'list_rules', { project: secret.id })).some((entry: any) => entry.name === 'Calm down');
    assert.equal(await listed(), false);
    const tried = await tool(token, 'test_rule', { rule: made.id, task: mine.id });
    const pressed = await tool(token, 'press_button', { button: made.id, tasks: [mine.id] });
    assert.match(tried.why, /lets it in/);
    assert.equal(pressed.results[0].did, 'nothing');
    assert.equal(read(mine.id).priority, 'none');

    // In the app it can be tried all the same, and the answer says what is missing.
    const attempt = await api(ada, `/api/workspaces/${place.ws}/rules/try`, { name: 'x', project_id: null, definition: made.definition, task_id: mine.id });
    assert.deepEqual([attempt.asks, attempt.outcome.detail.changed.map((change: any) => change.to)], [true, ['low']]);
    assert.equal(get<any>(`SELECT rules_let_in FROM projects WHERE id = ?`, secret.id).rules_let_in, '[]', 'and lets nothing in');

    await api(ada, `/api/projects/${secret.id}/let-in`, { rule_id: made.id, allow: true, saved_at: made.saved_at });
    assert.equal(await listed(), true);
    await tool(token, 'press_button', { button: made.id, tasks: [mine.id] });
    assert.equal(read(mine.id).priority, 'low');
  });
});

/**
 * "Layoffs, round two" says something about the project it is a rule of, and a
 * rule that sends a task on leaves its name on a task everybody can open.
 * Whoever cannot open the project is told that it was a rule.
 */
describe('the name of a private project’s rule', () => {
  const NAME = 'Layoffs, round two';
  const inPrivate = async (definition: (open: any, secret: any) => Record<string, unknown>) => {
    const [secret, open] = [await project({ visibility: 'private' }, lin), await project()];
    return { secret, open, made: await rule(secret, definition(open, secret), { name: NAME }, lin) };
  };
  const sendOn = (open: any) => ({ when: { on: 'changed', field: 'priority' }, then: [{ do: 'move', project: open.id }] });

  it('is in the trail and in the change log for its own people, and for nobody else, a rule’s as a button’s', async () => {
    const byRule = await inPrivate(sendOn);
    const byButton = await inPrivate((open) => ({ when: { on: 'button' }, then: [{ do: 'move', project: open.id }] }));
    const cards = [await task(byRule.secret, {}, lin), await task(byButton.secret, {}, lin)];
    await patch(cards[0].id, { priority: 'high' }, lin);
    await api(lin, `/api/rules/${byButton.made.id}/press`, { task_ids: [cards[1].id] });
    for (const [at, { secret, open, made }] of [byRule, byButton].entries()) {
      assert.equal(read(cards[at].id).project_id, open.id);
      const trail = await api(ada, `/api/tasks/${cards[at].id}/activity`);
      const audit = (await api(ada, `/api/workspaces/${place.ws}/audit`)).entries.filter((entry: any) => entry.task_id === cards[at].id);
      for (const lines of [trail, audit]) {
        const line = lines.find((entry: any) => entry.field === 'project_id');
        assert.deepEqual([line.via, line.cause_name, line.old_value, line.new_value], [at ? 'button' : 'rule', null, null, open.id]);
        assert.ok(![NAME, made.id, secret.id].some((secretly) => JSON.stringify(lines).includes(secretly)));
      }
      const own = (await api(lin, `/api/tasks/${cards[at].id}/activity`)).find((entry: any) => entry.field === 'project_id');
      assert.deepEqual([own.cause_name, own.old_value], [NAME, secret.id]);
    }
  });

  it('goes out of the trail with the rule, because nobody can say then whose it was', async () => {
    const { secret, made } = await inPrivate(sendOn);
    const everybodys = await rule(null, { when: { on: 'created' }, if: [{ priority: ['low'] }], then: [{ do: 'set', patch: { estimate: 3 } }] }, { name: 'Small things' });
    const card = await task(secret, {}, lin);
    await patch(card.id, { priority: 'high' }, lin);
    const small = await task(await project(), { priority: 'low' });
    await api(lin, `/api/automations/${made.id}`, undefined, 'DELETE');
    await api(ada, `/api/automations/${everybodys.id}`, undefined, 'DELETE');
    await api(ada, `/api/workspaces/${place.ws}/trash/empty`, {});
    assert.equal(all(`SELECT 1 FROM automations WHERE id IN (?, ?)`, made.id, everybodys.id).length, 0);
    const named = async (id: string) => [...new Set((await api(ada, `/api/tasks/${id}/activity`)).filter((entry: any) => entry.via === 'rule').map((entry: any) => entry.cause_name))];
    assert.deepEqual([await named(card.id), await named(small.id)], [[null], ['Small things']]);
  });

  it('is not in a message about a task that is free to start, nor in one the rule itself sends', async () => {
    const { secret, open } = await inPrivate((_open, within) => ({ when: { on: 'changed', field: 'priority' }, then: [{ do: 'move', state: within.states.Done }] }));
    const blocker = await task(secret, { title: 'Sign it' }, lin);
    const waiting = await task(open, { title: 'Order chairs', assignees: [max.id] });
    run(`INSERT INTO task_relations (id, workspace_id, task_id, related_task_id, kind, created_at, updated_at, seq, clocks) VALUES (?, ?, ?, ?, 'blocks', 0, 0, 0, '{}')`, crypto.randomUUID(), place.ws, blocker.id, waiting.id);
    await patch(blocker.id, { priority: 'high' }, lin);
    assert.deepEqual(told(max, 'unblocked').map(({ body }) => body).slice(-1), ['Order chairs · A rule']);

    const second = await inPrivate((to) => ({ ...sendOn(to), then: [...sendOn(to).then, { do: 'tell', who: [{ kind: 'user', ref: max.id }], text: 'Yours: {title}' }, { do: 'comment', text: 'Handed over' }] }));
    const card = await task(second.secret, { title: 'Desk 12' }, lin);
    await patch(card.id, { priority: 'high' }, lin);
    assert.deepEqual(told(max).slice(-1).map(({ title, body }) => [title, body]), [['Yours: Desk 12', 'A rule, set off by Lin']]);
    // Everybody who reads the task reads the comment, so it says that a rule wrote it and not which.
    assert.equal(get<any>(`SELECT rule_name FROM comments WHERE task_id = ?`, card.id).rule_name, '');
  });

  it('is not sent to a receiver an administrator outside has set up, nor is the column it came from', async () => {
    const hook = await api(ada, `/api/workspaces/${place.ws}/webhooks`, { name: 'n8n', url: 'https://kolibri.invalid/x', events: 'task.updated,task.moved' });
    const { secret, open } = await inPrivate(sendOn);
    const hearing = await api(lin, `/api/workspaces/${place.ws}/states`, { project_id: secret.id, name: 'Dismissal hearing', group_key: 'started' });
    const card = await task(secret, { state_id: hearing.id }, lin);
    await patch(card.id, { priority: 'high' }, lin);
    assert.equal(read(card.id).project_id, open.id);
    const sent = all<any>(`SELECT event, body FROM webhook_deliveries WHERE webhook_id = ? ORDER BY rowid`, hook.id).map(({ event, body }) => ({ event, data: JSON.parse(body).data }));
    assert.deepEqual(sent.map(({ event, data }) => [event, data.cause, data.from]), [
      ['task.updated', { door: 'rule', name: null }, undefined], ['task.moved', { door: 'rule', name: null }, null],
    ]);
    await api(ada, `/api/webhooks/${hook.id}`, { enabled: 0 }, 'PATCH');
  });
});

describe('a KPI of several projects', () => {
  /** Ada runs the workspace and is in one of its two private projects; Max runs it too and is in none. */
  it('names to a receiver only the ones its administrator is in, and its log nothing to one who is in none', async () => {
    await api(ada, `/api/workspaces/${place.ws}/members/${max.id}`, { role: 'admin' }, 'PATCH');
    await api(ada, `/api/workspaces/${place.ws}`, { features: { kpi: true } }, 'PATCH');
    const [mine, theirs] = [await project({ visibility: 'private' }), await project({ visibility: 'private' }, lin)];
    const hook = await api(ada, `/api/workspaces/${place.ws}/webhooks`, { name: 'n8n', url: 'https://kolibri.invalid/x', events: 'kpi.missed' });
    const wide = await rule(null, { when: { on: 'moment', moment: 'kpi_missed' }, then: [{ do: 'send', hook: hook.id, text: 'Behind: {title}' }] });
    for (const [who, one] of [[ada, mine], [lin, theirs]] as const) await api(who, `/api/projects/${one.id}/let-in`, { rule_id: wide.id, allow: true, saved_at: wide.saved_at });
    const kpi = await api(ada, `/api/workspaces/${place.ws}/kpis`, { name: 'Notice given', project_id: mine.id, unit: 'percent', baseline: 90, cadence: 'yearly' });
    run(`UPDATE kpis SET project_id = NULL, projects = ? WHERE id = ?`, JSON.stringify([mine.id, theirs.id]), kpi.id);
    await api(ada, `/api/workspaces/${place.ws}/kpi-targets`, { kpi_id: kpi.id, value: 99 });
    await api(ada, `/api/workspaces/${place.ws}/kpi-readings`, { kpi_id: kpi.id, value: 95, measured_on: new Date().toISOString().slice(0, 10) });

    const said = all<any>(`SELECT event, body FROM webhook_deliveries WHERE webhook_id = ? ORDER BY event`, hook.id).map(({ event, body }) => [event, JSON.parse(body).data.project_ids]);
    assert.deepEqual(said, [['kpi.missed', [mine.id]], ['rule.sent', undefined]]);
    const log = async (who: any) => (await api(who, `/api/webhooks/${hook.id}/deliveries`)).deliveries.map(({ subject }: any) => subject);
    assert.deepEqual(await log(ada), ['Notice given', 'Notice given']);
    assert.deepEqual(await log(max), [null, null]);

    // And it takes both to have the connection sent more, or somewhere else.
    await api(max, `/api/webhooks/${hook.id}`, { url: 'https://kolibri.invalid/max', events: '' }, 'PATCH');
    run(`UPDATE kpis SET standing = 'fine', standing_told_at = NULL WHERE id = ?`, kpi.id);
    await api(ada, `/api/workspaces/${place.ws}/kpi-readings`, { kpi_id: kpi.id, value: 94, measured_on: new Date().toISOString().slice(0, 10) });
    assert.equal(all(`SELECT 1 FROM webhook_deliveries WHERE webhook_id = ?`, hook.id).length, 2);
    await api(ada, `/api/workspaces/${place.ws}/members/${max.id}`, { role: 'member' }, 'PATCH');
  });
});
