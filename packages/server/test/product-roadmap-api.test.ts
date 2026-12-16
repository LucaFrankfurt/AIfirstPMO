/**
 * The roadmap over the wire: what a product may be linked to, who is told
 * about the link, and what the server will not take a client's word for.
 *
 * The visibility half is the one worth the length. A link has no visibility of
 * its own — it is whatever it points at — and the failure this file is written
 * against is quiet: a member who is not on a private project being sent the
 * ids of its milestones and tasks, and a progress bar on their screen that
 * moves when work nobody showed them is closed. So every door is asked: the
 * pull, the REST listing, the single-row read, and the write.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-product-roadmap-${process.pid}`;

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { Clock, productLinkId, timestampOf } from '@kolibri/shared';

const { server } = await import('../src/index.ts');
const { resetRateLimits } = await import('../src/kernel/identity/ratelimit.ts');

let base = '';

interface Person { cookie: string; id: string; token: string }

async function call(path: string, options: { cookie?: string; token?: string; body?: unknown; method?: string } = {}) {
  const response = await fetch(`${base}${path}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers: {
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null, setCookie: response.headers.get('set-cookie') };
}

async function ok<T = any>(path: string, options: Parameters<typeof call>[1] = {}): Promise<T> {
  const result = await call(path, options);
  if (result.status >= 400) throw new Error(`${result.status} ${path}: ${result.body?.message ?? ''}`);
  return result.body as T;
}

let rpcId = 0;
async function tool(token: string, name: string, args: Record<string, unknown> = {}) {
  const response = await ok('/mcp', {
    token, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } },
  });
  if (response.error) throw new Error(`${name}: ${response.error.message}`);
  if (response.result?.isError) throw new Error(`${name}: ${response.result.content?.[0]?.text ?? 'failed'}`);
  return response.result.structuredContent;
}

let author: Person;
let colleague: Person;
let workspace = '';
/** A project everybody in the workspace is on. */
let open = '';
/** A project only its creator is on. */
let closed = '';
let product = '';

const link = (person: Person, kind: string, subject: string, productId = product) =>
  call(`/api/workspaces/${workspace}/product-links`, {
    cookie: person.cookie,
    body: { id: productLinkId(productId, kind as never, subject), product_id: productId, subject_kind: kind, subject_id: subject },
  });

const pulledLinks = async (person: Person): Promise<{ id: string; subject_id: string; deleted_at: number | null }[]> =>
  (await ok(`/api/sync/pull?workspace=${workspace}&since=0`, { cookie: person.cookie })).changes?.productLink ?? [];

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const register = async (email: string): Promise<Person> => {
    resetRateLimits();
    const result = await call('/api/auth/register', {
      body: { email, name: email.split('@')[0], password: 'correct horse battery' },
    });
    if (result.status >= 400) throw new Error(`register ${email}: ${result.body?.message}`);
    return { cookie: result.setCookie!.split(';')[0], id: result.body.user.id, token: '' };
  };

  author = await register('roadmap-author@example.com');
  workspace = (await ok('/api/session', { cookie: author.cookie })).workspaces[0].id;
  author.token = (await ok('/api/tokens', { cookie: author.cookie, body: { name: 'mcp', workspaceId: workspace } })).token;
  await ok(`/api/workspaces/${workspace}`, { cookie: author.cookie, method: 'PATCH', body: { features: { products: true } } });

  const invite = await ok(`/api/workspaces/${workspace}/invites`, { cookie: author.cookie, body: { role: 'member' } });
  colleague = await register('roadmap-colleague@example.com');
  await ok(`/api/invites/${invite.code}/accept`, { cookie: colleague.cookie, body: {} });
  colleague.token = (await ok('/api/tokens', { cookie: colleague.cookie, body: { name: 'mcp', workspaceId: workspace } })).token;

  open = (await ok(`/api/workspaces/${workspace}/projects`, {
    cookie: author.cookie, body: { name: 'Website', key: 'WEB' },
  })).id;
  closed = (await ok(`/api/workspaces/${workspace}/projects`, {
    cookie: author.cookie, body: { name: 'Acquisition', key: 'ACQ', visibility: 'private' },
  })).id;
  product = (await ok(`/api/workspaces/${workspace}/products`, {
    cookie: author.cookie, body: { name: 'Buchung', status: 'active' },
  })).id;
});

after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});

describe('the roadmap fields on a product', () => {
  it('reads a rung it has never heard of as not assessed, and a non-day as no date', async () => {
    // These arrive in sync batches from devices that have been away, and a
    // newer build may know a rung this one does not. Null is the one answer
    // that claims nothing; the nearest rung would be a claim nobody made.
    const made = await ok(`/api/workspaces/${workspace}/products`, {
      cookie: author.cookie,
      body: { name: 'From the future', stage: 'hyperdrive', target_stage: 'pilot', target_date: 'next spring' },
    });
    assert.equal(made.stage, null);
    assert.equal(made.target_stage, 'pilot');
    assert.equal(made.target_date, null, 'a date that does not sort as a day cannot be late or on time');
  });

  it('keeps a rung on the ladder and an empty text box as nothing said', async () => {
    const made = await ok(`/api/workspaces/${workspace}/products`, {
      cookie: author.cookie,
      body: { name: 'Kalender', stage: 'pilot', target_date: '2027-03-31', audience: 'Praxen', limitations: '   ' },
    });
    assert.equal(made.stage, 'pilot');
    assert.equal(made.target_date, '2027-03-31');
    assert.equal(made.audience, 'Praxen');
    assert.equal(made.limitations, null);
  });

  it('starts every product unassessed, rather than guessing from the catalogue', async () => {
    const row = await ok(`/api/products/${product}`, { cookie: author.cookie });
    assert.equal(row.status, 'active');
    assert.equal(row.stage ?? null, null, 'on offer is not the same claim as ready');
  });
});

describe('what a product may be linked to', () => {
  it('refuses a kind that is not on the list, by name', async () => {
    const result = await call(`/api/workspaces/${workspace}/product-links`, {
      cookie: author.cookie, body: { product_id: product, subject_kind: 'meeting', subject_id: 'x' },
    });
    assert.equal(result.status, 400);
    assert.match(result.body.message, /meeting is not something a product can be linked to/);
  });

  it('refuses work that is not in this workspace', async () => {
    const result = await link(author, 'task', 'no-such-task');
    assert.equal(result.status, 400);
    assert.match(result.body.message, /no task no-such-task in this workspace/);
  });

  it('refuses a product that is not in this workspace', async () => {
    const result = await link(author, 'project', open, 'no-such-product');
    assert.equal(result.status, 400);
    assert.match(result.body.message, /no product/);
  });

  it('refuses a member who cannot see the work', async () => {
    // Filing a private project's work under a product would put the claim in
    // front of the people who can see it, as if made by somebody who knew.
    const result = await link(colleague, 'project', closed);
    assert.equal(result.status, 403);
  });

  it('puts back an edit that tries to re-point a link', async () => {
    const made = await link(author, 'project', open);
    assert.equal(made.status, 200);
    const other = (await ok(`/api/workspaces/${workspace}/projects`, {
      cookie: author.cookie, body: { name: 'Other', key: 'OTH' },
    })).id;
    const edited = await ok(`/api/product-links/${made.body.id}`, {
      cookie: author.cookie, method: 'PATCH', body: { subject_id: other },
    });
    assert.equal(edited.subject_id, open, 'its id names the old subject, so the subject stays');
  });

  it('writes one row when the same link is made twice', async () => {
    // The derived id is the whole of the offline story: two devices linking the
    // same thing while apart write one row and merge.
    const first = await link(author, 'module', (await ok(`/api/workspaces/${workspace}/modules`, {
      cookie: author.cookie, body: { name: 'Beta', project_id: open },
    })).id);
    const again = await call(`/api/workspaces/${workspace}/product-links`, {
      cookie: author.cookie, body: { id: first.body.id, product_id: product, subject_kind: 'module', subject_id: first.body.subject_id },
    });
    assert.equal(again.body.id, first.body.id);
    const rows = await ok(`/api/workspaces/${workspace}/product-links`, { cookie: author.cookie });
    assert.equal(rows.filter((row: any) => row.subject_id === first.body.subject_id).length, 1);
  });
});

describe('a link into a private project', () => {
  let task = '';
  let linkId = '';

  before(async () => {
    task = (await ok(`/api/workspaces/${workspace}/tasks`, {
      cookie: author.cookie, body: { project_id: closed, title: 'Due diligence' },
    })).id;
    const made = await link(author, 'task', task);
    assert.equal(made.status, 200);
    linkId = made.body.id;
  });

  it('reaches the author’s devices', async () => {
    assert.ok((await pulledLinks(author)).some((row) => row.id === linkId));
  });

  it('does not mirror to a member who is not on the project', async () => {
    assert.ok(!(await pulledLinks(colleague)).some((row) => row.id === linkId),
      'the pull handed over the id of a task in a private project');
  });

  it('is not in that member’s listing, and not readable, patchable or deletable by them', async () => {
    const rows = await ok(`/api/workspaces/${workspace}/product-links`, { cookie: colleague.cookie });
    assert.ok(!rows.some((row: any) => row.id === linkId));
    const path = `/api/product-links/${linkId}`;
    assert.equal((await call(path, { cookie: colleague.cookie })).status, 403);
    assert.equal((await call(path, { cookie: colleague.cookie, method: 'DELETE' })).status, 403);
    assert.ok((await ok(path, { cookie: author.cookie })).id, 'and it is still there afterwards');
  });

  it('is counted for the author over MCP, and is not there at all for the member', async () => {
    // The same rule the pull follows, so an assistant and the screen agree for
    // each of them — and the member's answer carries no trace of the task, not
    // its name and not its weight in the total.
    const mine = await tool(author.token, 'product_roadmap', { product: 'Buchung' });
    const theirs = await tool(colleague.token, 'product_roadmap', { product: 'Buchung' });
    const names = (answer: any): string[] => answer.products[0].items.map((item: any) => item.name);
    assert.ok(names(mine).some((name) => name.includes('Due diligence')));
    assert.ok(!names(theirs).some((name) => name.includes('Due diligence')), 'MCP named a private task');
    assert.equal(mine.products[0].work.total - theirs.products[0].work.total, 1);
  });
});

describe('a link into an open project', () => {
  it('reaches every member, and leaves with its product', async () => {
    const task = (await ok(`/api/workspaces/${workspace}/tasks`, {
      cookie: author.cookie, body: { project_id: open, title: 'Landing page' },
    })).id;
    const doomed = (await ok(`/api/workspaces/${workspace}/products`, {
      cookie: author.cookie, body: { name: 'Doomed' },
    })).id;
    const made = await link(author, 'task', task, doomed);
    assert.ok((await pulledLinks(colleague)).some((row) => row.id === made.body.id));

    await ok(`/api/products/${doomed}`, { cookie: author.cookie, method: 'DELETE' });
    const after = (await pulledLinks(colleague)).find((row) => row.id === made.body.id);
    assert.ok(after?.deleted_at, 'a deleted product left its claim on the task behind');
    // The work is not the product's to delete.
    assert.equal((await ok(`/api/tasks/${task}`, { cookie: author.cookie })).deleted_at, null);

    await ok(`/api/products/${doomed}`, { cookie: author.cookie, method: 'PATCH', body: { deleted_at: null } });
    const restored = (await pulledLinks(colleague)).find((row) => row.id === made.body.id);
    assert.equal(restored?.deleted_at, null, 'restoring the product brought its links back');
  });
});

describe('a topic', () => {
  /*
   * Something on the roadmap that is not sold — "Domainkauf über uns" — and may
   * become a product later. A row of `products` with `kind: 'topic'`, kept out
   * of the catalogue in one place and refused a commercial half at the door.
   */
  let topic = '';

  before(async () => {
    topic = (await ok(`/api/workspaces/${workspace}/products`, {
      cookie: author.cookie, body: { name: 'Domainkauf über uns', kind: 'topic', status: 'draft', stage: 'planned' },
    })).id;
  });

  it('is kept as a topic, on the roadmap and out of the catalogue', async () => {
    assert.equal((await ok(`/api/products/${topic}`, { cookie: author.cookie })).kind, 'topic');
    const listed = await tool(author.token, 'list_products');
    assert.ok(!listed.products.some((row: any) => row.id === topic), 'list_products counted a topic as a product');
    const roadmap = await tool(author.token, 'product_roadmap', { product: 'Domainkauf über uns' });
    assert.equal(roadmap.products[0].kind, 'topic');
    assert.equal(roadmap.products[0].offered, null, 'a topic is not offered or withdrawn — it is not sold');
  });

  it('refuses a price, a cost, a person and a place in a package', async () => {
    const refused = async (collection: string, body: Record<string, unknown>) => {
      const result = await call(`/api/workspaces/${workspace}/${collection}`, { cookie: author.cookie, body });
      assert.equal(result.status, 422, `${collection} on a topic was accepted`);
      assert.match(result.body.message, /topic/);
    };
    await refused('product-prices', { product_id: topic, name: 'List', kind: 'list', amount: 1000 });
    await refused('product-costs', { product_id: topic, name: 'Registrar', basis: 'unit', amount: 800 });
    await refused('product-contributors', { product_id: topic, name: 'Registrar GmbH', fee: 100 });
    await refused('product-parts', { product_id: product, part_id: topic, quantity: 1 });
  });

  it('tells a product tool what it is, rather than that it is not there', async () => {
    await assert.rejects(
      () => tool(author.token, 'set_product_price', { product: 'Domainkauf über uns', amount: '10' }),
      /is a roadmap topic, not a product/,
    );
  });

  it('becomes a product with its id, its rung and its links, and can go back while it is still bare', async () => {
    const task = (await ok(`/api/workspaces/${workspace}/tasks`, {
      cookie: author.cookie, body: { project_id: open, title: 'Registrar-API anbinden' },
    })).id;
    assert.equal((await link(author, 'task', task, topic)).status, 200);

    const converted = await tool(author.token, 'update_product', { product: topic, kind: 'single' });
    assert.deepEqual(converted.changed, ['kind']);
    const listed = await tool(author.token, 'list_products');
    assert.ok(listed.products.some((row: any) => row.id === topic), 'the converted topic is not in the catalogue');
    const roadmap = await tool(author.token, 'product_roadmap', { product: topic });
    assert.equal(roadmap.products[0].kind, 'product');
    assert.equal(roadmap.products[0].stage, 'planned', 'the rung survived');
    assert.equal(roadmap.products[0].work.total, 1, 'the link survived');

    // Bare, so the undo is allowed.
    await tool(author.token, 'update_product', { product: topic, kind: 'topic' });
    assert.equal((await ok(`/api/products/${topic}`, { cookie: author.cookie })).kind, 'topic');
  });

  it('cannot be made of a product that has a commercial half', async () => {
    await tool(author.token, 'update_product', { product: topic, kind: 'single' });
    await tool(author.token, 'set_product_price', { product: topic, amount: '12.00' });
    const result = await call(`/api/products/${topic}`, { cookie: author.cookie, method: 'PATCH', body: { kind: 'topic' } });
    assert.equal(result.status, 422);
    assert.match(result.body.message, /has prices, so it stays a product/);
    assert.equal((await ok(`/api/products/${topic}`, { cookie: author.cookie })).kind, 'single');
  });

  it('is refused a price when created over MCP, before anything is written', async () => {
    await assert.rejects(
      () => tool(author.token, 'create_product', { name: 'Telefonbot', kind: 'topic', price: '9.00' }),
      /takes no price/,
    );
    const rows = await ok(`/api/workspaces/${workspace}/products`, { cookie: author.cookie });
    assert.ok(!rows.some((row: any) => row.name === 'Telefonbot'), 'the topic was made and the call still failed');
  });
});

describe('where a product has stood', () => {
  let item = '';

  before(async () => {
    item = (await ok(`/api/workspaces/${workspace}/products`, {
      cookie: author.cookie, body: { name: 'Kalender-Sync', stage: 'building' },
    })).id;
  });

  it('stamps when the rung moved, and takes no client’s word for it', async () => {
    const made = await ok(`/api/products/${item}`, { cookie: author.cookie });
    assert.ok(made.stage_changed_at > 0, 'created on a rung is when it got there');
    // A phone a week fast would make every pilot older; the server's clock says it.
    const forged = await ok(`/api/products/${item}`, {
      cookie: author.cookie, method: 'PATCH', body: { name: 'Kalender-Sync', stage_changed_at: 1 },
    });
    assert.equal(forged.stage_changed_at, made.stage_changed_at);
    const moved = await ok(`/api/products/${item}`, { cookie: author.cookie, method: 'PATCH', body: { stage: 'pilot' } });
    assert.ok(moved.stage_changed_at >= made.stage_changed_at);
    const same = await ok(`/api/products/${item}`, { cookie: author.cookie, method: 'PATCH', body: { stage: 'pilot', audience: 'Praxen' } });
    assert.equal(same.stage_changed_at, moved.stage_changed_at, 'the same rung written again is not a move');
  });

  it('keeps a trail of the rung, the target and the kind — and not of the figures', async () => {
    await ok(`/api/products/${item}`, { cookie: author.cookie, method: 'PATCH', body: { target_stage: 'available', target_date: '2027-06-30' } });
    const trail = await ok(`/api/products/${item}/activity`, { cookie: colleague.cookie });
    const fields = trail.filter((row: any) => row.verb === 'updated').map((row: any) => row.field);
    assert.ok(fields.includes('stage'));
    assert.ok(fields.includes('target_stage'));
    assert.ok(fields.includes('target_date'));
    assert.ok(!fields.includes('audience'), 'who it is for is text, not a move on the roadmap');
    const stage = trail.find((row: any) => row.field === 'stage');
    assert.deepEqual([stage.old_value, stage.new_value], ['building', 'pilot']);
    assert.ok(trail.some((row: any) => row.verb === 'created'));
  });

  it('shows in the audit log under the product’s name', async () => {
    const audit = await ok(`/api/workspaces/${workspace}/audit`, { cookie: author.cookie });
    assert.ok(audit.entries.some((row: any) => row.product_id === item && row.product_name === 'Kalender-Sync'));
  });
});

describe('the work count everybody reads', () => {
  /*
   * Two numbers on the product, kept by the server over every linked task —
   * the private projects included — so a member outside a private project reads
   * the same progress as the people on it, and still not one of its tasks.
   */
  let counted = '';
  let secret = '';
  let shared = '';
  let module = '';

  const product = async () => ok(`/api/products/${counted}`, { cookie: author.cookie });
  const doneIn = async (project: string) => (await ok(`/api/workspaces/${workspace}/states?project_id=${project}`, { cookie: author.cookie }))
    .find((row: any) => row.group_key === 'completed').id;

  before(async () => {
    counted = (await ok(`/api/workspaces/${workspace}/products`, {
      cookie: author.cookie, body: { name: 'Online-Terminbuchung', stage: 'building' },
    })).id;
    module = (await ok(`/api/workspaces/${workspace}/modules`, { cookie: author.cookie, body: { name: 'Buchungsmaske', project_id: open } })).id;
    shared = (await ok(`/api/workspaces/${workspace}/tasks`, { cookie: author.cookie, body: { project_id: open, title: 'Maske bauen', module_id: module } })).id;
    secret = (await ok(`/api/workspaces/${workspace}/tasks`, { cookie: author.cookie, body: { project_id: closed, title: 'Preis verhandeln' } })).id;
    assert.equal((await link(author, 'module', module, counted)).status, 200);
    assert.equal((await link(author, 'task', secret, counted)).status, 200);
  });

  it('counts everything linked, the private project included', async () => {
    const row = await product();
    assert.deepEqual([row.work_total, row.work_done], [2, 0]);
  });

  it('gives a member outside the private project the number and not the task', async () => {
    const theirs = (await tool(colleague.token, 'product_roadmap', { product: counted })).products[0];
    assert.deepEqual([theirs.work.total, theirs.work_all.total, theirs.work_not_visible], [1, 2, 1]);
    assert.ok(!theirs.items.some((item: any) => /Preis verhandeln/.test(item.name)), 'the count leaked a name');
    const mine = (await tool(author.token, 'product_roadmap', { product: counted })).products[0];
    assert.equal(mine.work_not_visible, 0);
  });

  it('moves when a task is closed, moved out of a linked module, or its module goes', async () => {
    await ok(`/api/tasks/${secret}`, { cookie: author.cookie, method: 'PATCH', body: { state_id: await doneIn(closed) } });
    assert.deepEqual([(await product()).work_total, (await product()).work_done], [2, 1], 'closing a private task moves everybody’s bar');

    await ok(`/api/tasks/${shared}`, { cookie: author.cookie, method: 'PATCH', body: { module_id: null } });
    assert.equal((await product()).work_total, 1, 'a task taken out of the linked module stops counting');
    await ok(`/api/tasks/${shared}`, { cookie: author.cookie, method: 'PATCH', body: { module_id: module } });
    assert.equal((await product()).work_total, 2);

    await ok(`/api/modules/${module}`, { cookie: author.cookie, method: 'DELETE' });
    assert.equal((await product()).work_total, 1, 'a deleted module is not part of anything');
    await ok(`/api/modules/${module}`, { cookie: author.cookie, method: 'PATCH', body: { deleted_at: null } });
    assert.equal((await product()).work_total, 2, 'and restoring it brings its work back');
  });

  it('moves when a link is taken away, and is not a client’s to set', async () => {
    const forged = await ok(`/api/products/${counted}`, { cookie: author.cookie, method: 'PATCH', body: { work_total: 99, work_done: 99 } });
    assert.equal(forged.work_total, 2);
    await ok(`/api/product-links/${productLinkId(counted, 'task', secret)}`, { cookie: author.cookie, method: 'DELETE' });
    assert.deepEqual([(await product()).work_total, (await product()).work_done], [1, 0]);
  });
});

describe('being told when a product moves', () => {
  let watched = '';
  const notes = async (person: Person) =>
    ((await ok(`/api/sync/pull?workspace=${workspace}&since=0`, { cookie: person.cookie })).changes?.notification ?? [])
      .filter((row: any) => row.product_id === watched);

  before(async () => {
    // The author makes it, so the author owns it.
    watched = (await ok(`/api/workspaces/${workspace}/products`, {
      cookie: author.cookie, body: { name: 'Videosprechstunde', kind: 'topic', status: 'draft', stage: 'idea' },
    })).id;
    await ok(`/api/products/${watched}`, { cookie: colleague.cookie, method: 'PATCH', body: { watchers: [colleague.id] } });
  });

  it('tells a watcher the new rung, and not the person who moved it', async () => {
    await ok(`/api/products/${watched}`, { cookie: author.cookie, method: 'PATCH', body: { stage: 'building' } });
    const theirs = await notes(colleague);
    assert.equal(theirs.length, 1);
    assert.equal(theirs[0].kind, 'product');
    assert.match(theirs[0].title, /Videosprechstunde is now: In development/);
    assert.equal((await notes(author)).length, 0, 'the author moved it and was told about it');
  });

  it('tells the owner when somebody else moves it', async () => {
    await ok(`/api/products/${watched}`, { cookie: colleague.cookie, method: 'PATCH', body: { stage: 'pilot' } });
    const owner = await notes(author);
    assert.equal(owner.length, 1);
    assert.match(owner[0].title, /Pilot/);
  });

  it('stays quiet for an edit that is not a move, and says so when a topic becomes a product', async () => {
    await ok(`/api/products/${watched}`, { cookie: author.cookie, method: 'PATCH', body: { audience: 'Praxen', target_date: '2027-01-31' } });
    assert.equal((await notes(colleague)).length, 1, 'a changed text or date rang the bell');
    await ok(`/api/products/${watched}`, { cookie: author.cookie, method: 'PATCH', body: { kind: 'single' } });
    const theirs = await notes(colleague);
    assert.equal(theirs.length, 2);
    assert.ok(theirs.some((row: any) => /is a product now/.test(row.title)));
  });
});

describe('taking a product off the roadmap', () => {
  let off = '';

  before(async () => {
    off = (await ok(`/api/workspaces/${workspace}/products`, {
      cookie: author.cookie, body: { name: 'Faxanbindung', stage: 'available', status: 'active' },
    })).id;
  });

  it('keeps a reason, stamps when, and reads a word it does not know as other', async () => {
    const hidden = await ok(`/api/products/${off}`, {
      cookie: author.cookie, method: 'PATCH', body: { roadmap_hidden: 'superseded', roadmap_hidden_note: 'Durch E-Mail ersetzt' },
    });
    assert.equal(hidden.roadmap_hidden, 'other', 'an older build must not bring it back for not knowing the word');
    assert.ok(hidden.roadmap_hidden_at > 0);
    assert.equal(hidden.roadmap_hidden_note, 'Durch E-Mail ersetzt');
    assert.equal(hidden.status, 'active', 'off the roadmap is not off the catalogue');
  });

  it('is left out of the roadmap over MCP unless asked for, and says why when it is', async () => {
    const plain = await tool(author.token, 'product_roadmap');
    assert.ok(!plain.products.some((row: any) => row.id === off));
    const all = await tool(author.token, 'product_roadmap', { include_hidden: true });
    const row = all.products.find((entry: any) => entry.id === off);
    assert.equal(row.hidden.reason, 'other');
    assert.equal(row.hidden.note, 'Durch E-Mail ersetzt');
    assert.ok((await tool(author.token, 'list_products')).products.some((entry: any) => entry.id === off), 'and it is still in the catalogue');
  });

  it('comes back with its note and stamp cleared, and the trail keeps both moves', async () => {
    await tool(author.token, 'update_product', { product: off, roadmap_hidden: null });
    const back = await ok(`/api/products/${off}`, { cookie: author.cookie });
    assert.equal(back.roadmap_hidden, null);
    assert.equal(back.roadmap_hidden_note, null, 'a note saying why it was off reads as a contradiction once it is on');
    assert.equal(back.roadmap_hidden_at, null);
    const trail = await ok(`/api/products/${off}/activity`, { cookie: author.cookie });
    const moves = trail.filter((entry: any) => entry.field === 'roadmap_hidden').map((entry: any) => entry.new_value ?? null);
    assert.deepEqual(moves.sort(), ['other', null].sort());
    await assert.rejects(() => tool(author.token, 'update_product', { product: off, roadmap_hidden: 'gone' }), /roadmap_hidden must be one of/);
  });
});

describe('who may take a product off the roadmap', () => {
  // The author runs the workspace and made `theirs`; the colleague is a member
  // and made `mine`. The rung stays everybody's to report; leaving the roadmap
  // is the owner's or an admin's to decide.
  let theirs = '';
  let mine = '';

  before(async () => {
    theirs = (await ok(`/api/workspaces/${workspace}/products`, {
      cookie: author.cookie, body: { name: 'Terminerinnerung', stage: 'available', status: 'active' },
    })).id;
    mine = (await ok(`/api/workspaces/${workspace}/products`, {
      cookie: colleague.cookie, body: { name: 'Wartelistenplatz', stage: 'pilot', status: 'active' },
    })).id;
  });

  it('refuses a member who neither owns it nor runs the workspace, and still lets them move its rung', async () => {
    const refused = await call(`/api/products/${theirs}`, {
      cookie: colleague.cookie, method: 'PATCH', body: { roadmap_hidden: 'done' },
    });
    assert.equal(refused.status, 403);
    assert.equal((await ok(`/api/products/${theirs}`, { cookie: author.cookie })).roadmap_hidden, null);
    const moved = await ok(`/api/products/${theirs}`, { cookie: colleague.cookie, method: 'PATCH', body: { stage: 'sunset' } });
    assert.equal(moved.stage, 'sunset', 'reporting where it stands is not deciding what the roadmap is about');
    await assert.rejects(
      () => tool(colleague.token, 'update_product', { product: theirs, roadmap_hidden: 'done' }),
      /owner or a workspace admin/,
      'MCP is the same door',
    );
  });

  it('lets the owner take their own off, and an admin put it back', async () => {
    const off = await ok(`/api/products/${mine}`, {
      cookie: colleague.cookie, method: 'PATCH', body: { roadmap_hidden: 'on_hold', roadmap_hidden_note: 'Nach dem Relaunch' },
    });
    assert.equal(off.roadmap_hidden, 'on_hold');
    const back = await ok(`/api/products/${mine}`, { cookie: author.cookie, method: 'PATCH', body: { roadmap_hidden: null } });
    assert.equal(back.roadmap_hidden, null);
  });

  it('does not ask about a reason or a note sent back unchanged', async () => {
    // A device sends what it has; a write that decides nothing must not fail
    // for the parts of the row it did not change.
    await ok(`/api/products/${theirs}`, { cookie: author.cookie, method: 'PATCH', body: { roadmap_hidden: 'done', roadmap_hidden_note: 'Läuft' } });
    const same = await ok(`/api/products/${theirs}`, {
      cookie: colleague.cookie, method: 'PATCH',
      body: { roadmap_hidden: 'done', roadmap_hidden_note: 'Läuft', audience: 'Praxen' },
    });
    assert.equal(same.audience, 'Praxen');
    const note = await call(`/api/products/${theirs}`, {
      cookie: colleague.cookie, method: 'PATCH', body: { roadmap_hidden_note: 'Doch nicht' },
    });
    assert.equal(note.status, 403, 'the note is part of the decision');
  });

  it('follows the owner when it changes hands', async () => {
    await ok(`/api/products/${theirs}`, { cookie: author.cookie, method: 'PATCH', body: { owner_id: colleague.id } });
    const back = await ok(`/api/products/${theirs}`, { cookie: colleague.cookie, method: 'PATCH', body: { roadmap_hidden: null } });
    assert.equal(back.roadmap_hidden, null);
  });
});

describe('being told it left the roadmap', () => {
  let leaving = '';
  const notes = async (person: Person) =>
    ((await ok(`/api/sync/pull?workspace=${workspace}&since=0`, { cookie: person.cookie })).changes?.notification ?? [])
      .filter((row: any) => row.product_id === leaving);

  before(async () => {
    leaving = (await ok(`/api/workspaces/${workspace}/products`, {
      cookie: author.cookie, body: { name: 'SMS-Versand', stage: 'planned', status: 'draft' },
    })).id;
    await ok(`/api/products/${leaving}`, { cookie: colleague.cookie, method: 'PATCH', body: { watchers: [colleague.id] } });
  });

  it('tells a watcher why, with the note, and not the person who did it', async () => {
    await ok(`/api/products/${leaving}`, {
      cookie: author.cookie, method: 'PATCH', body: { roadmap_hidden: 'out_of_scope', roadmap_hidden_note: 'Zu teuer pro Nachricht' },
    });
    const theirs = await notes(colleague);
    assert.equal(theirs.length, 1);
    assert.match(theirs[0].title, /SMS-Versand is off the roadmap: Out of scope/);
    assert.equal(theirs[0].body, 'Zu teuer pro Nachricht');
    assert.equal((await notes(author)).length, 0);
  });

  it('stays quiet when only the note changes, and says so when a new reason is chosen', async () => {
    await ok(`/api/products/${leaving}`, { cookie: author.cookie, method: 'PATCH', body: { roadmap_hidden_note: 'Zu teuer, siehe Angebot' } });
    assert.equal((await notes(colleague)).length, 1, 'explaining the reason better rang the bell');
    await ok(`/api/products/${leaving}`, { cookie: author.cookie, method: 'PATCH', body: { roadmap_hidden: 'on_hold' } });
    const theirs = await notes(colleague);
    assert.equal(theirs.length, 2);
    assert.ok(theirs.some((row: any) => /off the roadmap: On hold/.test(row.title)));
  });

  it('tells them when it comes back', async () => {
    await ok(`/api/products/${leaving}`, { cookie: author.cookie, method: 'PATCH', body: { roadmap_hidden: null } });
    const theirs = await notes(colleague);
    assert.equal(theirs.length, 3);
    assert.ok(theirs.some((row: any) => /SMS-Versand is back on the roadmap/.test(row.title)));
  });
});

describe('the workspace’s rule for what is done', () => {
  const DAY = 86_400_000;
  let rule: typeof import('../src/modules/products/roadmap-rule.ts');
  let done = '';
  let pilot = '';
  let archived = '';
  const read = (id: string) => ok(`/api/products/${id}`, { cookie: author.cookie });

  before(async () => {
    rule = await import('../src/modules/products/roadmap-rule.ts');
    // The colleague watches it; the author owns it — and neither of them is
    // the one taking it off, so both hear about it.
    done = (await ok(`/api/workspaces/${workspace}/products`, {
      cookie: author.cookie, body: { name: 'Online-Terminbuchung', stage: 'available', status: 'active', watchers: [colleague.id] },
    })).id;
    pilot = (await ok(`/api/workspaces/${workspace}/products`, {
      cookie: author.cookie, body: { name: 'Rezeptbestellung', stage: 'pilot', status: 'active' },
    })).id;
    archived = (await ok(`/api/workspaces/${workspace}/products`, {
      cookie: author.cookie, body: { name: 'Alte Buchung', stage: 'available', status: 'active', archived: 1 },
    })).id;
  });

  after(async () => {
    await ok(`/api/workspaces/${workspace}/roadmap-rule`, {
      cookie: author.cookie, method: 'PATCH', body: { hide_available_after_days: null },
    });
  });

  it('is off until an admin switches it on, and only an admin may', async () => {
    const before = await ok(`/api/workspaces/${workspace}/roadmap-rule`, { cookie: colleague.cookie });
    assert.equal(before.hide_available_after_days, null);
    assert.equal(before.decided_at, null, 'nobody has decided anything yet');
    const member = await call(`/api/workspaces/${workspace}/roadmap-rule`, {
      cookie: colleague.cookie, method: 'PATCH', body: { hide_available_after_days: 90 },
    });
    assert.equal(member.status, 403);
    for (const wrong of [0, -5, 4000, 1.5, 'soon']) {
      const refused = await call(`/api/workspaces/${workspace}/roadmap-rule`, {
        cookie: author.cookie, method: 'PATCH', body: { hide_available_after_days: wrong },
      });
      assert.equal(refused.status, 400, `${wrong} days is not a rule anybody meant`);
    }
    const set = await ok(`/api/workspaces/${workspace}/roadmap-rule`, {
      cookie: author.cookie, method: 'PATCH', body: { hide_available_after_days: 90 },
    });
    assert.equal(set.hide_available_after_days, 90);
    assert.equal(set.hidden_now, 0, 'nothing has been available for ninety days yet');
    assert.equal((await ok(`/api/workspaces/${workspace}/roadmap-rule`, { cookie: colleague.cookie })).hide_available_after_days, 90);
    // The feature switches live in the same column and must survive it.
    assert.equal((await ok('/api/session', { cookie: author.cookie })).workspaces[0].features.products, true);
  });

  it('keeps who decided it and when, and refuses a decision older than the one standing', async () => {
    const standing = await ok(`/api/workspaces/${workspace}/roadmap-rule`, { cookie: author.cookie });
    assert.equal(standing.decided_by, author.id);
    assert.ok(standing.decided_at > 0);
    // Decided on a train an hour before somebody set the rule that stands, and
    // sent when the train came out of the tunnel: the later decision wins.
    const late = await call(`/api/workspaces/${workspace}/roadmap-rule`, {
      cookie: author.cookie, method: 'PATCH', body: { hide_available_after_days: 30, decided_at: standing.decided_at - 3_600_000 },
    });
    assert.equal(late.status, 409);
    assert.equal(late.body.error ?? late.body.code, 'roadmap_rule_newer');
    assert.equal((await ok(`/api/workspaces/${workspace}/roadmap-rule`, { cookie: author.cookie })).hide_available_after_days, 90);
    // A clock from the future is read as now rather than winning every argument.
    const future = await ok(`/api/workspaces/${workspace}/roadmap-rule`, {
      cookie: author.cookie, method: 'PATCH', body: { hide_available_after_days: 90, decided_at: Date.now() + 86_400_000 },
    });
    assert.ok(future.decided_at <= Date.now());
  });

  it('takes off what has been available that long, as itself, and tells the owner and the watchers', async () => {
    assert.equal(rule.hideWhatIsDone(Date.now() + 91 * DAY, workspace), 1);
    const row = await read(done);
    assert.equal(row.roadmap_hidden, 'done');
    assert.equal(row.roadmap_hidden_auto, 1);
    assert.ok(row.roadmap_hidden_at > 0);
    assert.equal((await read(pilot)).roadmap_hidden, null, 'a pilot is not done, however long');
    assert.equal((await read(archived)).roadmap_hidden, null, 'archived is already off the roadmap');

    const trail = await ok(`/api/products/${done}/activity`, { cookie: author.cookie });
    const entry = trail.find((line: any) => line.field === 'roadmap_hidden');
    assert.equal(entry.actor_id, 'system', 'the trail must not put a person’s name to the rule');

    for (const person of [author, colleague]) {
      const told = ((await ok(`/api/sync/pull?workspace=${workspace}&since=0`, { cookie: person.cookie })).changes?.notification ?? [])
        .filter((note: any) => note.product_id === done);
      assert.equal(told.length, 1);
      assert.match(told[0].title, /Online-Terminbuchung has been available for \d+ days and is off the roadmap: Done/);
    }

    const answer = await tool(author.token, 'product_roadmap', { include_hidden: true });
    assert.equal(answer.hide_available_after_days, 90);
    assert.equal(answer.products.find((entry: any) => entry.id === done).hidden.automatic, true);
    assert.equal(rule.hideWhatIsDone(Date.now() + 91 * DAY, workspace), 0, 'twice is once');
  });

  it('does not take off again what somebody put back, until its rung moves', async () => {
    const back = await ok(`/api/products/${done}`, { cookie: author.cookie, method: 'PATCH', body: { roadmap_hidden: null } });
    assert.equal(back.roadmap_hidden_auto, 0);
    assert.ok(back.roadmap_shown_at > 0);
    assert.equal(rule.hideWhatIsDone(Date.now() + 400 * DAY, workspace), 0, 'the rule argued with a person');

    await ok(`/api/products/${done}`, { cookie: author.cookie, method: 'PATCH', body: { stage: 'pilot' } });
    await ok(`/api/products/${done}`, { cookie: author.cookie, method: 'PATCH', body: { stage: 'available' } });
    assert.equal(rule.hideWhatIsDone(Date.now() + 91 * DAY, workspace), 1, 'a new rung is a new question');
  });

  it('stops saying automatically once a person changes the reason, and takes no client’s word for the mark', async () => {
    const changed = await ok(`/api/products/${done}`, { cookie: author.cookie, method: 'PATCH', body: { roadmap_hidden: 'out_of_scope' } });
    assert.equal(changed.roadmap_hidden_auto, 0);
    const forged = await ok(`/api/products/${pilot}`, { cookie: author.cookie, method: 'PATCH', body: { roadmap_hidden_auto: 1, roadmap_shown_at: 1 } });
    assert.equal(forged.roadmap_hidden_auto, 0);
    assert.equal(forged.roadmap_shown_at, null);
  });

  it('does nothing once it is switched off', async () => {
    await ok(`/api/products/${done}`, { cookie: author.cookie, method: 'PATCH', body: { roadmap_hidden: null } });
    await ok(`/api/products/${done}`, { cookie: author.cookie, method: 'PATCH', body: { stage: 'pilot' } });
    await ok(`/api/products/${done}`, { cookie: author.cookie, method: 'PATCH', body: { stage: 'available' } });
    await ok(`/api/workspaces/${workspace}/roadmap-rule`, { cookie: author.cookie, method: 'PATCH', body: { hide_available_after_days: null } });
    assert.equal(rule.hideWhatIsDone(Date.now() + 900 * DAY), 0);
  });
});

describe('the rule, over MCP', () => {
  after(async () => {
    await ok(`/api/workspaces/${workspace}/roadmap-rule`, {
      cookie: author.cookie, method: 'PATCH', body: { hide_available_after_days: null },
    });
  });

  it('is set by an admin, refused to a member, and read back in the roadmap', async () => {
    await assert.rejects(() => tool(colleague.token, 'set_roadmap_rule', { hide_available_after_days: 60 }), /owner or admin/);
    const set = await tool(author.token, 'set_roadmap_rule', { hide_available_after_days: 60 });
    assert.equal(set.hide_available_after_days, 60);
    assert.equal(typeof set.hidden_now, 'number');
    assert.equal((await tool(author.token, 'product_roadmap')).hide_available_after_days, 60);
    await assert.rejects(() => tool(author.token, 'set_roadmap_rule', { hide_available_after_days: 2.5 }), /whole number|integer/);
    const off = await tool(author.token, 'set_roadmap_rule', { hide_available_after_days: null });
    assert.equal(off.hide_available_after_days, null);
  });
});

describe('a rung set before the server dated it', () => {
  const DAY = 86_400_000;
  let old = '';
  let db: typeof import('../src/kernel/platform/db/index.ts');
  let rule: typeof import('../src/modules/products/roadmap-rule.ts');

  before(async () => {
    db = await import('../src/kernel/platform/db/index.ts');
    rule = await import('../src/modules/products/roadmap-rule.ts');
    old = (await ok(`/api/workspaces/${workspace}/products`, {
      cookie: author.cookie, body: { name: 'Altes Kursangebot', stage: 'available', status: 'active' },
    })).id;
    // As a product moved before `stage_changed_at` existed looks: a rung, the
    // stamp of the write that set it, and no date.
    db.run(`UPDATE products SET stage_changed_at = NULL WHERE id = ?`, old);
  });

  after(async () => {
    await ok(`/api/workspaces/${workspace}/roadmap-rule`, {
      cookie: author.cookie, method: 'PATCH', body: { hide_available_after_days: null },
    });
  });

  it('is left alone by the rule while it has no date', async () => {
    await ok(`/api/workspaces/${workspace}/roadmap-rule`, { cookie: author.cookie, method: 'PATCH', body: { hide_available_after_days: 30 } });
    rule.hideWhatIsDone(Date.now() + 400 * DAY, workspace);
    assert.equal((await ok(`/api/products/${old}`, { cookie: author.cookie })).roadmap_hidden, null, 'an unknown age was guessed');
  });

  it('is dated from the stamp of the write that set the rung, and then counts', async () => {
    const stored = db.get<Record<string, unknown>>(`SELECT clocks FROM products WHERE id = ?`, old)!;
    const setAt = timestampOf(JSON.parse(String(stored.clocks)).stage);
    assert.ok(rule.backfillStageStamps() >= 1);
    const dated = await ok(`/api/products/${old}`, { cookie: author.cookie });
    assert.equal(dated.stage_changed_at, setAt);
    assert.equal(dated.stage, 'available', 'dating it must not move it');
    assert.equal(rule.backfillStageStamps(), 0, 'twice is once');
    const hiddenNow = async () => (await ok(`/api/products/${old}`, { cookie: author.cookie })).roadmap_hidden;
    rule.hideWhatIsDone(setAt + 29 * DAY, workspace);
    assert.equal(await hiddenNow(), null, 'taken off before it had earned it');
    rule.hideWhatIsDone(setAt + 31 * DAY, workspace);
    assert.equal(await hiddenNow(), 'done');
  });

  it('reads a device’s stamp a day later than it says, and the server’s as it is', async () => {
    // A device's clock is right to within what it measured; the server's is
    // the timeline. Ten days ago, as each of them wrote it.
    const at = Date.now() - 10 * DAY;
    const stampOf = (node: string) => `${at.toString(36).padStart(11, '0')}-0000-${node}`;
    const make = async (name: string, node: string) => {
      const id = (await ok(`/api/workspaces/${workspace}/products`, {
        cookie: author.cookie, body: { name, stage: 'pilot', status: 'active' },
      })).id;
      db.run(`UPDATE products SET stage_changed_at = NULL, clocks = ? WHERE id = ?`, JSON.stringify({ stage: stampOf(node) }), id);
      return id;
    };
    const fromPhone = await make('Vom Telefon gesetzt', 'phone-7f3a');
    const fromServer = await make('Vom Server gesetzt', 'server');
    rule.backfillStageStamps();
    assert.equal((await ok(`/api/products/${fromPhone}`, { cookie: author.cookie })).stage_changed_at, at + DAY);
    assert.equal((await ok(`/api/products/${fromServer}`, { cookie: author.cookie })).stage_changed_at, at);
  });

  it('leaves a rung without a readable stamp undated', async () => {
    const other = (await ok(`/api/workspaces/${workspace}/products`, {
      cookie: author.cookie, body: { name: 'Ohne Stempel', stage: 'pilot', status: 'active' },
    })).id;
    db.run(`UPDATE products SET stage_changed_at = NULL, clocks = '{}' WHERE id = ?`, other);
    rule.backfillStageStamps();
    assert.equal((await ok(`/api/products/${other}`, { cookie: author.cookie })).stage_changed_at, null);
  });
});

describe('a hide made offline by somebody who may not', () => {
  it('comes back from the push refused, with a code the device can say in its own language', async () => {
    const theirs = (await ok(`/api/workspaces/${workspace}/products`, {
      cookie: author.cookie, body: { name: 'Gruppenkalender', stage: 'pilot', status: 'active' },
    })).id;
    const clock = new Clock('colleague-phone');
    const pushed = await ok('/api/sync/push', {
      cookie: colleague.cookie,
      body: {
        workspaceId: workspace,
        clientId: 'colleague-phone',
        mutations: [{ id: 'offline-hide-1', entity: 'product', entityId: theirs, op: 'upsert', patch: { roadmap_hidden: 'done' }, hlc: clock.now() }],
      },
    });
    assert.deepEqual(pushed.accepted, []);
    assert.equal(pushed.rejected.length, 1);
    assert.equal(pushed.rejected[0].status, 403);
    assert.equal(pushed.rejected[0].code, 'roadmap_hide_forbidden');
    assert.equal((await ok(`/api/products/${theirs}`, { cookie: author.cookie })).roadmap_hidden, null);
  });
});

describe('a saved way of looking at the roadmap', () => {
  let saved = '';

  it('belongs to whoever saved it, and is stored as every device can read it', async () => {
    const made = await ok(`/api/workspaces/${workspace}/roadmap-views`, {
      cookie: colleague.cookie,
      body: {
        name: '  Vertrieb  ',
        owner_id: author.id,
        shared: 1,
        // A layout an older build has never heard of, a column that does not
        // exist, and a filter list that is not a list.
        config: { layout: 'kanban3d', columns: ['stage', 'astrology', 'owner'], filters: { health: 'late', mine: true } },
      },
    });
    saved = made.id;
    assert.equal(made.owner_id, colleague.id, 'a view was handed to somebody who never asked for it');
    assert.equal(made.name, 'Vertrieb');
    const config = typeof made.config === 'string' ? JSON.parse(made.config) : made.config;
    assert.equal(config.layout, 'cards');
    assert.deepEqual(config.columns, ['stage', 'owner']);
    assert.deepEqual(config.filters.health, []);
    assert.equal(config.filters.mine, true);
  });

  it('reaches the whole workspace, and only its owner may change it', async () => {
    const theirs = await ok(`/api/workspaces/${workspace}/roadmap-views`, { cookie: author.cookie });
    assert.ok(theirs.some((row: any) => row.id === saved));
    const refused = await call(`/api/roadmap-views/${saved}`, { cookie: author.cookie, method: 'PATCH', body: { name: 'Meins' } });
    assert.equal(refused.status, 403);
    const renamed = await ok(`/api/roadmap-views/${saved}`, { cookie: colleague.cookie, method: 'PATCH', body: { name: 'Vertrieb heute', owner_id: author.id } });
    assert.equal(renamed.name, 'Vertrieb heute');
    assert.equal(renamed.owner_id, colleague.id);
  });

  it('may be tidied away by an admin when it is shared, and not when it is private', async () => {
    const own = await ok(`/api/workspaces/${workspace}/roadmap-views`, {
      cookie: colleague.cookie, body: { name: 'Nur meins', shared: 0, config: {} },
    });
    assert.equal((await call(`/api/roadmap-views/${own.id}`, { cookie: author.cookie, method: 'DELETE' })).status, 403);
    assert.ok((await call(`/api/roadmap-views/${saved}`, { cookie: author.cookie, method: 'DELETE' })).status < 300);
  });
});

describe('a private saved view', () => {
  const pulled = async (person: Person, since = 0) => {
    const answer = await ok(`/api/sync/pull?workspace=${workspace}&since=${since}`, { cookie: person.cookie });
    return { rows: (answer.changes?.roadmapView ?? []) as any[], cursor: answer.cursor as number };
  };

  it('reaches the others as a husk, and making it private takes it off their devices', async () => {
    const made = await ok(`/api/workspaces/${workspace}/roadmap-views`, {
      cookie: colleague.cookie, body: { name: 'Meine Liste', shared: 0, config: { layout: 'table' } },
    });
    const husk = (await pulled(author)).rows.find((row) => row.id === made.id);
    assert.ok(husk, 'the row itself still travels, so a later change can overwrite it');
    assert.equal(husk.name, '');
    assert.deepEqual(husk.config, {});
    const own = (await pulled(colleague)).rows.find((row) => row.id === made.id);
    assert.equal(own.name, 'Meine Liste', 'its owner reads it whole');
    assert.equal((await ok(`/api/roadmap-views/${made.id}`, { cookie: author.cookie })).name, '', 'REST is the same door');

    const { cursor } = await pulled(author);
    await ok(`/api/roadmap-views/${made.id}`, { cookie: colleague.cookie, method: 'PATCH', body: { shared: 1 } });
    const shared = (await pulled(author, cursor)).rows.find((row) => row.id === made.id);
    assert.equal(shared.name, 'Meine Liste');
    assert.equal(shared.config.layout, 'table');

    const { cursor: later } = await pulled(author);
    await ok(`/api/roadmap-views/${made.id}`, { cookie: colleague.cookie, method: 'PATCH', body: { shared: 0 } });
    const again = (await pulled(author, later)).rows.find((row) => row.id === made.id);
    assert.ok(again, 'the change that made it private reached the device that had it');
    assert.equal(again.name, '');
    assert.deepEqual(again.config, {});
  });
});

describe('the view everybody opens the roadmap on', () => {
  it('is chosen by an admin, from views shared with the team, and read by everybody', async () => {
    const shared = await ok(`/api/workspaces/${workspace}/roadmap-views`, {
      cookie: author.cookie, body: { name: 'Vertriebssicht', shared: 1, config: { filters: { stages: ['available', 'pilot'] } } },
    });
    const own = await ok(`/api/workspaces/${workspace}/roadmap-views`, {
      cookie: author.cookie, body: { name: 'Nur für mich', shared: 0, config: {} },
    });
    assert.deepEqual(await ok(`/api/workspaces/${workspace}/roadmap-default`, { cookie: colleague.cookie }), { view_id: null });
    assert.equal((await call(`/api/workspaces/${workspace}/roadmap-default`, {
      cookie: colleague.cookie, method: 'PUT', body: { view_id: shared.id },
    })).status, 403, 'a member chose everybody’s screen');
    assert.equal((await call(`/api/workspaces/${workspace}/roadmap-default`, {
      cookie: author.cookie, method: 'PUT', body: { view_id: own.id },
    })).status, 422, 'a view most people cannot read became the one they all open on');
    await ok(`/api/workspaces/${workspace}/roadmap-default`, { cookie: author.cookie, method: 'PUT', body: { view_id: shared.id } });
    assert.deepEqual(await ok(`/api/workspaces/${workspace}/roadmap-default`, { cookie: colleague.cookie }), { view_id: shared.id });
  });

  it('is no default once its view is made private or deleted', async () => {
    const pinned = (await ok(`/api/workspaces/${workspace}/roadmap-default`, { cookie: author.cookie })).view_id;
    await ok(`/api/roadmap-views/${pinned}`, { cookie: author.cookie, method: 'PATCH', body: { shared: 0 } });
    assert.equal((await ok(`/api/workspaces/${workspace}/roadmap-default`, { cookie: colleague.cookie })).view_id, null);
    await ok(`/api/roadmap-views/${pinned}`, { cookie: author.cookie, method: 'PATCH', body: { shared: 1 } });
    assert.equal((await ok(`/api/workspaces/${workspace}/roadmap-default`, { cookie: colleague.cookie })).view_id, pinned);
    await call(`/api/roadmap-views/${pinned}`, { cookie: author.cookie, method: 'DELETE' });
    assert.equal((await ok(`/api/workspaces/${workspace}/roadmap-default`, { cookie: colleague.cookie })).view_id, null);
    assert.deepEqual(await ok(`/api/workspaces/${workspace}/roadmap-default`, {
      cookie: author.cookie, method: 'PUT', body: { view_id: null },
    }), { view_id: null });
  });
});

describe('roadmap views over MCP', () => {
  it('saves a view as every device reads it, and only its owner changes it', async () => {
    const saved = await tool(colleague.token, 'save_roadmap_view', {
      name: 'Späte Themen', shared: true, layout: 'table', filters: { kinds: ['topic'], health: ['late'] },
    });
    assert.equal(saved.view.layout, 'table');
    assert.deepEqual(saved.view.filters.kinds, ['topic']);
    assert.equal(saved.shared, true);
    const listed = await tool(author.token, 'list_roadmap_views');
    assert.ok(listed.views.some((row: any) => row.id === saved.id), 'shared with the team, so the author can open it');
    await assert.rejects(() => tool(author.token, 'save_roadmap_view', { view: saved.id, sort: 'name' }), /Only whoever saved/);
    const changed = await tool(colleague.token, 'save_roadmap_view', { view: 'Späte Themen', sort: 'target' });
    assert.equal(changed.view.sort, 'target');
    assert.deepEqual(changed.view.filters.kinds, ['topic'], 'what was not given stayed');
  });

  it('answers the roadmap the way a saved view draws it', async () => {
    await ok(`/api/workspaces/${workspace}/products`, {
      cookie: author.cookie, body: { name: 'Terminassistent', kind: 'topic', status: 'draft', stage: 'idea' },
    });
    await tool(author.token, 'save_roadmap_view', { name: 'Nur Themen', shared: false, group_by: 'stage', filters: { kinds: ['topic'] } });
    const answer = await tool(author.token, 'product_roadmap', { view: 'Nur Themen' });
    assert.equal(answer.view.name, 'Nur Themen');
    assert.ok(answer.products.length > 0);
    assert.ok(answer.products.every((row: any) => row.kind === 'topic'), 'a product got through a topics-only view');
    assert.ok(Array.isArray(answer.groups));
    await assert.rejects(() => tool(colleague.token, 'product_roadmap', { view: 'Nur Themen' }), /No saved roadmap view/,
      'a private view of somebody else is not there to be used');
  });

  it('lets an admin make a shared view everybody’s default, and nobody else', async () => {
    await assert.rejects(() => tool(colleague.token, 'save_roadmap_view', { view: 'Späte Themen', make_default: true }), /owner or admin/);
    const pinned = await tool(author.token, 'save_roadmap_view', { name: 'Für alle', shared: true, make_default: true });
    assert.equal(pinned.default, true);
    assert.equal((await ok(`/api/workspaces/${workspace}/roadmap-default`, { cookie: colleague.cookie })).view_id, pinned.id);
    await tool(author.token, 'delete_roadmap_view', { view: 'Für alle' });
    assert.equal((await ok(`/api/workspaces/${workspace}/roadmap-default`, { cookie: colleague.cookie })).view_id, null);
  });
});

describe('somebody’s dashboard', () => {
  it('is kept under its owner’s id, for its owner only', async () => {
    const { dashboardId } = await import('@kolibri/shared');
    const mine = dashboardId(workspace, colleague.id);
    const made = await ok(`/api/workspaces/${workspace}/dashboards`, {
      cookie: colleague.cookie, body: { id: mine, tiles: ['tasks.mine', 'roadmap.attention', 'tasks.mine', 42] },
    });
    assert.equal(made.user_id, colleague.id);
    assert.deepEqual(made.tiles, ['tasks.mine', 'roadmap.attention'], 'each tile once, and only words');
    const elsewhere = await call(`/api/workspaces/${workspace}/dashboards`, {
      cookie: colleague.cookie, body: { id: dashboardId(workspace, author.id), tiles: [] },
    });
    assert.equal(elsewhere.status, 400, 'a dashboard was made under somebody else’s id');
    const theirs = (await ok(`/api/sync/pull?workspace=${workspace}&since=0`, { cookie: author.cookie })).changes?.dashboard ?? [];
    assert.ok(!theirs.some((row: any) => row.id === mine), 'somebody else’s dashboard reached the author’s device');
    assert.equal((await call(`/api/dashboards/${mine}`, { cookie: author.cookie, method: 'PATCH', body: { tiles: [] } })).status >= 400, true);
    const own = (await ok(`/api/sync/pull?workspace=${workspace}&since=0`, { cookie: colleague.cookie })).changes?.dashboard ?? [];
    assert.ok(own.some((row: any) => row.id === mine));
  });
});

describe('a dashboard’s options, its default, and MCP', () => {
  it('keeps what is set on each tile as every device reads it', async () => {
    const { dashboardId } = await import('@kolibri/shared');
    const id = dashboardId(workspace, colleague.id);
    const saved = await ok(`/api/dashboards/${id}`, {
      cookie: colleague.cookie, method: 'PATCH',
      body: { options: { 'tasks.mine': { wide: true, rows: 12, project: 'p1', colour: 'red' }, 'kpis.health': { rows: 7 } } },
    });
    assert.deepEqual(saved.options, { 'tasks.mine': { wide: true, rows: 12, project: 'p1' } }, 'unknown keys and a row count off the list dropped');
  });

  it('gives everybody without their own the default an admin chose', async () => {
    assert.deepEqual(await ok(`/api/workspaces/${workspace}/dashboard-default`, { cookie: colleague.cookie }),
      { tiles: null, options: {}, decided_at: null, decided_by: null });
    assert.equal((await call(`/api/workspaces/${workspace}/dashboard-default`, {
      cookie: colleague.cookie, method: 'PUT', body: { tiles: ['kpis.health'] },
    })).status, 403, 'a member chose everybody’s dashboard');
    await ok(`/api/workspaces/${workspace}/dashboard-default`, {
      cookie: author.cookie, method: 'PUT', body: { tiles: ['roadmap.attention', 'tasks.mine'], options: { 'tasks.mine': { wide: true } } },
    });
    // The author has no row of their own: their dashboard is the default.
    const mine = await tool(author.token, 'get_dashboard');
    assert.equal(mine.source, 'workspace_default');
    assert.deepEqual(mine.tiles.map((tile: any) => tile.id), ['roadmap.attention', 'tasks.mine']);
    assert.deepEqual(mine.tiles[1].options, { wide: true });
    assert.equal(mine.tiles[0].answered_by, 'product_roadmap');
    // The colleague has their own, which wins.
    assert.equal((await tool(colleague.token, 'get_dashboard')).source, 'own');
    await ok(`/api/workspaces/${workspace}/dashboard-default`, { cookie: author.cookie, method: 'PUT', body: { tiles: null } });
    assert.equal((await tool(author.token, 'get_dashboard')).source, 'standard');
  });

  it('is arranged over MCP, and refuses a tile nobody draws', async () => {
    await assert.rejects(() => tool(author.token, 'set_dashboard', { tiles: ['tasks.mine', 'weather.today'] }), /No such tile: weather.today/);
    const set = await tool(author.token, 'set_dashboard', { tiles: ['tasks.overdue', 'tasks.mine'], options: { 'tasks.overdue': { rows: 3 } } });
    assert.deepEqual(set.tiles, ['tasks.overdue', 'tasks.mine']);
    const read = await tool(author.token, 'get_dashboard');
    assert.equal(read.source, 'own');
    assert.deepEqual(read.tiles.map((tile: any) => tile.id), ['tasks.overdue', 'tasks.mine']);
    assert.deepEqual(read.tiles[0].options, { rows: 3 });
  });

  // "Back to the standard" on the screen gives the row up rather than copying
  // the standard into it, so the person follows the next standard an admin
  // saves — and arranging again afterwards has to bring the same id back.
  it('is given up by its owner alone, and comes back when they arrange it again', async () => {
    const { dashboardId } = await import('@kolibri/shared');
    const id = dashboardId(workspace, author.id);
    const clock = new Clock('author-laptop');
    const push = (cookie: string, op: 'upsert' | 'delete', patch: Record<string, unknown>) => ok('/api/sync/push', {
      cookie,
      body: { workspaceId: workspace, clientId: 'author-laptop', mutations: [{ id: crypto.randomUUID(), entity: 'dashboard', entityId: id, op, patch, hlc: clock.now() }] },
    });

    const refused = await push(colleague.cookie, 'delete', {});
    assert.equal(refused.rejected.length, 1, 'somebody else gave up the author’s dashboard');
    assert.equal((await tool(author.token, 'get_dashboard')).source, 'own');

    assert.equal((await push(author.cookie, 'delete', {})).accepted.length, 1);
    await ok(`/api/workspaces/${workspace}/dashboard-default`, { cookie: author.cookie, method: 'PUT', body: { tiles: ['kpis.health'] } });
    const following = await tool(author.token, 'get_dashboard');
    assert.equal(following.source, 'workspace_default', 'the given-up row still stood in front of the standard');

    const back = await push(author.cookie, 'upsert', { workspace_id: workspace, tiles: ['tasks.mine'], options: {}, deleted_at: null });
    assert.equal(back.accepted.length, 1, JSON.stringify(back.rejected));
    const again = await tool(author.token, 'get_dashboard');
    assert.equal(again.source, 'own');
    assert.deepEqual(again.tiles.map((tile: any) => tile.id), ['tasks.mine']);
    await ok(`/api/workspaces/${workspace}/dashboard-default`, { cookie: author.cookie, method: 'PUT', body: { tiles: null } });
  });
});

describe('the standard dashboard, decided on a device that was away', () => {
  const put = (body: Record<string, unknown>) =>
    call(`/api/workspaces/${workspace}/dashboard-default`, { cookie: author.cookie, method: 'PUT', body });

  it('keeps the later decision, not the later arrival', async () => {
    const decided = Date.now();
    assert.equal((await put({ tiles: ['kpis.health'], decided_at: decided })).status, 200);
    const older = await put({ tiles: ['tasks.mine'], decided_at: decided - 60_000 });
    assert.equal(older.status, 409);
    assert.equal(older.body.error, 'dashboard_default_newer');
    const standing = await ok(`/api/workspaces/${workspace}/dashboard-default`, { cookie: colleague.cookie });
    assert.deepEqual(standing.tiles, ['kpis.health']);
    assert.equal(standing.decided_by, author.id);
  });

  it('counts taking the standard away as a decision, and does not let a fast clock lock it', async () => {
    const away = await ok(`/api/workspaces/${workspace}/dashboard-default`, {
      cookie: author.cookie, method: 'PUT', body: { tiles: null, decided_at: Date.now() + 365 * 86_400_000 },
    });
    assert.equal(away.tiles, null);
    assert.ok(away.decided_at <= Date.now(), 'a moment from the future was kept as it came');
    assert.equal((await put({ tiles: ['kpis.health'], decided_at: away.decided_at - 1 })).status, 409,
      'an older decision undid a removal');
    assert.equal((await put({ tiles: null })).status, 200, 'a decision made now is later than both');
  });
});

describe('a dashboard read tile by tile over MCP', () => {
  it('names the call that reads each tile, with what is set on it', async () => {
    await tool(author.token, 'set_dashboard', {
      tiles: ['tasks.mine', 'tasks.overdue', 'roadmap.sellable'],
      options: { 'tasks.mine': { project: open, rows: 3 } },
    });
    const { tiles } = await tool(author.token, 'get_dashboard');
    assert.deepEqual(tiles.map((tile: any) => tile.call), [
      { tool: 'my_work', arguments: { project: open, flat: true }, first: 3 },
      { tool: 'my_work', arguments: { only: 'overdue' }, first: 6 },
      { tool: 'product_roadmap', arguments: { overview: 'sellable' }, first: 6 },
    ]);
  });

  it('gets back the tile’s lines in the tile’s order when the call is made', async () => {
    const task = (project: string, title: string, priority: string, due: string | null) => ok(`/api/workspaces/${workspace}/tasks`, {
      cookie: author.cookie, body: { project_id: project, title, priority, due_date: due, assignees: [author.id] },
    });
    await task(open, 'Alpha, no hurry', 'none', '2030-01-02');
    await task(open, 'Beta, urgent', 'urgent', '2030-01-02');
    await task(open, 'Gamma, sooner', 'low', '2030-01-01');
    await task(open, 'Delta, undated', 'urgent', null);
    await task(closed, 'Elsewhere', 'urgent', '2029-12-31');
    const { tiles } = await tool(author.token, 'get_dashboard');
    const mine = tiles.find((tile: any) => tile.id === 'tasks.mine').call;
    const answer = await tool(author.token, mine.tool, mine.arguments);
    assert.deepEqual(answer.tasks.slice(0, mine.first).map((row: any) => row.title), ['Gamma, sooner', 'Beta, urgent', 'Alpha, no hurry'],
      'soonest first, then the more urgent — and nothing from another project');
    assert.equal(answer.tasks.at(-1).title, 'Delta, undated');
    const overdue = await tool(author.token, 'my_work', { only: 'overdue' });
    assert.deepEqual(Object.keys(overdue), ['overdue']);
    await assert.rejects(() => tool(author.token, 'my_work', { only: 'someday' }), /only must be one of/);
  });

  it('answers a roadmap tile with the overview’s own list', async () => {
    const sellable = await tool(author.token, 'product_roadmap', { overview: 'sellable' });
    assert.ok(sellable.products.every((row: any) => row.sales?.sell === 'yes'), 'something sales may not sell was listed as sellable');
    await assert.rejects(() => tool(author.token, 'product_roadmap', { overview: 'everything' }), /overview must be one of/);
  });

  it('orders budgets, worst first, the way the tile does', async () => {
    await ok(`/api/workspaces/${workspace}`, { cookie: author.cookie, method: 'PATCH', body: { features: { budget: true, decisions: true } } });
    await tool(author.token, 'create_budget', { name: 'Aaa, healthy', approved: '10000', period_start: '2026-01-01', period_end: '2026-12-31' });
    await tool(author.token, 'create_budget', { name: 'Zzz, over', approved: '100', period_start: '2026-01-01', period_end: '2026-12-31' });
    await tool(author.token, 'record_spend', { budget: 'Zzz, over', description: 'Everything at once', amount: '5000' });
    const plain = await tool(author.token, 'list_budgets');
    const worst = await tool(author.token, 'list_budgets', { worst_first: true });
    assert.deepEqual(worst.budgets.map((row: any) => row.name).slice(0, 2), ['Zzz, over', 'Aaa, healthy']);
    assert.equal(plain.budgets.length, worst.budgets.length);
  });

  it('puts the decision closing soonest first, and says whether the caller has voted', async () => {
    const later = await tool(author.token, 'create_decision', { question: 'Later one?', options: ['Yes', 'No'], closes_at: Date.now() + 9 * 86_400_000 });
    await tool(author.token, 'create_decision', { question: 'Open-ended?', options: ['Yes', 'No'] });
    await tool(author.token, 'create_decision', { question: 'Sooner one?', options: ['Yes', 'No'], closes_at: Date.now() + 86_400_000 });
    await tool(author.token, 'cast_vote', { decision: later.id ?? 'Later one?', option: 'Yes' });
    const { decisions } = await tool(author.token, 'list_decisions', { state: 'open', closing_first: true });
    assert.deepEqual(decisions.map((row: any) => row.question), ['Sooner one?', 'Later one?', 'Open-ended?']);
    assert.deepEqual(decisions.map((row: any) => row.you_voted), [false, true, false]);
    const { decisions: theirs } = await tool(colleague.token, 'list_decisions', { state: 'open', closing_first: true });
    assert.ok(theirs.every((row: any) => row.you_voted === false), 'somebody else’s vote was reported as the caller’s');
  });
});
