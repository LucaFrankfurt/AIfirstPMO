/**
 * What KPIs show on a dashboard: each one's health, worst first — the order
 * the KPI screen reads them in (`summarise`), so a meeting that opens the
 * dashboard and one that opens the KPIs start at the same line.
 */
import { Link } from 'react-router-dom';
import { DEFAULT_DASHBOARD_ROWS, summarise } from '@kolibri/shared';
import { Health } from './kpi';
import { useT } from '../../kernel/i18n/i18n';
import type { TileProps } from '../../kernel/dashboard/tiles';
import { list, useQuery } from '../../kernel/sync/store';


export function KpiHealthTile({ options }: TileProps) {
  const t = useT();
  const shown = options.rows ?? DEFAULT_DASHBOARD_ROWS;
  const rows = useQuery(() => summarise({
    kpis: list('kpi', (row) => !row.archived),
    readings: list('kpiReading'),
    targets: list('kpiTarget'),
    modules: list('module'),
  }), []);
  if (!rows.length) return <p className="text-label text-muted">{t('dashboard.none')}</p>;
  return (
    <>
      <ul className="grid grid-cols-1 gap-0.5">
        {rows.slice(0, shown).map(({ kpi, progress }) => (
          <li key={kpi.id} className="flex flex-wrap items-center gap-2">
            <Link className="inline-flex min-h-6 min-w-0 flex-1 items-center truncate text-body text-fg hover:text-accent" to={`/kpis/${kpi.id}`}>
              {kpi.name}
            </Link>
            <Health health={progress.health} />
          </li>
        ))}
      </ul>
      {rows.length > shown && <p className="text-label text-muted">{t('dashboard.more', { n: String(rows.length - shown) })}</p>}
    </>
  );
}
