/**
 * The work area's tiles, offered to the dashboard. Called by the shell's
 * wiring; the bodies load when a dashboard first draws them.
 */
import { lazy } from 'react';
import { onDashboardTile } from '../../kernel/dashboard/tiles';

export function installWorkTiles(): void {
  onDashboardTile({
    id: 'tasks.mine', title: 'dashboard.tile.tasksMine', area: 'dashboard.area.work', href: '/', standard: true,
    Body: lazy(() => import('./dashboard-tiles').then((m) => ({ default: m.MyTasksTile }))),
  });
  onDashboardTile({
    id: 'tasks.overdue', title: 'dashboard.tile.tasksOverdue', area: 'dashboard.area.work', href: '/', standard: true,
    Body: lazy(() => import('./dashboard-tiles').then((m) => ({ default: m.OverdueTile }))),
  });
}
