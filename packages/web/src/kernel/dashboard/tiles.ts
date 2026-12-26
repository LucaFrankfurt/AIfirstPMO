/**
 * The tiles a dashboard can show, offered by the areas that know what they
 * mean.
 *
 * The dashboard is the kernel's and draws from every area — work, the roadmap,
 * budgets, KPIs, incidents, decisions, meetings — so it cannot import any of
 * them: that would make the kernel lean outward, and the next area would be an
 * edit here. Each area says what it can show instead (`onDashboardTile`), from
 * its own installer, which the shell's wiring calls. A tile's body is loaded
 * when it is first drawn, so offering one costs the first screen nothing.
 *
 * Which ids exist, which switch each answers to and which are standard is
 * `DASHBOARD_TILES` in shared — the one list the server's MCP tools read too.
 * An area offers the drawing; the list says what it is.
 */
import type { ComponentType, LazyExoticComponent } from 'react';
import { DASHBOARD_TILES, dashboardTileSpec, type DashboardTileSpec, type TileOptions } from '@kolibri/shared';
import type { TranslationKey } from '../i18n/i18n';

/** What a tile's body is handed: what the person set on it. */
export interface TileProps {
  options: TileOptions;
}

export interface DashboardTile {
  /** One of `DASHBOARD_TILES`. */
  id: string;
  /** The tile's heading. */
  title: TranslationKey;
  /** The area it comes from. */
  area: TranslationKey;
  /**
   * Where "open" goes: the screen the tile is a corner of. From what is set on
   * the tile, where the screen can be told — a tile narrowed to one project
   * that opened every project's list would open onto another number.
   */
  href: string | ((options: TileOptions) => string);
  /** The body. Lazy, so an installer does not pull an area into the first load. */
  Body: LazyExoticComponent<ComponentType<TileProps>>;
}

/** A tile as offered, with what the shared list says about it. */
export type OfferedTile = DashboardTile & { spec: DashboardTileSpec };

const tiles: OfferedTile[] = [];

/** @port a tile for the dashboard */
export function onDashboardTile(tile: DashboardTile): void {
  const spec = dashboardTileSpec(tile.id);
  // An id the shared list does not know is a tile the server cannot answer
  // for and no default can name; it is a mistake in the area, said loudly.
  if (!spec) throw new Error(`onDashboardTile: "${tile.id}" is not in DASHBOARD_TILES`);
  if (!tiles.some((other) => other.id === tile.id)) tiles.push({ ...tile, spec });
}

/** Every tile offered, in the shared list's order. */
export const dashboardTiles = (): readonly OfferedTile[] =>
  [...tiles].sort((a, b) => order(a.id) - order(b.id));

const order = (id: string): number => {
  const spec = dashboardTileSpec(id);
  return spec ? DASHBOARD_TILES.indexOf(spec) : Number.MAX_SAFE_INTEGER;
};
