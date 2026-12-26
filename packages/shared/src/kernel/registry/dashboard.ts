/**
 * What a dashboard can hold, said once for the client that draws it and the
 * server that answers for it over MCP.
 *
 * The web draws each tile from the area that owns it (`onDashboardTile`), and
 * the server stores only ids; neither should be the place a tile's *id* is
 * decided, or the two would come to disagree about which tiles exist. This is
 * that place: the id, the workspace switch it answers to, whether a dashboard
 * nobody arranged shows it, and the MCP tool that answers the same question —
 * so an assistant asked "what is on my dashboard" can say where to look.
 *
 * And how a tile's options are read: from a row, from the workspace's
 * default, from a client — always through `readTileOptions`, so a device on an
 * older build, or a value somebody typed into the API, is drawn as the nearest
 * thing it can be rather than refused.
 */
import type { WorkspaceFeatures } from './types.ts';

export interface DashboardTileSpec {
  /** Stable: it is what a dashboard row stores. `area.what`. */
  id: string;
  feature?: keyof WorkspaceFeatures;
  /** On a dashboard nobody has arranged, and in the workspace's standard until an admin sets one. */
  standard: boolean;
  /** Takes a project to narrow to. */
  byProject?: boolean;
  /** The MCP tool that answers the same question. */
  answeredBy: string;
  /**
   * The arguments that make `answeredBy` answer exactly what the tile shows,
   * in its order and with what is set on it — so an assistant asked "what is
   * on my dashboard" can read each tile rather than a cousin of it. How many
   * rows the tile shows is not an argument: it is the first that many.
   */
  ask: (options: TileOptions) => Record<string, unknown>;
}

/** A project to narrow to, when one is set. */
const inProject = (options: TileOptions): Record<string, unknown> => (options.project ? { project: options.project } : {});

export const DASHBOARD_TILES: readonly DashboardTileSpec[] = [
  { id: 'tasks.mine', standard: true, byProject: true, answeredBy: 'my_work', ask: (options) => ({ ...inProject(options), flat: true }) },
  { id: 'tasks.overdue', standard: true, byProject: true, answeredBy: 'my_work', ask: (options) => ({ ...inProject(options), only: 'overdue' }) },
  // Everybody's work rather than one's own, so they are there to be chosen and not on a dashboard nobody arranged.
  { id: 'work.unassigned', standard: false, byProject: true, answeredBy: 'list_tasks', ask: (options) => ({ ...inProject(options), list: 'unassigned' }) },
  { id: 'work.stuck', standard: false, byProject: true, answeredBy: 'list_tasks', ask: (options) => ({ ...inProject(options), list: 'stuck' }) },
  { id: 'work.blocked', standard: false, byProject: true, answeredBy: 'list_tasks', ask: (options) => ({ ...inProject(options), list: 'blocked' }) },
  { id: 'work.review', standard: false, byProject: true, answeredBy: 'list_tasks', ask: (options) => ({ ...inProject(options), list: 'review' }) },
  { id: 'work.overdue', standard: false, byProject: true, answeredBy: 'list_tasks', ask: (options) => ({ ...inProject(options), list: 'overdue' }) },
  { id: 'roadmap.sellable', feature: 'products', standard: true, answeredBy: 'product_roadmap', ask: () => ({ overview: 'sellable' }) },
  { id: 'roadmap.attention', feature: 'products', standard: true, answeredBy: 'product_roadmap', ask: () => ({ overview: 'attention' }) },
  { id: 'budgets.health', feature: 'budget', standard: true, answeredBy: 'list_budgets', ask: () => ({ worst_first: true }) },
  { id: 'kpis.health', feature: 'kpi', standard: true, answeredBy: 'list_kpis', ask: () => ({}) },
  { id: 'incidents.active', feature: 'incidents', standard: true, answeredBy: 'list_incidents', ask: () => ({ state: 'active' }) },
  { id: 'decisions.open', feature: 'decisions', standard: true, answeredBy: 'list_decisions', ask: () => ({ state: 'open', closing_first: true }) },
  { id: 'meetings.mine', feature: 'meetings', standard: true, answeredBy: 'list_meetings', ask: () => ({ mine: true, upcoming: true }) },
];

export const dashboardTileSpec = (id: string): DashboardTileSpec | undefined => DASHBOARD_TILES.find((tile) => tile.id === id);

/** How many rows a list tile shows. Few, because a dashboard is read at a glance. */
export const DASHBOARD_ROWS = [3, 6, 12] as const;
export const DEFAULT_DASHBOARD_ROWS = 6;

/** What can be set on one tile. Everything optional: missing is the default. */
export interface TileOptions {
  /** Across the whole width rather than half of it. */
  wide?: boolean;
  /** How many rows a list shows before saying how many more there are. */
  rows?: number;
  /** Only work in this project (tiles with `byProject`). */
  project?: string | null;
}

/**
 * Tile options as stored — an object keyed by tile id, or the JSON of one —
 * read into what can be drawn. Unknown keys and values are dropped, a row
 * count off the list is the default, and nothing throws.
 */
export function readTileOptions(raw: unknown): Record<string, TileOptions> {
  let value = raw;
  if (typeof value === 'string') { try { value = JSON.parse(value); } catch { value = {}; } }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, TileOptions> = {};
  for (const [id, entry] of Object.entries(value as Record<string, unknown>).slice(0, 60)) {
    if (typeof id !== 'string' || id.length > 80 || !entry || typeof entry !== 'object') continue;
    const option = entry as Record<string, unknown>;
    const read: TileOptions = {};
    if (option.wide === true) read.wide = true;
    if (typeof option.rows === 'number' && (DASHBOARD_ROWS as readonly number[]).includes(option.rows)) read.rows = option.rows;
    if (typeof option.project === 'string' && option.project && option.project.length <= 80) read.project = option.project;
    if (Object.keys(read).length) out[id] = read;
  }
  return out;
}

/** Tile ids as stored, each once, words only — the shape the row and the default share. */
export function readTileIds(raw: unknown): string[] | null {
  let value = raw;
  if (typeof value === 'string') { try { value = JSON.parse(value); } catch { return null; } }
  if (!Array.isArray(value)) return null;
  return [...new Set(value.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 80))].slice(0, 40);
}
