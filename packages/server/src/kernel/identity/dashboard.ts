/**
 * The rules a dashboard row lives by: it is its owner's, under the one id
 * that owner's devices all derive, and it holds a list of tile ids.
 *
 * Here beside the rest of what is somebody's own — sessions, memberships —
 * rather than in a capability: the dashboard draws tiles from every area, so
 * no one area owns it, and the kernel is where the port its tiles fill lives
 * on the client too.
 */
import { dashboardId } from '@kolibri/shared';
import type { Row } from '../platform/db/index.ts';
import { badRequest, forbidden } from '../platform/http.ts';
import type { EntityRule } from '../write-path/repo.ts';

/** More than anybody can read on one screen; the cap is against a runaway client, not a design. */
const MAX_TILES = 40;

export const dashboardRules = {
  entities: ['dashboard'],
  defaults(entity, id, values, opts, setForced) {
    if (entity === 'dashboard') setForced('user_id', opts.actorId);
  },
  invariants(entity, id, values, existing, forced) {
    if (entity !== 'dashboard' || values.tiles === undefined) return;
    let parsed: unknown = values.tiles;
    if (typeof parsed === 'string') { try { parsed = JSON.parse(parsed); } catch { parsed = []; } }
    const tiles = Array.isArray(parsed)
      ? [...new Set(parsed.filter((tile): tile is string => typeof tile === 'string' && tile.length <= 80))].slice(0, MAX_TILES)
      : [];
    const encoded = JSON.stringify(tiles);
    if (encoded !== values.tiles) { values.tiles = encoded; forced.tiles = encoded; }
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
