/**
 * What incidents show on a dashboard: the ones still going, most urgent first
 * — the order the incident screen reads them in (`byIncidentUrgency`), so the
 * line at the top is the same on both.
 */
import { Link } from 'react-router-dom';
import { byIncidentUrgency, DEFAULT_DASHBOARD_ROWS, isActive } from '@kolibri/shared';
import { PriorityChip } from './incident-parts';
import { useT } from '../../kernel/i18n/i18n';
import { list, useQuery } from '../../kernel/sync/store';
import type { TileProps } from '../../kernel/dashboard/tiles';

export function ActiveIncidentsTile({ options }: TileProps) {
  const t = useT();
  const shown = options.rows ?? DEFAULT_DASHBOARD_ROWS;
  const rows = useQuery(() => list('incident', (row) => isActive(row)).sort(byIncidentUrgency), []);
  if (!rows.length) return <p className="text-label text-muted">{t('dashboard.noIncidents')}</p>;
  return (
    <>
      <ul className="grid grid-cols-1 gap-0.5">
        {rows.slice(0, shown).map((incident) => (
          <li key={incident.id} className="flex flex-wrap items-center gap-2">
            <Link className="flex min-h-6 min-w-0 grow basis-48 items-center gap-2 text-fg hover:text-accent" to={`/incidents/${incident.id}`}>
              <span className="text-caption text-muted">{incident.identifier}</span>
              <span className="min-w-0 flex-1 truncate text-body">{incident.summary}</span>
            </Link>
            <PriorityChip priority={incident.priority} />
          </li>
        ))}
      </ul>
      {rows.length > shown && <p className="text-label text-muted">{t('dashboard.more', { n: String(rows.length - shown) })}</p>}
    </>
  );
}
