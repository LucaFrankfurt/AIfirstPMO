/**
 * Public share links.
 *
 * The token in the URL is the whole of the authorisation, so the cases that
 * matter are about what an anonymous request can and cannot reach: the shared
 * thing and nothing else, only while the link is live, and never with a token
 * the caller chose.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-share-${process.pid}`;

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { todayIn } from '@kolibri/shared';

const { server } = await import('../src/index.ts');
const { get } = await import('../src/kernel/platform/db/index.ts');
const { resetRateLimits } = await import('../src/kernel/identity/ratelimit.ts');

let base = '';
let cookie = '';
let workspaceId = '';
let projectId = '';
let pageId = '';

async function ok(path: string, body?: unknown, method?: string): Promise<any> {
  const response = await fetch(`${base}${path}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = response.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const text = await response.text();
  if (response.status >= 400) throw new Error(`${response.status} ${path}: ${text}`);
  return text ? JSON.parse(text) : null;
}

/** Anonymous: no cookie, exactly as a stranger with a link. */
const open = (path: string) => fetch(`${base}${path}`, { redirect: 'manual' });

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const session = await ok('/api/auth/register', { email: 'ada@example.com', name: 'Ada', password: 'correct horse battery' });
  workspaceId = session.workspaces[0].id;
  const project = await ok(`/api/workspaces/${workspaceId}/projects`, { name: 'Shared', key: 'SH' });
  projectId = project.id;
  const page = await ok(`/api/workspaces/${workspaceId}/pages`, {
    project_id: projectId,
    title: 'Release notes',
    content: '# Release notes\n\nWe shipped **the thing**.\n\n'
      + '| Change | Ships |\n| --- | ---: |\n| the thing | 4.2 |\n\n'
      + '```mermaid\ngraph TD;\n  A-->B;\n```\n\n'
      + '<script>alert(1)</script>\n',
  });
  pageId = page.id;
  await ok(`/api/workspaces/${workspaceId}/pages`, { project_id: projectId, parent_id: pageId, title: 'Known issues', content: 'None yet.' });
  resetRateLimits();
});

after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});

const makeShare = (body: Record<string, unknown>) => ok(`/api/workspaces/${workspaceId}/shares`, body);

describe('a shared page', () => {
  let token = '';

  it('mints its own token and never takes the one it was handed', async () => {
    const share = await makeShare({
      kind: 'page', page_id: pageId, project_id: projectId, name: 'Release notes', token: 'chosen-by-me',
    });
    assert.notEqual(share.token, 'chosen-by-me', 'a share whose secret the caller picked is one somebody can guess');
    assert.ok(String(share.token).length >= 30, 'and it is long enough to be worth having');
    token = share.token;
  });

  it('reads without a session, brings its children, and escapes what was written in it', async () => {
    const response = await open(`/s/${token}`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /text\/html/);
    assert.equal(response.headers.get('cache-control'), 'no-store', 'an unshared document must not linger in a cache');
    assert.match(response.headers.get('x-robots-tag') ?? '', /noindex/);

    const body = await response.text();
    assert.match(body, /Release notes/);
    assert.match(body, /<strong>the thing<\/strong>/, 'the markdown is rendered');
    assert.match(body, /Known issues/, 'and a shared page brings its tree');
    // The body opens with `# Release notes`, so the renderer does not bolt a
    // second copy of the title on top of it.
    assert.equal((body.match(/Release notes/g) ?? []).length, 2, 'once in the tab title, once in the document');
    assert.equal(body.includes('<script>alert(1)</script>'), false, 'nothing a person typed becomes markup');
  });

  /**
   * A shared page is rendered by the server into one document with no script in
   * it, which is a decision this file makes on purpose — so the two things a
   * page can hold that a script would otherwise draw are worth pinning down.
   */
  it('draws a table, and leaves a diagram as something readable', async () => {
    const body = await (await open(`/s/${token}`)).text();
    assert.match(body, /<table>/, 'a table is a table here too, not a row of pipes');
    assert.match(body, /<td style="text-align:right">4\.2<\/td>/, 'including the alignment it asked for');
    assert.match(body, /<pre class="md-mermaid">/);
    assert.match(body, /graph TD;/, 'a stranger with no script still gets the diagram as text');
  });

  it('gives a stranger nothing else', async () => {
    // The token opens one door. Everything else still needs a session.
    for (const path of [
      `/api/workspaces/${workspaceId}/tasks`,
      `/api/pages/${pageId}`,
      `/api/workspaces/${workspaceId}/shares`,
      '/api/session',
    ]) {
      const response = await open(path);
      assert.ok(response.status === 401 || response.status === 403, `${path} answered ${response.status}`);
    }
  });

  it('stops working when it is turned off', async () => {
    const share = get<any>(`SELECT id FROM shares WHERE token = ?`, token)!;
    await ok(`/api/shares/${share.id}`, undefined, 'DELETE');
    const response = await open(`/s/${token}`);
    assert.equal(response.status, 404);
    assert.match(await response.text(), /does not exist|turned off/i, 'and says so as a page, not as JSON');
  });

  it('stops working when it expires', async () => {
    const share = await makeShare({
      kind: 'page', page_id: pageId, project_id: projectId, name: 'Old', expires_at: Date.now() - 1000,
    });
    const response = await open(`/s/${share.token}`);
    assert.equal(response.status, 410, 'gone, which is what an expired link is');
  });

  it('counts how often it is opened, and not by whom', async () => {
    const share = await makeShare({ kind: 'page', page_id: pageId, project_id: projectId, name: 'Counted' });
    await open(`/s/${share.token}`);
    await open(`/s/${share.token}`);
    const row = get<any>(`SELECT views, last_seen_at FROM shares WHERE id = ?`, share.id)!;
    assert.equal(row.views, 2);
    assert.ok(row.last_seen_at);
    // There is deliberately no column for who opened it.
    const columns = get<any>(`SELECT * FROM shares WHERE id = ?`, share.id)!;
    assert.equal('opened_by' in columns, false);
  });
});

describe('a note on a shared page', () => {
  const note = (token: string, fields: Record<string, string>) => fetch(`${base}/s/${token}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
    redirect: 'manual',
  });

  it('is refused by a link that did not ask for one', async () => {
    const quiet = await makeShare({ kind: 'page', page_id: pageId, name: 'Read only' });
    const response = await note(quiet.token, { note: 'Hello?' });
    assert.equal(response.status, 404, 'an unauthenticated write is opted into, never default');
  });

  it('lands in the page’s comments, marked as coming from outside', async () => {
    resetRateLimits();
    const open_ = await makeShare({ kind: 'page', page_id: pageId, name: 'Please review', allow_comments: 1 });
    const page = await (await fetch(`${base}/s/${open_.token}`)).text();
    assert.match(page, /Leave a note/);

    const response = await note(open_.token, { note: 'The second paragraph contradicts the first.', who: 'Lin' });
    assert.equal(response.status, 303);

    const comment = get<any>(`SELECT * FROM comments WHERE page_id = ? ORDER BY created_at DESC`, pageId);
    assert.match(comment.body, /contradicts/);
    assert.equal(comment.guest_name, 'Lin');
    assert.equal(comment.author_id, null, 'nobody here said it, and the row says so');
  });

  it('shows the stranger nothing of what anybody else said', async () => {
    resetRateLimits();
    const open_ = await makeShare({ kind: 'page', page_id: pageId, name: 'Please review', allow_comments: 1 });
    await ok(`/api/workspaces/${workspaceId}/comments`, {
      page_id: pageId, body: 'Internal: do not send this to the client yet.',
    });
    const page = await (await fetch(`${base}/s/${open_.token}`)).text();
    assert.equal(
      page.includes('do not send this to the client'), false,
      'a tickbox called “allow comments” is not consent to publishing the thread',
    );
  });

  it('tells the people a page comment always tells', async () => {
    const notice = get<any>(`SELECT * FROM notifications WHERE page_id = ? ORDER BY created_at DESC`, pageId);
    assert.match(notice.title, /Release notes/);
  });

  it('needs some words, and runs out of patience', async () => {
    resetRateLimits();
    const open_ = await makeShare({ kind: 'page', page_id: pageId, name: 'Please review', allow_comments: 1 });
    assert.equal((await note(open_.token, { note: '   ' })).status, 400);

    const codes: number[] = [];
    for (let i = 0; i < 9; i++) codes.push((await note(open_.token, { note: `Spam ${i}` })).status);
    assert.ok(codes.includes(429), `expected a refusal somewhere in ${codes.join(', ')}`);
  });
});

describe('a shared task list', () => {
  it('renders the tasks a view resolves to, and can leave the finished ones out', async () => {
    const states = await ok(`/api/workspaces/${workspaceId}/states?project_id=${projectId}`);
    const done = states.find((state: any) => state.group_key === 'completed');
    await ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: projectId, title: 'Still to do' });
    await ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: projectId, title: 'Already done', state_id: done.id });

    const withDone = await makeShare({ kind: 'tasks', project_id: projectId, name: 'Everything', include_done: 1 });
    const body = await (await open(`/s/${withDone.token}`)).text();
    assert.match(body, /Still to do/);
    assert.match(body, /Already done/);

    const openOnly = await makeShare({ kind: 'tasks', project_id: projectId, name: 'Open work', include_done: 0 });
    const shorter = await (await open(`/s/${openOnly.token}`)).text();
    assert.match(shorter, /Still to do/);
    assert.equal(shorter.includes('Already done'), false);
  });

  it('honours the view’s own filters, which is the point of sharing a view', async () => {
    const states = await ok(`/api/workspaces/${workspaceId}/states?project_id=${projectId}`);
    const backlog = states[0];
    const other = states[1];
    await ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: projectId, title: 'In the backlog', state_id: backlog.id });
    await ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: projectId, title: 'Somewhere else', state_id: other.id });

    const view = await ok(`/api/workspaces/${workspaceId}/views`, {
      project_id: projectId, name: 'Backlog only', filters: { state: [backlog.id] },
    });
    const share = await makeShare({ kind: 'tasks', project_id: projectId, view_id: view.id, include_done: 1 });
    const body = await (await open(`/s/${share.token}`)).text();
    assert.match(body, /In the backlog/);
    assert.equal(body.includes('Somewhere else'), false, 'a shared link showing more than the view is a leak by another name');
  });

  /*
   * `tasksMatching` read the single-valued keys and the `not` lists, and
   * passed over `assignee` and `label` when they asked "is one of" — so a view
   * of one person's work, shared, showed a stranger the whole project. Found
   * while teaching the board's filter to say "nobody", which is the other half
   * of this: the empty answer has to mean the same thing here as on the board.
   */
  it('honours who is on a task and what it carries, "nobody" and "no label" included', async () => {
    const me = (await ok('/api/session')).user.id;
    const label = await ok(`/api/workspaces/${workspaceId}/labels`, { project_id: projectId, name: 'Hotfix' });
    await ok(`/api/workspaces/${workspaceId}/tasks`, {
      project_id: projectId, title: 'Ada is on this', assignees: [me], labels: [label.id],
    });
    await ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: projectId, title: 'Nobody is on this' });
    const shared = async (filters: Record<string, unknown>) => {
      const view = await ok(`/api/workspaces/${workspaceId}/views`, { project_id: projectId, name: 'People', filters });
      const share = await makeShare({ kind: 'tasks', project_id: projectId, view_id: view.id, include_done: 1 });
      const body = await (await open(`/s/${share.token}`)).text();
      return { ada: body.includes('Ada is on this'), nobody: body.includes('Nobody is on this') };
    };

    assert.deepEqual(await shared({ assignee: [me] }), { ada: true, nobody: false }, 'one person’s work, and only theirs');
    assert.deepEqual(await shared({ assignee: [''] }), { ada: false, nobody: true }, 'nobody on it');
    assert.deepEqual(await shared({ assignee: [me, ''] }), { ada: true, nobody: true }, 'mine, or nobody’s yet');
    assert.deepEqual(await shared({ not: { assignee: [''] } }), { ada: true, nobody: false }, 'somebody on it');
    assert.deepEqual(await shared({ label: [label.id] }), { ada: true, nobody: false });
    assert.deepEqual(await shared({ label: [''] }), { ada: false, nobody: true }, 'no label at all');
    assert.deepEqual(await shared({ not: { label: [label.id] } }), { ada: false, nobody: true });
  });

  it('filters on a custom field, including the two questions a note can answer', async () => {
    const severity = await ok(`/api/workspaces/${workspaceId}/fields`, {
      project_id: projectId, name: 'Severity', kind: 'select', options: ['Low', 'High'],
    });
    const steps = await ok(`/api/workspaces/${workspaceId}/fields`, {
      project_id: projectId, name: 'Steps', kind: 'long_text',
    });
    const bad = await ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: projectId, title: 'Severe and described' });
    const mild = await ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: projectId, title: 'Mild and bare' });
    const answer = (task: any, field: any, value: string) => ok(`/api/workspaces/${workspaceId}/field-values`, {
      project_id: projectId, task_id: task.id, field_id: field.id, value,
    });
    await answer(bad, severity, 'High');
    await answer(bad, steps, 'Open it, then close it.');
    await answer(mild, severity, 'Low');

    const high = await ok(`/api/workspaces/${workspaceId}/views`, {
      project_id: projectId, name: 'Severe', filters: { field: { [severity.id]: ['High'] } },
    });
    const body = await (await open(`/s/${(await makeShare({ kind: 'tasks', project_id: projectId, view_id: high.id, include_done: 1 })).token}`)).text();
    assert.match(body, /Severe and described/);
    assert.equal(body.includes('Mild and bare'), false);

    const missing = await ok(`/api/workspaces/${workspaceId}/views`, {
      project_id: projectId, name: 'No steps', filters: { field: { [steps.id]: [''] } },
    });
    const bare = await (await open(`/s/${(await makeShare({ kind: 'tasks', project_id: projectId, view_id: missing.id, include_done: 1 })).token}`)).text();
    assert.match(bare, /Mild and bare/, 'which bugs are missing their steps is the question a note filter is for');
    assert.equal(bare.includes('Severe and described'), false);
  });

  /*
   * The clauses that are about a day, a group of columns, the words and the
   * author. Each has its own task that is not the answer, because a clause
   * nobody acts on is not an error: it is a longer list.
   */
  it('shows what the view shows, whichever clause it is made of', async () => {
    const me = (await ok('/api/session')).user.id;
    const project = await ok(`/api/workspaces/${workspaceId}/projects`, { name: 'Clauses', key: 'CL' });
    const states = await ok(`/api/workspaces/${workspaceId}/states?project_id=${project.id}`);
    const started = states.find((state: any) => state.group_key === 'started').id;
    const task = (body: Record<string, unknown>) => ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: project.id, ...body });
    await task({ title: 'Long overdue', due_date: '2020-01-01', description: 'The late invoice' });
    await task({ title: 'In hand', state_id: started, due_date: '2999-01-01' });
    await task({ title: 'Salary talk' });

    const shared = async (filters: Record<string, unknown>) => {
      const view = await ok(`/api/workspaces/${workspaceId}/views`, { project_id: project.id, name: 'One clause', filters });
      const share = await makeShare({ kind: 'tasks', project_id: project.id, view_id: view.id, include_done: 1 });
      const body = await (await open(`/s/${share.token}`)).text();
      return ['Long overdue', 'In hand', 'Salary talk'].filter((title) => body.includes(title));
    };
    assert.deepEqual(await shared({ due: 'overdue' }), ['Long overdue']);
    assert.deepEqual(await shared({ due: 'none' }), ['Salary talk']);
    assert.deepEqual(await shared({ group: ['started'] }), ['In hand']);
    assert.deepEqual(await shared({ text: 'late' }), ['Long overdue'], 'the words are looked for in the description too');
    assert.deepEqual(await shared({ cycle: [''], not: { group: ['started'] } }), ['Long overdue', 'Salary talk']);
    assert.deepEqual(await shared({ created_by: ['somebody-else'] }), []);
    assert.deepEqual(await shared({ created_by: [me], due: 'today' }), []);
    resetRateLimits();
  });

  it('counts overdue by the day of whoever made the link', async () => {
    // Pago Pago is twenty-five hours behind Kiritimati: today there is always
    // yesterday here, whatever the clock of the machine running this says.
    const project = await ok(`/api/workspaces/${workspaceId}/projects`, { name: 'Days', key: 'DY' });
    await ok(`/api/workspaces/${workspaceId}/tasks`, {
      project_id: project.id, title: 'Due on the far side', due_date: todayIn('Pacific/Pago_Pago'),
    });
    const view = await ok(`/api/workspaces/${workspaceId}/views`, { project_id: project.id, name: 'Late', filters: { due: 'overdue' } });
    const share = await makeShare({ kind: 'tasks', project_id: project.id, view_id: view.id });
    const holds = async () => (await (await open(`/s/${share.token}`)).text()).includes('Due on the far side');

    await ok('/api/me', { timezone: 'Pacific/Kiritimati' }, 'PATCH');
    assert.equal(await holds(), true);
    await ok('/api/me', { timezone: 'Pacific/Pago_Pago' }, 'PATCH');
    assert.equal(await holds(), false, 'it is due today where its maker is');
  });

  it('is gone with the view it was made from, and never becomes the whole project', async () => {
    const view = await ok(`/api/workspaces/${workspaceId}/views`, {
      project_id: projectId, name: 'Short-lived', filters: { priority: ['urgent'] },
    });
    const share = await makeShare({ kind: 'tasks', project_id: projectId, view_id: view.id });
    assert.equal((await open(`/s/${share.token}`)).status, 200);
    await ok(`/api/views/${view.id}`, undefined, 'DELETE');
    const response = await open(`/s/${share.token}`);
    assert.equal(response.status, 404);
    assert.equal((await response.text()).includes('Still to do'), false);
  });

  it('stays inside the view’s own project when the link names none, and is nothing when it names another', async () => {
    const other = await ok(`/api/workspaces/${workspaceId}/projects`, { name: 'Next door', key: 'ND' });
    await ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: other.id, title: 'Next door’s business' });
    const view = await ok(`/api/workspaces/${workspaceId}/views`, { project_id: projectId, name: 'Ours', filters: {} });
    const loose = await (await open(`/s/${(await makeShare({ kind: 'tasks', view_id: view.id })).token}`)).text();
    assert.match(loose, /Still to do/);
    assert.equal(loose.includes('Next door’s business'), false);
    const crossed = await makeShare({ kind: 'tasks', project_id: other.id, view_id: view.id });
    assert.equal((await open(`/s/${crossed.token}`)).status, 404);
  });

  it('shows nothing from a project it does not point at', async () => {
    const other = await ok(`/api/workspaces/${workspaceId}/projects`, { name: 'Private matters', key: 'PM' });
    await ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: other.id, title: 'Not for sharing' });

    const share = await makeShare({ kind: 'tasks', project_id: projectId, name: 'Open work' });
    const body = await (await open(`/s/${share.token}`)).text();
    assert.equal(body.includes('Not for sharing'), false);
  });
});

describe('a link a member makes', () => {
  // A member who could not open a private project made one link with no project on it, and every private task was on it.
  let lin = '';
  let linId = '';
  let closed = '';
  let diary = '';
  const as = async (who: string, path: string, body?: unknown) => {
    const response = await fetch(`${base}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), cookie: who },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };

  before(async () => {
    const invite = await ok(`/api/workspaces/${workspaceId}/invites`, { role: 'member' });
    resetRateLimits();
    const registered = await fetch(`${base}/api/auth/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'lin@example.com', name: 'Lin', password: 'another fine password' }),
    });
    lin = registered.headers.get('set-cookie')!.split(';')[0];
    linId = ((await registered.json()) as any).user.id;
    await as(lin, `/api/invites/${invite.code}/accept`, {});

    closed = (await ok(`/api/workspaces/${workspaceId}/projects`, { name: 'Board only', key: 'BO', visibility: 'private' })).id;
    await ok(`/api/workspaces/${workspaceId}/tasks`, { project_id: closed, title: 'Acquisition shortlist' });
    // Lin's own, private to her, and hung under the page Ada shares below.
    diary = (await as(lin, `/api/workspaces/${workspaceId}/pages`, {
      project_id: projectId, parent_id: pageId, title: 'Lin’s diary', content: 'Not for strangers.', access: 'private',
    })).body.id;
  });

  it('cannot reach a project or a page its maker may not read', async () => {
    const tasks = await as(lin, `/api/workspaces/${workspaceId}/shares`, { kind: 'tasks', name: 'Everything' });
    assert.equal(tasks.status, 403, 'a member shared the tasks of every project');
    const project = await as(lin, `/api/workspaces/${workspaceId}/shares`, { kind: 'tasks', project_id: closed });
    assert.equal(project.status, 403, 'a member shared a project they are not in');
    const adas = (await ok(`/api/workspaces/${workspaceId}/pages`, { title: 'Ada’s notes', access: 'private' })).id;
    const page = await as(lin, `/api/workspaces/${workspaceId}/shares`, { kind: 'page', page_id: adas });
    assert.equal(page.status, 403, 'a member shared somebody else’s private page');
  });

  it('is made by whoever made it, whatever the request claims', async () => {
    const share = await as(lin, `/api/workspaces/${workspaceId}/shares`, {
      kind: 'page', page_id: diary, created_by: get<any>(`SELECT id FROM users WHERE email = 'ada@example.com'`).id,
    });
    assert.equal(share.status, 200);
    assert.equal(share.body.created_by, linId);
  });

  it('shows strangers only what its maker may read', async () => {
    // Ada is not in Lin's private project, and Lin's diary is Lin's.
    const theirs = (await as(lin, `/api/workspaces/${workspaceId}/projects`, { name: 'Lin only', key: 'LO', visibility: 'private' })).body.id;
    assert.equal((await as(lin, `/api/workspaces/${workspaceId}/tasks`, { project_id: theirs, title: 'Lin’s plan' })).status, 200);

    const everything = await makeShare({ kind: 'tasks', name: 'Everything' });
    const tasks = await (await open(`/s/${everything.token}`)).text();
    assert.match(tasks, /Acquisition shortlist/);
    assert.equal(tasks.includes('Lin’s plan'), false, 'a workspace-wide link showed a project its maker is not in');

    const notes = await makeShare({ kind: 'page', page_id: pageId, project_id: projectId });
    const page = await (await open(`/s/${notes.token}`)).text();
    assert.match(page, /Known issues/);
    assert.equal(page.includes('Not for strangers'), false, 'a shared page brought a child private to somebody else');
  });
});
