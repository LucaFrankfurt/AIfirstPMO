/** The incidents' tile, offered to the dashboard where incidents are switched on. */
import { lazy } from 'react';
import { onDashboardTile } from '../../kernel/dashboard/tiles';

export function installIncidentTiles(): void {
  onDashboardTile({
    id: 'incidents.active', title: 'dashboard.tile.incidentsActive', area: 'dashboard.area.incidents', href: '/incidents',
    Body: lazy(() => import('./dashboard-tiles').then((m) => ({ default: m.ActiveIncidentsTile }))),
  });
}
