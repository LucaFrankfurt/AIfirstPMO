/** Rows written into a private project by somebody outside it, by its id. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Clock } from '@kolibri/shared';
import { lin, max, place, project, pull, raw, rule, task } from './rules-kit.ts';

const clock = new Clock('dev9');
const push = (who: any, entity: string, patch_: Record<string, unknown>, id = crypto.randomUUID()) => raw(who, '/api/sync/push', { workspaceId: place.ws, clientId: 'dev9', mutations: [{ id: crypto.randomUUID(), entity, entityId: id, op: 'upsert', patch: patch_, hlc: clock.now() }] });

describe('into a private project', () => {
  it('nobody lets themselves in, with an id a rule told them', async () => {
    const secret = await project({ visibility: 'private', name: 'Merger' });
    const open = await project();
    await task(secret, { title: 'Terminate the Berlin lease' });
    await rule(open, { when: { on: 'entered', states: [open.states.Done] }, then: [{ do: 'move', project: secret.id }] }, { name: 'Hand over' });
    // Lin, a member outside it, reads the id off the rule every member of the open project is sent.
    const told = (await pull(lin)).automation.find((entry: any) => entry.name === 'Hand over').definition.then[0].project;
    assert.equal((await raw(lin, `/api/projects/${told}`)).status, 403);
    const joined = await raw(lin, `/api/workspaces/${place.ws}/project-members`, { project_id: told, user_id: lin.id, role: 'lead' });
    const seen = await raw(lin, `/api/workspaces/${place.ws}/tasks?project_id=${told}`);
    assert.ok(joined.status >= 400 && !JSON.stringify(seen.body).includes('Berlin'), `project-members answered ${joined.status}; Lin reads now: ${JSON.stringify(seen.body.map((entry: any) => entry.title))}`);
  });
  it('nor by a device’s push', async () => {
    const secret = await project({ visibility: 'private' });
    const answer = await push(max, 'projectMember', { project_id: secret.id, user_id: max.id, role: 'lead' });
    assert.equal((await raw(max, `/api/projects/${secret.id}`)).status, 403, JSON.stringify(answer.body));
  });
  it('nor writes anything else there by its id', async () => {
    const secret = await project({ visibility: 'private' });
    const bodies: Record<string, [string, Record<string, unknown>]> = {
      states: ['state', { name: 'S', group_key: 'started' }], labels: ['label', { name: 'L', color: '#111111' }],
      views: ['view', { name: 'V', layout: 'list', filters: {}, shared: 1 }], cycles: ['cycle', { name: 'C' }], modules: ['module', { name: 'M' }], templates: ['template', { name: 'T', title: 'T', kind: 'task' }],
      automations: ['automation', { name: 'A', trigger_kind: 'task_created', action_kind: 'set_fields', action_patch: { priority: 'low' } }], fields: ['field', { name: 'F', kind: 'text' }],
      pages: ['page', { title: 'P' }], tasks: ['task', { title: 'T' }], shares: ['share', { kind: 'tasks' }],
    };
    const got: Record<string, string> = {};
    for (const [collection, [entity, body]] of Object.entries(bodies)) {
      const rest = await raw(lin, `/api/workspaces/${place.ws}/${collection}`, { ...body, project_id: secret.id });
      const pushed = await push(lin, entity, { ...body, project_id: secret.id });
      if (rest.status < 400 || pushed.body?.accepted?.length) got[collection] = `${rest.status} ${pushed.body?.accepted?.length ? 'accepted' : 'rejected'}`;
    }
    assert.deepEqual(got, {});
  });
});
