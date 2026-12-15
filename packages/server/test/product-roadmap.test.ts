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
  byRoadmap, catalogue, dueForAutoHide, hiddenOf, onRoadmap, productLinkId, roadmap, roadmapSignals, salesGuidance, stageOf, targetOf,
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
