/**
 * The work area's tiles, offered to the dashboard. Called by the shell's
 * wiring; the bodies load when a dashboard first draws them.
 */
import { lazy } from 'react';
import { WORK_LISTS } from '@kolibri/shared';
import { onDashboardTile } from '../../kernel/dashboard/tiles';

const TITLE = {
  unassigned: 'task.unassigned', stuck: 'work.stuck', blocked: 'work.blocked', review: 'work.review', overdue: 'work.overdueAll',
} as const;

export function installWorkTiles(): void {
  // One per ready list, each opening the list it counts.
  for (const one of WORK_LISTS) {
    onDashboardTile({
      id: `work.${one}`, title: TITLE[one], area: 'dashboard.area.work',
      href: ({ project }) => `/work?list=${one}${project ? `&project=${project}` : ''}`,
      Body: lazy(() => import('./dashboard-tiles').then((m) => ({ default: m.WORK_LIST_TILES[one] }))),
    });
  }
  onDashboardTile({
    id: 'tasks.mine', title: 'dashboard.tile.tasksMine', area: 'dashboard.area.work', href: '/',
    Body: lazy(() => import('./dashboard-tiles').then((m) => ({ default: m.MyTasksTile }))),
  });
  onDashboardTile({
    id: 'tasks.overdue', title: 'dashboard.tile.tasksOverdue', area: 'dashboard.area.work', href: '/',
    Body: lazy(() => import('./dashboard-tiles').then((m) => ({ default: m.OverdueTile }))),
  });
}
