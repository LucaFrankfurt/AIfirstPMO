/**
 * Who may move work where.
 *
 * A column can name the roles allowed to receive work. The rule is enforced on
 * the write path rather than in the interface, so it holds for REST, for MCP,
 * and for a phone that was offline while the rule was written.
 *
 * And who may *change* that rule, which is the other half: the project's lead
 * and the workspace's admins, and so who leads a project is no longer anybody's
 * to rewrite either.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-transitions-${process.pid}`;

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { Clock, mayEnter, mayNameLead, maySetColumnRoles } from '@kolibri/shared';

const { server } = await import('../src/index.ts');
const { resetRateLimits } = await import('../src/kernel/identity/ratelimit.ts');
const { get } = await import('../src/kernel/platform/db/index.ts');

let base = '';
let ownerCookie = '';
let memberCookie = '';
let workspaceId = '';
let projectId = '';
let doneStateId = '';
let openStateId = '';
let taskId = '';

async function call(path: string, body?: unknown, method?: string, cookie?: string) {
  const response = await fetch(`${base}${path}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: text ? JSON.parse(text) : null,
    cookie: (response.headers.get('set-cookie') ?? '').split(';')[0],
  };
}

const ok = async (path: string, body?: unknown, method?: string, cookie = ownerCookie) => {
  const result = await call(path, body, method, cookie);
  if (result.status >= 400) throw new Error(`${result.status} ${path}: ${JSON.stringify(result.body)}`);
  return result.body;
};

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const owner = await call('/api/auth/register', { email: 'ada@example.com', name: 'Ada', password: 'correct horse battery' });
  ownerCookie = owner.cookie;
  workspaceId = owner.body.workspaces[0].id;

  const invite = await ok(`/api/workspaces/${workspaceId}/invites`, { role: 'member' });
  resetRateLimits();
  const member = await call('/api/auth/register', {
    email: 'grace@example.com', name: 'Grace', password: 'correct horse battery', invite: invite.code,
  });
  memberCookie = member.cookie;

  const project = await ok(`/api/workspaces/${workspaceId}/projects`, { name: 'Gated', key: 'GATE' });
  projectId = project.id;
  const states = await ok(`/api/workspaces/${workspaceId}/states?project_id=${projectId}`);
  openStateId = states[0].id;
  doneStateId = states.find((state: any) => state.group_key === 'completed').id;

  const task = await ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: projectId, title: 'Sign this off' });
  taskId = task.id;
});

after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});

describe('the rule itself', () => {
  it('lets anybody in when nothing is named, and reads a rank rather than a list', () => {
    assert.equal(mayEnter([], 'member'), true, 'no rule is no restriction');
    assert.equal(mayEnter(null, 'member'), true);
    assert.equal(mayEnter(['admin'], 'member'), false);
    assert.equal(mayEnter(['admin'], 'owner'), true, 'an owner outranks the bar rather than needing to be listed');
    assert.equal(mayEnter(['member'], 'admin'), true);
    assert.equal(mayEnter(['member'], 'guest'), false, 'a guest cannot write at all');
  });
});

describe('a column that only admins may fill', () => {
  before(async () => {
    await ok(`/api/states/${doneStateId}`, { allowed_roles: ['admin'] }, 'PATCH');
  });

  it('refuses the move to a member, and says which role is wanted', async () => {
    const refused = await call(`/api/tasks/${taskId}`, { state_id: doneStateId }, 'PATCH', memberCookie);
    assert.equal(refused.status, 403);
    assert.match(refused.body.message, /admin/);
    assert.equal(
      get<any>(`SELECT state_id FROM tasks WHERE id = ?`, taskId)?.state_id,
      openStateId,
      'and the task did not move',
    );
  });

  it('allows it to the owner, who outranks the bar', async () => {
    const moved = await ok(`/api/tasks/${taskId}`, { state_id: doneStateId }, 'PATCH');
    assert.equal(moved.state_id, doneStateId);
    assert.ok(moved.completed_at, 'and the completion date still gets set, as for any done column');
  });

  it('refuses the same move over the sync push, with a readable reason', async () => {
    await ok(`/api/tasks/${taskId}`, { state_id: openStateId }, 'PATCH');
    const push = await call('/api/sync/push', {
      workspaceId,
      clientId: 'test-client',
      mutations: [{
        id: 'mutation-1', entity: 'task', entityId: taskId, op: 'upsert',
        patch: { state_id: doneStateId }, hlc: new Clock('zzzz', () => Date.now() + 1000).now(),
      }],
    }, 'POST', memberCookie);

    assert.equal(push.status, 200, 'the push itself succeeds — one mutation failing is not a failed push');
    assert.deepEqual(push.body.accepted, []);
    assert.equal(push.body.rejected.length, 1);
    assert.match(push.body.rejected[0].reason, /admin/);
  });

  it('does not stand in the way of the server’s own writes', async () => {
    // An automation, an import or a recurrence rolling a task forward is not a
    // person moving a card, and a rule that blocked those would be a bug.
    const { writeEntity } = await import('../src/kernel/write-path/repo.ts');
    const { serverClock } = await import('../src/kernel/write-path/bootstrap.ts');
    const member = get<any>(`SELECT id FROM users WHERE email = 'grace@example.com'`)!;
    const { row } = writeEntity('task', taskId, { state_id: doneStateId }, {
      workspaceId, actorId: member.id, hlc: serverClock.now(), system: true,
    });
    assert.equal(row.state_id, doneStateId);
  });
});

describe('a column the server chose', () => {
  it('asks the same of whoever sent the work there', async () => {
    const project = await ok(`/api/workspaces/${workspaceId}/projects`, { name: 'Behind a desk', key: 'DESK' });
    const states = await ok(`/api/workspaces/${workspaceId}/states?project_id=${project.id}`);
    const [first] = states;
    await ok(`/api/projects/${project.id}`, { default_state_id: first.id }, 'PATCH');
    await ok(`/api/states/${first.id}`, { allowed_roles: ['admin'] }, 'PATCH');

    // Neither write names a column: one takes the project's default, the other the one that means the same.
    const filed = await call(`/api/workspaces/${workspaceId}/tasks`, { project_id: project.id, title: 'Filed from the side' }, 'POST', memberCookie);
    assert.equal(filed.status, 403, JSON.stringify(filed.body));
    const other = await ok(`/api/workspaces/${workspaceId}/projects`, { name: 'Open door', key: 'OPEN' });
    const theirs = await ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: other.id, title: 'Carried over' }, 'POST', memberCookie);
    assert.equal((await call(`/api/tasks/${theirs.id}`, { project_id: project.id }, 'PATCH', memberCookie)).status, 403);
    assert.equal(get<any>(`SELECT project_id FROM tasks WHERE id = ?`, theirs.id)?.project_id, other.id);

    // Whoever may, may either way.
    assert.equal((await ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: project.id, title: 'From the desk' })).state_id, first.id);
    assert.equal((await ok(`/api/tasks/${theirs.id}`, { project_id: project.id }, 'PATCH')).state_id, first.id);
  });
});

describe('a work-in-progress limit', () => {
  it('is stored on the column and refuses nothing', async () => {
    const updated = await ok(`/api/states/${openStateId}`, { wip_limit: 2 }, 'PATCH');
    assert.equal(updated.wip_limit, 2);

    // Three tasks into a column limited to two: the number is shown, the write
    // goes through. A board that will not take a card teaches people to work
    // somewhere it cannot see them.
    for (const title of ['One', 'Two', 'Three']) {
      await ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: projectId, title, state_id: openStateId });
    }
    const inColumn = await ok(`/api/workspaces/${workspaceId}/tasks?state_id=${openStateId}`);
    assert.ok(inColumn.length >= 3);
  });
});

/* ------------------------------------------------------ who may change it */

/** Somebody at every door, with the row as the server has it afterwards. */
interface Person { id: string; cookie: string; token: string }

const rpc = async (who: Person, name: string, args: Record<string, unknown>) => {
  const response = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${who.token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { workspace_id: workspaceId, ...args } } }),
  });
  const { result, error } = await response.json() as any;
  return { refused: !!error || !!result?.isError, text: String(error?.message ?? result?.content?.[0]?.text ?? '') };
};

let pushes = 0;
const push = async (who: Person, entity: string, entityId: string, patch: Record<string, unknown>) => {
  const { body } = await call('/api/sync/push', {
    workspaceId, clientId: `device-${who.id}`,
    mutations: [{
      id: `change-${++pushes}`, entity, entityId, op: 'upsert', patch, hlc: new Clock(`d${pushes}`, () => Date.now() + 1000 + pushes).now(),
    }],
  }, 'POST', who.cookie);
  return body as { accepted: string[]; rejected: { status: number; code?: string; reason: string }[] };
};

describe('who may say what a column asks for', () => {
  /** Runs the workspace; leads one project; is in the workspace; was, until they left. */
  let ada: Person;
  let grace: Person;
  let linus: Person;
  let ken: Person;
  /** Grace's own project, so its lead is not an admin of anything. */
  let ledId = '';
  let columnId = '';

  const join = async (email: string, name: string): Promise<Person> => {
    const invite = await ok(`/api/workspaces/${workspaceId}/invites`, { role: 'member' });
    resetRateLimits();
    const made = await call('/api/auth/register', { email, name, password: 'correct horse battery', invite: invite.code });
    return known(made.body.user.id, made.cookie);
  };
  const known = async (id: string, cookie: string): Promise<Person> => ({
    id, cookie, token: (await ok('/api/tokens', { name: 'assistant', workspaceId }, 'POST', cookie)).token,
  });
  const rolesOf = (id: string): string => String(get<any>(`SELECT allowed_roles FROM states WHERE id = ?`, id)?.allowed_roles);
  const leadOf = (id: string): string | null => get<any>(`SELECT lead_id FROM projects WHERE id = ?`, id)?.lead_id ?? null;
  const patch = (who: Person, path: string, body: unknown) => call(path, body, 'PATCH', who.cookie);

  before(async () => {
    const idOf = (email: string): string => get<any>(`SELECT id FROM users WHERE email = ?`, email)!.id;
    ada = await known(idOf('ada@example.com'), ownerCookie);
    grace = await known(idOf('grace@example.com'), memberCookie);
    linus = await join('linus@example.com', 'Linus');
    ken = await join('ken@example.com', 'Ken');

    const led = await ok(`/api/workspaces/${workspaceId}/projects`, { name: 'Led by Grace', key: 'LED' }, 'POST', grace.cookie);
    ledId = led.id;
    assert.equal(leadOf(ledId), grace.id, 'whoever makes a project leads it');
    const states = await ok(`/api/workspaces/${workspaceId}/states?project_id=${ledId}`);
    columnId = states.find((state: any) => state.group_key === 'completed').id;
  });

  it('is one rule on the server and on the screen', () => {
    assert.equal(maySetColumnRoles('lead', 'lead', false), true);
    assert.equal(maySetColumnRoles('lead', 'somebody', false), false);
    assert.equal(maySetColumnRoles('lead', 'somebody', true), true);
    assert.equal(maySetColumnRoles(null, '', false), false, 'nobody leading it is nobody, not everybody');
    assert.equal(mayNameLead('lead', 'somebody', false, true), false);
    assert.equal(mayNameLead('lead', 'somebody', false, false), true, 'a lead who has left, or is a guest, hands it to nobody');
    assert.equal(mayNameLead(null, 'somebody', false, false), true);
  });

  it('is the lead’s and an administrator’s', async () => {
    assert.equal((await patch(grace, `/api/states/${columnId}`, { allowed_roles: ['admin'] })).status, 200);
    assert.equal((await patch(ada, `/api/states/${columnId}`, { allowed_roles: ['owner'] })).status, 200);
    assert.deepEqual((await push(grace, 'state', columnId, { allowed_roles: ['admin'] })).rejected, []);
    assert.equal(rolesOf(columnId), '["admin"]');
  });

  it('refuses anybody else, whether they set it, clear it or name nonsense', async () => {
    for (const allowed_roles of [[], null, ['member'], ['admin', 'member'], [1], 'banana']) {
      const refused = await patch(linus, `/api/states/${columnId}`, { allowed_roles });
      assert.equal(refused.status, 403, JSON.stringify(allowed_roles));
      assert.match(refused.body.message, /lead or a workspace admin/);
    }
    const pushed = await push(linus, 'state', columnId, { allowed_roles: [] });
    assert.deepEqual(pushed.accepted, []);
    assert.equal(pushed.rejected[0].status, 403);
    assert.equal(pushed.rejected[0].code, 'column_roles_forbidden', 'a code the device has words for');
    assert.equal(rolesOf(columnId), '["admin"]');

    const free = (await ok(`/api/workspaces/${workspaceId}/states?project_id=${ledId}`)).find((state: any) => state.group_key === 'started').id;
    assert.equal((await patch(linus, `/api/states/${free}`, { allowed_roles: ['owner'] })).status, 403, 'nor may they close an open one');
  });

  it('leaves everything else about a column to everybody who can write', async () => {
    // As a client sends a column back whole: the roles are in it, unchanged.
    const whole = await patch(linus, `/api/states/${columnId}`, { name: 'Signed off', color: '#123456', wip_limit: 3, allowed_roles: ['admin'] });
    assert.equal(whole.status, 200);
    assert.equal(whole.body.name, 'Signed off');
    assert.deepEqual(whole.body.allowed_roles, ['admin']);
    assert.deepEqual((await push(linus, 'state', columnId, { sort_order: 'z' })).rejected, []);
    const renamed = await rpc(linus, 'update_state', { state_id: columnId, name: 'Approved' });
    assert.equal(renamed.refused, false, renamed.text);
    assert.equal(rolesOf(columnId), '["admin"]');
  });

  it('asks the same of a new column', async () => {
    const column = { project_id: ledId, name: 'New', group_key: 'started', color: '#64748b', sort_order: 'zz' };
    const path = `/api/workspaces/${workspaceId}/states`;
    assert.equal((await call(path, { ...column, allowed_roles: ['admin'] }, 'POST', linus.cookie)).status, 403);
    assert.equal((await push(linus, 'state', 'column-by-push', { ...column, allowed_roles: ['admin'] })).rejected[0]?.status, 403);
    assert.equal(get(`SELECT id FROM states WHERE id = 'column-by-push'`), undefined);
    assert.equal((await call(path, column, 'POST', linus.cookie)).status, 200, 'an open one is anybody’s to add');
    assert.equal((await call(path, { ...column, name: 'Named', allowed_roles: ['admin'] }, 'POST', grace.cookie)).status, 200);
  });

  it('does not let a column be settled by way of another project', async () => {
    // Linus leads this one. A column carrying roles is asked about in both.
    const own = await ok(`/api/workspaces/${workspaceId}/projects`, { name: 'Led by Linus', key: 'LIN' }, 'POST', linus.cookie);
    assert.equal((await patch(linus, `/api/states/${columnId}`, { project_id: own.id })).status, 403);
    assert.equal((await patch(linus, `/api/states/${columnId}`, { project_id: own.id, allowed_roles: [] })).status, 403);
    assert.equal(get<any>(`SELECT project_id FROM states WHERE id = ?`, columnId)!.project_id, ledId);
  });

  it('is not brought in by a file somebody else imports into the project', async () => {
    const document = {
      format: 'kolibri.project/1', project: { id: 'p', name: 'From a file', key: 'FIL' },
      states: [{ id: 's', name: 'From the file', group_key: 'started', color: '#64748b', sort_order: 'zzz', allowed_roles: '["owner"]' }],
    };
    const column = () => get<any>(`SELECT id, allowed_roles FROM states WHERE project_id = ? AND name = 'From the file' AND deleted_at IS NULL`, ledId);
    const path = `/api/workspaces/${workspaceId}/import/json`;
    await ok(path, { document, project_id: ledId }, 'POST', linus.cookie);
    assert.equal(column()?.allowed_roles, '[]');
    await ok(`/api/states/${column()!.id}`, undefined, 'DELETE');
    await ok(path, { document, project_id: ledId }, 'POST', grace.cookie);
    assert.equal(column()?.allowed_roles, '["owner"]', 'the lead brings the file’s rule with it');
  });

  describe('and so who leads a project', () => {
    it('is not somebody else’s to take, at any door', async () => {
      for (const lead_id of [linus.id, null, '']) {
        const refused = await patch(linus, `/api/projects/${ledId}`, { lead_id });
        assert.equal(refused.status, 403, String(lead_id));
      }
      const pushed = await push(linus, 'project', ledId, { lead_id: linus.id });
      assert.equal(pushed.rejected[0]?.status, 403);
      assert.equal(pushed.rejected[0]?.code, 'project_lead_forbidden');
      for (const lead of ['linus@example.com', null]) {
        const asked = await rpc(linus, 'update_project', { project: 'LED', lead });
        assert.equal(asked.refused, true);
        assert.match(asked.text, /lead or a workspace admin/, 'an assistant is told why');
      }
      assert.equal(leadOf(ledId), grace.id);
    });

    it('does not get in the way of anything else about the project', async () => {
      const sent = await patch(linus, `/api/projects/${ledId}`, { description: 'Said by Linus', lead_id: grace.id });
      assert.equal(sent.status, 200, 'the lead it already had is not a change');
      assert.equal((await rpc(linus, 'update_project', { project: 'LED', status: 'paused' })).refused, false);
    });

    it('is handed over by the lead, who then no longer has it', async () => {
      assert.equal((await rpc(grace, 'update_project', { project: 'LED', lead: 'ken@example.com' })).refused, false);
      assert.equal(leadOf(ledId), ken.id);
      assert.equal((await patch(grace, `/api/states/${columnId}`, { allowed_roles: [] })).status, 403);
      assert.equal((await patch(grace, `/api/projects/${ledId}`, { lead_id: grace.id })).status, 403);
    });

    it('is an administrator’s to change at any time', async () => {
      assert.deepEqual((await push(ada, 'project', ledId, { lead_id: grace.id })).rejected, []);
      assert.equal((await rpc(ada, 'update_project', { project: 'LED', lead: 'ken@example.com' })).refused, false);
      assert.equal(leadOf(ledId), ken.id);
    });

    it('is anybody’s to pick up once the lead has left the workspace', async () => {
      await ok(`/api/workspaces/${workspaceId}/members/${ken.id}`, undefined, 'DELETE');
      assert.equal((await patch(linus, `/api/projects/${ledId}`, { lead_id: linus.id })).status, 200);
      assert.equal((await patch(grace, `/api/projects/${ledId}`, { lead_id: grace.id })).status, 403, 'and it is taken from then on');
    });

    it('is anybody’s to pick up where there is none', async () => {
      await ok(`/api/projects/${ledId}`, { lead_id: null }, 'PATCH');
      assert.equal((await patch(linus, `/api/states/${columnId}`, { allowed_roles: [] })).status, 403, 'nobody leading it is not everybody leading it');
      assert.deepEqual((await push(grace, 'project', ledId, { lead_id: grace.id })).rejected, []);
      assert.equal(leadOf(ledId), grace.id);
    });

    it('may be named by whoever makes the project on their own device', async () => {
      const made = await push(linus, 'project', 'project-by-push', { name: 'Made offline', key: 'OFF', lead_id: linus.id });
      assert.deepEqual(made.rejected, []);
      assert.equal(leadOf('project-by-push'), linus.id);
    });
  });
});
