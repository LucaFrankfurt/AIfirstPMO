/**
 * The tiles a dashboard can show, offered by the areas that know what they
 * mean.
 *
 * The dashboard is the kernel's and draws from every area — work, the roadmap,
 * budgets, KPIs — so it cannot import any of them: that would make the
 * kernel lean outward, and the next area would be an edit here. Each area says
 * what it can show instead (`onDashboardTile`), from its own installer, which
 * the shell's wiring calls. A tile's body is loaded when it is first drawn, so
 * offering one costs the first screen nothing.
 */
import type { ComponentType, LazyExoticComponent } from 'react';
import type { WorkspaceFeatures } from '@kolibri/shared';
import type { TranslationKey } from '../i18n/i18n';

export interface DashboardTile {
  /** Stable: it is what a person's dashboard stores. Name it `area.what`. */
  id: string;
  /** The tile's heading. */
  title: TranslationKey;
  /** The area it comes from, for grouping the choice. */
  area: TranslationKey;
  /** Where "open" goes: the screen the tile is a corner of. */
  href: string;
  /** Shown only where the workspace has switched this on. */
  feature?: keyof WorkspaceFeatures;
  /** On a dashboard nobody has arranged yet. */
  standard?: boolean;
  /** The body. Lazy, so an installer does not pull an area into the first load. */
  Body: LazyExoticComponent<ComponentType>;
}

const tiles: DashboardTile[] = [];

/** @port a tile for the dashboard */
export function onDashboardTile(tile: DashboardTile): void {
  if (!tiles.some((other) => other.id === tile.id)) tiles.push(tile);
}

/** Every tile offered, in the order the areas offered them. */
export const dashboardTiles = (): readonly DashboardTile[] => tiles;
