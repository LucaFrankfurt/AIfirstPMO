/**
 * Choosing how to look at the roadmap: the layout, the grouping and order,
 * the filters, what a card and the table and the overview show — and keeping
 * a choice by name, for oneself or for the team.
 *
 * Every choice is a `RoadmapView` (shared, `roadmap-view.ts`) and nothing
 * else: the screen is drawn from one, a saved view stores one, a link to a
 * saved view opens one. The last one used is remembered per workspace on the
 * device, so the roadmap opens the way it was left; a saved view is a
 * `roadmapView` row, synced like the rest, so it is there offline too.
 *
 * Changes apply as they are made — a filter ticked is the roadmap narrowing
 * under the sheet — because the question being asked is "what does this look
 * like", and a sheet with an Apply button answers it one round trip late.
 */
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  activeFilterCount, DEFAULT_ROADMAP_VIEW, EMPTY_ROADMAP_FILTERS, orderKey, PRODUCT_STAGES, readRoadmapView,
  ROADMAP_CARD_FIELDS, ROADMAP_COLUMNS, ROADMAP_GROUPINGS, ROADMAP_HEALTH_ORDER, ROADMAP_KINDS, ROADMAP_LAYOUTS,
  ROADMAP_SORTS, ROADMAP_TILES, sameRoadmapView,
  MOVED_DAYS, UPCOMING_DAYS,
  type RoadmapFilters, type RoadmapGrouping, type RoadmapSort, type RoadmapView, type RoadmapViewRow,
} from '@kolibri/shared';
import { healthKey, stageKey } from './roadmap';
import { useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { byOrder, create, remove, update } from '../../kernel/sync/mutations';
import { list, useQuery } from '../../kernel/sync/store';
import { useCanWrite, useMe, useMemberMap, useRunsWorkspace, useSession } from '../../kernel/identity/session';
import { Button } from '../../kernel/design-system/ui/button';
import { Icon } from '../../kernel/design-system/ui/icon';
import { Input, Select, checkRow, formField } from '../../kernel/design-system/ui/field';
import { MenuButton, type MenuItem } from '../../kernel/design-system/ui/menu-button';
import { Segmented, SegmentedItem } from '../../kernel/design-system/ui/segmented';
import { Sheet, useConfirm } from '../../kernel/design-system/ui/sheet';
import { useToast } from '../../kernel/design-system/ui/toast';
import { cn } from '../../kernel/design-system/cn';

/* ------------------------------------------------------------------- state */

/** Where the device keeps the view last used, per workspace. */
const LAST_KEY = (workspaceId: string) => `kolibri.roadmapView.last.${workspaceId}`;

interface Remembered { view: RoadmapView; activeId: string | null }

const rememberedView = (workspaceId: string): Remembered => {
  try {
    const raw = JSON.parse(localStorage.getItem(LAST_KEY(workspaceId)) ?? 'null') as { view?: unknown; activeId?: unknown } | null;
    return {
      view: readRoadmapView(raw?.view ?? null),
      activeId: typeof raw?.activeId === 'string' ? raw.activeId : null,
    };
  } catch {
    return { view: DEFAULT_ROADMAP_VIEW, activeId: null };
  }
};

export interface RoadmapViewState {
  view: RoadmapView;
  setView: (next: RoadmapView) => void;
  /** The saved views this person can open: their own and the shared ones. */
  saved: RoadmapViewRow[];
  active: RoadmapViewRow | undefined;
  /** Open a saved view, or leave it (null) for the standard one. */
  open: (row: RoadmapViewRow | null) => void;
  /** A link named a saved view this device cannot open. */
  missing: boolean;
}

/**
 * The view on screen, remembered, and the saved ones beside it.
 *
 * A `?view=` in the address wins over what was remembered: it is somebody
 * handing over a way of looking, and the person who followed the link asked
 * for that. One that names nothing this device holds says so rather than
 * quietly opening something else.
 */
export function useRoadmapViewState(): RoadmapViewState {
  const { workspaceId } = useSession();
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const linked = params.get('view');
  const [state, setState] = useState<Remembered>(() => rememberedView(workspaceId));

  const saved = useQuery(
    () => list('roadmapView', (row) => row.workspace_id === workspaceId && (Number(row.shared) === 1 || row.owner_id === me)).sort(byOrder),
    [workspaceId, me],
  );

  const keep = (next: Remembered) => {
    setState(next);
    try { localStorage.setItem(LAST_KEY(workspaceId), JSON.stringify(next)); } catch { /* storage refused */ }
  };

  // A link to a saved view, once it has reached this device.
  const fromLink = linked ? saved.find((row) => row.id === linked) : undefined;
  useEffect(() => {
    if (fromLink && state.activeId !== fromLink.id) keep({ view: readRoadmapView(fromLink.config), activeId: fromLink.id });
  }, [fromLink?.id]);

  // Another workspace is another roadmap.
  useEffect(() => { setState(rememberedView(workspaceId)); }, [workspaceId]);

  const active = state.activeId ? saved.find((row) => row.id === state.activeId) : undefined;

  return {
    view: state.view,
    setView: (view) => keep({ view, activeId: state.activeId }),
    saved,
    active,
    open: (row) => {
      keep({ view: row ? readRoadmapView(row.config) : DEFAULT_ROADMAP_VIEW, activeId: row?.id ?? null });
      const next = new URLSearchParams(params);
      if (row) next.set('view', row.id);
      else next.delete('view');
      setParams(next, { replace: true });
    },
    missing: !!linked && !fromLink,
  };
}

/* ----------------------------------------------------------------- toolbar */

const word = (t: ReturnType<typeof useT>, key: string) => t(key as TranslationKey);

/**
 * The row above the roadmap: how it is drawn, how it is grouped and ordered,
 * the search, the filters, the display, and the saved views.
 *
 * It wraps rather than scrolls: at 340px the four layouts take a line of their
 * own and the rest follow, which is a taller toolbar and not a wider page.
 */
export function RoadmapToolbar({ state, shown, total, groups }: {
  state: RoadmapViewState;
  shown: number;
  total: number;
  /** The product groups, by id, for the filter and the headings. */
  groups: { id: string; name: string }[];
}) {
  const t = useT();
  const { view, setView } = state;
  const [sheet, setSheet] = useState<'filters' | 'display' | null>(null);
  const filters = activeFilterCount(view.filters);
  const set = (patch: Partial<RoadmapView>) => setView({ ...view, ...patch });

  return (
    // `min-w-0` down the chain, and a select that may shrink: a select is as
    // wide as its longest option, and "Sort: Roadmap order" in German pushed
    // the whole roadmap 27 pixels past the edge of a 340px screen.
    <div className="grid min-w-0 gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Segmented aria-label={t('roadmap.viewLabel')} className="flex-wrap">
          {ROADMAP_LAYOUTS.map((layout) => (
            <SegmentedItem key={layout} pressed={view.layout === layout} onClick={() => set({ layout })}>
              {word(t, `roadmap.layout.${layout}`)}
            </SegmentedItem>
          ))}
        </Segmented>
        <SavedRoadmapViews state={state} />
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Input
          type="search"
          inputSize="sm"
          className="w-48 max-w-full"
          aria-label={t('roadmap.search')}
          placeholder={t('roadmap.search')}
          value={view.filters.query}
          onChange={(event) => set({ filters: { ...view.filters, query: event.target.value } })}
        />
        {view.layout === 'cards' && (
          <Select
            aria-label={t('roadmap.groupBy')}
            className="w-auto min-w-0 max-w-full"
            value={view.groupBy}
            onChange={(event) => set({ groupBy: event.target.value as RoadmapGrouping })}
          >
            {ROADMAP_GROUPINGS.map((grouping) => (
              <option key={grouping} value={grouping}>{`${t('roadmap.groupBy')}: ${word(t, `roadmap.group.${grouping}`)}`}</option>
            ))}
          </Select>
        )}
        {view.layout !== 'overview' && (
          <Select
            aria-label={t('roadmap.sortBy')}
            className="w-auto min-w-0 max-w-full"
            value={view.sort}
            onChange={(event) => set({ sort: event.target.value as RoadmapSort })}
          >
            {ROADMAP_SORTS.map((sort) => (
              <option key={sort} value={sort}>{`${t('roadmap.sortBy')}: ${word(t, `roadmap.sort.${sort}`)}`}</option>
            ))}
          </Select>
        )}
        <Button size="sm" variant={filters ? 'secondary' : 'ghost'} onClick={() => setSheet('filters')}>
          <Icon name="filter" size={13} /> {filters ? t('roadmap.filtersOn', { n: String(filters) }) : t('roadmap.filters')}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setSheet('display')}>
          <Icon name="sliders" size={13} /> {t('roadmap.display')}
        </Button>
        {shown !== total && <span className="text-label text-muted">{t('roadmap.shownOf', { shown: String(shown), total: String(total) })}</span>}
      </div>
      {state.missing && <p className="text-label text-warn">{t('roadmap.viewNotFound')}</p>}
      {sheet === 'filters' && <FilterSheet view={view} onChange={setView} groups={groups} onClose={() => setSheet(null)} />}
      {sheet === 'display' && <DisplaySheet view={view} onChange={setView} onClose={() => setSheet(null)} />}
    </div>
  );
}

/* ----------------------------------------------------------------- filters */

/** A list of ticks that add to and take from one filter list. */
function Ticks<T extends string>({ label, options, chosen, onChange }: {
  label: string;
  options: { value: T; label: string }[];
  chosen: T[];
  onChange: (next: T[]) => void;
}) {
  if (!options.length) return null;
  return (
    <fieldset className="mb-3">
      <legend className="mb-1 text-label font-[550] text-soft">{label}</legend>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-x-3">
        {options.map((option) => (
          <label key={option.value} className={checkRow}>
            <input
              type="checkbox"
              checked={chosen.includes(option.value)}
              onChange={(event) => onChange(event.target.checked
                ? [...chosen, option.value]
                : chosen.filter((value) => value !== option.value))}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function FilterSheet({ view, onChange, groups, onClose }: {
  view: RoadmapView;
  onChange: (next: RoadmapView) => void;
  groups: { id: string; name: string }[];
  onClose: () => void;
}) {
  const t = useT();
  const members = useMemberMap();
  const filters = view.filters;
  const set = (patch: Partial<RoadmapFilters>) => onChange({ ...view, filters: { ...filters, ...patch } });
  // Owners worth offering: anybody who answers for a product, and "nobody".
  const owners = useQuery(() => [...new Set(list('product', (row) => !row.deleted_at).map((row) => row.owner_id ?? ''))], []);

  return (
    <Sheet
      title={t('roadmap.filterTitle')}
      onClose={onClose}
      footer={(
        <>
          <Button onClick={() => onChange({ ...view, filters: { ...EMPTY_ROADMAP_FILTERS } })}>{t('roadmap.filter.clear')}</Button>
          <Button variant="primary" onClick={onClose}>{t('action.done')}</Button>
        </>
      )}
    >
      <label className={checkRow}>
        <input type="checkbox" checked={filters.mine} onChange={(event) => set({ mine: event.target.checked })} />
        <span>{t('roadmap.filter.mine')}</span>
      </label>
      <label className={cn(checkRow, 'mb-2')}>
        <input type="checkbox" checked={filters.attention} onChange={(event) => set({ attention: event.target.checked })} />
        <span>{t('roadmap.filter.attention')}</span>
      </label>
      <Ticks
        label={t('roadmap.filter.kind')}
        options={ROADMAP_KINDS.map((kind) => ({ value: kind, label: kind === 'topic' ? t('roadmap.topic') : t('roadmap.productWord') }))}
        chosen={filters.kinds}
        onChange={(kinds) => set({ kinds })}
      />
      <Ticks
        label={t('roadmap.group.stage')}
        options={[...PRODUCT_STAGES, 'unassessed' as const].map((stage) => ({
          value: stage,
          label: t(stageKey(stage === 'unassessed' ? null : stage)),
        }))}
        chosen={filters.stages}
        onChange={(stages) => set({ stages })}
      />
      <Ticks
        label={t('roadmap.group.health')}
        options={ROADMAP_HEALTH_ORDER.map((health) => ({ value: health, label: t(healthKey(health)) }))}
        chosen={filters.health}
        onChange={(health) => set({ health })}
      />
      <Ticks
        label={t('roadmap.group.group')}
        options={[...groups.map((group) => ({ value: group.id, label: group.name })), { value: '', label: t('roadmap.filter.noGroup') }]}
        chosen={filters.groups}
        onChange={(chosen) => set({ groups: chosen })}
      />
      <Ticks
        label={t('roadmap.group.owner')}
        options={owners
          .map((id) => ({ value: id, label: id ? members.get(id)?.name ?? t('common.someone') : t('roadmap.filter.nobody') }))
          .sort((a, b) => (a.value === '' ? 1 : b.value === '' ? -1 : a.label.localeCompare(b.label)))}
        chosen={filters.owners}
        onChange={(chosen) => set({ owners: chosen })}
      />
    </Sheet>
  );
}

/* ----------------------------------------------------------------- display */

/**
 * Ticks with an order: what is shown first, in the order chosen, then what is
 * not shown. The arrows move a shown one up or down; a column's place in the
 * table is a decision, not an accident of the order it was ticked in.
 */
function OrderedTicks<T extends string>({ label, all, chosen, wordOf, onChange }: {
  label: string;
  all: readonly T[];
  chosen: T[];
  wordOf: (value: T) => string;
  onChange: (next: T[]) => void;
}) {
  const t = useT();
  const rows = [...chosen, ...all.filter((value) => !chosen.includes(value))];
  const move = (value: T, by: number) => {
    const index = chosen.indexOf(value);
    const next = [...chosen];
    next.splice(index, 1);
    next.splice(index + by, 0, value);
    onChange(next);
  };
  return (
    <fieldset className="mb-3">
      <legend className="mb-1 text-label font-[550] text-soft">{label}</legend>
      <ul className="grid">
        {rows.map((value) => {
          const index = chosen.indexOf(value);
          return (
            <li key={value} className="flex items-center gap-1">
              <label className={cn(checkRow, 'flex-1')}>
                <input
                  type="checkbox"
                  checked={index >= 0}
                  onChange={(event) => onChange(event.target.checked ? [...chosen, value] : chosen.filter((other) => other !== value))}
                />
                <span>{wordOf(value)}</span>
              </label>
              {index >= 0 && (
                <>
                  <Button size="iconSm" variant="ghost" disabled={index === 0} aria-label={t('roadmap.moveUp', { name: wordOf(value) })} onClick={() => move(value, -1)}>
                    <Icon name="chevronUp" size={13} />
                  </Button>
                  <Button size="iconSm" variant="ghost" disabled={index === chosen.length - 1} aria-label={t('roadmap.moveDown', { name: wordOf(value) })} onClick={() => move(value, 1)}>
                    <Icon name="chevronDown" size={13} />
                  </Button>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}

function DisplaySheet({ view, onChange, onClose }: { view: RoadmapView; onChange: (next: RoadmapView) => void; onClose: () => void }) {
  const t = useT();
  const set = (patch: Partial<RoadmapView>) => onChange({ ...view, ...patch });
  return (
    <Sheet
      title={t('roadmap.displayTitle')}
      onClose={onClose}
      footer={(
        <>
          <Button onClick={() => onChange({ ...DEFAULT_ROADMAP_VIEW, layout: view.layout, filters: view.filters })}>{t('roadmap.resetView')}</Button>
          <Button variant="primary" onClick={onClose}>{t('action.done')}</Button>
        </>
      )}
    >
      <div className={formField}>
        <span className="text-label font-[550] text-soft">{t('roadmap.densityLabel')}</span>
        <Segmented aria-label={t('roadmap.densityLabel')} className="w-fit">
          {(['full', 'compact'] as const).map((density) => (
            <SegmentedItem key={density} pressed={view.density === density} onClick={() => set({ density })}>
              {word(t, `roadmap.density.${density}`)}
            </SegmentedItem>
          ))}
        </Segmented>
      </div>
      <label className={cn(checkRow, 'mb-2')}>
        <input type="checkbox" checked={view.figures} onChange={(event) => set({ figures: event.target.checked })} />
        <span>{t('roadmap.showFigures')}</span>
      </label>
      <OrderedTicks
        label={t('roadmap.fieldsTitle')}
        all={ROADMAP_CARD_FIELDS}
        chosen={view.fields}
        wordOf={(field) => word(t, `roadmap.field.${field}`)}
        onChange={(fields) => set({ fields })}
      />
      <OrderedTicks
        label={t('roadmap.columnsTitle')}
        all={ROADMAP_COLUMNS}
        chosen={view.columns}
        wordOf={(column) => word(t, `roadmap.column.${column}`)}
        onChange={(columns) => set({ columns })}
      />
      <OrderedTicks
        label={t('roadmap.tilesTitle')}
        all={ROADMAP_TILES}
        chosen={view.tiles}
        wordOf={(tile) => tileWord(t, tile)}
        onChange={(tiles) => set({ tiles })}
      />
    </Sheet>
  );
}

/** A tile's heading, with the window it counts over where it has one. */
export const tileWord = (t: ReturnType<typeof useT>, tile: string): string =>
  t(`roadmap.tile.${tile}` as TranslationKey, { days: String(tile === 'moved' ? MOVED_DAYS : UPCOMING_DAYS) });

/* ------------------------------------------------------------ saved views */

/**
 * The saved views, and what can be done with the one that is open.
 *
 * Only its owner may save over it, rename it, share it or keep it to
 * themselves; a shared one may also be deleted by whoever runs the workspace.
 * The server refuses the rest (`guardRoadmapView`), and the menu does not
 * offer what would be refused.
 */
function SavedRoadmapViews({ state }: { state: RoadmapViewState }) {
  const t = useT();
  const me = useMe();
  const toast = useToast();
  const canWrite = useCanWrite();
  const runs = useRunsWorkspace();
  const members = useMemberMap();
  const { workspaceId } = useSession();
  const { confirm, dialog } = useConfirm();
  const [naming, setNaming] = useState<{ id?: string; name: string; shared: boolean } | null>(null);
  const { active, saved, view } = state;
  const mine = !!active && active.owner_id === me;
  const modified = useMemo(() => !!active && !sameRoadmapView(view, readRoadmapView(active.config)), [active, view]);

  const items: MenuItem[] = [
    ...saved.map((row) => ({
      id: row.id,
      section: t('roadmap.views'),
      label: row.name,
      selected: row.id === active?.id,
      hint: Number(row.shared) !== 1 ? t('roadmap.viewPrivate')
        : row.owner_id !== me ? t('roadmap.viewBy', { name: members.get(row.owner_id)?.name ?? t('common.someone') }) : undefined,
      onSelect: () => state.open(row),
    })),
    ...(active && mine && modified && canWrite ? [{
      id: 'save-changes',
      section: t('view.savedActions'),
      label: t('roadmap.viewSaveChanges', { name: active.name }),
      onSelect: () => {
        update('roadmapView', active.id, { config: view });
        toast(t('roadmap.viewSaved', { name: active.name }));
      },
    }] : []),
    ...(canWrite ? [{
      id: 'save-new',
      section: t('view.savedActions'),
      label: t('roadmap.viewSaveNew'),
      onSelect: () => setNaming({ name: '', shared: false }),
    }] : []),
    ...(active && mine && canWrite ? [
      { id: 'rename', section: t('view.savedActions'), label: t('roadmap.viewRename'), onSelect: () => setNaming({ id: active.id, name: active.name, shared: Number(active.shared) === 1 }) },
      {
        id: 'share',
        section: t('view.savedActions'),
        label: Number(active.shared) === 1 ? t('roadmap.viewUnshare') : t('roadmap.viewShare'),
        onSelect: () => update('roadmapView', active.id, { shared: Number(active.shared) === 1 ? 0 : 1 }),
      },
    ] : []),
    ...(active ? [{
      id: 'link',
      section: t('view.savedActions'),
      label: t('roadmap.viewCopyLink'),
      onSelect: () => {
        void navigator.clipboard?.writeText(`${window.location.origin}/roadmap?view=${active.id}`);
        toast(t('roadmap.viewLinkCopied'));
      },
    }] : []),
    ...(active && canWrite && (mine || (runs && Number(active.shared) === 1)) ? [{
      id: 'delete',
      section: t('view.savedActions'),
      label: t('roadmap.viewDelete'),
      danger: true,
      onSelect: async () => {
        if (!(await confirm(t('roadmap.viewDeleteConfirm', { name: active.name })))) return;
        remove('roadmapView', active.id);
        state.open(null);
        toast(t('roadmap.viewDeleted', { name: active.name }));
      },
    }] : []),
    ...(active ? [{ id: 'leave', section: t('view.savedActions'), label: t('roadmap.viewLeave'), onSelect: () => state.open(null) }] : []),
  ];

  const save = (name: string, shared: boolean, id?: string) => {
    if (id) {
      update('roadmapView', id, { name, shared: shared ? 1 : 0 });
    } else {
      const made = create('roadmapView', {
        workspace_id: workspaceId,
        name,
        owner_id: me,
        shared: shared ? 1 : 0,
        config: view,
        sort_order: orderKey(saved[saved.length - 1]?.sort_order ?? null, null),
      });
      state.open({ id: made, workspace_id: workspaceId, name, owner_id: me, shared: shared ? 1 : 0, config: view } as RoadmapViewRow);
    }
    toast(t('roadmap.viewSaved', { name }));
  };

  return (
    <>
      <MenuButton variant="secondary" size="sm" items={items} search={saved.length > 6}>
        <Icon name="bookmark" size={14} />
        <span className="max-w-40 truncate">{active ? active.name : t('roadmap.views')}</span>
        {modified && <span className="dot-modified" title={t('roadmap.viewModified')} aria-label={t('roadmap.viewModified')} />}
      </MenuButton>
      {naming && (
        <NameSheet
          initial={naming}
          taken={saved.filter((row) => row.id !== naming.id && row.owner_id === me).map((row) => row.name)}
          onClose={() => setNaming(null)}
          onSave={(name, shared) => { save(name, shared, naming.id); setNaming(null); }}
        />
      )}
      {dialog}
    </>
  );
}

function NameSheet({ initial, taken, onClose, onSave }: {
  initial: { id?: string; name: string; shared: boolean };
  taken: string[];
  onClose: () => void;
  onSave: (name: string, shared: boolean) => void;
}) {
  const t = useT();
  const [name, setName] = useState(initial.name);
  const [shared, setShared] = useState(initial.shared);
  const trimmed = name.trim();
  const duplicate = taken.some((other) => other.toLowerCase() === trimmed.toLowerCase());
  return (
    <Sheet
      title={initial.id ? t('roadmap.viewRename') : t('roadmap.viewSaveNew')}
      onClose={onClose}
      footer={(
        <>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary" disabled={!trimmed || duplicate} onClick={() => onSave(trimmed, shared)}>{t('action.save')}</Button>
        </>
      )}
    >
      <div className={formField}>
        <label htmlFor="rm-view-name">{t('roadmap.viewName')}</label>
        <Input id="rm-view-name" autoFocus value={name} placeholder={t('roadmap.viewNamePlaceholder')} onChange={(event) => setName(event.target.value)} />
        {duplicate && <span className="text-label text-warn">{t('roadmap.viewDuplicate')}</span>}
      </div>
      <label className={checkRow}>
        <input type="checkbox" checked={shared} onChange={(event) => setShared(event.target.checked)} />
        <span>
          {t('roadmap.viewSharedLabel')}
          <span className="text-label text-muted">{t('roadmap.viewSharedHint')}</span>
        </span>
      </label>
    </Sheet>
  );
}

