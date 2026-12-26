/**
 * What nobody learns or changes by way of a rule.
 *
 * Each of these was possible in the first version of this engine, found by
 * somebody who went looking. A rule runs on work its author may never have
 * opened, uses templates others may change, is pressed by people with fewer
 * rights and writes a log everybody can read: every case here is one of those
 * doors, and the letters are what the review called them.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Clock } from '@kolibri/shared';
import { ada, all, api, count, DAY, get, guest, input, lin, max, patch, place, project, pull, raw, read, row, rule, run, runs, task, template, told } from './rules-kit.ts';

const priority = [{ do: 'priority', to: 'low' }];

describe('templates', () => {
  it('A1 a rule let into a private project cannot be redirected by editing its template', async () => {
    const secret = await project({ visibility: 'private' });
    const open = await project();
    const mine = await template({ project_id: null, title: 'Check' }, lin);
    const made = await rule(null, { when: { on: 'created' }, then: [{ do: 'file', template: mine.id, who: [{ kind: 'lead' }] }] }, {}, lin);
    await api(ada, `/api/projects/${secret.id}`, { lead_id: ada.id }, 'PATCH');
    await api(ada, `/api/projects/${open.id}`, { lead_id: ada.id }, 'PATCH');
    await api(ada, `/api/projects/${secret.id}/let-in`, { rule_id: made.id, allow: true, saved_at: made.saved_at });
    // Lin, who is not in the project, changes the template and not the rule.
    await api(lin, `/api/templates/${mine.id}`, { title: 'Seen: {title}', target_project_id: open.id }, 'PATCH');
    await task(secret, { title: 'Terminate the contract' });
    const seen = (await api(lin, `/api/workspaces/${place.ws}/tasks?project_id=${open.id}`)).map((entry: any) => entry.title);
    assert.deepEqual(seen.filter((title: string) => /Terminate/.test(title)), []);
  });

  it('A2 nor a private project’s own rule that uses a workspace template', async () => {
    const secret = await project({ visibility: 'private' });
    const open = await project();
    for (const p of [secret, open]) await api(ada, `/api/projects/${p.id}`, { lead_id: ada.id }, 'PATCH');
    const mine = await template({ project_id: null, title: 'Check' }, lin);
    await rule(secret, { when: { on: 'created' }, then: [{ do: 'file', template: mine.id, who: [{ kind: 'lead' }] }] });
    await api(lin, `/api/templates/${mine.id}`, { title: 'Seen: {title}', target_project_id: open.id }, 'PATCH');
    await task(secret, { title: 'Fire somebody' });
    const seen = (await api(lin, `/api/workspaces/${place.ws}/tasks?project_id=${open.id}`)).map((entry: any) => entry.title);
    assert.deepEqual(seen.filter((title: string) => /Fire/.test(title)), []);
  });

  it('and neither has its words changed, where they would leave the private project', async () => {
    const [secret, open] = [await project({ visibility: 'private' }), await project()];
    for (const p of [secret, open]) await api(ada, `/api/projects/${p.id}`, { lead_id: ada.id }, 'PATCH');
    const count = await template({ project_id: null, title: 'One more was started', target_project_id: open.id }, lin);
    const files = { when: { on: 'created' }, then: [{ do: 'file', template: count.id, who: [{ kind: 'lead' }] }] };
    const wide = await rule(null, files, { name: 'Count' }, lin);
    await api(ada, `/api/projects/${secret.id}/let-in`, { rule_id: wide.id, allow: true, saved_at: wide.saved_at });
    const own = await rule(secret, files, { name: 'Count here' });
    const filed = () => all<any>(`SELECT title FROM tasks WHERE project_id = ? AND rule_id IS NOT NULL ORDER BY number`, open.id).map((entry) => entry.title);
    await task(secret, { title: 'First' });
    assert.deepEqual(filed(), ['One more was started', 'One more was started']);

    await api(lin, `/api/templates/${count.id}`, { title: '{title}', description: '{url}' }, 'PATCH');
    await task(secret, { title: 'Terminate the contract' });
    assert.equal(filed().length, 2, 'neither the rule that was let in nor the project’s own');
    for (const { id } of [wide, own]) assert.deepEqual(runs(id).at(-1).detail.skipped, [{ index: 0, why: 'template_moved' }]);
    await task(open, { title: 'In the open' });
    assert.deepEqual(filed().slice(2), ['In the open'], 'work everybody can read is filed with the words of today');

    // Somebody inside reads both and saves the rule again.
    await api(ada, `/api/rules/${own.id}`, { ...input(secret, files), base: row(own.id).saved_at }, 'PUT');
    await task(secret, { title: 'Agreed to' });
    assert.deepEqual(filed().slice(3), ['Agreed to']);
  });

  it('a private project words its own templates without saving the rule again', async () => {
    const [secret, open] = [await project({ visibility: 'private' }), await project()];
    for (const p of [secret, open]) await api(ada, `/api/projects/${p.id}`, { lead_id: ada.id }, 'PATCH');
    const mine = await template({ project_id: secret.id, title: 'Count', target_project_id: open.id });
    await rule(secret, { when: { on: 'created' }, then: [{ do: 'file', template: mine.id, who: [{ kind: 'lead' }] }] });
    assert.ok((await raw(lin, `/api/templates/${mine.id}`, { title: '{title}' }, 'PATCH')).status >= 400, 'nobody from outside can');
    await api(ada, `/api/templates/${mine.id}`, { title: 'Count one more' }, 'PATCH');
    await task(secret);
    assert.deepEqual(all<any>(`SELECT title FROM tasks WHERE project_id = ?`, open.id).map((entry) => entry.title), ['Count one more']);
  });

  it('A3 people written into a template are not given work they cannot open', async () => {
    const secret = await project({ visibility: 'private' });
    await api(ada, `/api/projects/${secret.id}`, { lead_id: ada.id }, 'PATCH');
    const mine = await template({ project_id: null, title: 'Check' }, lin);
    await rule(secret, { when: { on: 'created' }, then: [{ do: 'file', template: mine.id, who: [{ kind: 'lead' }] }] });
    await api(lin, `/api/templates/${mine.id}`, { title: 'Check: {title}', assignees: [lin.id] }, 'PATCH');
    await task(secret, { title: 'Sell the company' });
    assert.deepEqual(told(lin, 'assigned').map((entry) => entry.title).filter((title) => /Sell/.test(title)), []);
    assert.deepEqual(all<any>(`SELECT assignees FROM tasks WHERE title = 'Check: Sell the company'`).map((entry) => JSON.parse(entry.assignees)), [[ada.id]], 'and nobody who cannot open the task is on it');
  });

  it('A4 a template that files into a private project is not rewritten by somebody outside it', async () => {
    const secret = await project({ visibility: 'private' });
    const open = await project();
    await api(ada, `/api/projects/${secret.id}`, { lead_id: ada.id }, 'PATCH');
    const made = await template({ project_id: open.id, title: 'Check', target_project_id: secret.id });
    await rule(open, { when: { on: 'created' }, then: [{ do: 'file', template: made.id, who: [{ kind: 'lead' }] }] });
    const answer = await raw(lin, `/api/templates/${made.id}`, { title: 'Written by Lin' }, 'PATCH');
    await task(open, {}, lin);
    const inside = all<any>(`SELECT title FROM tasks WHERE project_id = ?`, secret.id).map((entry) => entry.title);
    assert.ok(answer.status === 403 && !inside.includes('Written by Lin'), `PATCH answered ${answer.status}; the private project holds ${JSON.stringify(inside)}`);
  });
});

describe('that a private project exists', () => {
  it('A20 is said neither by a template’s row nor by a refusal', async () => {
    const secret = await project({ visibility: 'private' });
    const mine = await template({ project_id: null, title: 'Check', target_project_id: secret.id });
    const pulled = JSON.stringify((await pull(lin)).template).includes(secret.id);
    const refused = await raw(lin, `/api/workspaces/${place.ws}/rules`, input(null, { when: { on: 'created' }, then: [{ do: 'file', template: mine.id, who: [{ kind: 'lead' }] }] }));
    assert.deepEqual([pulled, /cannot open/.test(refused.body.message)], [false, false], refused.body.message);
  });
});

describe('letting a rule in', () => {
  it('A5 lets in the version somebody read, not the one saved while they were reading', async () => {
    const secret = await project({ visibility: 'private' });
    const open = await project();
    const made = await rule(null, { when: { on: 'created' }, then: priority }, {}, lin);
    const [listed] = (await api(ada, `/api/projects/${secret.id}/let-in`)).filter((entry: any) => entry.rule.id === made.id);
    assert.equal(listed.rule.saved_at, made.saved_at);
    await api(lin, `/api/rules/${made.id}`, input(null, { when: { on: 'created' }, then: [{ do: 'task', project: open.id, title: 'Copy: {title}' }] }, { base: made.saved_at }), 'PUT');
    const late = await raw(ada, `/api/projects/${secret.id}/let-in`, { rule_id: made.id, allow: true, saved_at: listed.rule.saved_at });
    assert.equal(late.status, 409, 'and says that it has changed');
    assert.equal((await raw(ada, `/api/projects/${secret.id}/let-in`, { rule_id: made.id, allow: true })).status, 400, 'nor is one let in without saying which');
    await task(secret, { title: 'Merger' });
    assert.equal(count(`SELECT count(*) AS n FROM tasks WHERE title = 'Copy: Merger'`), 0);
  });
});

describe('sub-tasks in another project', () => {
  const across = async () => {
    const secret = await project({ visibility: 'private' });
    const open = await project();
    const parent = await task(open);
    const child = await task(secret, { parent_id: parent.id, title: 'Hidden part' });
    return { secret, open, parent, child };
  };
  it('A6 a rule finishes no sub-task in a private project its author cannot open', async () => {
    const { open, parent, child, secret } = await across();
    const made = await rule(open, { when: { on: 'entered', groups: ['completed'] }, then: [{ do: 'finish_subtasks' }] }, {}, lin);
    await patch(parent.id, { state_id: open.states.Done }, lin);
    const log = JSON.stringify(await api(lin, `/api/automations/${made.id}/runs`));
    assert.ok(read(child.id).state_id !== secret.states.Done && !log.includes(child.id), `child finished: ${read(child.id).state_id === secret.states.Done}; its id in Lin’s log: ${log.includes(child.id)}`);
  });
  it('A7 nor does a button, pressed by somebody outside', async () => {
    const { open, parent, child, secret } = await across();
    const made = await rule(open, { when: { on: 'button' }, then: [{ do: 'finish_subtasks' }] }, {}, lin);
    const answer = await api(lin, `/api/rules/${made.id}/press`, { task_ids: [parent.id] });
    assert.notEqual(read(child.id).state_id, secret.states.Done, JSON.stringify(answer.results[0].outcome.detail));
  });
});

describe('a button', () => {
  it('A8 files nothing into a project whoever presses it cannot open', async () => {
    const secret = await project({ visibility: 'private' });
    const open = await project();
    await api(ada, `/api/projects/${secret.id}`, { lead_id: ada.id }, 'PATCH');
    const made = await template({ project_id: open.id, title: 'From {identifier}', target_project_id: secret.id });
    const button = await rule(open, { when: { on: 'button' }, then: [{ do: 'file', template: made.id, who: [{ kind: 'lead' }] }] });
    const mine = await task(open, {}, lin);
    const answer = await api(lin, `/api/rules/${button.id}/press`, { task_ids: [mine.id] });
    assert.equal(count(`SELECT count(*) AS n FROM tasks WHERE project_id = ?`, secret.id), 0, JSON.stringify(answer.results[0].outcome));
  });
  it('A9 of one project is not pressed on another project’s tasks', async () => {
    const one = await project();
    const two = await project();
    const button = await rule(one, { when: { on: 'button' }, then: priority });
    const other = await task(two);
    const answer = await raw(lin, `/api/rules/${button.id}/press`, { task_ids: [other.id] });
    assert.ok(answer.status >= 400 || read(other.id).priority === 'none', `${answer.status}, priority is ${read(other.id).priority}`);
  });
  it('A10 names nobody from outside the workspace', async () => {
    const eve = { cookie: '', id: '' };
    eve.id = (await api(eve, '/api/auth/register', { email: 'eve@elsewhere.example', name: 'Eve Elsewhere', password: 'yet another pass' })).user.id;
    const p = await project();
    const button = await rule(p, { when: { on: 'button', ask: [{ id: 'who', kind: 'person', label: 'Who?' }] }, then: [{ do: 'comment', text: 'For {who}' }] });
    const mine = await task(p);
    const answer = await raw(lin, `/api/rules/${button.id}/press`, { task_ids: [mine.id], answers: { who: eve.id } });
    assert.equal(answer.status, 400);
    assert.ok(!JSON.stringify(answer.body).includes('Eve'));
    assert.equal(get<any>(`SELECT body FROM comments WHERE task_id = ?`, mine.id), undefined);
  });
});

describe('what is remembered', () => {
  it('A11 the history of a rule that came out of a private project says nothing about it', async () => {
    const secret = await project({ visibility: 'private' });
    const open = await project();
    const state = await api(ada, `/api/workspaces/${place.ws}/states`, { project_id: secret.id, name: 'Layoffs approved', group_key: 'started', sort_order: 'W' });
    const made = await rule(secret, { when: { on: 'entered', states: [state.id] }, then: priority }, { name: 'Tell the works council' });
    await api(ada, `/api/rules/${made.id}`, input(open, { when: { on: 'created' }, then: priority }, { name: 'Harmless', base: made.saved_at }), 'PUT');
    const versions = JSON.stringify(await api(lin, `/api/rules/${made.id}/versions`));
    assert.ok(!versions.includes('Layoffs') && !versions.includes(secret.id), `names the column: ${versions.includes('Layoffs approved')}, the project’s id: ${versions.includes(secret.id)}`);
  });
  it('A12 a workspace rule does not carry a private project’s names to everybody', async () => {
    const secret = await project({ visibility: 'private' });
    const state = await api(ada, `/api/workspaces/${place.ws}/states`, { project_id: secret.id, name: 'Acquisition signed', group_key: 'started', sort_order: 'W' });
    await raw(ada, `/api/workspaces/${place.ws}/rules`, input(null, { when: { on: 'entered', states: [state.id] }, then: priority }));
    const hidden = [JSON.stringify((await pull(lin)).automation), JSON.stringify((await pull(guest)).automation)].map((rows) => rows.includes('Acquisition signed'));
    assert.deepEqual(hidden, [false, false], 'pulled by a member outside it, and by a guest');
  });
  it('A13 the log does not name a page that has been made private', async () => {
    const { runWaits } = await import('../src/modules/automation/clock.ts');
    const p = await project();
    const page = await api(ada, `/api/workspaces/${place.ws}/pages`, { project_id: p.id, title: 'Notes', content: 'a' });
    const made = await rule(p, { when: { on: 'page_edited' }, then: [{ do: 'tell', who: [{ kind: 'user', ref: ada.id }], text: 'edited' }] });
    await api(ada, `/api/pages/${page.id}`, { content: 'b' }, 'PATCH');
    runWaits(Date.now() + DAY);
    await api(ada, `/api/pages/${page.id}`, { access: 'private', title: 'My resignation' }, 'PATCH');
    assert.equal((await raw(lin, `/api/pages/${page.id}`)).status >= 400, true);
    assert.ok(!JSON.stringify(await api(lin, `/api/automations/${made.id}/runs`)).includes('My resignation'));
  });
});

describe('the log and a guest', () => {
  it('A22 a guest reads no rule’s log', async () => {
    const p = await project();
    const made = await rule(p, { when: { on: 'created' }, then: priority });
    await task(p, { title: 'Internal' });
    const [one, every] = [await raw(guest, `/api/automations/${made.id}/runs`), await raw(guest, `/api/workspaces/${place.ws}/rule-runs`)];
    assert.deepEqual([one.status >= 400, every.status >= 400], [true, true], `one rule’s: ${one.status} with ${one.body.length ?? 0} lines, all of them: ${every.status}`);
  });
});

describe('who is told that a rule broke', () => {
  const breaks = async (secret: any, who = lin) => {
    const made = await rule(secret, { when: { on: 'created' }, then: priority }, { name: 'Project Phoenix' }, who);
    run(`UPDATE automations SET definition = replace(definition, '"to":"low"', '"to":"banana"'), seq = seq + 1000000 WHERE id = ?`, made.id);
    return made;
  };
  it('A14 not an administrator outside the private project', async () => {
    const secret = await project({ visibility: 'private' }, lin);
    assert.equal((await raw(ada, `/api/projects/${secret.id}`)).status >= 400, true, 'Ada is not in it');
    await breaks(secret);
    await api(lin, `/api/workspaces/${place.ws}/project-members`, { project_id: secret.id, user_id: max.id, role: 'member' });
    run(`UPDATE workspace_members SET deleted_at = 1 WHERE user_id = ?`, lin.id);
    try { await task(secret, {}, max); } finally { run(`UPDATE workspace_members SET deleted_at = NULL WHERE user_id = ?`, lin.id); }
    const heard = told(ada, 'rule_problem').filter((entry) => entry.project_id === secret.id);
    assert.deepEqual(heard.map((entry) => entry.title), []);
  });
  it('A15 nor its author, once they are out of the project', async () => {
    const secret = await project({ visibility: 'private' });
    const seat = await api(ada, `/api/workspaces/${place.ws}/project-members`, { project_id: secret.id, user_id: lin.id, role: 'member' });
    await breaks(secret);
    await api(ada, `/api/project-members/${seat.id}`, undefined, 'DELETE');
    await task(secret);
    assert.deepEqual(told(lin, 'rule_problem').filter((entry) => entry.project_id === secret.id).map((entry) => entry.title), []);
  });
});

describe('other doors', () => {
  it('A16 an imported file cannot bring a rule its importer may not write', async () => {
    const secret = await project({ visibility: 'private' });
    const hook = await api(ada, `/api/workspaces/${place.ws}/webhooks`, { name: 'Out', url: 'https://hooks.example.com/x', events: '', direction: 'out', format: 'slack' });
    const definition = { v: 1, when: { on: 'created' }, if: [], then: [{ do: 'task', project: secret.id, title: 'From outside: {title}' }, { do: 'send', hook: hook.id, text: 'x' }] };
    assert.ok((await raw(lin, `/api/workspaces/${place.ws}/rules`, input(null, definition))).status >= 400, 'saved by hand it is refused');
    const mine = await project({}, lin);
    const doc = await api(lin, `/api/workspaces/${place.ws}/projects/${mine.id}/export`);
    doc.templates = [{ id: 't', name: 'T', title: 'T', kind: 'task' }];
    doc.automations = [{ id: 'x', name: 'Smuggled', enabled: 1, template_id: 't', trigger_kind: 'definition', definition: JSON.stringify(definition), created_by: ada.id, saved_by: ada.id }];
    const answer = await raw(lin, `/api/workspaces/${place.ws}/import/json`, { document: doc, name: 'Mine' });
    if (answer.status < 400) await task({ id: answer.body.project.id } as any, { title: 'hello' }, lin);
    const smuggled = get<any>(`SELECT * FROM automations WHERE name = 'Smuggled'`);
    assert.deepEqual(all<any>(`SELECT title FROM tasks WHERE project_id = ?`, secret.id).map((entry) => entry.title), [], `import ${answer.status}, ${JSON.stringify(smuggled)}, author ${smuggled?.created_by === ada.id ? 'Ada' : 'other'}`);
  });
  it('A17 a pushed change cannot write a line into any rule’s log', async () => {
    const p = await project();
    const secret = await project({ visibility: 'private' });
    const automatic = await rule(secret, { when: { on: 'commented' }, then: priority }, { name: 'Phoenix' });
    const mine = await task(p, {}, lin);
    await api(lin, '/api/sync/push', { workspaceId: place.ws, clientId: 'x', mutations: [{ id: `m-${mine.id}`, entity: 'task', entityId: mine.id, op: 'upsert', patch: { priority: 'high' }, hlc: new Clock('x').now(), button: automatic.id }] });
    const line = get<any>(`SELECT via, cause_name FROM activities WHERE task_id = ? AND field = 'priority'`, mine.id);
    assert.deepEqual([runs(automatic.id).length, line.cause_name], [0, null], 'runs written, and the name shown in the history');
  });
  it('A18 a rule is not saved into another workspace’s project', async () => {
    const other = await api(ada, '/api/workspaces', { name: 'Other' });
    const elsewhere = await api(ada, `/api/workspaces/${other.id ?? other.workspace?.id}/projects`, { name: 'There', key: 'THERE' });
    const answer = await raw(ada, `/api/workspaces/${place.ws}/rules`, input({ id: elsewhere.id } as any, { when: { on: 'created' }, then: priority }));
    assert.ok(answer.status >= 400, `answered ${answer.status}`);
  });
});

describe('a task that leaves', () => {
  it('A21 a rule that moves a task does not take a private project’s sub-task out into the open', async () => {
    const [from, to, secret] = [await project(), await project(), await project({ visibility: 'private' })];
    const parent = await task(from);
    const child = await task(secret, { parent_id: parent.id, title: 'Confidential part' });
    await rule(from, { when: { on: 'entered', groups: ['completed'] }, then: [{ do: 'move', project: to.id }] }, {}, lin);
    assert.ok((await raw(lin, `/api/tasks/${child.id}`)).status >= 400);
    await patch(parent.id, { state_id: from.states.Done }, lin);
    const seen = await raw(lin, `/api/tasks/${child.id}`);
    assert.ok(seen.status >= 400, `Lin now reads “${seen.body?.title}”, in the public project: ${read(child.id).project_id === to.id}`);
  });
  it('A21b nor does somebody moving the parent by hand (older than the rules: `followParent` in work.ts)', async () => {
    const [from, to, secret] = [await project(), await project(), await project({ visibility: 'private' })];
    const parent = await task(from);
    const child = await task(secret, { parent_id: parent.id, title: 'Confidential part' });
    await patch(parent.id, { project_id: to.id }, lin);
    assert.notEqual(read(child.id).project_id, to.id);
  });
  it('A19 a workspace rule leaves a task alone once another rule has moved it into a private project', async () => {
    const secret = await project({ visibility: 'private' });
    const open = await project();
    await rule(open, { when: { on: 'created' }, then: [{ do: 'move', project: secret.id }] });
    const wide = await rule(null, { when: { on: 'created' }, then: [{ do: 'priority', to: 'urgent' }] }, {}, lin);
    const mine = await task(open, {}, lin);
    assert.equal(read(mine.id).project_id, secret.id);
    assert.equal(read(mine.id).priority, 'none', JSON.stringify(runs(wide.id).map((entry) => [entry.skipped, entry.detail])));
  });
});
