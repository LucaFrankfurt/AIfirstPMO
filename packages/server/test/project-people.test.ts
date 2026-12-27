/**
 * Who is in a private project: put in, taken out, told, and never nobody.
 *
 * Everything here goes through the push a device sends, because that is what
 * the screen does, and once through REST, because a script does the same.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { randomUUID } from 'node:crypto';
import { Clock } from '@kolibri/shared';
import { Device } from './mirror-kit.ts';
import { ada, all, api, get, guest, lin, max, place, project, raw, run, task, type Project, type Who } from './rules-kit.ts';

const { settleOldRows } = await import('../src/kernel/platform/db/index.ts');

// A step ahead, so that what was changed a moment ago by hand is never the later of the two.
const clock = new Clock('device', () => Date.now() + 20);
/** One edit as a device sends it. */
async function push(who: Who, entity: string, entityId: string, patch: Record<string, unknown>, op = 'upsert') {
  const answer = await api(who, '/api/sync/push', {
    workspaceId: place.ws, clientId: `device-${who.id}`,
    mutations: [{ id: randomUUID(), entity, entityId, op, patch, hlc: clock.now() }],
  });
  return answer.rejected[0] as { reason: string; code?: string; status: number } | undefined;
}
const join = async (by: Who, who: Who, p: Project) => {
  const id = randomUUID();
  return { id, refused: await push(by, 'projectMember', id, { project_id: p.id, user_id: who.id, role: 'member' }) };
};
const seat = (p: Project, who: Who) => get<any>(`SELECT id FROM project_members WHERE project_id = ? AND user_id = ? AND deleted_at IS NULL`, p.id, who.id)?.id as string;
const leave = (by: Who, who: Who, p: Project) => push(by, 'projectMember', seat(p, who), {}, 'delete');
const people = (p: Project) => all<any>(
  `SELECT user_id FROM project_members WHERE project_id = ? AND deleted_at IS NULL`, p.id,
).map((row) => row.user_id).sort();
const opens = async (who: Who, p: Project) => (await raw(who, `/api/projects/${p.id}`)).status === 200;
const heard = (who: Who) => all<any>(`SELECT * FROM notifications WHERE user_id = ? AND kind = 'invite' AND deleted_at IS NULL ORDER BY rowid`, who.id);

describe('the people of a private project', () => {
  let secret: Project;
  beforeEach(async () => {
    run(`DELETE FROM notifications`);
    secret = await project({ visibility: 'private', name: 'Pay review' });
  });

  it('are whoever somebody in it puts there, and can be put there a second time', async () => {
    assert.equal(await opens(lin, secret), false);
    assert.equal((await join(ada, lin, secret)).refused, undefined);
    assert.equal(await opens(lin, secret), true);
    assert.equal((await join(lin, max, secret)).refused, undefined, 'by anybody who is in it');
    assert.equal(await leave(ada, lin, secret), undefined);
    assert.equal(await opens(lin, secret), false);
    assert.equal((await join(ada, lin, secret)).refused, undefined, 'and again, after having been taken out');
    assert.equal(await opens(lin, secret), true);
  });

  it('are each in it once, whichever of two devices put them there', async () => {
    const first = await join(ada, lin, secret);
    const second = await join(ada, lin, secret);
    assert.equal(second.refused, undefined, 'Two people who invite the same third want the same thing');
    assert.deepEqual(people(secret), [ada.id, lin.id].sort());
    assert.equal(seat(secret, lin), second.id);
    assert.ok(get(`SELECT 1 FROM purges WHERE entity = 'projectMember' AND row_id = ?`, first.id), 'every device drops the row that is gone');
    assert.equal(heard(lin).length, 1, 'and it is one invitation');
  });

  it('are out when they are taken out by a row that another one took the place of', async () => {
    await join(ada, max, secret);
    const first = await join(ada, lin, secret);
    await join(max, lin, secret);
    await join(max, lin, secret);
    // Ada's device has not pulled since, and knows the first of the three.
    assert.equal(await push(ada, 'projectMember', first.id, {}, 'delete'), undefined);
    assert.equal(await opens(lin, secret), false);
    assert.equal(await push(ada, 'projectMember', first.id, { deleted_at: null }), undefined);
    assert.equal(await opens(lin, secret), true, 'and an undo brings them back');
    assert.equal(await push(lin, 'projectMember', first.id, { role: 'lead' }), undefined);
    assert.equal(get<any>(`SELECT role FROM project_members WHERE id = ?`, seat(secret, lin)).role, 'lead');
    assert.ok(await push(guest, 'projectMember', first.id, {}, 'delete'), 'an old id opens nothing to anybody outside');
    assert.equal(await opens(lin, secret), true);
  });

  it('cannot be joined from outside, nor by a guest for somebody else', async () => {
    assert.ok((await join(lin, lin, secret)).refused);
    await join(ada, guest, secret);
    assert.equal(await opens(guest, secret), true, 'A client can be in it');
    assert.equal((await join(guest, max, secret)).refused?.status, 403);
    assert.deepEqual(people(secret), [ada.id, guest.id].sort());
  });

  it('hear of it in their own language, with the way there, and not from themselves', async () => {
    run(`UPDATE users SET locale = 'de' WHERE id = ?`, lin.id);
    await join(ada, lin, secret);
    await join(ada, max, secret);
    run(`UPDATE users SET locale = 'en' WHERE id = ?`, lin.id);
    assert.deepEqual(heard(lin).map((one) => [one.title, one.link, one.actor_id]), [['Ada hat dich in das Projekt „Pay review“ eingeladen', `/projects/${secret.id}`, ada.id]]);
    assert.deepEqual(heard(max).map((one) => one.title), ['Ada invited you to the project “Pay review”']);
    assert.deepEqual(heard(ada), []);
  });

  it('and one who was only there by mistake keeps no invitation', async () => {
    await join(ada, lin, secret);
    await leave(ada, lin, secret);
    assert.deepEqual(heard(lin), [], 'It would name a project and lead nowhere');
    await join(ada, lin, secret);
    assert.equal(heard(lin).length, 1);
  });

  it('are nobody’s news in an open project, which everybody is in', async () => {
    await join(ada, lin, await project());
    assert.deepEqual(heard(lin), []);
  });

  it('are never nobody: whoever is the last one who can invite stays', async () => {
    assert.equal((await leave(ada, ada, secret))?.code, 'project_last_person');
    await join(ada, guest, secret);
    assert.equal((await leave(ada, ada, secret))?.code, 'project_last_person', 'a guest invites nobody');
    const answer = await raw(ada, `/api/project-members/${seat(secret, ada)}`, undefined, 'DELETE');
    assert.deepEqual([answer.status, answer.body.error], [409, 'project_last_person'], 'through REST as well');
    assert.equal(await opens(ada, secret), true);
  });

  it('are not held by a lead who is a guest and can hand the project to nobody', async () => {
    // Nobody in it runs the workspace, and whoever does cannot open it.
    const mine = await api(lin, `/api/workspaces/${place.ws}/projects`, { name: 'Offer', visibility: 'private' });
    const seats: Project = { ...secret, id: mine.id };
    await join(lin, guest, seats);
    assert.equal(await push(lin, 'project', mine.id, { lead_id: guest.id }), undefined);
    assert.equal((await push(guest, 'project', mine.id, { lead_id: lin.id }))?.status, 403, 'a guest changes no project');
    assert.equal((await leave(lin, guest, seats))?.code, 'project_lead_stays');
    assert.equal(await push(lin, 'project', mine.id, { lead_id: lin.id }), undefined, 'so whoever is in it takes it back');
    assert.equal(await leave(lin, guest, seats), undefined);
  });

  it('have their lead among them, until somebody else leads', async () => {
    await join(ada, lin, secret);
    assert.equal((await leave(lin, ada, secret))?.code, 'project_lead_stays');
    assert.equal(await push(ada, 'project', secret.id, { lead_id: lin.id }), undefined);
    assert.equal(await leave(ada, ada, secret), undefined, 'and then one may go');
    assert.deepEqual(people(secret), [lin.id]);
  });

  it('get whoever is named as their lead, who hears of it', async () => {
    await api(ada, `/api/projects/${secret.id}`, { lead_id: lin.id }, 'PATCH');
    assert.equal(await opens(lin, secret), true, 'A lead who cannot open the project leads nothing');
    assert.equal(heard(lin).length, 1);
  });

  it('lose nothing by somebody who has left the workspace', async () => {
    const invite = await api(ada, `/api/workspaces/${place.ws}/invites`, { role: 'member' });
    const gone: Who = { cookie: '', id: '' };
    gone.id = (await api(gone, '/api/auth/register', { email: `gone-${secret.id}@example.com`, name: 'Gone', password: 'another good pass' })).user.id;
    await api(gone, `/api/invites/${invite.code}/accept`, {});
    await join(ada, gone, secret);
    await api(ada, `/api/projects/${secret.id}`, { lead_id: gone.id }, 'PATCH');
    await api(ada, `/api/workspaces/${place.ws}/members/${gone.id}`, undefined, 'DELETE');
    assert.equal((await leave(ada, ada, secret))?.code, 'project_last_person', 'they do not count as somebody who is left');
    assert.equal(await leave(ada, gone, secret), undefined, 'and can be taken out, lead or not');
  });
});

describe('a private project in the trash', () => {
  let secret: Project;
  let card: any;
  beforeEach(async () => {
    secret = await project({ visibility: 'private', name: 'Pay review' });
    card = await task(secret, { title: 'Prices' });
  });
  const gone = (id: string) => get<any>(`SELECT deleted_at FROM projects WHERE id = ?`, id)?.deleted_at;

  it('is there for its last person, who puts it back, and for nobody else', async () => {
    await join(ada, max, secret);
    await leave(ada, max, secret);
    const [mine, theirs] = [await new Device(ada).pull(), await new Device(lin).pull()];
    for (const back of [() => push(ada, 'project', secret.id, { deleted_at: null }), () => api(ada, `/api/projects/${secret.id}`, { deleted_at: null }, 'PATCH')]) {
      assert.equal(await push(ada, 'project', secret.id, {}, 'delete'), undefined);
      await mine.pull();
      assert.ok(mine.rows.get(`project:${secret.id}`)?.deleted_at && mine.rows.get(`task:${card.id}`)?.deleted_at, 'in the trash, on the device it was deleted from');
      for (const other of [lin, max]) assert.equal((await raw(other, `/api/projects/${secret.id}`, { deleted_at: null }, 'PATCH')).status, 403);
      assert.ok(gone(secret.id));
      await back();
      assert.equal(gone(secret.id), null);
      assert.equal((await mine.pull()).rows.get(`task:${card.id}`)?.deleted_at, null, 'with what was in it');
    }
    assert.ok(!JSON.stringify((await theirs.pull()).news).includes(secret.id), 'and nobody outside heard of any of it');
    assert.deepEqual(people(secret), [ada.id]);
  });

  it('still has somebody who can put it back, and nobody on its list once it is emptied out', async () => {
    await push(ada, 'project', secret.id, {}, 'delete');
    assert.equal((await leave(ada, ada, secret))?.code, 'project_last_person');
    const mine = await new Device(ada).pull();
    await new Promise((done) => setTimeout(done, 5));
    await api(ada, `/api/workspaces/${place.ws}/trash/empty`, {});
    assert.deepEqual(all(`SELECT id FROM project_members WHERE project_id = ?`, secret.id), []);
    assert.deepEqual((await mine.pull()).holds((kind) => kind === 'projectMember'), (await new Device(ada).pull()).holds((kind) => kind === 'projectMember'));
  });

  it('has its people back where it went there with them, and not whoever was taken out', async () => {
    await join(ada, max, secret);
    await push(ada, 'project', secret.id, {}, 'delete');
    await leave(ada, max, secret);
    run(`UPDATE project_members SET deleted_at = ? WHERE project_id = ? AND deleted_at IS NULL`, gone(secret.id), secret.id);
    assert.equal(await opens(ada, secret), false);
    settleOldRows();
    assert.deepEqual(people(secret), [ada.id]);
  });
});

describe('what is in a private project and below something open', () => {
  let [open, secret] = [] as unknown as Project[];
  beforeEach(async () => { [open, secret] = [await project(), await project({ visibility: 'private' })]; });
  const dead = (table: string, id: string) => get<any>(`SELECT deleted_at FROM ${table} WHERE id = ?`, id).deleted_at !== null;
  /** A task everybody can open, a part of it that went into the private project, one that went into another open one, and the part's own part. */
  async function family() {
    const top = await task(open, { title: 'Move' });
    const [kept, near, below] = [await task(open, { parent_id: top.id, title: 'Dismissals' }), await task(open, { parent_id: top.id }), await task(open, { parent_id: top.id })];
    const beside = await project();
    await api(ada, `/api/tasks/${kept.id}`, { project_id: secret.id }, 'PATCH');
    await api(ada, `/api/tasks/${near.id}`, { project_id: beside.id }, 'PATCH');
    return { top, kept, near, below };
  }
  const gone = (ids: Record<string, any>) => Object.keys(ids).filter((name) => dead('tasks', ids[name].id));

  it('stays when somebody outside deletes the task above it, as it was', async () => {
    const all4 = await family();
    const [before, theirs] = [get<any>(`SELECT * FROM tasks WHERE id = ?`, all4.kept.id), await new Device(lin).pull()];
    assert.equal(await push(lin, 'task', all4.top.id, {}, 'delete'), undefined);
    assert.deepEqual(gone(all4), ['top', 'near', 'below'], 'what they can open goes along');
    assert.deepEqual(get(`SELECT * FROM tasks WHERE id = ?`, all4.kept.id), before);
    assert.ok(!JSON.stringify((await theirs.pull()).news).includes(all4.kept.id));
    // Deleted on its own later, it is not theirs to bring back either.
    await api(ada, `/api/tasks/${all4.kept.id}`, undefined, 'DELETE');
    assert.equal(await push(lin, 'task', all4.top.id, { deleted_at: null }), undefined);
    assert.deepEqual(gone(all4), ['kept']);
  });

  it('goes with it where somebody inside deletes that, and comes back whoever puts it back', async () => {
    const all4 = await family();
    await api(ada, `/api/tasks/${all4.top.id}`, undefined, 'DELETE');
    assert.deepEqual(gone(all4), ['top', 'kept', 'near', 'below']);
    await api(lin, `/api/tasks/${all4.top.id}`, { deleted_at: null }, 'PATCH');
    assert.deepEqual(gone(all4), []);
    assert.equal(get<any>(`SELECT parent_id FROM tasks WHERE id = ?`, all4.kept.id).parent_id, all4.top.id);
  });

  it('stays when the project of the task above it is deleted, or the one above its own', async () => {
    const above = await api(ada, `/api/workspaces/${place.ws}/projects`, { name: 'All of it', key: 'ALL', is_container: 1 });
    for (const one of [secret, open]) await api(ada, `/api/projects/${one.id}`, { parent_id: above.id }, 'PATCH');
    const all4 = await family();
    assert.equal(await push(lin, 'project', above.id, {}, 'delete'), undefined);
    assert.deepEqual([secret, open].map((one) => dead('projects', one.id)), [false, true]);
    assert.deepEqual(gone(all4), ['top', 'near', 'below']);
    assert.equal(await push(lin, 'project', above.id, { deleted_at: null }), undefined);
    assert.deepEqual([gone(all4), dead('projects', open.id)], [[], false]);
    await api(ada, `/api/projects/${above.id}`, undefined, 'DELETE');
    assert.deepEqual([secret, open].map((one) => dead('projects', one.id)), [true, true], 'and goes with it for somebody who is in it');
    await api(lin, `/api/projects/${above.id}`, { deleted_at: null }, 'PATCH');
    assert.deepEqual([secret, open].map((one) => dead('projects', one.id)), [false, false]);
    assert.deepEqual(gone(all4), []);
  });
});

describe('a project that becomes private', () => {
  let open: Project;
  beforeEach(async () => { open = await project(); run(`DELETE FROM notifications`); });

  it('has whoever closed it and its lead in it', async () => {
    assert.equal(await push(lin, 'project', open.id, { visibility: 'private' }), undefined);
    assert.deepEqual(people(open), [ada.id, lin.id].sort());
    assert.deepEqual([await opens(lin, open), await opens(ada, open), await opens(max, open)], [true, true, false]);
    assert.deepEqual([heard(lin), heard(ada)], [[], []], 'Nobody was invited who could not open it before');
  });

  it('has them where their membership had been taken away before', async () => {
    await api(ada, `/api/project-members/${seat(open, ada)}`, undefined, 'DELETE');
    await api(lin, `/api/projects/${open.id}`, { visibility: 'private' }, 'PATCH');
    assert.deepEqual(people(open), [ada.id, lin.id].sort());
  });

  it('keeps an administrator out who is not in it', async () => {
    await api(ada, `/api/projects/${open.id}`, { lead_id: lin.id }, 'PATCH');
    await api(ada, `/api/project-members/${seat(open, ada)}`, undefined, 'DELETE');
    await push(lin, 'project', open.id, { visibility: 'private' });
    assert.deepEqual(people(open), [lin.id]);
    assert.equal(await opens(ada, open), false);
    assert.ok((await join(ada, ada, open)).refused);
  });
});

describe('a team', () => {
  it('takes somebody back who was in it before', async () => {
    const team = await api(ada, `/api/workspaces/${place.ws}/teams`, { name: 'Ops', key: 'OPS' });
    const add = () => raw(ada, `/api/workspaces/${place.ws}/team-members`, { team_id: team.id, user_id: lin.id, role: 'member' });
    const first = await add();
    await api(ada, `/api/team-members/${first.body.id}`, undefined, 'DELETE');
    assert.ok((await add()).status < 300);
    assert.equal(all(`SELECT 1 FROM team_members WHERE team_id = ? AND deleted_at IS NULL`, team.id).length, 1);
  });
});
