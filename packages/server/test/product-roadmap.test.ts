/**
 * The roadmap's arithmetic, pinned down.
 *
 * Every figure on the roadmap screens and every figure `product_roadmap`
 * answers with comes out of `roadmap` in `@kolibri/shared`, and the cases worth
 * the length are the ones where a plausible answer is the wrong one:
 *
 * - a task reached by three routes, which is one piece of work, not three;
 * - a product nobody has assessed, which is not an `idea` and not on track;
 * - a milestone marked completed with stragglers open, which is not overdue;
 * - a cycle that ran out, which is over rather than late;
 * - a target that has been reached, which is not late however old its date;
 * - the catalogue offering what delivery says is not ready — the disagreement
 *   the whole screen exists to put in front of both departments.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  activeFilterCount, byRoadmap, catalogue, DEFAULT_ROADMAP_VIEW, dueForAutoHide, EMPTY_ROADMAP_FILTERS, filterRoadmap,
  groupRoadmap, hiddenOf, onRoadmap, productLinkId, readRoadmapView, roadmapOverview, roadmapProgressOf, sameRoadmapView,
  sortRoadmap, roadmap, roadmapSignals, salesGuidance, stageOf, targetOf,
  type Product, type ProductLink, type ProductLinkKind, type RoadmapTask, type RoadmapWorld,
} from '@kolibri/shared';

const TODAY = '2026-06-15';

const product = (over: Partial<Product> = {}): Product => ({
  id: 'p1', workspace_id: 'w', group_id: null, name: 'Buchung', code: 'BU', description: null,
  kind: 'single', status: 'active', owner_id: null, currency: 'EUR', unit_label: null,
  scope_amount: 0, scope_unit: null, capacity: null, term_months: 0,
  renewal: 'none', churn_bps: 0, acquisition_cost: 0, capabilities: [], archived: 0,
  sort_order: 'V', created_at: 1, updated_at: 1, deleted_at: null, seq: 1,
  ...over,
} as Product);

const link = (kind: ProductLinkKind, subject: string, productId = 'p1', over: Partial<ProductLink> = {}): ProductLink => ({
  id: productLinkId(productId, kind, subject), workspace_id: 'w', product_id: productId,
  subject_kind: kind, subject_id: subject, created_at: 1, updated_at: 1, deleted_at: null, seq: 1, ...over,
});

const task = (id: string, over: Partial<RoadmapTask> = {}): RoadmapTask => ({
  id, title: id, identifier: id.toUpperCase(), project_id: 'proj', cycle_id: null, module_id: null,
  due_date: null, group_key: 'unstarted', ...over,
});

const world = (over: Partial<RoadmapWorld> = {}): RoadmapWorld => ({
  projects: [], modules: [], cycles: [], pages: [], tasks: [], ...over,
});

const only = (products: Product[], links: ProductLink[], w: RoadmapWorld) => roadmap(products, links, w, TODAY)[0]!;

describe('the ladder', () => {
  it('reads a missing or unknown rung as not assessed, never as the first rung', () => {
    // A device that synced before the roadmap holds products with no `stage`
    // at all, and a newer build may know a rung this one does not.
    assert.equal(stageOf(product()), null);
    assert.equal(stageOf(product({ stage: 'hyperdrive' as never })), null);
    assert.equal(stageOf(product({ stage: 'pilot' })), 'pilot');
  });

  it('aims at available when only a date is given, and at nothing when neither is', () => {
    assert.equal(targetOf(product()), null);
    assert.deepEqual(targetOf(product({ target_date: '2026-09-30' })), { stage: 'available', date: '2026-09-30' });
    assert.deepEqual(targetOf(product({ target_stage: 'pilot' })), { stage: 'pilot', date: null });
  });

  it('says what sales may do on every rung, and has no answer for an unassessed one', () => {
    assert.deepEqual(salesGuidance('internal'), { demo: 'internal', sell: 'no' });
    assert.deepEqual(salesGuidance('pilot'), { demo: 'yes', sell: 'pilot' });
    assert.deepEqual(salesGuidance('available'), { demo: 'yes', sell: 'yes' });
    assert.deepEqual(salesGuidance('sunset'), { demo: 'no', sell: 'existing' });
    // "Ask first" is not "no": a salesperson reading two noes would turn a
    // customer away from a product that may well be ready.
    assert.equal(salesGuidance(null), null);
  });
});

describe('counting the work', () => {
  it('counts a task once however many links lead to it', () => {
    const w = world({
      projects: [{ id: 'proj', name: 'App', start_date: null, target_date: null, status: 'in_progress' }],
      modules: [{ id: 'm1', name: 'Beta', start_date: null, target_date: '2026-07-01', status: 'planned' }],
      cycles: [{ id: 'c1', name: 'Sprint 12', start_date: '2026-06-01', end_date: '2026-06-28' }],
      tasks: [
        task('t1', { module_id: 'm1', cycle_id: 'c1', group_key: 'completed' }),
        task('t2', { module_id: 'm1' }),
      ],
    });
    const entry = only([product()], [link('project', 'proj'), link('module', 'm1'), link('cycle', 'c1'), link('task', 't1')], w);
    assert.deepEqual(entry.work, { total: 2, done: 1, overdue: 0 }, 't1 is reached four ways and is one task');
    // The items keep their own counts: the module does have both tasks.
    assert.deepEqual(entry.items.find((item) => item.kind === 'module')?.total, 2);
  });

  it('reads two rows linking the same thing as one link', () => {
    const w = world({ tasks: [task('t1')] });
    const entry = only([product()], [link('task', 't1'), link('task', 't1', 'p1', { id: 'older-random-id' })], w);
    assert.equal(entry.items.length, 1);
    assert.equal(entry.work.total, 1);
  });

  it('counts a link whose work is not here as unresolved, and no work for it', () => {
    // In the trash, or not synced yet. Counted so the reader knows; never guessed at.
    const entry = only([product()], [link('module', 'gone')], world());
    assert.equal(entry.unresolved, 1);
    assert.equal(entry.items.length, 0);
    assert.equal(entry.work.total, 0);
  });

  it('ignores a deleted link and a kind it does not know', () => {
    const entry = only([product()], [
      link('task', 't1', 'p1', { deleted_at: 5 }),
      { ...link('task', 't1'), subject_kind: 'meeting' as never, id: 'x' },
    ], world({ tasks: [task('t1')] }));
    assert.equal(entry.items.length, 0);
    assert.equal(entry.unresolved, 0);
  });

  it('counts an open task past its due date as overdue, and a finished one as not', () => {
    const w = world({ tasks: [task('t1', { due_date: '2026-06-01' }), task('t2', { due_date: '2026-06-01', group_key: 'cancelled' })] });
    const entry = only([product()], [link('task', 't1'), link('task', 't2')], w);
    assert.deepEqual(entry.work, { total: 2, done: 1, overdue: 1 });
  });
});

describe('milestones', () => {
  const modules = (status: string, target: string) => [{ id: 'm1', name: 'Beta', start_date: null, target_date: target, status }];

  it('calls an unfinished module past its date overdue, and the earliest ahead next', () => {
    const w = world({
      modules: [
        { id: 'm1', name: 'Alpha', start_date: null, target_date: '2026-05-01', status: 'in_progress' },
        { id: 'm2', name: 'Beta', start_date: null, target_date: '2026-09-01', status: 'planned' },
        { id: 'm3', name: 'GA', start_date: null, target_date: '2026-12-01', status: 'planned' },
      ],
      tasks: [task('a', { module_id: 'm1' })],
    });
    const entry = only([product({ stage: 'building' })], [link('module', 'm3'), link('module', 'm1'), link('module', 'm2')], w);
    assert.deepEqual(entry.overdue.map((item) => item.name), ['Alpha']);
    assert.equal(entry.next?.name, 'Beta');
    assert.ok(entry.signals.includes('milestone_overdue'));
    assert.equal(entry.health, 'at_risk');
  });

  it('does not call a module overdue when somebody marked it completed', () => {
    // Two stragglers still open, and the date was met: calling it overdue on
    // the screen sales reads would be crying wolf.
    const w = world({ modules: modules('completed', '2026-05-01'), tasks: [task('a', { module_id: 'm1' })] });
    const entry = only([product({ stage: 'pilot' })], [link('module', 'm1')], w);
    assert.equal(entry.overdue.length, 0);
    assert.equal(entry.items[0]!.finished, true);
  });

  it('does not call a module overdue when all of its work is done', () => {
    const w = world({ modules: modules('in_progress', '2026-05-01'), tasks: [task('a', { module_id: 'm1', group_key: 'completed' })] });
    assert.equal(only([product({ stage: 'pilot' })], [link('module', 'm1')], w).overdue.length, 0);
  });

  it('treats a cycle that ran out as over, never as an overdue milestone', () => {
    // A cycle is a box of time; carrying work over is what cycles do.
    const w = world({
      cycles: [{ id: 'c1', name: 'Sprint 11', start_date: '2026-05-01', end_date: '2026-05-28' }],
      tasks: [task('a', { cycle_id: 'c1' })],
    });
    const entry = only([product({ stage: 'building' })], [link('cycle', 'c1')], w);
    assert.equal(entry.items[0]!.finished, true);
    assert.equal(entry.overdue.length, 0);
    assert.equal(entry.next, null);
  });
});

describe('signals and health', () => {
  it('is not assessed, rather than on track, when nobody has put it on the ladder', () => {
    assert.equal(only([product()], [], world()).health, 'unassessed');
  });

  it('is late once the date has passed and the rung has not been reached', () => {
    const entry = only([product({ stage: 'building', target_stage: 'pilot', target_date: '2026-06-01' })], [link('task', 't')], world({ tasks: [task('t')] }));
    assert.ok(entry.signals.includes('late'));
    assert.equal(entry.health, 'late');
  });

  it('is not late when the rung was reached, however old the date', () => {
    const entry = only([product({ stage: 'available', target_stage: 'pilot', target_date: '2025-01-01' })], [], world());
    assert.ok(!entry.signals.includes('late'));
    assert.equal(entry.health, 'on_track');
  });

  it('says so when the catalogue offers what delivery says is not even a pilot', () => {
    const signals = (stage: Product['stage'], status: Product['status']) =>
      roadmapSignals({ product: { status, kind: 'single' }, stage: stage ?? null, target: null, overdue: 0, links: 1, today: TODAY });
    assert.ok(signals('internal', 'active').includes('offered_not_ready'));
    assert.ok(!signals('pilot', 'active').includes('offered_not_ready'), 'a pilot may be on offer');
    assert.ok(!signals(null, 'active').includes('offered_not_ready'), 'nobody has said, so nobody disagrees');
    assert.ok(signals('available', 'draft').includes('ready_not_offered'));
  });

  it('does not move the traffic light for money left on the table', () => {
    const entry = only([product({ stage: 'available', status: 'draft' })], [], world());
    assert.deepEqual(entry.signals, ['ready_not_offered']);
    assert.equal(entry.health, 'on_track');
  });

  it('names a product said to be in development with nothing linked to it', () => {
    const entry = only([product({ stage: 'building', status: 'draft' })], [], world());
    assert.deepEqual(entry.signals, ['no_work']);
    assert.equal(entry.health, 'at_risk');
  });
});

describe('the roadmap as a list', () => {
  it('leaves retired, archived and deleted products off', () => {
    assert.equal(onRoadmap(product()), true);
    assert.equal(onRoadmap(product({ status: 'retired' })), false);
    assert.equal(onRoadmap(product({ archived: 1 })), false);
    assert.equal(onRoadmap(product({ deleted_at: 9 })), false);
  });

  it('reads what can be sold first, what is on its way out after what is coming, and the unassessed last', () => {
    const products = [
      product({ id: 'a', name: 'Unassessed' }),
      product({ id: 'b', name: 'Sunset', stage: 'sunset' }),
      product({ id: 'c', name: 'Idea', stage: 'idea' }),
      product({ id: 'd', name: 'Available', stage: 'available' }),
      product({ id: 'e', name: 'Pilot later', stage: 'pilot', target_date: '2026-12-01' }),
      product({ id: 'f', name: 'Pilot sooner', stage: 'pilot', target_date: '2026-08-01' }),
    ];
    const order = roadmap(products, [], world(), TODAY).sort(byRoadmap).map((entry) => entry.product.name);
    assert.deepEqual(order, ['Available', 'Pilot sooner', 'Pilot later', 'Idea', 'Sunset', 'Unassessed']);
  });

  it('spans from the first day anything linked starts to the last it or the target ends', () => {
    const w = world({ modules: [{ id: 'm1', name: 'Beta', start_date: '2026-07-01', target_date: '2026-09-30', status: 'planned' }] });
    const entry = only([product({ stage: 'building', target_date: '2027-01-31' })], [link('module', 'm1')], w);
    assert.deepEqual(entry.span, { start: '2026-07-01', end: '2027-01-31' });
  });
});

describe('topics', () => {
  // A row of `products` that is not sold: "domain purchase through us". The
  // whole design rests on one line in `catalogue()`, so it is pinned here.
  const topic = product({ id: 't', name: 'Domainkauf über uns', kind: 'topic', status: 'draft', stage: 'planned' });
  const sold = product({ id: 's', name: 'Buchung' });

  it('are on the roadmap and never in the catalogue', () => {
    const entries = catalogue({
      products: [topic, sold], pricesOf: () => [], costsOf: () => [], months: 12, deliveries: 1, today: TODAY,
    });
    assert.deepEqual(entries.map((entry) => entry.product.id), ['s'], 'a topic counted in the catalogue is an unpriced product nobody made');
    assert.deepEqual(roadmap([topic, sold], [], world(), TODAY).map((entry) => entry.product.id), ['t', 's']);
  });

  it('are never told the catalogue disagrees with them', () => {
    // An available feature not offered on its own is what a feature is.
    const signals = (stage: Product['stage'], status: Product['status']) => roadmapSignals({
      product: { status, kind: 'topic' }, stage: stage ?? null, target: null, overdue: 0, links: 1, today: TODAY,
    });
    assert.deepEqual(signals('internal', 'active'), []);
    assert.deepEqual(signals('available', 'draft'), []);
  });

  it('keep the signals about the work', () => {
    const entry = only([product({ kind: 'topic', status: 'draft', stage: 'building' })], [], world());
    assert.deepEqual(entry.signals, ['no_work']);
    assert.deepEqual(entry.guidance, { demo: 'no', sell: 'no' });
  });
});

describe('the shared count', () => {
  it('says how much of it this reader cannot see, and never less than nothing', () => {
    const w = world({ tasks: [task('t1')] });
    const behind = only([product({ stage: 'building', work_total: 3, work_done: 1 })], [link('task', 't1')], w);
    assert.deepEqual(behind.shared, { total: 3, done: 1 });
    assert.equal(behind.hidden, 2);
    // A task linked here offline is counted before the server has: not hidden work.
    const ahead = only([product({ stage: 'building', work_total: 0, work_done: 0 })], [link('task', 't1')], w);
    assert.equal(ahead.hidden, 0);
  });

  it('is unknown, not zero, on a row synced before the server kept one', () => {
    const entry = only([product({ stage: 'building' })], [link('task', 't1')], world({ tasks: [task('t1')] }));
    assert.equal(entry.shared, null);
    assert.equal(entry.hidden, 0);
  });

  it('does not tell somebody there is no work when it is only work they cannot see', () => {
    const entry = only([product({ stage: 'building', status: 'draft', work_total: 4, work_done: 0 })], [], world());
    assert.ok(!entry.signals.includes('no_work'));
    assert.equal(entry.health, 'on_track');
  });
});

describe('taken off the roadmap', () => {
  it('leaves a product off the roadmap and in the catalogue', () => {
    const done = product({ stage: 'available', roadmap_hidden: 'done' });
    assert.equal(onRoadmap(done), false);
    // Still sold: a product that is done is not retired, and the catalogue counts it.
    const entries = catalogue({ products: [done], pricesOf: () => [], costsOf: () => [], months: 12, deliveries: 1, today: TODAY });
    assert.equal(entries.length, 1);
  });

  it('reads a row with no reason as on the roadmap, and a reason it does not know as other', () => {
    // A device that synced the product before the field has none, which is
    // what every product was; a newer build's word must not bring one back.
    assert.equal(hiddenOf(product()), null);
    assert.equal(hiddenOf(product({ roadmap_hidden: '' as never })), null);
    assert.equal(hiddenOf(product({ roadmap_hidden: 'superseded' as never }))?.reason, 'other');
    assert.deepEqual(hiddenOf(product({ roadmap_hidden: 'out_of_scope', roadmap_hidden_note: 'Kein Markt', roadmap_hidden_at: 5 })),
      { reason: 'out_of_scope', note: 'Kein Markt', since: 5, auto: false });
    assert.equal(hiddenOf(product({ roadmap_hidden: 'done', roadmap_hidden_auto: 1 }))?.auto, true);
  });
});

describe('the rule for what is done', () => {
  const DAY = 86_400_000;
  const NOW = Date.UTC(2026, 11, 15);
  const available = (days: number, over: Partial<Product> = {}) =>
    product({ stage: 'available', stage_changed_at: NOW - days * DAY, ...over });

  it('takes off what has been available that long, and nothing before', () => {
    assert.equal(dueForAutoHide(available(90), 90, NOW), true);
    assert.equal(dueForAutoHide(available(89), 90, NOW), false);
  });

  it('does nothing when the workspace has no rule', () => {
    assert.equal(dueForAutoHide(available(900), null, NOW), false);
    assert.equal(dueForAutoHide(available(900), 0, NOW), false);
  });

  it('leaves every other rung alone, however long it has sat there', () => {
    // A pilot that has not moved for a year is a problem to look at, not one to hide.
    for (const stage of ['idea', 'planned', 'building', 'internal', 'pilot', 'sunset'] as const) {
      assert.equal(dueForAutoHide(available(900, { stage }), 90, NOW), false, stage);
    }
  });

  it('does not guess the age of a rung set before the server stamped it', () => {
    // Switching the rule on must not empty the roadmap in one pass.
    assert.equal(dueForAutoHide(available(0, { stage_changed_at: null }), 90, NOW), false);
  });

  it('leaves alone what is already off the roadmap, retired or archived', () => {
    assert.equal(dueForAutoHide(available(900, { roadmap_hidden: 'on_hold' }), 90, NOW), false);
    assert.equal(dueForAutoHide(available(900, { status: 'retired' }), 90, NOW), false);
    assert.equal(dueForAutoHide(available(900, { archived: 1 }), 90, NOW), false);
  });

  it('does not argue with somebody who put it back — until the rung moves again', () => {
    const since = NOW - 200 * DAY;
    assert.equal(dueForAutoHide(available(200, { roadmap_shown_at: since + DAY }), 90, NOW), false, 'brought back on this rung');
    assert.equal(dueForAutoHide(available(200, { roadmap_shown_at: since - DAY }), 90, NOW), true, 'brought back before it reached it');
  });
});

describe('a way of looking at the roadmap', () => {
  const NOW = Date.parse(`${TODAY}T12:00:00Z`);
  const DAY = 86_400_000;
  const entries = roadmap([
    product({ id: 'a', name: 'Anmeldung', stage: 'available', owner_id: 'me', group_id: 'g1', stage_changed_at: NOW - 5 * DAY }),
    product({ id: 'b', name: 'Buchung', stage: 'pilot', target_stage: 'available', target_date: '2026-07-31', owner_id: 'you', watchers: JSON.stringify(['me']) as never }),
    product({ id: 'c', name: 'Chat', kind: 'topic', stage: 'idea', target_date: '2026-05-01', audience: 'Praxen' }),
    product({ id: 'd', name: 'Domains', stage: null, group_id: 'g2', stage_changed_at: NOW - 90 * DAY }),
  ], [], world(), TODAY);
  const ids = (list: { product: { id: string } }[]) => list.map((entry) => entry.product.id);

  it('reads a stored view it does not fully understand as the nearest one it can draw', () => {
    const read = readRoadmapView(JSON.stringify({
      layout: 'kanban3d', groupBy: 'health', columns: ['owner', 'astrology', 'owner'], tiles: [],
      filters: { stages: ['pilot', 'warp'], kinds: 'product', query: 42 },
    }));
    assert.equal(read.layout, 'cards', 'a layout an older build does not know');
    assert.equal(read.groupBy, 'health');
    assert.deepEqual(read.columns, ['owner'], 'unknown words dropped, each once, in the order given');
    assert.deepEqual(read.tiles, [], 'an empty list is what somebody chose');
    assert.deepEqual(read.filters.stages, ['pilot']);
    assert.deepEqual(read.filters.kinds, []);
    assert.equal(read.filters.query, '');
    assert.deepEqual(readRoadmapView('not json'), DEFAULT_ROADMAP_VIEW);
    assert.deepEqual(readRoadmapView(null), DEFAULT_ROADMAP_VIEW);
  });

  it('lets through what every filter allows, with an empty list meaning no restriction', () => {
    const none = { ...EMPTY_ROADMAP_FILTERS };
    assert.deepEqual(ids(filterRoadmap(entries, none, 'me')), ['a', 'b', 'c', 'd']);
    assert.deepEqual(ids(filterRoadmap(entries, { ...none, kinds: ['topic'] }, 'me')), ['c']);
    assert.deepEqual(ids(filterRoadmap(entries, { ...none, stages: ['unassessed', 'pilot'] }, 'me')), ['b', 'd']);
    assert.deepEqual(ids(filterRoadmap(entries, { ...none, groups: [''] }, 'me')), ['b', 'c'], '"in no group" is a group');
    assert.deepEqual(ids(filterRoadmap(entries, { ...none, mine: true }, 'me')), ['a', 'b'], 'owned, or watched — watchers as JSON too');
    assert.deepEqual(ids(filterRoadmap(entries, { ...none, query: 'praxen' }, 'me')), ['c'], 'the audience is searched');
    assert.equal(activeFilterCount({ ...none, mine: true, kinds: ['topic'], query: '  ' }), 2);
  });

  it('groups in an order that means something, leftovers last', () => {
    assert.deepEqual(groupRoadmap(entries, 'stage').map((group) => group.key), ['available', 'pilot', 'idea', 'unassessed']);
    assert.deepEqual(groupRoadmap(entries, 'kind').map((group) => group.key), ['product', 'topic']);
    assert.deepEqual(groupRoadmap(entries, 'quarter').map((group) => group.key), ['2026-Q2', '2026-Q3', ''], 'no target last');
    const names: Record<string, string> = { g1: 'Zahlung', g2: 'Anfragen' };
    assert.deepEqual(groupRoadmap(entries, 'group', (key) => names[key] ?? key).map((group) => group.key), ['g2', 'g1', '']);
    assert.deepEqual(groupRoadmap(entries, 'none').map((group) => group.entries.length), [4]);
  });

  it('sorts with the undated and the unlinked last, whichever way the rest goes', () => {
    assert.deepEqual(ids(sortRoadmap(entries, 'target')), ['c', 'b', 'a', 'd']);
    assert.deepEqual(ids(sortRoadmap(entries, 'name')), ['a', 'b', 'c', 'd']);
    assert.deepEqual(ids(sortRoadmap(entries, 'since')).slice(0, 2), ['a', 'd'], 'moved most recently first');
    assert.equal(roadmapProgressOf(entries[0]!), null, 'nothing linked is not zero done');
  });

  it('counts the overview from the products the view lets through', () => {
    const overview = roadmapOverview(entries, TODAY, NOW);
    assert.equal(overview.total, 4);
    assert.deepEqual(overview.byStage.map((row) => [row.stage, row.count]), [['idea', 1], ['pilot', 1], ['available', 1], [null, 1]]);
    assert.deepEqual(ids(overview.sellable), ['a']);
    assert.equal(entries.find((entry) => entry.product.id === 'c')?.health, 'late');
    assert.deepEqual(ids(overview.upcoming), ['c', 'b'], 'a target passed and missed leads; then what is due within ninety days');
    assert.deepEqual(ids(overview.moved), ['a'], 'moved in the last thirty days only');
  });

  it('tells a saved view from one changed since, whatever order a list was ticked in', () => {
    const one = { ...DEFAULT_ROADMAP_VIEW, filters: { ...EMPTY_ROADMAP_FILTERS, stages: ['pilot', 'idea'] as never } };
    const two = { ...DEFAULT_ROADMAP_VIEW, filters: { ...EMPTY_ROADMAP_FILTERS, stages: ['idea', 'pilot'] as never } };
    assert.ok(sameRoadmapView(one, two));
    assert.ok(!sameRoadmapView(one, { ...one, layout: 'table' }));
  });
});
