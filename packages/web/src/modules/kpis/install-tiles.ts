/** The KPIs' tile, offered to the dashboard where KPIs are switched on. */
import { lazy } from 'react';
import { onDashboardTile } from '../../kernel/dashboard/tiles';

export function installKpiTiles(): void {
  onDashboardTile({
    id: 'kpis.health', title: 'dashboard.tile.kpisHealth', area: 'dashboard.area.kpis', href: '/kpis',
    feature: 'kpi', standard: true,
    Body: lazy(() => import('./dashboard-tiles').then((m) => ({ default: m.KpiHealthTile }))),
  });
}
