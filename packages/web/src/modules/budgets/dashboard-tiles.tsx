/**
 * What budgets show on a dashboard: each budget's health, the overspent ones
 * first. The same roll-up and the same word as the budget screens
 * (`rollUp`, `healthOf`), so a budget is never "tight" here and "healthy"
 * there.
 */
import { Link } from 'react-router-dom';
import { byBudgetHealth, DEFAULT_DASHBOARD_ROWS, healthOf, rollUp } from '@kolibri/shared';
import { Health } from './budget';
import { useT } from '../../kernel/i18n/i18n';
import type { TileProps } from '../../kernel/dashboard/tiles';
import { list, useQuery } from '../../kernel/sync/store';


export function BudgetHealthTile({ options }: TileProps) {
  const t = useT();
  const shown = options.rows ?? DEFAULT_DASHBOARD_ROWS;
  const rows = useQuery(() => {
    const lines = list('budgetLine');
    const actuals = list('budgetActual');
    return list('budget', (row) => !row.archived)
      .map((budget) => {
        const totals = rollUp({
          budget,
          lines: lines.filter((row) => row.budget_id === budget.id),
          actuals: actuals.filter((row) => row.budget_id === budget.id),
        });
        return { budget, totals, health: healthOf(totals), name: budget.name };
      })
      .sort(byBudgetHealth);
  }, []);
  if (!rows.length) return <p className="text-label text-muted">{t('dashboard.none')}</p>;
  return (
    <>
      <ul className="grid grid-cols-1 gap-0.5">
        {rows.slice(0, shown).map(({ budget, totals }) => (
          <li key={budget.id} className="flex flex-wrap items-center gap-2">
            <Link className="inline-flex min-h-6 min-w-0 flex-1 items-center truncate text-body text-fg hover:text-accent" to={`/budgets/${budget.id}`}>
              {budget.name}
            </Link>
            <Health totals={totals} />
          </li>
        ))}
      </ul>
      {rows.length > shown && <p className="text-label text-muted">{t('dashboard.more', { n: String(rows.length - shown) })}</p>}
    </>
  );
}
