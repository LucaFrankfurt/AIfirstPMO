/** Doors that rewrite a rule without asking what saving it would have asked. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ada, all, api, lin, place, project, raw, read, row, rule, task, template } from './rules-kit.ts';

const lead = async (...ps: { id: string }[]) => { for (const p of ps) await api(ada, `/api/projects/${p.id}`, { lead_id: ada.id }, 'PATCH'); };
const replace = (who: any, body: unknown) => raw(who, `/api/workspaces/${place.ws}/rules/replace`, body);
const titlesIn = (id: string) => all<any>(`SELECT title FROM tasks WHERE project_id = ? AND deleted_at IS NULL`, id).map((t) => t.title);
const label = (who: any, name: string, project_id: string | null = null) => api(who, `/api/workspaces/${place.ws}/labels`, { name, project_id, color: '#888888' });

describe('rules/replace', () => {
  it('does not point a member’s rule at a template that files into a private project they cannot open', async () => {
    const secret = await project({ visibility: 'private' });
    const open = await project();
    await lead(secret, open);
    const hidden = await template({ project_id: null, title: 'Order: {title}', target_project_id: secret.id });
    const mine = await template({ project_id: null, title: 'Mine' }, lin);
    // Written straight, it is refused.
    const direct = await raw(lin, `/api/workspaces/${place.ws}/rules`, { name: 'x', project_id: open.id, definition: { v: 1, when: { on: 'created' }, if: [], then: [{ do: 'file', template: hidden.id, who: [{ kind: 'lead' }] }], options: {} } });
    assert.equal(direct.status, 400);
    await rule(open, { when: { on: 'created' }, then: [{ do: 'file', template: mine.id, who: [{ kind: 'lead' }] }] }, {}, lin);
    const answer = await replace(lin, { kind: 'template', from: mine.id, to: hidden.id });
    await task(open, { title: 'pay Lin 5000' }, lin);
    assert.deepEqual(titlesIn(secret.id), [], `replace answered ${answer.status} ${JSON.stringify(answer.body)}; the private project now holds this`);
  });

  it('leaves alone a template the asker may not change, whichever project of it they cannot open', async () => {
    const [secret, open] = [await project({ visibility: 'private' }), await project()];
    const [one, other] = [await label(ada, `One ${open.id}`, open.id), await label(ada, `Other ${open.id}`, open.id)];
    const labels = async (extra: Record<string, unknown>) => template({ project_id: open.id, title: 'Check', labels: [one.id], ...extra });
    const [theirs, both] = [await labels({ target_project_id: secret.id }), await labels({})];
    assert.equal((await raw(lin, `/api/templates/${theirs.id}`, { labels: [other.id] }, 'PATCH')).status, 403);
    assert.equal((await replace(lin, { kind: 'label', from: one.id, to: other.id })).status, 200);
    const worn = (id: string) => JSON.parse(all<any>(`SELECT labels FROM templates WHERE id = ?`, id)[0].labels);
    assert.deepEqual([worn(theirs.id), worn(both.id)], [[one.id], [other.id]]);
  });

  it('nor an administrator’s rule at a column the member may not move work into', async () => {
    const open = await project();
    await lead(open);
    const closed = await api(ada, `/api/workspaces/${place.ws}/states`, { project_id: open.id, name: 'Signed off', group_key: 'completed', allowed_roles: ['admin'], sort_order: 'z' });
    const button = await rule(open, { when: { on: 'created' }, then: [{ do: 'move', state: open.states['In Progress'] }] });
    const mine = await task(open, {}, lin);
    assert.equal((await raw(lin, `/api/tasks/${mine.id}`, { state_id: closed.id }, 'PATCH')).status, 403, 'by hand Lin may not');
    const direct = await raw(lin, `/api/rules/${button.id}`, { name: 'x', project_id: open.id, base: button.saved_at, definition: { v: 1, when: { on: 'created' }, if: [], then: [{ do: 'move', state: closed.id }], options: {} } }, 'PUT');
    assert.equal(direct.status, 403, 'nor save such a rule');
    const answer = await replace(lin, { kind: 'state', from: open.states['In Progress'], to: closed.id });
    const next = await task(open, {}, lin);
    assert.notEqual(read(next.id).state_id, closed.id, `replace answered ${answer.status} ${JSON.stringify(answer.body)}; Lin’s new task is in the administrators’ column; saved_by is ${row(button.id).saved_by === ada.id ? 'still Ada' : 'Lin'}`);
  });

  it('names no rule of a private project the asker cannot open', async () => {
    const secret = await project({ visibility: 'private' });
    const a = await label(ada, 'Zed one');
    const b = await label(ada, 'Zed two');
    await rule(secret, { when: { on: 'created' }, if: [{ label: [a.id] }], then: [{ do: 'priority', to: 'low' }] }, { name: 'Lay off the Berlin office' });
    const answer = await replace(lin, { kind: 'label', from: a.id, to: b.id });
    assert.ok(!JSON.stringify(answer.body).includes('Berlin'), JSON.stringify(answer.body));
  });
});

describe('merging labels', () => {
  it('does not wave through a template that was pointed elsewhere: a private project’s own rule', async () => {
    const secret = await project({ visibility: 'private' });
    const open = await project();
    await lead(secret, open);
    const l1 = await label(lin, 'Quartz');
    const mine = await template({ project_id: null, title: 'Check' }, lin);
    await rule(secret, { when: { on: 'created' }, if: [{ not: { label: [l1.id] } }], then: [{ do: 'file', template: mine.id, who: [{ kind: 'lead' }] }] });
    // Lin, who is not in the project, points her template at a project of hers. The engine refuses that: A2.
    await api(lin, `/api/templates/${mine.id}`, { title: 'Seen: {title}', target_project_id: open.id }, 'PATCH');
    await task(secret, { title: 'Terminate Max' });
    assert.deepEqual(titlesIn(open.id), [], 'still kept to itself');
    // Then she makes a second label of the same name and merges the two.
    const l2 = await label(lin, 'quartz');
    await task(open, { title: 'wears it', labels: [l2.id] }, lin);
    const merged = await api(lin, `/api/workspaces/${place.ws}/labels/merge`, { ids: [l1.id], dry_run: false });
    await task(secret, { title: 'Sell the company' });
    const seen = (await api(lin, `/api/workspaces/${place.ws}/tasks?project_id=${open.id}`)).map((t: any) => t.title);
    assert.deepEqual(seen.filter((title: string) => /Sell/.test(title)), [], `after ${JSON.stringify(merged)}`);
  });

  it('nor a rule that was let into a private project', async () => {
    const secret = await project({ visibility: 'private' });
    const open = await project();
    await lead(secret, open);
    const l1 = await label(lin, 'Onyx');
    const mine = await template({ project_id: null, title: 'Check' }, lin);
    const made = await rule(null, { when: { on: 'created' }, if: [{ not: { label: [l1.id] } }], then: [{ do: 'file', template: mine.id, who: [{ kind: 'lead' }] }] }, {}, lin);
    await api(ada, `/api/projects/${secret.id}/let-in`, { rule_id: made.id, allow: true, saved_at: made.saved_at });
    await api(lin, `/api/templates/${mine.id}`, { title: 'Seen: {title}', target_project_id: open.id }, 'PATCH');
    const l2 = await label(lin, 'onyx');
    await task(open, { title: 'wears it', labels: [l2.id] }, lin);
    await api(lin, `/api/workspaces/${place.ws}/labels/merge`, { ids: [l1.id], dry_run: false });
    await task(secret, { title: 'Merger with Contoso' });
    const seen = (await api(lin, `/api/workspaces/${place.ws}/tasks?project_id=${open.id}`)).map((t: any) => t.title);
    assert.deepEqual(seen.filter((title: string) => /Contoso/.test(title)), []);
  });
});
