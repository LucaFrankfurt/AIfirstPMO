/**
 * The workspace's standard dashboard on this device: what the server last said
 * it was, and a change an admin decided here that the server has not taken yet.
 *
 * A setting of the workspace rather than anybody's row, so it goes through the
 * kernel's `settingQueue` — the arrangement the roadmap's rule has: decided
 * offline, kept with its moment, sent with the next good sync, and refused by
 * the server as `dashboard_default_newer` when another admin decided later, in
 * which case the screen says so and shows what stands. Remembered, so somebody
 * opening the app offline opens on the standard rather than on the built-in
 * tiles it replaced.
 */
import { readTileIds, readTileOptions, type TileOptions } from '@kolibri/shared';
import { api } from '../sync/api';
import { settingQueue } from '../sync/setting-queue';

/** What is decided: the tiles in their order and what is set on each — `tiles: null` for no standard. */
export interface StandardLayout {
  tiles: string[] | null;
  options: Record<string, TileOptions>;
}

/** The standard as the server states it. */
export interface Standard extends StandardLayout {
  decided_at?: number | null;
  decided_by?: string | null;
}

/** A stored layout, or nothing; read through the same functions a person's row is. */
const readLayout = (raw: unknown): StandardLayout | undefined => {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as { tiles?: unknown; options?: unknown };
  if (value.tiles !== null && !Array.isArray(value.tiles)) return undefined;
  return { tiles: value.tiles === null ? null : readTileIds(value.tiles) ?? [], options: readTileOptions(value.options) };
};

const readStandard = (raw: unknown): Standard | undefined => {
  const layout = readLayout(raw);
  if (!layout) return undefined;
  const { decided_at, decided_by } = raw as { decided_at?: unknown; decided_by?: unknown };
  return {
    ...layout,
    decided_at: typeof decided_at === 'number' ? decided_at : null,
    decided_by: typeof decided_by === 'string' ? decided_by : null,
  };
};

export const standards = settingQueue<StandardLayout, Standard, Standard>({
  prefix: 'kolibri.dashboard.default.',
  path: (workspaceId) => `/api/workspaces/${workspaceId}/dashboard-default`,
  method: 'PUT',
  read: readStandard,
  readDecision: readLayout,
  standing: (answer) => readStandard(answer) ?? { tiles: null, options: {} },
  newerCode: 'dashboard_default_newer',
});

/** Fetch what stands now, and remember it. Unreachable is not "none": what was remembered stands. */
export async function refreshStandard(workspaceId: string): Promise<void> {
  try {
    const found = await api.get<unknown>(`/api/workspaces/${workspaceId}/dashboard-default`);
    const standing = readStandard(found);
    if (standing) standards.remember(workspaceId, standing);
  } catch {
    /* offline or refused: what was remembered stands */
  }
}

/** Decide the standard — or no standard — and send it now if it can go. */
export async function decideStandard(workspaceId: string, layout: StandardLayout): Promise<'taken' | 'waiting' | 'overruled' | 'refused'> {
  standards.queue(workspaceId, layout);
  await standards.flush();
  if (standards.pending(workspaceId)) return 'waiting';
  const outcome = standards.lastOutcome(workspaceId);
  return outcome ? outcome.kind : 'taken';
}

/** Hung off the sync layer by the shell's wiring. */
export const installDashboardStandardQueue = standards.install;

/* ----------------------------------------------------------------- the draft */

const DRAFT_KEY = (workspaceId: string) => `kolibri.dashboard.draft.${workspaceId}`;

/**
 * A standard being worked on and not yet given to anybody.
 *
 * Only on this device, and only until it is published or thrown away: the
 * first editor wrote every tick to the workspace as it was made, so everybody
 * watched an admin think. Kept across a reload, because "I'll finish this
 * after lunch" is how a standard for a whole team gets made.
 */
export function readDraft(workspaceId: string): { tiles: string[]; options: Record<string, TileOptions> } | null {
  try {
    const layout = readLayout(JSON.parse(localStorage.getItem(DRAFT_KEY(workspaceId)) ?? 'null'));
    return layout?.tiles ? { tiles: layout.tiles, options: layout.options } : null;
  } catch {
    return null;
  }
}

export function writeDraft(workspaceId: string, draft: { tiles: string[]; options: Record<string, TileOptions> } | null): void {
  try {
    if (draft) localStorage.setItem(DRAFT_KEY(workspaceId), JSON.stringify(draft));
    else localStorage.removeItem(DRAFT_KEY(workspaceId));
  } catch {
    /* storage refused: the draft lives as long as the screen does */
  }
}
