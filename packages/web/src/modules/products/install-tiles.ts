/** The roadmap's tiles, offered to the dashboard where the catalogue is switched on. */
import { lazy } from 'react';
import { onDashboardTile } from '../../kernel/dashboard/tiles';

export function installRoadmapTiles(): void {
  onDashboardTile({
    id: 'roadmap.sellable', title: 'dashboard.tile.roadmapSellable', area: 'dashboard.area.roadmap', href: '/roadmap',
    feature: 'products', standard: true,
    Body: lazy(() => import('./dashboard-tiles').then((m) => ({ default: m.SellableTile }))),
  });
  onDashboardTile({
    id: 'roadmap.attention', title: 'dashboard.tile.roadmapAttention', area: 'dashboard.area.roadmap', href: '/roadmap',
    feature: 'products', standard: true,
    Body: lazy(() => import('./dashboard-tiles').then((m) => ({ default: m.AttentionTile }))),
  });
}
