/**
 * The dashboard: what somebody keeps an eye on, from every area, chosen,
 * ordered and set up by them.
 *
 * The tiles are the areas' (`tiles.ts`); which ones show, in what order and how
 * is the person's, kept as a `dashboard` row that reaches only their own
 * devices — so the dashboard on the phone is the one arranged on the laptop.
 * Somebody who has never arranged one gets the workspace's standard, if an
 * admin set one, and otherwise the tiles the shared list calls standard; an
 * area the workspace has switched off offers nothing. Changing a standard
 * dashboard makes it the person's own — the standard is never edited from a
 * member's screen, and going back to the standard gives the person's own up
 * rather than copying the standard into it, so they follow the next one.
 *
 * What is stored is tile ids and what is set on each, read defensively
 * (`readTileIds`, `readTileOptions`): a row synced before a field, or holding
 * an id this build does not know, is drawn as what this build can draw — and
 * saving from here keeps the ids it could not draw, so an older laptop does
 * not undo a newer phone's choice.
 */
import { Suspense, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  DASHBOARD_ROWS, DEFAULT_DASHBOARD_ROWS, dashboardId, readTileIds, readTileOptions, type TileOptions,
} from '@kolibri/shared';
import { dashboardTiles, type OfferedTile } from '../tiles';
import { Header } from '../../design-system/chrome';
import { Button } from '../../design-system/ui/button';
import { Empty } from '../../design-system/ui/empty';
import { Icon } from '../../design-system/ui/icon';
import { OrderedTicks } from '../../design-system/ui/ordered-ticks';
import { Select, checkRow, formField } from '../../design-system/ui/field';
import { Sheet } from '../../design-system/ui/sheet';
import { useToast } from '../../design-system/ui/toast';
import { pageBody } from '../../design-system/ui/page';
import { cn } from '../../design-system/cn';
import { useT } from '../../i18n/i18n';
import { useFeatures, useMe, useRunsWorkspace, useSession } from '../../identity/session';
import { api } from '../../sync/api';
import { create, remove, update } from '../../sync/mutations';
import { byId, list, useQuery } from '../../sync/store';

interface Layout { tiles: string[]; options: Record<string, TileOptions> }

/** Where the device keeps the workspace's standard it last heard, for opening on it offline. */
const DEFAULT_KEY = (workspaceId: string) => `kolibri.dashboard.default.${workspaceId}`;

/**
 * The workspace's standard dashboard, as the server last said it and as this
 * device remembers it. Null when no admin set one. Unreachable is not "none":
 * what was remembered stands.
 */
function useWorkspaceDefault(): [Layout | null, (next: Layout | null) => void] {
  const { workspaceId } = useSession();
  const read = (): Layout | null => {
    try {
      const raw = JSON.parse(localStorage.getItem(DEFAULT_KEY(workspaceId)) ?? 'null') as { tiles?: unknown; options?: unknown } | null;
      const tiles = readTileIds(raw?.tiles);
      return tiles ? { tiles, options: readTileOptions(raw?.options) } : null;
    } catch {
      return null;
    }
  };
  const [layout, setLayout] = useState<Layout | null>(read);
  const remember = (next: Layout | null) => {
    setLayout(next);
    try {
      if (next) localStorage.setItem(DEFAULT_KEY(workspaceId), JSON.stringify(next));
      else localStorage.removeItem(DEFAULT_KEY(workspaceId));
    } catch { /* storage refused */ }
  };
  useEffect(() => {
    let live = true;
    setLayout(read());
    api.get<{ tiles: unknown; options: unknown }>(`/api/workspaces/${workspaceId}/dashboard-default`)
      .then((found) => {
        if (!live) return;
        const tiles = readTileIds(found.tiles);
        remember(tiles ? { tiles, options: readTileOptions(found.options) } : null);
      })
      .catch(() => undefined);
    return () => { live = false; };
  }, [workspaceId]);
  return [layout, remember];
}

export function Dashboard() {
  const t = useT();
  const me = useMe();
  const toast = useToast();
  const runs = useRunsWorkspace();
  const { workspaceId } = useSession();
  const features = useFeatures();
  const [choosing, setChoosing] = useState(false);
  const [settingUp, setSettingUp] = useState<OfferedTile | null>(null);
  const [standard, setStandard] = useWorkspaceDefault();
  const id = dashboardId(workspaceId, me);
  const row = useQuery(() => byId('dashboard', id), [id]);

  const offered = dashboardTiles().filter((tile) => !tile.spec.feature || features(tile.spec.feature));
  const builtIn: Layout = { tiles: offered.filter((tile) => tile.spec.standard).map((tile) => tile.id), options: {} };
  const own = row ? { tiles: readTileIds(row.tiles) ?? [], options: readTileOptions(row.options) } : null;
  const layout = own ?? standard ?? builtIn;
  const source = own ? 'own' : standard ? 'workspace' : 'standard';
  const chosen = layout.tiles
    .map((tileId) => offered.find((tile) => tile.id === tileId))
    .filter((tile): tile is OfferedTile => !!tile);

  /** Save the person's own, from whatever they were looking at. */
  const save = (next: Partial<Layout>) => {
    // What this build cannot draw — a newer tile, an area switched off here —
    // is kept behind what it can, rather than dropped by saving.
    const kept = layout.tiles.filter((tileId) => !offered.some((tile) => tile.id === tileId));
    const tiles = next.tiles ? [...next.tiles, ...kept] : layout.tiles;
    const options = next.options ?? layout.options;
    if (row) update('dashboard', id, { ...(next.tiles ? { tiles } : {}), ...(next.options ? { options } : {}) });
    else create('dashboard', { workspace_id: workspaceId, tiles, options }, id);
  };

  const shareAsStandard = (next: Layout | null) => {
    api.post<{ tiles: unknown; options: unknown }>(`/api/workspaces/${workspaceId}/dashboard-default`, next ?? { tiles: null }, { method: 'PUT' })
      .then((saved) => {
        const tiles = readTileIds(saved.tiles);
        setStandard(tiles ? { tiles, options: readTileOptions(saved.options) } : null);
        toast(next ? t('dashboard.savedForAll') : t('dashboard.removedForAll'));
      })
      .catch((error: unknown) => toast(error instanceof Error ? error.message : t('common.somethingWentWrong')));
  };

  return (
    <>
      <Header title={t('dashboard.title')}>
        <Button size="sm" onClick={() => setChoosing(true)}>
          <Icon name="sliders" size={14} /> {t('dashboard.customize')}
        </Button>
      </Header>
      <div className={pageBody}>
        <p className="mb-3.5 text-label text-muted">
          {t('dashboard.hint')}
          {source === 'workspace' && <> {t('dashboard.fromDefault')}</>}
        </p>
        {!chosen.length ? (
          <Empty
            emoji="🧩"
            title={t('dashboard.emptyTitle')}
            hint={t('dashboard.emptyHint')}
            action={<Button variant="primary" onClick={() => setChoosing(true)}>{t('dashboard.customize')}</Button>}
          />
        ) : (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {chosen.map((tile) => {
              const options = layout.options[tile.id] ?? {};
              return (
                // `grid-cols-1`, which is `minmax(0, 1fr)`: a tile's column was
                // sized to its longest task title, truncated or not, and on a
                // phone pushed the whole dashboard 127 pixels past the edge.
                <section
                  key={tile.id}
                  aria-label={t(tile.title)}
                  className={cn('grid grid-cols-1 content-start gap-2 rounded border border-line bg-raised p-3.5', options.wide && 'lg:col-span-2')}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="min-w-0 flex-1 text-body font-semibold">{t(tile.title)}</h2>
                    <span className="text-caption text-muted">{t(tile.area)}</span>
                    <Button
                      size="iconSm"
                      variant="ghost"
                      aria-label={t('dashboard.tileSettingsNamed', { title: t(tile.title) })}
                      title={t('dashboard.tileSettings')}
                      onClick={() => setSettingUp(tile)}
                    >
                      <Icon name="sliders" size={13} />
                    </Button>
                    <Link
                      className="inline-flex min-h-6 items-center text-label text-accent"
                      to={tile.href}
                      aria-label={t('dashboard.openNamed', { title: t(tile.title) })}
                    >
                      {t('dashboard.open')}
                    </Link>
                  </div>
                  <Suspense fallback={<p className="text-label text-muted">{t('dashboard.loading')}</p>}>
                    <tile.Body options={options} />
                  </Suspense>
                </section>
              );
            })}
          </div>
        )}
      </div>
      {choosing && (
        <Sheet
          title={t('dashboard.customizeTitle')}
          onClose={() => setChoosing(false)}
          footer={(
            <>
              {/* Back to the standard is giving up one's own row, not copying
                  the standard into it: a copy would stop following the next
                  standard an admin saves. Saving again brings the row back. */}
              <Button disabled={!row} onClick={() => { if (row) remove('dashboard', id); }}>{t('dashboard.reset')}</Button>
              <Button variant="primary" onClick={() => setChoosing(false)}>{t('action.done')}</Button>
            </>
          )}
        >
          <p className="mb-2 text-label text-muted">{t('dashboard.customizeHint')}</p>
          <OrderedTicks
            label={t('dashboard.title')}
            all={offered.map((tile) => tile.id)}
            chosen={chosen.map((tile) => tile.id)}
            wordOf={(tileId) => {
              const tile = offered.find((each) => each.id === tileId);
              return tile ? `${t(tile.title)} · ${t(tile.area)}` : tileId;
            }}
            onChange={(tiles) => save({ tiles })}
          />
          {/* Whoever runs the workspace can give this arrangement to everybody
              who has not made their own — or take that standard back. */}
          {runs && (
            <div className="flex flex-wrap gap-2 border-t border-line pt-3">
              <Button size="sm" onClick={() => shareAsStandard({ tiles: chosen.map((tile) => tile.id), options: layout.options })}>
                {t('dashboard.saveForAll')}
              </Button>
              {standard && <Button size="sm" variant="ghost" onClick={() => shareAsStandard(null)}>{t('dashboard.removeForAll')}</Button>}
            </div>
          )}
        </Sheet>
      )}
      {settingUp && (
        <TileSheet
          tile={settingUp}
          options={layout.options[settingUp.id] ?? {}}
          onChange={(next) => save({ options: { ...layout.options, [settingUp.id]: next } })}
          onClose={() => setSettingUp(null)}
        />
      )}
    </>
  );
}

/** What can be set on one tile: its width, how many rows, and — for work — a project. */
function TileSheet({ tile, options, onChange, onClose }: {
  tile: OfferedTile;
  options: TileOptions;
  onChange: (next: TileOptions) => void;
  onClose: () => void;
}) {
  const t = useT();
  const projects = useQuery(
    () => (tile.spec.byProject ? list('project', (project) => !project.archived && !project.is_container) : [])
      .sort((a, b) => a.name.localeCompare(b.name)),
    [tile.id],
  );
  return (
    <Sheet
      title={t('dashboard.tileSettingsTitle', { title: t(tile.title) })}
      onClose={onClose}
      footer={<Button variant="primary" onClick={onClose}>{t('action.done')}</Button>}
    >
      <label className={cn(checkRow, 'mb-2')}>
        <input type="checkbox" checked={!!options.wide} onChange={(event) => onChange({ ...options, wide: event.target.checked || undefined })} />
        <span>{t('dashboard.wide')}</span>
      </label>
      <div className={formField}>
        <label htmlFor="dash-rows">{t('dashboard.rows')}</label>
        <Select
          id="dash-rows"
          value={String(options.rows ?? DEFAULT_DASHBOARD_ROWS)}
          onChange={(event) => onChange({ ...options, rows: Number(event.target.value) })}
        >
          {DASHBOARD_ROWS.map((rows) => <option key={rows} value={String(rows)}>{t('dashboard.rowsN', { n: String(rows) })}</option>)}
        </Select>
      </div>
      {tile.spec.byProject && (
        <div className={formField}>
          <label htmlFor="dash-project">{t('dashboard.project')}</label>
          <Select
            id="dash-project"
            value={options.project ?? ''}
            onChange={(event) => onChange({ ...options, project: event.target.value || null })}
          >
            <option value="">{t('dashboard.allProjects')}</option>
            {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
          </Select>
        </div>
      )}
    </Sheet>
  );
}
