/**
 * The rules a dashboard row lives by: it is its owner's, under the one id
 * that owner's devices all derive, and it holds a list of tile ids.
 *
 * Here beside the rest of what is somebody's own — sessions, memberships —
 * rather than in a capability: the dashboard draws tiles from every area, so
 * no one area owns it, and the kernel is where the port its tiles fill lives
 * on the client too.
 */
import { dashboardId, readTileIds, readTileOptions, type TileOptions } from '@kolibri/shared';
import { get, run, type Row } from '../platform/db/index.ts';
import { badRequest, forbidden, HttpError } from '../platform/http.ts';
import type { EntityRule } from '../write-path/repo.ts';

/** More than anybody can read on one screen; the cap is against a runaway client, not a design. */
const MAX_TILES = 40;

export const dashboardRules = {
  entities: ['dashboard'],
  defaults(entity, id, values, opts, setForced) {
    if (entity === 'dashboard') setForced('user_id', opts.actorId);
  },
  invariants(entity, id, values, existing, forced) {
    if (entity !== 'dashboard') return;
    // Stored as every device reads them (`readTileIds`, `readTileOptions` in
    // shared), so the row on the server is never one some device cannot draw.
    if (values.tiles !== undefined) {
      const encoded = JSON.stringify((readTileIds(values.tiles) ?? []).slice(0, MAX_TILES));
      if (encoded !== values.tiles) { values.tiles = encoded; forced.tiles = encoded; }
    }
    if (values.options !== undefined) {
      const encoded = JSON.stringify(readTileOptions(values.options));
      if (encoded !== values.options) { values.options = encoded; forced.options = encoded; }
    }
  },
  guards(entity, id, values, existing: Row | undefined, opts) {
    if (entity !== 'dashboard') return;
    if (existing && existing.user_id !== opts.actorId) throw forbidden('That dashboard is somebody else’s');
    // A row made under somebody else's id would be one they could never
    // write to, and one their devices would take for theirs.
    if (!existing && id !== dashboardId(opts.workspaceId, opts.actorId)) {
      throw badRequest('A dashboard is kept under its owner’s id — see dashboardId');
    }
  },
} satisfies EntityRule;

/* ------------------------------------------------------ the workspace default */

/** What a workspace gives everybody who has not arranged their own. */
export interface DashboardDefault {
  tiles: string[] | null;
  options: Record<string, TileOptions>;
  /** When the standard standing now was decided — on the device that decided it — and by whom. */
  decided_at: number | null;
  decided_by: string | null;
}

const settingsOf = (workspaceId: string): Record<string, unknown> => {
  const row = get<Row>(`SELECT settings FROM workspaces WHERE id = ?`, workspaceId);
  try {
    const parsed = JSON.parse(String(row?.settings ?? '{}')) as unknown;
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
};

/**
 * The dashboard an admin chose for everybody, or `tiles: null` for none — in
 * which case the tiles the areas call standard are the default.
 *
 * In the workspace's settings beside the feature switches, read through the
 * same functions a person's row is, so a default and a row can never differ in
 * what they are allowed to hold.
 */
export function dashboardDefaultOf(workspaceId: string): DashboardDefault {
  const stored = settingsOf(workspaceId).dashboard as Record<string, unknown> | undefined;
  return {
    tiles: readTileIds(stored?.tiles),
    options: readTileOptions(stored?.options),
    decided_at: typeof stored?.decided_at === 'number' ? stored.decided_at : null,
    decided_by: typeof stored?.decided_by === 'string' ? stored.decided_by : null,
  };
}

/**
 * Set the standard, or take it away with `tiles: null`.
 *
 * A device may have decided this offline and be sending it later, by which
 * time another admin may have decided otherwise; the later *decision* stands,
 * not the later arrival — the arrangement `setRoadmapRule` has, for the same
 * reason. So the moment it was decided is kept, a removal included (a removal
 * is a decision too, and forgetting when it was made would let an older one
 * undo it), and an older decision is refused by name for the device to say so.
 * A moment from the future is read as now: a phone whose clock runs fast must
 * not lock the standard against everybody else.
 */
export function setDashboardDefault(
  workspaceId: string,
  next: { tiles: unknown; options?: unknown; at?: unknown; by: string },
): DashboardDefault {
  const now = Date.now();
  const at = typeof next.at === 'number' && Number.isFinite(next.at) ? Math.min(now, Math.round(next.at)) : now;
  const current = dashboardDefaultOf(workspaceId);
  if (current.decided_at !== null && at < current.decided_at) {
    throw new HttpError(409, 'A newer standard dashboard was set after this one was decided', 'dashboard_default_newer');
  }
  const settings = settingsOf(workspaceId);
  settings.dashboard = next.tiles === null
    ? { tiles: null, decided_at: at, decided_by: next.by }
    : { tiles: readTileIds(next.tiles) ?? [], options: readTileOptions(next.options), decided_at: at, decided_by: next.by };
  run(`UPDATE workspaces SET settings = ?, updated_at = ? WHERE id = ?`, JSON.stringify(settings), now, workspaceId);
  return dashboardDefaultOf(workspaceId);
}
