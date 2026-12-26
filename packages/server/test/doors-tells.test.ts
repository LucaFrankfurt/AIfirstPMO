/** What a private project is called, and that there is one, by way of the new doors. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ada, all, api, get, guest, lin, max, patch, place, project, pull, raw, read, rule, task, template, told } from './rules-kit.ts';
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
