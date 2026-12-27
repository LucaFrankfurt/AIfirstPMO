/**
 * What a device holds when the role of whoever it belongs to changes.
 *
 * A pull says what has moved since a cursor, and a change of role moves none of
 * the rows it is about. So the question every case here asks is the same one:
 * does the device that has been in use hold what one set up today would be sent.
 */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { base } from './doors-kit.ts';
import { Device, kinds } from './mirror-kit.ts';
import { ada, api, get, guest, lin, place, project, type Who } from './rules-kit.ts';

const KINDS = ['rate', 'intake', 'meeting', 'agendaItem', 'application', 'incident', 'incidentUpdate', 'secret', 'attachment'];
const ofRole = (kind: string) => KINDS.includes(kind);
const role = (who: Who, next: string) => api(ada, `/api/workspaces/${place.ws}/members/${who.id}`, { role: next }, 'PATCH');
const make = (path: string, body: unknown) => api(ada, `/api/workspaces/${place.ws}/${path}`, body);

let production = '';
let report: any;
let incident: any;

describe('a role that changes', () => {
  before(async () => {
    const p = await project();
    const { token } = await make('shares', { kind: 'intake', project_id: p.id, name: '' });
    await fetch(`${base()}/s/${token}`, {
      method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ title: 'The till is broken', body: 'Since noon', name: 'Eva', email: 'eva@customer.example' }).toString(),
    });
    report = get<any>(`SELECT * FROM intakes`);
    await make('rates', { user_id: lin.id, amount: 12_000 });
    const meeting = await make('meetings', { title: 'Weekly', starts_at: Date.now() });
    await make('agenda-items', { meeting_id: meeting.id, title: 'Prices' });
    const shop = await make('applications', { name: 'Shop' });
    incident = await make('incidents', { summary: 'Shop down', applications: [shop.id] });
    await make('incident-updates', { incident_id: incident.id, body: 'Looking into it', kind: 'note' });
    await make('attachments', { subject_kind: 'incident', subject_id: incident.id, name: 'error.png', url: '/files/x/error.png' });
    production = (await make('environments', { name: 'locked', min_role: 'admin' })).id;
    await make('secrets', { name: 'STAGING_KEY', kind: 'token', value: 'x' });
    await make('secrets', { name: 'LIVE_KEY', kind: 'token', value: 'x', environment_id: production });
  });

  it('leaves a device in use with what a new one is sent, on every step up and down', async () => {
    const device = await new Device(guest).pull();
    assert.deepEqual(device.holds(ofRole), [], 'a guest is sent none of it');
    const seen: Record<string, string[]> = {};
    for (const next of ['member', 'admin', 'member', 'guest', 'admin', 'guest']) {
      await role(guest, next);
      await device.pull();
      assert.deepEqual(device.holds(ofRole), (await new Device(guest).pull()).holds(ofRole), `as ${next}`);
      seen[next] = device.holds(ofRole);
    }
    assert.deepEqual(kinds(seen.admin), [...KINDS].sort(), 'each kind is among what was asked about');
    assert.deepEqual(kinds(seen.member), KINDS.filter((kind) => kind !== 'rate').sort());
    assert.equal(seen.member.filter((key) => key.startsWith('secret:')).length, 1, 'and not the name of what only administrators may open');
    assert.deepEqual(seen.guest, []);
  });

  it('is the same for somebody taken out as a member and let back in as a guest', async () => {
    const device = await new Device(lin).pull();
    assert.equal(device.rows.get(`intake:${report.id}`).email, 'eva@customer.example');
    await api(ada, `/api/workspaces/${place.ws}/members/${lin.id}`, undefined, 'DELETE');
    const invite = await make('invites', { role: 'guest' });
    await api(lin, `/api/invites/${invite.code}/accept`, {});
    assert.deepEqual((await device.pull()).holds(ofRole), []);
    await role(lin, 'member');
    assert.deepEqual((await device.pull()).holds(ofRole), (await new Device(lin).pull()).holds(ofRole));
  });

  it('says of a row it takes back nothing but which one it is', async () => {
    const { cursor } = await new Device(guest).pull();
    await api(ada, `/api/incidents/${incident.id}`, { summary: 'The shop is down again' }, 'PATCH');
    const text = JSON.stringify(await api(guest, `/api/sync/pull?workspace=${place.ws}&since=${cursor}&knows=rules`));
    assert.ok(text.includes(incident.id));
    assert.doesNotMatch(text, /shop is down/);
  });

  it('is not the only thing: another floor of an environment takes the names of what is in it off a device, and brings them', async () => {
    const device = await new Device(lin).pull();
    const names = () => [...device.rows].filter(([key]) => key.startsWith('secret:')).map(([, row]) => row.name).sort();
    assert.deepEqual(names(), ['STAGING_KEY']);
    await api(ada, `/api/environments/${production}`, { min_role: 'member' }, 'PATCH');
    await device.pull();
    assert.deepEqual(names(), ['LIVE_KEY', 'STAGING_KEY']);
    await api(ada, `/api/environments/${production}`, { min_role: 'owner' }, 'PATCH');
    await device.pull();
    assert.deepEqual(names(), ['STAGING_KEY']);
  });
});
