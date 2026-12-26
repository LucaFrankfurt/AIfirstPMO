/** Rules that come back, and connections that move, without anybody being asked. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Clock } from '@kolibri/shared';
import { ada, all, api, lin, max, place, project, raw, row, rule, runs, task } from './rules-kit.ts';

const hook = (extra: Record<string, unknown> = {}) => api(ada, `/api/workspaces/${place.ws}/webhooks`, { name: 'Ops', direction: 'out', url: 'http://127.0.0.1:9/ops', events: '', ...extra });

describe('a deleted rule', () => {
  it('is not brought back, and on, by a rename from somebody who could not restore it', async () => {
    const open = await project();
    const out = await hook();
    const made = await rule(open, { when: { on: 'created' }, then: [{ do: 'send', hook: out.id, text: '{title}' }] }, { name: 'Send it' });
    await api(ada, `/api/automations/${made.id}`, undefined, 'DELETE');
    const [version] = await api(ada, `/api/rules/${made.id}/versions`);
    const restore = await raw(lin, `/api/rules/${made.id}/versions/${version.id}/restore`, {});
    assert.equal(restore.status, 400, 'Lin may not bring it back: it uses a connection');
    const answer = await raw(lin, `/api/automations/${made.id}`, { name: 'Send it again' }, 'PATCH');
    await task(open, { title: 'Out it goes' }, lin);
    const sent = all<any>(`SELECT body FROM webhook_deliveries WHERE webhook_id = ?`, out.id).length;
    assert.deepEqual({ back: !row(made.id).deleted_at && !!row(made.id).enabled, sent }, { back: false, sent: 0 }, `PATCH answered ${answer.status}`);
  });

  it('nor by a device’s push', async () => {
    const open = await project();
    const out = await hook();
    const made = await rule(open, { when: { on: 'created' }, then: [{ do: 'send', hook: out.id, text: '{title}' }] }, { name: 'Send it' });
    await api(ada, `/api/automations/${made.id}`, undefined, 'DELETE');
    const clock = new Clock('dev'); 
    const answer = await raw(lin, '/api/sync/push', { workspaceId: place.ws, clientId: 'dev', mutations: [{ id: 'm1', entity: 'automation', entityId: made.id, op: 'upsert', patch: { name: 'Back' }, hlc: clock.now() }] });
    assert.ok(row(made.id).deleted_at, `${answer.status} ${JSON.stringify(answer.body).slice(0, 300)}`);
  });
});

describe('a rule that was let in with its connection', () => {
  it('is asked about again once an administrator outside points the connection elsewhere', async () => {
    await api(ada, `/api/workspaces/${place.ws}/members/${max.id}`, { role: 'admin' }, 'PATCH');
    const secret = await project({ visibility: 'private' });
    const out = await hook();
    const made = await rule(null, { when: { on: 'created' }, then: [{ do: 'send', hook: out.id, text: '{title}' }] });
    await api(ada, `/api/projects/${secret.id}/let-in`, { rule_id: made.id, allow: true, saved_at: made.saved_at });
    assert.equal((await raw(max, `/api/projects/${secret.id}`)).status, 403, 'Max is not in the project');
    await api(max, `/api/webhooks/${out.id}`, { url: 'http://127.0.0.1:9/max' }, 'PATCH');
    await task(secret, { title: 'Terminate the lease' });
    const sent = all<any>(`SELECT d.body, w.url FROM webhook_deliveries d JOIN webhooks w ON w.id = d.webhook_id WHERE d.webhook_id = ?`, out.id);
    await api(ada, `/api/workspaces/${place.ws}/members/${max.id}`, { role: 'member' }, 'PATCH');
    assert.deepEqual(sent.filter((entry) => /Terminate/.test(entry.body)).map((entry) => entry.url), []);
  });

  it('goes on with less to the same address, and is asked about again once the whole task would go there', async () => {
    const [secret, out] = [await project({ visibility: 'private' }), await hook({ url: 'http://127.0.0.1:9/count', format: 'slack' })];
    const made = await rule(null, { when: { on: 'created' }, then: [{ do: 'send', hook: out.id, text: 'One more was started' }] });
    await api(ada, `/api/projects/${secret.id}/let-in`, { rule_id: made.id, allow: true, saved_at: made.saved_at });
    const each = [];
    for (const format of ['slack', 'discord', 'kolibri', 'slack']) {
      await api(ada, `/api/webhooks/${out.id}`, { format }, 'PATCH');
      await task(secret, { title: 'Terminate the lease' });
      each.push(runs(made.id).at(-1).detail.skipped?.[0].why ?? 'sent');
    }
    assert.deepEqual(each, ['sent', 'sent', 'connection_moved', 'sent']);
    assert.doesNotMatch(all<any>(`SELECT body FROM webhook_deliveries WHERE webhook_id = ?`, out.id).map(({ body }) => body).join(), /Terminate/);

    // Read and saved while it carried the whole task, it may carry less without anybody being asked.
    const whole = await rule(secret, { when: { on: 'commented' }, then: [{ do: 'send', hook: out.id, text: 'Said' }] });
    const agreed = async (format: string) => {
      await api(ada, `/api/webhooks/${out.id}`, { format }, 'PATCH');
      await api(ada, `/api/workspaces/${place.ws}/comments`, { task_id: (await task(secret)).id, body: 'x' });
      return runs(whole.id).at(-1).detail.skipped?.[0].why ?? 'sent';
    };
    assert.equal(await agreed('kolibri'), 'connection_moved');
    await api(ada, `/api/rules/${whole.id}`, { name: 'Said', project_id: secret.id, definition: whole.definition, base: whole.saved_at }, 'PUT');
    assert.deepEqual([await agreed('kolibri'), await agreed('slack')], ['sent', 'sent']);
  });
});

describe('a button', () => {
  it('that is off, or another project’s, is not what a change is put down to', async () => {
    const [one, other] = [await project(), await project()];
    const off = await rule(one, { when: { on: 'button' }, then: [{ do: 'priority', to: 'low' }] }, { name: 'Off', enabled: false });
    const mine = await task(other, {}, lin);
    const clock = new Clock('dev2');
    await api(lin, '/api/sync/push', { workspaceId: place.ws, clientId: 'dev2', mutations: [{ id: 'm2', entity: 'task', entityId: mine.id, op: 'upsert', patch: { priority: 'urgent' }, hlc: clock.now(), button: off.id }] });
    assert.deepEqual(runs(off.id).map((entry) => entry.detail), [], 'the log of a button that is off, in a project this task is not in');
  });
});
