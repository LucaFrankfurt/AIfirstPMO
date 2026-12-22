/**
 * The whole roadmap screen: the way somebody chose to look at it, the products
 * that view lets through drawn as it asks, and — under them — what was taken
 * off the roadmap and the rule that may have done it.
 *
 * Its own file because it is the one part that knows all the others: the
 * pieces (`roadmap.tsx`), the layouts, the views and the rule. Kept apart, each
 * of those can be read without the rest, and none of them imports this.
 */
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  filterRoadmap, hiddenOf, onRoadmap, sortRoadmap, EMPTY_ROADMAP_FILTERS, type RoadmapEntry,
} from '@kolibri/shared';
import { HiddenNotice, Timeline, useRoadmap } from './roadmap';
import { FiguresRow, GroupedCards, RoadmapOverviewTiles, RoadmapTable, useGroupSections, type GroupNames } from './roadmap-layouts';
import { RoadmapToolbar, useRoadmapViewState } from './roadmap-views';
import { RoadmapRule } from './roadmap-rule';
import { useT } from '../../kernel/i18n/i18n';
import { list, useQuery } from '../../kernel/sync/store';
import { useMe } from '../../kernel/identity/session';
import { Button } from '../../kernel/design-system/ui/button';
import { Empty } from '../../kernel/design-system/ui/empty';
import { SectionHeading } from '../../kernel/design-system/ui/section';

export function RoadmapBoard() {
  const t = useT();
  const me = useMe();
  const all = useRoadmap();
  const state = useRoadmapViewState();
  const { view, setView } = state;
  const [showHidden, setShowHidden] = useState(false);
  const entries = useMemo(() => all.filter((entry) => onRoadmap(entry.product)), [all]);
  const shown = useMemo(
    () => sortRoadmap(filterRoadmap(entries, view.filters, me), view.sort),
    [entries, view.filters, view.sort, me],
  );
  const groupRows = useQuery(() => list('productGroup', (row) => !row.deleted_at).sort((a, b) => a.name.localeCompare(b.name)), []);
  const groups: GroupNames = useMemo(() => new Map(groupRows.map((row) => [row.id, row.name])), [groupRows]);
  const sections = useGroupSections(shown, view, groups);

  /*
   * What somebody took off the roadmap with a reason — not what the catalogue
   * retired or a reader archived, which have their own way back there. Listed
   * on request rather than always, because the point of taking a product off
   * is that it stops being in the way; and listed at all, because a door that
   * only opens one way is the mistake the catalogue's archive made first.
   */
  const hidden = useMemo(() => all
    .filter((entry) => !entry.product.deleted_at && !Number(entry.product.archived) && entry.product.status !== 'retired')
    .map((entry) => ({ product: entry.product, hidden: hiddenOf(entry.product) }))
    .filter((row): row is { product: RoadmapEntry['product']; hidden: NonNullable<ReturnType<typeof hiddenOf>> } => !!row.hidden)
    .sort((a, b) => (b.hidden.since ?? 0) - (a.hidden.since ?? 0) || a.product.name.localeCompare(b.product.name)), [all]);

  const hiddenList = showHidden && hidden.length > 0 && (
    <section aria-label={t('roadmap.hiddenTitle')}>
      <SectionHeading>{t('roadmap.hiddenTitle')} <span className="text-label font-normal text-muted">· {hidden.length}</span></SectionHeading>
      <p className="mb-2 text-label text-muted">{t('roadmap.hiddenTitleHint')}</p>
      <div className="grid gap-2">
        {hidden.map(({ product, hidden: why }) => <HiddenNotice key={product.id} product={product} hidden={why} compact />)}
      </div>
    </section>
  );
  const hiddenToggle = hidden.length > 0 && (
    <Button size="sm" variant="ghost" className="w-fit" onClick={() => setShowHidden(!showHidden)}>
      {showHidden ? t('roadmap.hideHidden') : t('roadmap.showHidden', { count: hidden.length })}
    </Button>
  );
  // What is hidden, and the rule that may have hidden it, on one line: the two
  // answers to "where did that product go?".
  const footer = (
    <div className="flex flex-wrap items-center gap-2">
      {hiddenToggle}
      <RoadmapRule />
    </div>
  );

  if (!entries.length) {
    // Everything taken off is not nothing there: the way to it is the action.
    return (
      <div className="grid gap-3.5">
        <Empty
          icon="search"
          title={t('roadmap.emptyTitle')}
          hint={t('roadmap.emptyHint')}
          action={hidden.length
            ? hiddenToggle
            : <Link className="inline-flex min-h-6 items-center text-accent" to="/products">{t('roadmap.toCatalogue')}</Link>}
        />
        <RoadmapRule />
        {hiddenList}
      </div>
    );
  }

  const drawn = !shown.length
    ? (
      // Filtered to nothing is not an empty roadmap: say which, and the way back.
      <div className="grid justify-items-start gap-2">
        <p className="text-label text-muted">{t('roadmap.filteredEmpty')}</p>
        <Button size="sm" onClick={() => setView({ ...view, filters: { ...EMPTY_ROADMAP_FILTERS } })}>{t('roadmap.filter.clear')}</Button>
      </div>
    )
    : view.layout === 'timeline' ? <Timeline entries={shown} sections={sections} />
      : view.layout === 'table' ? <RoadmapTable entries={shown} view={view} groups={groups} onSort={(sort) => setView({ ...view, sort })} />
        : view.layout === 'overview' ? <RoadmapOverviewTiles entries={shown} view={view} />
          : <GroupedCards entries={shown} view={view} groups={groups} />;

  return (
    <div className="grid gap-3.5">
      <RoadmapToolbar state={state} shown={shown.length} total={entries.length} groups={groupRows.map((row) => ({ id: row.id, name: row.name }))} />
      {view.figures && view.layout !== 'overview' && shown.length > 0 && <FiguresRow entries={shown} />}
      {view.layout !== 'overview' && <p className="text-label text-muted">{t('roadmap.progressNote')}</p>}
      {drawn}
      {footer}
      {hiddenList}
    </div>
  );
}
