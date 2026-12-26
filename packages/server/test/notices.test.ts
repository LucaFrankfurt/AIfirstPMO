/**
 * One act is one notice, and it leads to what it is about.
 *
 * The program's half of it: a commit, a rule and an alarm each write several
 * things in one run, and somebody who has a hand in more than one of them is
 * told once. And the notice says the same thing on every road it takes.
 */
process.env.KOLIBRI_SMTP_HOST = 'localhost';
process.env.KOLIBRI_PUBLIC_URL = 'https://k.example';
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

const { ada, all, api, DAY, get, lin, max, patch, place, project, raw, rule, run, task, template, told } = await import('./rules-kit.ts');
const { env } = await import('../src/kernel/platform/env.ts');
const { resetRateLimits } = await import('../src/kernel/identity/ratelimit.ts');
const { batchNotifications } = await import('../src/adapters/mail/mail.ts');
const { sweep } = await import('../src/modules/automation/scheduler.ts');

type Who = typeof ada;
const news = (who: Who): string[] => all<any>(`SELECT title, body FROM notifications WHERE user_id = ? ORDER BY rowid`, who.id)
  .map((row) => [row.title, row.body].filter(Boolean).join(' | '));
const comment = (taskId: string, body: string, who = ada) => api(who, `/api/workspaces/${place.ws}/comments`, { task_id: taskId, body });
beforeEach(async () => {
  resetRateLimits();
  await api(ada, `/api/workspaces/${place.ws}`, { features: { incidents: true } }, 'PATCH');
  run(`DELETE FROM notifications`);
  run(`DELETE FROM email_queue`);
});

/** An incoming hook of one project, and a way to post to it. */
async function hookOf(projectId: string): Promise<{ id: string; post: (body: unknown) => Promise<any> }> {
  const hook = await api(ada, `/api/workspaces/${place.ws}/webhooks`, { name: 'GitHub', direction: 'in', project_id: projectId });
  const { secret } = await api(ada, `/api/webhooks/${hook.id}/secret`);
  return { id: hook.id, post: async (body) => (await raw({ cookie: '', id: '' }, `/api/hooks/${secret}`, body)).body };
}

describe('one act, one notice', () => {
  it('a commit that finishes a task is told with its message, and one that does not as a comment', async () => {
    const p = await project();
    const hook = await hookOf(p.id);
    const [fixed, named] = [await task(p, { title: 'Fix it', assignees: [lin.id] }), await task(p, { title: 'Look at it', assignees: [lin.id] })];
    run(`DELETE FROM notifications`);
    await hook.post({ commits: [{ message: `fixes ${fixed.identifier}`, url: 'https://git.example/c/1', author: { name: 'Max' } }] });
    assert.deepEqual(news(lin), [`Finished: ${fixed.identifier} Fix it | Max committed: fixes ${fixed.identifier}\n\nhttps://git.example/c/1`]);
    run(`DELETE FROM notifications`);
    await hook.post({ ref: 'refs/heads/try', repository: { default_branch: 'main' }, commits: [{ message: `fixes ${named.identifier}`, url: 'https://git.example/c/2' }] });
    assert.equal(told(lin, 'comment').length, 1, 'on another branch it is a promise');
    assert.equal(told(lin, 'finished').length, 0);
  });

  it('a call that says it is over is told once', async () => {
    const p = await project();
    const hook = await hookOf(p.id);
    await rule(p, {
      when: { on: 'call', hook: hook.id, key: 'alert', done: { path: 'status', is: ['resolved'] } },
      then: [{ do: 'task', title: '{body.alert}', who: [{ kind: 'user', ref: lin.id }] }],
    });
    await hook.post({ alert: 'disk', status: 'firing' });
    assert.equal(told(lin, 'assigned').length, 1);
    run(`DELETE FROM notifications`);
    await hook.post({ alert: 'disk', status: 'resolved' });
    assert.equal(told(lin, 'finished').length, 1);
    assert.equal(news(lin).length, 1);
  });

  it('a rule that finishes a card’s parts tells whoever has several of them once, and names one that is somebody’s only one', async () => {
    const p = await project();
    await rule(p, { when: { on: 'entered', groups: ['completed'] }, then: [{ do: 'finish_subtasks' }] });
    const whole = await task(p, { title: 'Whole' });
    for (let i = 0; i < 4; i++) await task(p, { title: `Part ${i}`, parent_id: whole.id, assignees: [lin.id] });
    const single = await task(p, { title: 'The odd one', parent_id: whole.id, assignees: [max.id] });
    run(`DELETE FROM notifications`);
    await patch(whole.id, { state_id: p.states.Done });
    const about = get<any>(`SELECT * FROM notifications WHERE user_id = ?`, lin.id);
    assert.deepEqual(news(lin), [`Finished: 4 sub-tasks of ${whole.identifier} Whole | Rule “Rule”`]);
    assert.equal(about.task_id, whole.id, 'and it opens the task they are parts of');
    assert.deepEqual(news(max), [`Finished: ${single.identifier} The odd one | Rule “Rule”`]);
    // Ada filed all five, and pressed once.
    assert.deepEqual(news(ada), [`Finished: 5 sub-tasks of ${whole.identifier} Whole | Rule “Rule”`]);
  });

  it('what a rule that failed had finished is told to nobody, and what was said besides is', async () => {
    const p = await project();
    const one = await task(p, { title: 'Stays', assignees: [lin.id] });
    const parts = [await task(p, { parent_id: one.id, assignees: [lin.id] }), await task(p, { parent_id: one.id, assignees: [lin.id] })];
    // The second part goes to a column only administrators may move work into, and Lin wrote the rule.
    const strict = await project();
    await api(ada, `/api/states/${strict.states.Done}`, { allowed_roles: ['admin'] }, 'PATCH');
    await rule(p, { when: { on: 'commented' }, then: [{ do: 'finish_subtasks' }] }, {}, lin);
    await patch(parts[1].id, { project_id: strict.id });
    await patch(parts[1].id, { parent_id: one.id });
    run(`DELETE FROM notifications`);
    await comment(one.id, 'Over to you');
    assert.deepEqual([...new Set(all<any>(`SELECT kind FROM notifications WHERE user_id = ?`, lin.id).map((row) => row.kind))].sort(), ['comment', 'rule_problem']);
  });

  it('a button that finishes a card’s parts tells whoever has several of them once', async () => {
    const p = await project();
    const button = await rule(p, { when: { on: 'button' }, then: [{ do: 'finish_subtasks' }] });
    const whole = await task(p, { title: 'Whole' });
    for (let i = 0; i < 3; i++) await task(p, { title: `Part ${i}`, parent_id: whole.id, assignees: [lin.id] });
    run(`DELETE FROM notifications`);
    await api(ada, `/api/rules/${button.id}/press`, { task_ids: [whole.id] });
    assert.deepEqual(news(lin), [`Finished: 3 sub-tasks of ${whole.identifier} Whole`]);
    assert.deepEqual(news(ada), [], 'who pressed it has seen it');
  });

  it('a P1 tells the people put on it once: that it is theirs', async () => {
    await api(ada, `/api/workspaces/${place.ws}/incidents`, { summary: 'Down', priority: 'p1', manager_id: lin.id });
    assert.deepEqual(all<any>(`SELECT kind FROM notifications WHERE user_id = ?`, lin.id).map((row) => row.kind), ['incident']);
    assert.deepEqual(all<any>(`SELECT kind FROM notifications WHERE user_id = ?`, max.id).map((row) => row.kind), ['incident_major']);
  });
});

describe('why a rule could not work', () => {
  it('is told in the language of whoever is told', async () => {
    const p = await project();
    await api(lin, '/api/me', { locale: 'de' }, 'PATCH');
    try {
      await rule(p, { when: { on: 'commented' }, then: [{ do: 'move', state: p.states.Done }] }, { name: 'Weiter' }, lin);
      await api(ada, `/api/states/${p.states.Done}`, { allowed_roles: ['admin'] }, 'PATCH');
      const t = await task(p);
      run(`DELETE FROM notifications`);
      await comment(t.id, 'go');
      assert.deepEqual(news(lin), ['„Weiter“ konnte nicht arbeiten | In „Done“ dürfen nur diese Rollen Arbeit schieben: Admin']);
      const [{ detail }] = await api(ada, `/api/tasks/${t.id}/rule-runs`);
      assert.deepEqual(detail, { error: 'Only admin may move work into “Done”', closed: { column: 'Done', roles: ['admin'] } }, 'and the log keeps what each reader’s own words are made of');
    } finally {
      await api(lin, '/api/me', { locale: 'en' }, 'PATCH');
    }
  });
});

describe('nobody loses words by it', () => {
  const INVOICE = 'Please send the invoice today';
  const done = (p: Awaited<ReturnType<typeof project>>) => ({ do: 'move', state: p.states.Done }) as const;

  it('what a rule says on a task the clock has just finished', async () => {
    const p = await project();
    await rule(p, { when: { on: 'waiting', states: [p.states['In Progress']], days: 5 }, then: [done(p)] });
    await rule(p, { when: { on: 'entered', states: [p.states.Done] }, then: [{ do: 'comment', text: INVOICE }] });
    const late = await task(p, { title: 'Late', assignees: [lin.id], state_id: p.states['In Progress'] });
    run(`DELETE FROM notifications`);
    run(`UPDATE tasks SET state_since = ? WHERE id = ?`, Date.now() - 6 * DAY, late.id);
    sweep();
    assert.deepEqual(news(lin), [`Finished: ${late.identifier} Late | ${INVOICE}`], 'one act, as it is where a person set it off');
  });

  it('what is said on each of the parts that are told as one', async () => {
    const p = await project();
    await rule(p, { when: { on: 'entered', groups: ['completed'] }, if: [{ subtasks: 'open' }], then: [{ do: 'finish_subtasks' }] });
    await rule(p, { when: { on: 'entered', groups: ['completed'] }, if: [{ priority: ['high'] }], then: [{ do: 'comment', text: 'Tell {title} by phone' }] });
    const whole = await task(p, { title: 'Whole' });
    const parts = [];
    for (const title of ['ACME', 'Globex']) parts.push(await task(p, { title, priority: 'high', parent_id: whole.id, assignees: [lin.id] }));
    run(`DELETE FROM notifications`);
    await patch(whole.id, { state_id: p.states.Done });
    assert.deepEqual(news(lin), [
      `Finished: 2 sub-tasks of ${whole.identifier} Whole | Rule “Rule”`,
      ...parts.map((part) => `New comment on ${part.identifier} | Tell ${part.title} by phone`),
    ]);
  });

  it('what several commits of one push say about one task, under the finish or beside it', async () => {
    const p = await project();
    const hook = await hookOf(p.id);
    const one = await task(p, { title: 'Prices', assignees: [lin.id] });
    const push = async (first: string, at: string) => {
      run(`DELETE FROM notifications`);
      await hook.post({ commits: [
        { message: `${one.identifier} ${first}`, url: `https://git.example/${at}/1`, author: { name: 'Max' } },
        { message: `fixes ${one.identifier} typo`, url: `https://git.example/${at}/2`, author: { name: 'Max' } },
      ] });
      return `Max committed: fixes ${one.identifier} typo\n\nhttps://git.example/${at}/2`;
    };
    let second = await push('drops the old table', 'a');
    assert.deepEqual(news(lin), [`Finished: ${one.identifier} Prices | Max committed: ${one.identifier} drops the old table\n\nhttps://git.example/a/1\n\n${second}`]);
    await patch(one.id, { state_id: p.states.Todo });
    second = await push('drops the old table '.repeat(12).trim(), 'b');
    const [long, finish] = news(lin);
    assert.match(long, /^New comment on .* drops the old table/);
    assert.equal(finish, `Finished: ${one.identifier} Prices | ${second}`, 'and none of them twice');
    assert.equal(news(lin).length, 2);
  });

  it('and nobody reads a comment that was taken back', async () => {
    const p = await project();
    const long = await template({ project_id: p.id, title: 'Long', subtasks: Array.from({ length: 60 }, (_, at) => `Step ${at}`) });
    const stopped = await rule(p, { when: { on: 'changed', field: 'priority' }, then: [
      { do: 'comment', text: 'Approved by finance' }, { do: 'file', template: long.id, who: [{ kind: 'user', ref: ada.id }] },
    ] });
    await rule(p, { when: { on: 'changed', field: 'priority' }, then: [done(p)] });
    const mine = await task(p, { title: 'Mine', assignees: [lin.id] });
    run(`DELETE FROM notifications`);
    await patch(mine.id, { priority: 'urgent' });
    assert.equal(get<any>(`SELECT skipped FROM automation_runs WHERE automation_id = ?`, stopped.id).skipped, 'limit');
    assert.deepEqual(news(lin), [`Finished: ${mine.identifier} Mine | Rule “Rule”`]);
  });

  it('a comment is read once where a button finishes a task and a rule opens it again', async () => {
    const p = await project();
    const button = await rule(p, { when: { on: 'button' }, then: [done(p), { do: 'comment', text: INVOICE }] });
    const mine = await task(p, { title: 'Mine', assignees: [lin.id], state_id: p.states['In Progress'] });
    await rule(p, { when: { on: 'entered', states: [p.states.Done] }, then: [{ do: 'move', state: p.states['In Progress'] }] });
    run(`DELETE FROM notifications`);
    await api(ada, `/api/rules/${button.id}/press`, { task_ids: [mine.id] });
    assert.equal(get<any>(`SELECT state_id FROM tasks WHERE id = ?`, mine.id).state_id, p.states['In Progress']);
    assert.equal(news(lin).filter((line) => line.includes(INVOICE)).length, 1);
  });
});

describe('where a notice leads, and which one a phone shows', () => {
  it('a rule that stopped is opened where rules are, from the phone and from the mail', async () => {
    const p = await project();
    await rule(p, { when: { on: 'commented' }, then: [{ do: 'move', state: p.states.Done }] }, {}, lin);
    await api(ada, `/api/states/${p.states.Done}`, { allowed_roles: ['admin'] }, 'PATCH');
    await comment((await task(p)).id, 'go');
    assert.equal(told(lin, 'rule_problem').length, 1);
    assert.equal((await api(lin, '/api/notifications/latest')).url, '/settings?tab=automation');
    batchNotifications(Date.now() + env.mail.batchSeconds * 1000 + 1000);
    assert.match(get<any>(`SELECT body_text FROM email_queue WHERE to_email = 'lin@example.com'`).body_text, /https:\/\/k\.example\/settings\?tab=automation/);
  });

  it('a message meant for the inbox alone is not what a phone shows in place of the one it rang for', async () => {
    const p = await project();
    await api(lin, '/api/me', { rule_prefs: 'inbox' }, 'PATCH');
    await rule(p, { when: { on: 'commented' }, then: [{ do: 'tell', who: [{ kind: 'user', ref: lin.id }], text: 'Rule says {title}' }] });
    const one = await task(p, { title: 'Real work' });
    await patch(one.id, { assignees: [lin.id] });
    run(`UPDATE notifications SET created_at = created_at - 1000`);
    await comment(one.id, 'on it', lin);
    assert.equal(told(lin, 'rule').length, 1, 'the newest there is');
    assert.equal((await api(lin, '/api/notifications/latest')).title, `Assigned: ${one.identifier} Real work`);
  });
});
