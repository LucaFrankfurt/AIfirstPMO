/** The budgets' tile, offered to the dashboard where budgets are switched on. */
import { lazy } from 'react';
import { onDashboardTile } from '../../kernel/dashboard/tiles';

export function installBudgetTiles(): void {
  onDashboardTile({
    id: 'budgets.health', title: 'dashboard.tile.budgetsHealth', area: 'dashboard.area.budgets', href: '/budgets',
    feature: 'budget', standard: true,
    Body: lazy(() => import('./dashboard-tiles').then((m) => ({ default: m.BudgetHealthTile }))),
  });
}
