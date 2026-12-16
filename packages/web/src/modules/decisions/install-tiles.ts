/** The decisions' tile, offered to the dashboard where decisions are switched on. */
import { lazy } from 'react';
import { onDashboardTile } from '../../kernel/dashboard/tiles';

export function installDecisionTiles(): void {
  onDashboardTile({
    id: 'decisions.open', title: 'dashboard.tile.decisionsOpen', area: 'dashboard.area.decisions', href: '/decisions',
    Body: lazy(() => import('./dashboard-tiles').then((m) => ({ default: m.OpenDecisionsTile }))),
  });
}
