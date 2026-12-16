/**
 * How somebody has chosen to look at the roadmap: which products, grouped how,
 * in what order, drawn as what, with which parts showing.
 *
 * The roadmap is read by people asking different questions of the same rows —
 * sales wants what can be sold today, delivery what is late, a product owner
 * their own, a meeting the ones that need somebody to look — and one fixed
 * screen answered the first and made the others scroll. A view is that
 * question written down: kept on the device as the last one used, and saved
 * by name, privately or for the team, as a `roadmapView` row.
 *
 * Everything here is pure and decides nothing about the products themselves:
 * which rung, which health, what sales may do is `roadmap.ts`'s. This only
 * picks from its answers and arranges them, so a screen, a saved view and a
 * test see the same products in the same order.
 *
 * **A stored view is read, not trusted** (`readRoadmapView`). It syncs to every
 * device in the workspace, and a device running an older build will meet words
 * a newer one wrote — a layout, a column, a filter it has never heard of. Those
 * are dropped rather than refused, and anything missing is the default, so an
 * old phone opens a new view as the nearest thing it can draw instead of not
 * at all.
 */
import { PRODUCT_STAGES, isTopic, type ID, type ISODate, type ProductStage } from '../../kernel/registry/types.ts';
import {
  ROADMAP_LANES, byRoadmap, stageRank, type RoadmapEntry, type RoadmapHealth,
} from './roadmap.ts';

/* ---------------------------------------------------------------- the words */

/** How the products are drawn. */
export const ROADMAP_LAYOUTS = ['cards', 'timeline', 'table', 'overview'] as const;
export type RoadmapLayout = (typeof ROADMAP_LAYOUTS)[number];

/** What the cards are grouped by. `none` is one list. */
export const ROADMAP_GROUPINGS = ['stage', 'health', 'group', 'owner', 'kind', 'quarter', 'none'] as const;
export type RoadmapGrouping = (typeof ROADMAP_GROUPINGS)[number];

/** The order within a group, and of the table and the timeline. */
export const ROADMAP_SORTS = ['roadmap', 'name', 'target', 'progress', 'stage', 'since'] as const;
export type RoadmapSort = (typeof ROADMAP_SORTS)[number];

/** How much of a card is drawn. */
export const ROADMAP_DENSITIES = ['full', 'compact'] as const;
export type RoadmapDensity = (typeof ROADMAP_DENSITIES)[number];

/** The parts of a full card that can be switched off. Name, light and ladder always show. */
export const ROADMAP_CARD_FIELDS = ['sales', 'target', 'audience', 'work', 'next', 'signals'] as const;
export type RoadmapCardField = (typeof ROADMAP_CARD_FIELDS)[number];

/** The table's columns, besides the name, which always shows. */
export const ROADMAP_COLUMNS = ['kind', 'stage', 'health', 'sales', 'target', 'work', 'next', 'owner', 'group', 'audience', 'since'] as const;
export type RoadmapColumn = (typeof ROADMAP_COLUMNS)[number];

/** The overview's tiles. */
export const ROADMAP_TILES = ['figures', 'stages', 'health', 'sellable', 'upcoming', 'attention', 'moved'] as const;
export type RoadmapTile = (typeof ROADMAP_TILES)[number];

/** Worst first: a meeting reads the light from the red end. */
export const ROADMAP_HEALTH_ORDER: readonly RoadmapHealth[] = ['late', 'at_risk', 'on_track', 'unassessed'];

/** A product or a topic. */
export type RoadmapKind = 'product' | 'topic';
export const ROADMAP_KINDS: readonly RoadmapKind[] = ['product', 'topic'];

/** The rungs a filter can name: the ladder, and not assessed. */
export type RoadmapStageFilter = ProductStage | 'unassessed';

/**
 * Which products a view shows. Every list is "any of these", and an empty one
 * is no restriction — not "none", which would be a view nobody meant to save.
 */
export interface RoadmapFilters {
  kinds: RoadmapKind[];
  stages: RoadmapStageFilter[];
  health: RoadmapHealth[];
  /** Product group ids; `''` is "in no group". */
  groups: string[];
  /** User ids; `''` is "nobody answers for it". */
  owners: string[];
  /** Only what the reader owns or watches. */
  mine: boolean;
  /** Only what has a signal: late, a milestone overdue, offered and not ready… */
  attention: boolean;
  /** Words in the name, code, audience or limitations. */
  query: string;
}

export interface RoadmapView {
  layout: RoadmapLayout;
  groupBy: RoadmapGrouping;
  sort: RoadmapSort;
  density: RoadmapDensity;
  /** The row of counts above the cards, the timeline and the table. */
  figures: boolean;
  /** In the order they are drawn. */
  fields: RoadmapCardField[];
  columns: RoadmapColumn[];
  tiles: RoadmapTile[];
  filters: RoadmapFilters;
}

export const EMPTY_ROADMAP_FILTERS: RoadmapFilters = {
  kinds: [], stages: [], health: [], groups: [], owners: [], mine: false, attention: false, query: '',
};

/** The roadmap as it looked before it could be changed: cards by rung, everything showing. */
export const DEFAULT_ROADMAP_VIEW: RoadmapView = {
  layout: 'cards',
  groupBy: 'stage',
  sort: 'roadmap',
  density: 'full',
  figures: true,
  fields: [...ROADMAP_CARD_FIELDS],
  columns: ['stage', 'health', 'sales', 'target', 'work', 'owner'],
  tiles: [...ROADMAP_TILES],
  filters: EMPTY_ROADMAP_FILTERS,
};

/* ----------------------------------------------------------- reading a view */

const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  (allowed as readonly unknown[]).includes(value) ? value as T : fallback;

/** The words of `allowed` in `value`, in the order given, each once; `fallback` when it is not a list. */
const listOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: readonly T[]): T[] =>
  (Array.isArray(value)
    ? [...new Set(value.filter((word): word is T => (allowed as readonly unknown[]).includes(word)))]
    : [...fallback]);

const idsOf = (value: unknown): string[] =>
  (Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string'))] : []);

const STAGE_FILTERS: readonly RoadmapStageFilter[] = [...PRODUCT_STAGES, 'unassessed'];

/**
 * A view as stored — an object, or the JSON of one — read into the shape the
 * screen works in. See the note at the top: unknown words are dropped, missing
 * ones are the default, and nothing throws.
 */
export function readRoadmapView(raw: unknown): RoadmapView {
  let value: unknown = raw;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { value = {}; }
  }
  const view = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const filters = (view.filters && typeof view.filters === 'object' ? view.filters : {}) as Record<string, unknown>;
  const fallback = DEFAULT_ROADMAP_VIEW;
  return {
    layout: oneOf(view.layout, ROADMAP_LAYOUTS, fallback.layout),
    groupBy: oneOf(view.groupBy, ROADMAP_GROUPINGS, fallback.groupBy),
    sort: oneOf(view.sort, ROADMAP_SORTS, fallback.sort),
    density: oneOf(view.density, ROADMAP_DENSITIES, fallback.density),
    figures: typeof view.figures === 'boolean' ? view.figures : fallback.figures,
    fields: listOf(view.fields, ROADMAP_CARD_FIELDS, fallback.fields),
    columns: listOf(view.columns, ROADMAP_COLUMNS, fallback.columns),
    tiles: listOf(view.tiles, ROADMAP_TILES, fallback.tiles),
    filters: {
      kinds: listOf(filters.kinds, ROADMAP_KINDS, []),
      stages: listOf(filters.stages, STAGE_FILTERS, []),
      health: listOf(filters.health, ROADMAP_HEALTH_ORDER, []),
      groups: idsOf(filters.groups),
      owners: idsOf(filters.owners),
      mine: filters.mine === true,
      attention: filters.attention === true,
      query: typeof filters.query === 'string' ? filters.query.slice(0, 200) : '',
    },
  };
}

/** Whether two views would draw the same screen — "saved" and "saved, then changed" told apart. */
export function sameRoadmapView(a: RoadmapView, b: RoadmapView): boolean {
  const norm = (view: RoadmapView) => {
    const filters = Object.fromEntries(Object.entries(view.filters)
      .map(([key, value]) => [key, Array.isArray(value) ? [...value].sort() : value]));
    return JSON.stringify({ ...view, filters });
  };
  return norm(a) === norm(b);
}

/** How many filters are narrowing the view: the number the filter button shows. */
export function activeFilterCount(filters: RoadmapFilters): number {
  return [filters.kinds, filters.stages, filters.health, filters.groups, filters.owners].filter((list) => list.length > 0).length
    + (filters.mine ? 1 : 0) + (filters.attention ? 1 : 0) + (filters.query.trim() ? 1 : 0);
}

/* --------------------------------------------------------------- choosing */

export const roadmapKindOf = (entry: RoadmapEntry): RoadmapKind => (isTopic(entry.product) ? 'topic' : 'product');

/** The watchers of a product, from a list or its JSON: a device may hold either. */
const watchersOf = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.filter((id): id is string => typeof id === 'string');
  if (typeof value === 'string') {
    try { return watchersOf(JSON.parse(value)); } catch { return []; }
  }
  return [];
};

/** The products a view's filters let through, in the order they came. */
export function filterRoadmap(entries: readonly RoadmapEntry[], filters: RoadmapFilters, me: ID): RoadmapEntry[] {
  const words = filters.query.trim().toLowerCase();
  return entries.filter((entry) => {
    const { product } = entry;
    if (filters.kinds.length && !filters.kinds.includes(roadmapKindOf(entry))) return false;
    if (filters.stages.length && !filters.stages.includes(entry.stage ?? 'unassessed')) return false;
    if (filters.health.length && !filters.health.includes(entry.health)) return false;
    if (filters.groups.length && !filters.groups.includes(product.group_id ?? '')) return false;
    if (filters.owners.length && !filters.owners.includes(product.owner_id ?? '')) return false;
    if (filters.mine && product.owner_id !== me && !watchersOf(product.watchers).includes(me)) return false;
    if (filters.attention && !entry.signals.length) return false;
    if (words) {
      const text = [product.name, product.code, product.audience, product.limitations]
        .filter(Boolean).join(' ').toLowerCase();
      if (!text.includes(words)) return false;
    }
    return true;
  });
}

/**
 * How much of a product's work is done, as the card's bar reads it: the
 * server's count where some of the work is out of this reader's sight, their
 * own otherwise. Null when nothing is linked — not zero, which would sort a
 * product nobody has started work on beside one that has no work at all.
 */
export function roadmapProgressOf(entry: RoadmapEntry): { done: number; total: number } | null {
  const counted = entry.hidden > 0 && entry.shared ? entry.shared : entry.work;
  return counted.total ? { done: counted.done, total: counted.total } : null;
}

const percentOf = (entry: RoadmapEntry): number | null => {
  const progress = roadmapProgressOf(entry);
  return progress ? progress.done / progress.total : null;
};

/** Nulls last, whichever way the rest goes. */
const nullsLast = <T>(a: T | null, b: T | null, compare: (x: T, y: T) => number): number =>
  (a === null && b === null ? 0 : a === null ? 1 : b === null ? -1 : compare(a, b));

const COMPARE: Record<RoadmapSort, (a: RoadmapEntry, b: RoadmapEntry) => number> = {
  roadmap: byRoadmap,
  name: (a, b) => a.product.name.localeCompare(b.product.name),
  target: (a, b) => nullsLast(a.target?.date ?? null, b.target?.date ?? null, (x, y) => (x < y ? -1 : x > y ? 1 : 0)),
  // Furthest along first, then most done: the order "how close is it" is asked in.
  progress: (a, b) => nullsLast(percentOf(a), percentOf(b), (x, y) => y - x),
  stage: (a, b) => stageRank(b.stage) - stageRank(a.stage),
  // Moved most recently first; never moved, or moved before the server kept a date, last.
  since: (a, b) => nullsLast(
    typeof a.product.stage_changed_at === 'number' ? a.product.stage_changed_at : null,
    typeof b.product.stage_changed_at === 'number' ? b.product.stage_changed_at : null,
    (x, y) => y - x,
  ),
};

/** In the view's order. Ties fall back to the roadmap's own, so the order never depends on the mirror's. */
export function sortRoadmap(entries: readonly RoadmapEntry[], sort: RoadmapSort): RoadmapEntry[] {
  const compare = COMPARE[sort] ?? byRoadmap;
  return [...entries].sort((a, b) => compare(a, b) || byRoadmap(a, b));
}

/* --------------------------------------------------------------- grouping */

/** One heading's worth of products. `key` is what the screen turns into words. */
export interface RoadmapGroup {
  key: string;
  entries: RoadmapEntry[];
}

/** The quarter a day falls in, as `2027-Q1`. */
export const quarterOf = (day: ISODate): string => `${day.slice(0, 4)}-Q${Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1}`;

const keyOf = (entry: RoadmapEntry, groupBy: RoadmapGrouping): string => {
  switch (groupBy) {
    case 'stage': return entry.stage ?? 'unassessed';
    case 'health': return entry.health;
    case 'group': return entry.product.group_id ?? '';
    case 'owner': return entry.product.owner_id ?? '';
    case 'kind': return roadmapKindOf(entry);
    case 'quarter': return entry.target?.date ? quarterOf(entry.target.date) : '';
    default: return 'all';
  }
};

/**
 * The products under their headings, in an order that means something for
 * each grouping: rungs as the roadmap reads them, health worst first, kinds
 * products first, quarters soonest first, groups and owners by the names the
 * caller knows them by. "In no group", "nobody" and "no target" come last —
 * they are what is left over, not a category. Empty headings are left out.
 */
export function groupRoadmap(
  entries: readonly RoadmapEntry[],
  groupBy: RoadmapGrouping,
  nameOf: (key: string) => string = (key) => key,
): RoadmapGroup[] {
  const groups = new Map<string, RoadmapEntry[]>();
  for (const entry of entries) {
    const key = keyOf(entry, groupBy);
    const list = groups.get(key);
    if (list) list.push(entry);
    else groups.set(key, [entry]);
  }
  const fixed: Partial<Record<RoadmapGrouping, readonly string[]>> = {
    stage: ROADMAP_LANES.map((stage) => stage ?? 'unassessed'),
    health: ROADMAP_HEALTH_ORDER,
    kind: ROADMAP_KINDS,
  };
  const order = fixed[groupBy];
  const keys = [...groups.keys()].sort((a, b) => {
    if (order) return order.indexOf(a) - order.indexOf(b);
    if (a === '' || b === '') return a === '' ? (b === '' ? 0 : 1) : -1;
    return groupBy === 'quarter' ? (a < b ? -1 : 1) : nameOf(a).localeCompare(nameOf(b));
  });
  return keys.map((key) => ({ key, entries: groups.get(key)! }));
}

/* ---------------------------------------------------------------- overview */

const DAY = 86_400_000;

/** How far ahead the overview looks for targets, and how far back for moves. */
export const UPCOMING_DAYS = 90;
export const MOVED_DAYS = 30;

const addDays = (day: ISODate, days: number): ISODate =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

/**
 * What the overview's tiles count, from the products a view lets through.
 *
 * Counts of products, never sums of progress across them — 40% of one product
 * and 90% of another is not 65% of anything, the same argument the row of
 * figures makes. Each list is in the order its question is asked in.
 */
export interface RoadmapOverview {
  total: number;
  /** One entry per rung that has anything on it, the ladder's order, not assessed last. */
  byStage: { stage: ProductStage | null; count: number }[];
  byHealth: { health: RoadmapHealth; count: number }[];
  /** What sales may sell today, as the roadmap reads it. */
  sellable: RoadmapEntry[];
  /** Targets in the next `UPCOMING_DAYS`, soonest first, the overdue ones first of all. */
  upcoming: RoadmapEntry[];
  /** Anything with a signal, late first. */
  attention: RoadmapEntry[];
  /** Moved rung in the last `MOVED_DAYS`, most recent first. */
  moved: RoadmapEntry[];
}

export function roadmapOverview(entries: readonly RoadmapEntry[], today: ISODate, now: number): RoadmapOverview {
  const horizon = addDays(today, UPCOMING_DAYS);
  const since = now - MOVED_DAYS * DAY;
  const health = (entry: RoadmapEntry) => ROADMAP_HEALTH_ORDER.indexOf(entry.health);
  return {
    total: entries.length,
    byStage: [...PRODUCT_STAGES, null]
      .map((stage) => ({ stage, count: entries.filter((entry) => entry.stage === stage).length }))
      .filter((row) => row.count > 0),
    byHealth: ROADMAP_HEALTH_ORDER
      .map((value) => ({ health: value, count: entries.filter((entry) => entry.health === value).length })),
    sellable: sortRoadmap(entries.filter((entry) => entry.guidance?.sell === 'yes'), 'name'),
    upcoming: sortRoadmap(entries.filter((entry) => !!entry.target?.date && entry.target.date <= horizon
      && (entry.target.date >= today || entry.health === 'late')), 'target'),
    attention: [...entries.filter((entry) => entry.signals.length > 0)]
      .sort((a, b) => health(a) - health(b) || byRoadmap(a, b)),
    moved: sortRoadmap(entries.filter((entry) => typeof entry.product.stage_changed_at === 'number'
      && entry.product.stage_changed_at >= since), 'since'),
  };
}
