/**
 * What the roadmap shows on a dashboard: what sales may sell today, and what
 * needs somebody to look. The same reading as the roadmap's own overview
 * (`roadmapOverview`), over the same products — those on the roadmap.
 */
import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { DEFAULT_DASHBOARD_ROWS, onRoadmap, roadmapOverview, type RoadmapEntry } from '@kolibri/shared';
import { HealthChip, useRoadmap } from './roadmap';
import { roadmapHref } from './address';
import { useT } from '../../kernel/i18n/i18n';
import type { TileProps } from '../../kernel/dashboard/tiles';
import { today } from '../../kernel/design-system/format';
import { now } from '../../kernel/sync/clock';


function useOverview() {
  const all = useRoadmap();
  return useMemo(() => roadmapOverview(all.filter((entry) => onRoadmap(entry.product)), today(), now()), [all]);
}

function Products({ entries, light, shown }: { entries: RoadmapEntry[]; light?: boolean; shown: number }) {
  const t = useT();
  if (!entries.length) return <p className="text-label text-muted">{t('dashboard.none')}</p>;
  return (
    <>
      <ul className="grid grid-cols-1 gap-0.5">
        {entries.slice(0, shown).map((entry) => (
          <li key={entry.product.id} className="flex flex-wrap items-center gap-2">
            <Link className="inline-flex min-h-6 min-w-0 flex-1 items-center truncate text-body text-fg hover:text-accent" to={roadmapHref(entry.product)}>
              {entry.product.name}
            </Link>
            {light && <HealthChip health={entry.health} />}
          </li>
        ))}
      </ul>
      {entries.length > shown && <p className="text-label text-muted">{t('dashboard.more', { n: String(entries.length - shown) })}</p>}
    </>
  );
}

export function SellableTile({ options }: TileProps) {
  return <Products entries={useOverview().sellable} shown={options.rows ?? DEFAULT_DASHBOARD_ROWS} />;
}

export function AttentionTile({ options }: TileProps) {
  return <Products entries={useOverview().attention} light shown={options.rows ?? DEFAULT_DASHBOARD_ROWS} />;
}
