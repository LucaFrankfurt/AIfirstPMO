/**
 * What the roadmap shows on a dashboard: what sales may sell today, and what
 * needs somebody to look. The same reading as the roadmap's own overview
 * (`roadmapOverview`), over the same products — those on the roadmap.
 */
import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { onRoadmap, roadmapOverview, type RoadmapEntry } from '@kolibri/shared';
import { HealthChip, useRoadmap } from './roadmap';
import { roadmapHref } from './address';
import { useT } from '../../kernel/i18n/i18n';
import { today } from '../../kernel/design-system/format';
import { now } from '../../kernel/sync/clock';

const SHOWN = 6;

function useOverview() {
  const all = useRoadmap();
  return useMemo(() => roadmapOverview(all.filter((entry) => onRoadmap(entry.product)), today(), now()), [all]);
}

function Products({ entries, light }: { entries: RoadmapEntry[]; light?: boolean }) {
  const t = useT();
  if (!entries.length) return <p className="text-label text-muted">{t('dashboard.none')}</p>;
  return (
    <>
      <ul className="grid grid-cols-1 gap-0.5">
        {entries.slice(0, SHOWN).map((entry) => (
          <li key={entry.product.id} className="flex flex-wrap items-center gap-2">
            <Link className="inline-flex min-h-6 min-w-0 flex-1 items-center truncate text-body text-fg hover:text-accent" to={roadmapHref(entry.product)}>
              {entry.product.name}
            </Link>
            {light && <HealthChip health={entry.health} />}
          </li>
        ))}
      </ul>
      {entries.length > SHOWN && <p className="text-label text-muted">{t('dashboard.more', { n: String(entries.length - SHOWN) })}</p>}
    </>
  );
}

export function SellableTile() {
  return <Products entries={useOverview().sellable} />;
}

export function AttentionTile() {
  return <Products entries={useOverview().attention} light />;
}
