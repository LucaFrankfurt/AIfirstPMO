/**
 * The roadmap drawn four ways from one list of products: cards under headings,
 * a table, the overview's tiles — and the timeline, which lives with the other
 * pieces in `roadmap.tsx`. Which products, in what order, is decided before
 * any of these is called (`filterRoadmap`, `sortRoadmap`); each only draws.
 *
 * Every figure here is a count of products, never a sum of progress across
 * them: 40% of one product and 90% of another is not 65% of anything. Where a
 * tile draws bars, the numbers are at the end of every bar and in a table
 * beside it, because length is never the only way a figure is said.
 */
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  groupRoadmap, isTopic, roadmapOverview, roadmapProgressOf, stageRank,
  type RoadmapColumn, type RoadmapEntry, type RoadmapGrouping, type RoadmapSort, type RoadmapTile, type RoadmapView,
} from '@kolibri/shared';
import {
  Card, HealthChip, SalesAnswers, Signals, StageChip, healthKey, stageHintKey, stageKey, targetLine,
} from './roadmap';
import { tileWord } from './roadmap-views';
import { roadmapHref } from './address';
import { useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { useMemberMap } from '../../kernel/identity/session';
import { Bars } from '../../kernel/design-system/ui/bars';
import { Chip } from '../../kernel/design-system/ui/chip';
import { DataTable, Td, Th, Tr, cellLink } from '../../kernel/design-system/ui/data-table';
import { SectionHeading } from '../../kernel/design-system/ui/section';
import { Stat, statRow } from '../../kernel/design-system/ui/stat';
import { shortDate, today } from '../../kernel/design-system/format';
import { now } from '../../kernel/sync/clock';
import { cn } from '../../kernel/design-system/cn';

type Words = ReturnType<typeof useT>;

/** A product group's name by id — the headings and the table both need it. */
export type GroupNames = Map<string, string>;

/* ----------------------------------------------------------------- figures */

/**
 * The counts a meeting opens with — what can be sold, what can be piloted,
 * what is coming, what needs somebody to look, and what nobody has assessed —
 * over the products the view shows.
 */
export function FiguresRow({ entries }: { entries: RoadmapEntry[] }) {
  const t = useT();
  const count = (test: (entry: RoadmapEntry) => boolean) => String(entries.filter(test).length);
  return (
    <div className={statRow}>
      <Stat label={t('roadmap.stats.sellable')} value={count((entry) => entry.guidance?.sell === 'yes')} hint={t('roadmap.stats.sellableHint')} />
      <Stat label={t('roadmap.stats.pilot')} value={count((entry) => entry.stage === 'pilot')} hint={t('roadmap.stats.pilotHint')} />
      <Stat
        label={t('roadmap.stats.coming')}
        value={count((entry) => entry.stage !== null && stageRank(entry.stage) < stageRank('pilot'))}
        hint={t('roadmap.stats.comingHint')}
      />
      <Stat
        label={t('roadmap.stats.attention')}
        value={count((entry) => entry.health === 'late' || entry.health === 'at_risk')}
        hint={t('roadmap.stats.attentionHint')}
      />
      <Stat label={t('roadmap.stats.unassessed')} value={count((entry) => entry.stage === null)} hint={t('roadmap.stats.unassessedHint')} />
    </div>
  );
}

/* ------------------------------------------------------------------- cards */

/** A heading for one group, in words. */
function headingOf(t: Words, groupBy: RoadmapGrouping, key: string, groups: GroupNames, owners: Map<string, { name?: string | null }>): string {
  switch (groupBy) {
    case 'stage': return t(stageKey(key === 'unassessed' ? null : key as never));
    case 'health': return t(healthKey(key as never));
    case 'group': return key ? groups.get(key) ?? t('common.someone') : t('roadmap.filter.noGroup');
    case 'owner': return key ? owners.get(key)?.name ?? t('common.someone') : t('roadmap.filter.nobody');
    case 'kind': return key === 'topic' ? t('roadmap.topic') : t('roadmap.productWord');
    case 'quarter': return key ? `${key.slice(5)} ${key.slice(0, 4)}` : t('roadmap.noTarget');
    default: return '';
  }
}

/**
 * The products under their headings, with the headings in words — what the
 * timeline draws its groups from, so its headings are the cards' headings.
 */
export function useGroupSections(entries: RoadmapEntry[], view: RoadmapView, groups: GroupNames) {
  const t = useT();
  const members = useMemberMap();
  if (view.groupBy === 'none') return undefined;
  const nameOf = (key: string) => headingOf(t, view.groupBy, key, groups, members);
  return groupRoadmap(entries, view.groupBy, nameOf).map((group) => ({ ...group, heading: nameOf(group.key) }));
}

/**
 * The cards under their headings. Grouped by rung, each heading keeps the
 * sentence saying what the rung means for sales — the one thing the lanes had
 * that a plain heading would lose.
 */
export function GroupedCards({ entries, view, groups }: { entries: RoadmapEntry[]; view: RoadmapView; groups: GroupNames }) {
  const t = useT();
  const members = useMemberMap();
  const nameOf = (key: string) => headingOf(t, view.groupBy, key, groups, members);
  return (
    <div>
      {groupRoadmap(entries, view.groupBy, nameOf).map((group) => {
        const heading = view.groupBy === 'none' ? '' : nameOf(group.key);
        return (
          <section key={group.key} aria-label={heading || t('roadmap.layout.cards')}>
            {heading && (
              <SectionHeading>
                {heading} <span className="text-label font-normal text-muted">· {group.entries.length}</span>
              </SectionHeading>
            )}
            {view.groupBy === 'stage' && (
              <p className="mb-2 text-label text-muted">{t(stageHintKey(group.key === 'unassessed' ? null : group.key as never))}</p>
            )}
            {view.density === 'compact'
              ? <CompactList entries={group.entries} />
              : (
                <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                  {group.entries.map((entry) => <Card key={entry.product.id} entry={entry} fields={view.fields} />)}
                </div>
              )}
          </section>
        );
      })}
    </div>
  );
}

/** How much is done, as "7 of 12 · 58%", or nothing linked. */
function progressText(t: Words, entry: RoadmapEntry): string {
  const progress = roadmapProgressOf(entry);
  if (!progress) return t('roadmap.noWork');
  return `${progress.done}/${progress.total} · ${Math.round((progress.done / progress.total) * 100)}%`;
}

/**
 * One line per product: for a long roadmap read for what is on it rather than
 * for the detail of each. The rung and the light are chips with words in
 * them, so the line still says what the card would have.
 */
function CompactList({ entries }: { entries: RoadmapEntry[] }) {
  const t = useT();
  return (
    // `grid-cols-1` for the reason the card has it: a truncated name sizes an
    // `auto` column to its whole length, and the compact list pushed the whole
    // roadmap, toolbar and all, 144px past a 340px screen.
    <ul className="mb-3 grid grid-cols-1 gap-1.5">
      {entries.map((entry) => (
        <li key={entry.product.id} className="flex flex-wrap items-center gap-2 rounded border border-line bg-raised px-3 py-1.5">
          <Link className="min-w-0 flex-1 truncate font-semibold leading-6 text-fg hover:text-accent" to={roadmapHref(entry.product)}>
            {entry.product.name}
          </Link>
          {isTopic(entry.product) && <Chip>{t('roadmap.topic')}</Chip>}
          <StageChip stage={entry.stage} />
          <HealthChip health={entry.health} />
          <span className="text-label text-muted">{progressText(t, entry)}</span>
        </li>
      ))}
    </ul>
  );
}

/* ------------------------------------------------------------------- table */

/** The columns a click on the heading sorts by, and the order it sorts in. */
const SORTS: Partial<Record<RoadmapColumn | 'name', RoadmapSort>> = {
  name: 'name', target: 'target', work: 'progress', stage: 'stage', since: 'since',
};

/**
 * The roadmap as rows, with the columns the view chose in the order it chose
 * them. The name always leads. A heading that sorts is a button and says which
 * way the table is sorted, so the order is never only a matter of where the
 * arrow is.
 */
export function RoadmapTable({ entries, view, groups, onSort }: {
  entries: RoadmapEntry[];
  view: RoadmapView;
  groups: GroupNames;
  onSort: (sort: RoadmapSort) => void;
}) {
  const t = useT();
  const members = useMemberMap();
  const head = (column: RoadmapColumn | 'name', label: string) => {
    const sort = SORTS[column];
    const sorted = sort && view.sort === sort;
    // Names and dates read from the start; progress, rung and "moved" from the
    // most — which is the order each of them is asked in.
    const ascending = sort === 'name' || sort === 'target';
    return (
      <Th key={column} aria-sort={sorted ? (ascending ? 'ascending' : 'descending') : undefined}>
        {sort
          ? (
            <button type="button" className={cn(cellLink, 'gap-1 font-semibold', sorted && 'text-fg')} onClick={() => onSort(sort)}>
              {label}{sorted && (ascending ? ' ↑' : ' ↓')}
            </button>
          )
          : label}
      </Th>
    );
  };
  const cell = (entry: RoadmapEntry, column: RoadmapColumn) => {
    const { product } = entry;
    switch (column) {
      case 'kind': return isTopic(product) ? t('roadmap.topic') : t('roadmap.productWord');
      case 'stage': return <StageChip stage={entry.stage} />;
      case 'health': return <HealthChip health={entry.health} />;
      // One line in a table: the chips wrap on a card, and in a row they made it twice as tall.
      case 'sales': return <div className="[&>span]:flex-nowrap"><SalesAnswers guidance={entry.guidance} /></div>;
      case 'target': return targetLine(t, entry);
      case 'work': return progressText(t, entry);
      case 'next': return entry.next ? t('roadmap.nextLine', { name: entry.next.name, date: shortDate(entry.next.end) }) : '—';
      case 'owner': return product.owner_id ? members.get(product.owner_id)?.name ?? t('common.someone') : '—';
      case 'group': return product.group_id ? groups.get(product.group_id) ?? '—' : '—';
      case 'audience': return product.audience ?? '—';
      case 'since': return typeof product.stage_changed_at === 'number' ? shortDate(product.stage_changed_at) : '—';
      default: return '—';
    }
  };
  return (
    <div className="table-wrap">
      <DataTable aria-label={t('roadmap.tableCaption')}>
        <thead>
          <tr>
            {head('name', t('roadmap.productColumn'))}
            {view.columns.map((column) => head(column, t(`roadmap.column.${column}` as TranslationKey)))}
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <Tr key={entry.product.id}>
              <Td>
                <Link className={cn(cellLink, 'font-semibold text-fg hover:text-accent')} to={roadmapHref(entry.product)}>{entry.product.name}</Link>
              </Td>
              {view.columns.map((column) => (
                <Td key={column} wraps={column === 'audience' || column === 'next'}>{cell(entry, column)}</Td>
              ))}
            </Tr>
          ))}
        </tbody>
      </DataTable>
    </div>
  );
}

/* ---------------------------------------------------------------- overview */

/** A product's name as a link, with something said beside it. */
function Line({ entry, children }: { entry: RoadmapEntry; children?: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {/* `wrap-anywhere`: a name wraps at its spaces, and a German compound with
          none — "Datenschutzgrundverordnungskonformitätsprüfung" — has to be
          allowed to break inside the word rather than widen the tile. */}
      <Link className="inline-flex min-h-6 min-w-0 items-center font-semibold text-fg wrap-anywhere hover:text-accent" to={roadmapHref(entry.product)}>
        {entry.product.name}
      </Link>
      {children}
    </li>
  );
}

/**
 * The overview: the tiles the view chose, in its order. A tile with nothing in
 * it says so rather than disappearing, because "nothing is late" is an answer
 * and a missing tile is not.
 */
export function RoadmapOverviewTiles({ entries, view }: { entries: RoadmapEntry[]; view: RoadmapView }) {
  const t = useT();
  const overview = roadmapOverview(entries, today(), now());
  if (!view.tiles.length) return <p className="text-label text-muted">{t('roadmap.noTiles')}</p>;
  const empty = <p className="text-label text-muted">{t('roadmap.tileEmpty')}</p>;

  const body = (tile: RoadmapTile) => {
    switch (tile) {
      case 'figures':
        return <FiguresRow entries={entries} />;
      case 'stages':
        return overview.byStage.length
          ? (
            <Bars
              caption={tileWord(t, 'stages')}
              valueLabel={t('roadmap.productsCounted')}
              data={overview.byStage.map((row) => ({ key: row.stage ?? 'unassessed', label: t(stageKey(row.stage)), value: row.count }))}
            />
          )
          : empty;
      case 'health':
        return (
          <Bars
            caption={tileWord(t, 'health')}
            valueLabel={t('roadmap.productsCounted')}
            data={overview.byHealth.map((row) => ({ key: row.health, label: t(healthKey(row.health)), value: row.count }))}
          />
        );
      case 'sellable':
        return overview.sellable.length
          ? (
            <ul className="grid gap-1">
              {overview.sellable.map((entry) => (
                <Line key={entry.product.id} entry={entry}>
                  {entry.product.audience && <span className="text-label text-muted">{t('roadmap.forWhom', { audience: entry.product.audience })}</span>}
                </Line>
              ))}
            </ul>
          )
          : empty;
      case 'upcoming':
        return overview.upcoming.length
          ? (
            <ul className="grid gap-1">
              {overview.upcoming.map((entry) => (
                <Line key={entry.product.id} entry={entry}>
                  <span className="text-label text-muted">{targetLine(t, entry)}</span>
                  <HealthChip health={entry.health} />
                </Line>
              ))}
            </ul>
          )
          : empty;
      case 'attention':
        return overview.attention.length
          ? (
            <ul className="grid gap-2.5">
              {overview.attention.map((entry) => (
                <li key={entry.product.id} className="grid gap-1.5">
                  <Link className="inline-flex min-h-6 w-fit max-w-full items-center font-semibold text-fg wrap-anywhere hover:text-accent" to={roadmapHref(entry.product)}>
                    {entry.product.name}
                  </Link>
                  <Signals entry={entry} />
                </li>
              ))}
            </ul>
          )
          : empty;
      case 'moved':
        return overview.moved.length
          ? (
            <ul className="grid gap-1">
              {overview.moved.map((entry) => (
                <Line key={entry.product.id} entry={entry}>
                  <StageChip stage={entry.stage} />
                  <span className="text-label text-muted">{t('roadmap.since', { date: shortDate(entry.product.stage_changed_at ?? null) })}</span>
                </Line>
              ))}
            </ul>
          )
          : empty;
      default:
        return null;
    }
  };

  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
      {view.tiles.map((tile) => (
        <section
          key={tile}
          aria-label={tileWord(t, tile)}
          className={cn('grid grid-cols-1 content-start gap-2 rounded border border-line bg-raised p-3.5', tile === 'figures' && 'lg:col-span-2')}
        >
          <h3 className="text-body font-semibold">
            {tileWord(t, tile)}
            {tile !== 'figures' && <span className="text-label font-normal text-muted"> · {String(countOf(overview, tile, entries.length))}</span>}
          </h3>
          {body(tile)}
        </section>
      ))}
    </div>
  );
}

/** How many products a tile is about, for its heading. */
function countOf(overview: ReturnType<typeof roadmapOverview>, tile: RoadmapTile, total: number): number {
  switch (tile) {
    case 'sellable': return overview.sellable.length;
    case 'upcoming': return overview.upcoming.length;
    case 'attention': return overview.attention.length;
    case 'moved': return overview.moved.length;
    default: return total;
  }
}

