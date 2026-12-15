/**
 * Where each product stands, and what is being done about it.
 *
 * The roadmap is the catalogue read from the other side. `product.ts` answers
 * what a product is worth; this answers how ready it is, what work is part of
 * it, and whether the two departments that talk about it are saying the same
 * thing. Sales reads it before a demo, delivery reads it before a planning
 * meeting, and the whole value of it is that they read *one* screen.
 *
 * Everything here is derived on demand from rows, for the reason `budget.ts`
 * and `product.ts` give: a stored "progress" or "health" is wrong the moment
 * somebody closes a task on a train, and two devices that each closed a
 * different task would hold two figures with no way to merge them. The server
 * runs these functions over SQLite rows for MCP and the browser runs them over
 * its mirror, so an assistant and the screen cannot disagree about whether a
 * product is late.
 *
 * What is stored is only what a person has to *say*: the rung on the ladder,
 * what it is aiming at and by when, who it is for and where its edges are.
 * Everything a machine can count — how much of the work is done, which
 * milestone comes next, whether a date has passed — is counted here.
 */
import {
  PRODUCT_LINK_KINDS, PRODUCT_STAGES, ROADMAP_HIDE_REASONS, isDoneGroup, isTopic,
  type ID, type RoadmapHideReason, type ISODate, type Product, type ProductLink, type ProductLinkKind, type ProductStage,
} from '../../kernel/registry/types.ts';

/* ------------------------------------------------------------- the ladder */

const STAGES = new Set<string>(PRODUCT_STAGES);
const LINK_KINDS = new Set<string>(PRODUCT_LINK_KINDS);

export const isProductStage = (value: unknown): value is ProductStage =>
  typeof value === 'string' && STAGES.has(value);

export const isProductLinkKind = (value: unknown): value is ProductLinkKind =>
  typeof value === 'string' && LINK_KINDS.has(value);

/**
 * The rung a product is on, or null when nobody has said.
 *
 * The only reader of `product.stage`, and it exists for the trap in
 * `CLAUDE.md`: a device that synced its products before the roadmap holds rows
 * with no `stage` at all, and a word a newer build adds to the ladder is
 * unknown to an older one. Both read as "not assessed", which is true, rather
 * than as a rung somebody did not choose.
 */
export const stageOf = (product: Pick<Product, 'stage'>): ProductStage | null =>
  (isProductStage(product.stage) ? product.stage : null);

/**
 * The work total the server keeps over everything linked, or null where this
 * row has none — a device that synced the product before the server kept one.
 *
 * This is what lets two people with different access read the same progress
 * off the same product. The visible count (`RoadmapEntry.work`) is what *this*
 * reader may see and is the one with names behind it; this one is the whole,
 * counted where every private project is visible, and published as two
 * numbers only. The trade is deliberate and recorded in `docs/products.md`:
 * somebody who could see the private work chose to link it to a product the
 * whole workspace reads, and what that publishes is how much there is and how
 * much is done — never which tasks, never their names.
 */
export function sharedWorkOf(product: Pick<Product, 'work_total' | 'work_done'>): { total: number; done: number } | null {
  if (typeof product.work_total !== 'number' || typeof product.work_done !== 'number') return null;
  return { total: product.work_total, done: product.work_done };
}

/** Position on the ladder; -1 for not assessed, so every rung outranks it. */
export const stageRank = (stage: ProductStage | null): number =>
  (stage ? PRODUCT_STAGES.indexOf(stage) : -1);

/** Whether `stage` has got at least as far as `rung`. */
export const reached = (stage: ProductStage | null, rung: ProductStage): boolean =>
  stageRank(stage) >= stageRank(rung);

/**
 * What the product is aiming at, or null when it is aiming at nothing.
 *
 * A date with no rung is aiming at `available`, because that is what "when will
 * it be ready" means when sales asks it. A rung with no date is still a target
 * — "we want this to be a pilot" — just not one that can be late.
 */
export function targetOf(
  product: Pick<Product, 'target_stage' | 'target_date'>,
): { stage: ProductStage; date: ISODate | null } | null {
  const date = typeof product.target_date === 'string' && product.target_date ? product.target_date : null;
  const stage = isProductStage(product.target_stage) ? product.target_stage : null;
  if (!date && !stage) return null;
  return { stage: stage ?? 'available', date };
}

/**
 * The id of the row linking one product to one piece of work.
 *
 * Derived rather than random, for the reason `fieldValueId` and `voteId` are:
 * the same task linked from a phone and a laptop while both are offline writes
 * the *same* row and merges, instead of two rows that both count. And taking a
 * link back is a tombstone on an id the client can compute, so it never has to
 * find the row first — which it could not do on a device that has been away.
 */
export const productLinkId = (productId: ID, kind: ProductLinkKind, subjectId: ID): string =>
  `${productId}.${kind}.${subjectId}`;

/* -------------------------------------------------------- what sales may do */

/** Whether it may be shown to a customer. `internal` is: only to colleagues. */
export type DemoAnswer = 'no' | 'internal' | 'yes';
/** Whether it may be sold. `pilot`: as a pilot, by agreement. `existing`: to customers who have it. */
export type SellAnswer = 'no' | 'pilot' | 'yes' | 'existing';
export interface SalesGuidance { demo: DemoAnswer; sell: SellAnswer }

/**
 * What each rung allows, written down once.
 *
 * This is the table the two departments would otherwise keep in their heads,
 * each a slightly different one — which is how a pilot gets sold as finished.
 * A rung *means* these two answers; that is what makes the ladder worth more
 * than a status field, and it is why they are derived from the stage and never
 * stored beside it.
 */
const GUIDANCE: Record<ProductStage, SalesGuidance> = {
  idea: { demo: 'no', sell: 'no' },
  planned: { demo: 'no', sell: 'no' },
  building: { demo: 'no', sell: 'no' },
  internal: { demo: 'internal', sell: 'no' },
  pilot: { demo: 'yes', sell: 'pilot' },
  available: { demo: 'yes', sell: 'yes' },
  sunset: { demo: 'no', sell: 'existing' },
};

/**
 * What sales may do with it. Null when nobody has assessed it — which is its
 * own answer, "ask before promising anything", and is not the same as `no`.
 */
export const salesGuidance = (stage: ProductStage | null): SalesGuidance | null =>
  (stage ? GUIDANCE[stage] : null);

/* ------------------------------------------------------------- the world */

/** A task as the roadmap needs it: where it hangs, and whether it is finished. */
export interface RoadmapTask {
  id: ID;
  title: string;
  identifier?: string | null;
  project_id: ID;
  cycle_id: ID | null;
  module_id: ID | null;
  start_date?: ISODate | null;
  due_date: ISODate | null;
  /** The group of the state it is in. See `isDoneGroup`. */
  group_key: string | null;
}

interface Dated { id: ID; name: string; start_date?: ISODate | null }

/**
 * Everything the reader can see that a link might point at.
 *
 * **Only what they can see.** The caller filters — the browser by holding only
 * what the pull sent it, the server by asking the same rule over SQL — and the
 * links are filtered by the same rule *before* they get here: a link into a
 * private project does not reach a member who is not on it at all, so there is
 * nothing for them to count. That is the price of the rule and it is paid on
 * purpose: `work` and every item are *the work this reader can see*, with
 * names behind them. What closes the gap is `shared` — the server's count over
 * everything, handed to everybody as two numbers — so two people with
 * different access read the same progress and only one of them the names.
 *
 * The server builds its own world with no reader at all to keep that count
 * (`recountWork`), through this same function, so "counted once", "a cycle is
 * over when its last day is" and the rest mean the same on both sides.
 *
 * Live rows only: a deleted milestone is not part of anything. A link held for
 * one is `unresolved` — the work is in the trash, or has not arrived yet.
 */
export interface RoadmapWorld {
  projects: readonly (Dated & { target_date: ISODate | null; status: string | null })[];
  modules: readonly (Dated & { target_date: ISODate | null; status: string | null })[];
  cycles: readonly (Dated & { end_date: ISODate | null })[];
  pages: readonly { id: ID; title: string }[];
  tasks: readonly RoadmapTask[];
}

/**
 * One linked thing, resolved, with its own numbers.
 *
 * `start` and `end` are whatever its dates are called where it lives — a
 * milestone's target, a cycle's last day, a task's due date — so the timeline
 * can draw all five kinds without knowing which it holds.
 */
export interface RoadmapItem {
  link: ProductLink;
  kind: ProductLinkKind;
  id: ID;
  name: string;
  start: ISODate | null;
  end: ISODate | null;
  /** Tasks under it. A task is one task; a page has none. */
  total: number;
  done: number;
  /**
   * Whether it is behind us: every task done, or said to be over.
   *
   * A milestone and a project read their `status` as well as their tasks, and
   * that is new — `update_module` said for a long time that nothing reads it.
   * A milestone somebody marked completed with two stragglers still open is
   * not overdue, and calling it so on the screen sales reads would be crying
   * wolf about a date that was met.
   */
  finished: boolean;
}

/** Why somebody should look twice. Each is one sentence on the screen. */
export const ROADMAP_SIGNALS = [
  'late', 'milestone_overdue', 'offered_not_ready', 'ready_not_offered', 'no_work',
] as const;
export type RoadmapSignal = (typeof ROADMAP_SIGNALS)[number];

/**
 * The roadmap's traffic light.
 *
 * `unassessed` is not a judgement and is not green: a product nobody has put
 * on the ladder is the one thing on this screen that cannot be on track.
 */
export type RoadmapHealth = 'unassessed' | 'late' | 'at_risk' | 'on_track';

export interface RoadmapEntry {
  product: Product;
  stage: ProductStage | null;
  target: { stage: ProductStage; date: ISODate | null } | null;
  guidance: SalesGuidance | null;
  items: RoadmapItem[];
  /** Links held whose work is not here: in the trash, or not synced yet. */
  unresolved: number;
  /** Every distinct task under any link this reader can see, counted once however many routes lead to it. */
  work: { total: number; done: number; overdue: number };
  /**
   * The same count over *all* the linked work, kept by the server — which can
   * see every private project — or null on a row synced before it kept one.
   * See `sharedWorkOf`.
   */
  shared: { total: number; done: number } | null;
  /** Tasks in that total this reader cannot see: a number, never which. */
  hidden: number;
  /** The earliest unfinished milestone that has not passed. */
  next: RoadmapItem | null;
  /** Unfinished milestones whose date has passed. */
  overdue: RoadmapItem[];
  /** First and last day anything linked covers, the target included. */
  span: { start: ISODate | null; end: ISODate | null };
  signals: RoadmapSignal[];
  health: RoadmapHealth;
}

/* ---------------------------------------------------------- the arithmetic */

/** The two statuses that say a milestone or a project is over. See `PROJECT_STATUS`. */
const OVER = new Set(['completed', 'cancelled']);

/** The kinds that are milestones: a date somebody promised, with work under it. */
const MILESTONES = new Set<ProductLinkKind>(['module', 'project']);

/**
 * Every product's place on the roadmap, from the rows.
 *
 * One pass to index the world and one per product, so a catalogue of forty
 * products over a workspace of ten thousand tasks walks the tasks once rather
 * than forty times.
 *
 * **A task is counted once per product however many routes lead to it.** A
 * task in a linked milestone, inside a linked project, in a linked cycle is one
 * piece of work, and a progress figure that counted it three times would move
 * three times as fast as the work does. The items keep their own counts — the
 * milestone *does* have that task — and only the product total is
 * de-duplicated.
 *
 * Links pointing at the same thing twice (two rows that predate the derived id,
 * or an import) are read once, for the same reason.
 */
export function roadmap(
  products: readonly Product[],
  links: readonly ProductLink[],
  world: RoadmapWorld,
  today: ISODate,
): RoadmapEntry[] {
  const byModule = new Map<ID, RoadmapTask[]>();
  const byCycle = new Map<ID, RoadmapTask[]>();
  const byProject = new Map<ID, RoadmapTask[]>();
  const push = (index: Map<ID, RoadmapTask[]>, key: ID | null, task: RoadmapTask) => {
    if (!key) return;
    const bucket = index.get(key);
    if (bucket) bucket.push(task);
    else index.set(key, [task]);
  };
  for (const task of world.tasks) {
    push(byModule, task.module_id, task);
    push(byCycle, task.cycle_id, task);
    push(byProject, task.project_id, task);
  }
  const tasks = new Map(world.tasks.map((task) => [task.id, task]));
  const modules = new Map(world.modules.map((row) => [row.id, row]));
  const cycles = new Map(world.cycles.map((row) => [row.id, row]));
  const projects = new Map(world.projects.map((row) => [row.id, row]));
  const pages = new Map(world.pages.map((row) => [row.id, row]));

  const linksOf = new Map<ID, ProductLink[]>();
  for (const link of links) {
    if (link.deleted_at || !isProductLinkKind(link.subject_kind)) continue;
    const bucket = linksOf.get(link.product_id);
    if (bucket) bucket.push(link);
    else linksOf.set(link.product_id, [link]);
  }

  const resolve = (link: ProductLink): { item: RoadmapItem; under: readonly RoadmapTask[] } | null => {
    const id = link.subject_id;
    const counted = (under: readonly RoadmapTask[]) => ({
      total: under.length,
      done: under.filter((task) => isDoneGroup(task.group_key)).length,
    });
    switch (link.subject_kind) {
      case 'task': {
        const task = tasks.get(id);
        if (!task) return null;
        const done = isDoneGroup(task.group_key);
        return {
          item: {
            link, kind: 'task', id, name: task.identifier ? `${task.identifier} ${task.title}` : task.title,
            start: task.start_date ?? null, end: task.due_date, total: 1, done: done ? 1 : 0, finished: done,
          },
          under: [task],
        };
      }
      case 'module': {
        const row = modules.get(id);
        if (!row) return null;
        const under = byModule.get(id) ?? [];
        const count = counted(under);
        return {
          item: {
            link, kind: 'module', id, name: row.name, start: row.start_date ?? null, end: row.target_date,
            ...count, finished: OVER.has(String(row.status)) || (count.total > 0 && count.done === count.total),
          },
          under,
        };
      }
      case 'project': {
        const row = projects.get(id);
        if (!row) return null;
        const under = byProject.get(id) ?? [];
        const count = counted(under);
        return {
          item: {
            link, kind: 'project', id, name: row.name, start: row.start_date ?? null, end: row.target_date,
            ...count, finished: OVER.has(String(row.status)) || (count.total > 0 && count.done === count.total),
          },
          under,
        };
      }
      case 'cycle': {
        const row = cycles.get(id);
        if (!row) return null;
        const under = byCycle.get(id) ?? [];
        const count = counted(under);
        // A cycle is a box of time: it is over when its last day is, whatever
        // was left in it — that is what carrying work over means.
        return {
          item: {
            link, kind: 'cycle', id, name: row.name, start: row.start_date ?? null, end: row.end_date,
            ...count, finished: !!row.end_date && row.end_date < today,
          },
          under,
        };
      }
      case 'page': {
        const row = pages.get(id);
        if (!row) return null;
        return {
          item: { link, kind: 'page', id, name: row.title, start: null, end: null, total: 0, done: 0, finished: false },
          under: [],
        };
      }
      default:
        return null;
    }
  };

  return products.map((product) => {
    const own = linksOf.get(product.id) ?? [];
    const seen = new Set<string>();
    const items: RoadmapItem[] = [];
    const work = new Map<ID, RoadmapTask>();
    let unresolved = 0;
    for (const link of own) {
      const key = `${link.subject_kind}.${link.subject_id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const resolved = resolve(link);
      if (!resolved) {
        unresolved += 1;
        continue;
      }
      items.push(resolved.item);
      for (const task of resolved.under) work.set(task.id, task);
    }
    items.sort(byItem);

    const distinct = [...work.values()];
    const workDone = distinct.filter((task) => isDoneGroup(task.group_key)).length;
    const workOverdue = distinct.filter((task) => !!task.due_date && task.due_date < today && !isDoneGroup(task.group_key)).length;

    const milestones = items.filter((item) => MILESTONES.has(item.kind) && item.end && !item.finished);
    const overdue = milestones.filter((item) => item.end! < today);
    const next = milestones.filter((item) => item.end! >= today).sort(byItem)[0] ?? null;

    const stage = stageOf(product);
    const target = targetOf(product);
    const shared = sharedWorkOf(product);
    // Never below nothing: a device that has just linked a task offline counts
    // it before the server has, and that is not work somebody is hiding.
    const hidden = shared ? Math.max(0, shared.total - distinct.length) : 0;
    const signals = roadmapSignals({ product, stage, target, overdue: overdue.length, links: own.length, hidden, today });

    const starts = items.map((item) => item.start).filter((day): day is ISODate => !!day);
    const ends = [...items.map((item) => item.end), target?.date ?? null].filter((day): day is ISODate => !!day);
    return {
      product,
      stage,
      target,
      guidance: salesGuidance(stage),
      items,
      unresolved,
      work: { total: distinct.length, done: workDone, overdue: workOverdue },
      shared,
      hidden,
      next,
      overdue,
      span: {
        start: [...starts, ...ends].sort()[0] ?? null,
        end: [...starts, ...ends].sort().at(-1) ?? null,
      },
      signals,
      health: roadmapHealth(stage, signals),
    };
  });
}

/**
 * Items in the order a reader wants them: what is due first, then what has no
 * date, each kind in the order it is listed in, then by name — and the id last
 * so two devices holding the rows in different orders draw the same list.
 */
function byItem(a: RoadmapItem, b: RoadmapItem): number {
  if (a.end !== b.end) {
    if (!a.end) return 1;
    if (!b.end) return -1;
    return a.end < b.end ? -1 : 1;
  }
  return (PRODUCT_LINK_KINDS.indexOf(a.kind) - PRODUCT_LINK_KINDS.indexOf(b.kind))
    || a.name.localeCompare(b.name)
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * Why somebody should look twice, as named signals rather than a score.
 *
 * Each of these is a sentence with a remedy, which a number between 0 and 100
 * is not. Two are about the date and two are about the catalogue and the
 * ladder disagreeing — the case the roadmap exists for:
 *
 * - **`late`** — the target date has passed and the rung has not been reached.
 * - **`milestone_overdue`** — a linked milestone's date has passed with work
 *   still open under it.
 * - **`offered_not_ready`** — the catalogue offers it (`status: active`) and
 *   delivery says it is not even a pilot. Somebody is selling something that
 *   does not exist yet, or somebody has not updated the ladder; either way the
 *   two departments disagree and one screen now says so.
 * - **`ready_not_offered`** — the mirror: it is available and the catalogue
 *   still has it as a draft. Not a risk to delivery, and it does not move the
 *   traffic light — it is money left on the table, and sales should see it.
 * - **`no_work`** — it is said to be planned or being built and nothing is
 *   linked to it — neither what this reader can see nor, by the server's
 *   count, what they cannot. The claim may well be true; the roadmap
 *   simply cannot show it, and that is worth saying rather than drawing an
 *   empty bar. The screen words it as *nothing you can see*, because for a
 *   member outside a private project that is exactly what it means.
 */
export function roadmapSignals(input: {
  product: Pick<Product, 'status' | 'kind'>;
  stage: ProductStage | null;
  target: { stage: ProductStage; date: ISODate | null } | null;
  overdue: number;
  links: number;
  /** Linked tasks this reader cannot see. Work they cannot see is still work. */
  hidden?: number;
  today: ISODate;
}): RoadmapSignal[] {
  const { product, stage, target, today } = input;
  const out: RoadmapSignal[] = [];
  if (target?.date && target.date < today && !reached(stage, target.stage)) out.push('late');
  if (input.overdue > 0) out.push('milestone_overdue');
  // The two that compare the ladder with the catalogue say nothing about a
  // topic, which the catalogue does not hold: an available feature that is not
  // offered on its own is what a feature *is*, not money left on the table.
  if (!isTopic(product)) {
    if (product.status === 'active' && stage !== null && !reached(stage, 'pilot')) out.push('offered_not_ready');
    if (product.status === 'draft' && stage === 'available') out.push('ready_not_offered');
  }
  if ((stage === 'planned' || stage === 'building') && input.links === 0 && !input.hidden) out.push('no_work');
  return out;
}

/** The signals that are about delivery, and therefore move the traffic light. */
const AT_RISK = new Set<RoadmapSignal>(['milestone_overdue', 'offered_not_ready', 'no_work']);

export function roadmapHealth(stage: ProductStage | null, signals: readonly RoadmapSignal[]): RoadmapHealth {
  if (!stage) return 'unassessed';
  if (signals.includes('late')) return 'late';
  if (signals.some((signal) => AT_RISK.has(signal))) return 'at_risk';
  return 'on_track';
}

/**
 * Why a product is off the roadmap, or null when it is on it.
 *
 * The only reader of `roadmap_hidden`, for the trap in `CLAUDE.md`: a device
 * that synced its products before the field has none, and that is "on the
 * roadmap", which is what every one of them was. A reason a newer build added
 * reads as `other` rather than as nothing — a product somebody took off the
 * roadmap must not come back on an older phone because the phone did not know
 * the word.
 */
export function hiddenOf(
  product: Pick<Product, 'roadmap_hidden' | 'roadmap_hidden_note' | 'roadmap_hidden_at' | 'roadmap_hidden_auto'>,
): RoadmapHidden | null {
  // Read as a string whatever the type says: a newer build's word, or an empty
  // one a sync batch left, both arrive here and both have to mean something.
  const raw: string | null = typeof product.roadmap_hidden === 'string' ? product.roadmap_hidden : null;
  if (!raw) return null;
  return {
    reason: (ROADMAP_HIDE_REASONS as readonly string[]).includes(raw) ? raw as RoadmapHideReason : 'other',
    note: product.roadmap_hidden_note ?? null,
    since: typeof product.roadmap_hidden_at === 'number' ? product.roadmap_hidden_at : null,
    // Missing on a device that synced the row before the column: a person did
    // it, which is what every hidden product before the rule was.
    auto: Number(product.roadmap_hidden_auto ?? 0) === 1,
  };
}

/** Why a product is off the roadmap, as `hiddenOf` reads it. */
export interface RoadmapHidden {
  reason: RoadmapHideReason;
  note: string | null;
  since: number | null;
  /** The workspace's rule took it off, not a person. */
  auto: boolean;
}

/**
 * The choices the rule offers, in days. A list rather than a free number,
 * because the question is "how long is done done" and nobody answers that
 * with 47; the server takes any whole number in `AUTO_HIDE_LIMIT` all the same,
 * for a client that asks for one.
 */
export const AUTO_HIDE_DAYS = [30, 60, 90, 180, 365] as const;
export const AUTO_HIDE_LIMIT = { min: 1, max: 3650 } as const;

/**
 * Whether the workspace's rule takes this product off the roadmap now.
 *
 * The rule is "available for *n* days is done", and each condition below is a
 * way that sentence could be false:
 *
 * - **Still on the roadmap.** Off it already, retired or archived, there is
 *   nothing to take off.
 * - **Available.** The one rung that means "nothing more is coming"; a pilot
 *   that has sat for a year is a problem to see, not one to hide.
 * - **Known since when.** `stage_changed_at` is the server's stamp, and a
 *   product that reached its rung before the stamp existed has none. Its age is
 *   unknown, and a rule that guessed would hide everything at once on the day
 *   somebody switched it on — the opposite of what a person asked for.
 * - **Not brought back on this rung.** Somebody who put a product back after
 *   the rule took it off has said "not done yet"; taking it off again an hour
 *   later would be arguing with them. A new rung is a new question, so a move
 *   after they brought it back counts again.
 */
export function dueForAutoHide(
  product: Pick<Product, 'archived' | 'status' | 'deleted_at' | 'roadmap_hidden' | 'stage' | 'stage_changed_at' | 'roadmap_shown_at'>,
  days: number | null | undefined,
  now: number,
): boolean {
  if (!days || !(days > 0) || !onRoadmap(product) || product.stage !== 'available') return false;
  const since = Number(product.stage_changed_at ?? 0);
  if (!since) return false;
  const shown = Number(product.roadmap_shown_at ?? 0);
  if (shown && shown >= since) return false;
  return now - since >= days * 86_400_000;
}

/**
 * Which products belong on the roadmap at all.
 *
 * Not the archived ones — archiving is a reader saying "off my screen" — and
 * not the retired ones: the roadmap is about what is coming and what can be
 * sold, and a product nobody sells any more is neither. It keeps its place in
 * the catalogue, where what *happened* is read.
 *
 * And not the ones somebody took off it with a reason (`hiddenOf`): done, out
 * of scope, on hold. Those stay in the catalogue — a product that is done is
 * still sold — and are listed apart on the roadmap screen, with the reason and
 * the way back, so taking one off is never a door that only opens one way.
 */
export const onRoadmap = (
  product: Pick<Product, 'archived' | 'status' | 'deleted_at' | 'roadmap_hidden'>,
): boolean =>
  !product.deleted_at && !Number(product.archived) && product.status !== 'retired' && !hiddenOf(product);

/**
 * The roadmap's lanes, in the order it is read.
 *
 * Not the ladder's order, and the difference is the first question anybody
 * asks of it — "what can I sell today". So what is available leads, then what
 * can be shown, then what is coming, nearest first; then what is on its way
 * out, which is still sold to the customers who have it and is the last thing
 * a new conversation should start from; and last what nobody has assessed,
 * because that is a list of questions rather than of products.
 *
 * In `@kolibri/shared` rather than on the screen, so an assistant listing the
 * roadmap and the screen showing it agree about what comes first.
 */
export const ROADMAP_LANES: readonly (ProductStage | null)[] = [
  'available', 'pilot', 'internal', 'building', 'planned', 'idea', 'sunset', null,
];

const laneOf = (stage: ProductStage | null): number => ROADMAP_LANES.indexOf(stage);

/** The roadmap's own order: by lane, then the nearest target, then by name. */
export function byRoadmap(a: RoadmapEntry, b: RoadmapEntry): number {
  return (laneOf(a.stage) - laneOf(b.stage))
    || compareDay(a.target?.date ?? null, b.target?.date ?? null)
    || a.product.name.localeCompare(b.product.name)
    || (a.product.id < b.product.id ? -1 : a.product.id > b.product.id ? 1 : 0);
}

/** Earlier first, and no date after every date. */
function compareDay(a: ISODate | null, b: ISODate | null): number {
  if (a === b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  return a < b ? -1 : 1;
}
