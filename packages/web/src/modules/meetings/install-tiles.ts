/** The meetings' tile, offered to the dashboard where meetings are switched on. */
import { lazy } from 'react';
import { onDashboardTile } from '../../kernel/dashboard/tiles';

export function installMeetingTiles(): void {
  onDashboardTile({
    id: 'meetings.mine', title: 'dashboard.tile.meetingsMine', area: 'dashboard.area.meetings', href: '/meetings',
    Body: lazy(() => import('./dashboard-tiles').then((m) => ({ default: m.MyMeetingsTile }))),
  });
}
