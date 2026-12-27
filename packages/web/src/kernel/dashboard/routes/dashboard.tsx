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
import { Suspense, useEffect, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import {
  DASHBOARD_ROWS, DEFAULT_DASHBOARD_ROWS, dashboardId, readTileIds, readTileOptions, type TileOptions,
} from '@kolibri/shared';
import { dashboardTiles, type OfferedTile } from '../tiles';
import { decideStandard, readDraft, refreshStandard, standards, writeDraft } from '../standard';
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
import { create, remove, update } from '../../sync/mutations';
import { byId, list, useQuery } from '../../sync/store';

interface Layout { tiles: string[]; options: Record<string, TileOptions> }

/** A number that moves whenever the standard's queue does, so the screen re-reads it. */
let version = 0;
standards.onChange(() => { version += 1; });
const useStandardVersion = (): number => useSyncExternalStore((listener) => standards.onChange(listener), () => version);

/**
 * The workspace's standard as this device holds it: a change decided here and
 * not yet taken, else what the server last said — asked again on the way in.
 * Null when there is none.
 */
function useStandard(workspaceId: string) {
  useStandardVersion();
  useEffect(() => { void refreshStandard(workspaceId); }, [workspaceId]);
  const current = standards.pending(workspaceId) ?? standards.remembered(workspaceId);
  return {
    standard: current?.tiles ? { tiles: current.tiles, options: current.options } as Layout : null,
    waiting: !!standards.pending(workspaceId),
    outcome: standards.lastOutcome(workspaceId),
  };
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
  // Editing the standard is a mode of this screen rather than a screen of its
  // own: the same tiles, the same choosing and the same settings, written to a
  // draft of the workspace's standard instead of to the person's row — so an
  // admin shapes what everybody sees without first making it their own, and
  // nobody sees it until it is published.
  const [editing, setEditing] = useState(false);
  const [draft, setDraftState] = useState(() => readDraft(workspaceId));
  const setDraft = (next: Layout | null) => { setDraftState(next); writeDraft(workspaceId, next); };
  const { standard, waiting, outcome } = useStandard(workspaceId);
  const id = dashboardId(workspaceId, me);
  const row = useQuery(() => byId('dashboard', id), [id]);

  const editingStandard = editing && runs;
  const offered = dashboardTiles().filter((tile) => !tile.spec.feature || features(tile.spec.feature));
  const builtIn: Layout = { tiles: offered.filter((tile) => tile.spec.standard).map((tile) => tile.id), options: {} };
  const own = row ? { tiles: readTileIds(row.tiles) ?? [], options: readTileOptions(row.options) } : null;
  const layout = editingStandard ? draft ?? standard ?? builtIn : own ?? standard ?? builtIn;
  const source = editingStandard ? 'editing' : own ? 'own' : standard ? 'workspace' : 'standard';
  const chosen = layout.tiles
    .map((tileId) => offered.find((tile) => tile.id === tileId))
    .filter((tile): tile is OfferedTile => !!tile);

  /** Say what became of a decision about the standard, once it has gone or not. */
  const told = (result: Awaited<ReturnType<typeof decideStandard>>, taken: string) => {
    if (result === 'taken') toast(taken);
    else if (result === 'waiting') toast(t('dashboard.standardWaiting'));
  };

  /** Save what is on screen: the person's own row, or the standard while it is being edited. */
  const save = (next: Partial<Layout>) => {
    // What this build cannot draw — a newer tile, an area switched off here —
    // is kept behind what it can, rather than dropped by saving.
    const kept = layout.tiles.filter((tileId) => !offered.some((tile) => tile.id === tileId));
    const tiles = next.tiles ? [...next.tiles, ...kept] : layout.tiles;
    const options = next.options ?? layout.options;
    if (editingStandard) {
      setDraft({ tiles, options });
      return;
    }
    if (row) update('dashboard', id, { ...(next.tiles ? { tiles } : {}), ...(next.options ? { options } : {}) });
    else create('dashboard', { workspace_id: workspaceId, tiles, options }, id);
  };

  const shareAsStandard = (next: Layout | null) => {
    void decideStandard(workspaceId, next ?? { tiles: null, options: {} })
      .then((result) => told(result, next ? t('dashboard.savedForAll') : t('dashboard.removedForAll')));
  };

  /** The draft goes to everybody: one decision, however many ticks made it. */
  const publish = () => {
    if (!draft) return;
    shareAsStandard(draft);
    setDraft(null);
    setEditing(false);
  };

  return (
    <>
      <Header title={t('dashboard.title')}>
        <Button size="sm" onClick={() => setChoosing(true)}>
          <Icon name="sliders" size={14} /> {t('dashboard.customize')}
        </Button>
      </Header>
      <div className={pageBody}>
        {editingStandard ? (
          <div role="status" className="mb-3.5 flex flex-wrap items-center gap-2 rounded border border-accent/40 bg-accent-soft p-3 text-label">
            <span className="min-w-0 flex-1 basis-60">{t(draft ? 'dashboard.draftStandard' : 'dashboard.editingStandard')}</span>
            {draft ? (
              <>
                <Button size="sm" variant="primary" onClick={publish}>{t('dashboard.publishStandard')}</Button>
                <Button size="sm" onClick={() => setDraft(null)}>{t('dashboard.discardDraft')}</Button>
                <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>{t('dashboard.keepDraft')}</Button>
              </>
            ) : (
              <Button size="sm" variant="primary" onClick={() => setEditing(false)}>{t('action.done')}</Button>
            )}
          </div>
        ) : (
          <p className="mb-3.5 text-label text-muted">
            {t('dashboard.hint')}
            {source === 'workspace' && <> {t('dashboard.fromDefault')}</>}
          </p>
        )}
        {/* Only the device that decided holds a waiting change or its fate,
            and only somebody who runs the workspace decides one. */}
        {runs && waiting && <p className="mb-3.5 text-label text-muted">{t('dashboard.standardWaiting')}</p>}
        {runs && draft && !editingStandard && (
          <div className="mb-3.5 flex flex-wrap items-center gap-2 text-label text-muted">
            <span>{t('dashboard.draftLeft')}</span>
            <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>{t('dashboard.continueDraft')}</Button>
          </div>
        )}
        {runs && outcome && (
          <div role="status" className="mb-3.5 flex flex-wrap items-center gap-2 rounded border border-line bg-raised p-3 text-label">
            <span className="min-w-0 flex-1 basis-60">
              {outcome.kind === 'overruled' ? t('dashboard.standardOverruled') : t('dashboard.standardRefused', { reason: outcome.reason })}
            </span>
            <Button size="sm" variant="ghost" onClick={() => standards.forgetOutcome(workspaceId)}>{t('action.close')}</Button>
          </div>
        )}
        {!chosen.length ? (
          <Empty
            icon="stack"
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
                      to={typeof tile.href === 'string' ? tile.href : tile.href(options)}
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
          title={editingStandard ? t('dashboard.standardTitle') : t('dashboard.customizeTitle')}
          onClose={() => setChoosing(false)}
          footer={(
            <>
              {editingStandard ? (
                // Taking the standard away is its own act, at once — not a
                // draft of no tiles — and whatever was drafted goes with it.
                <Button disabled={!standard} onClick={() => { setDraft(null); shareAsStandard(null); }}>{t('dashboard.removeForAll')}</Button>
              ) : (
                // Back to the standard is giving up one's own row, not copying
                // the standard into it: a copy would stop following the next
                // standard an admin saves. Saving again brings the row back.
                <Button disabled={!row} onClick={() => { if (row) remove('dashboard', id); }}>{t('dashboard.reset')}</Button>
              )}
              <Button variant="primary" onClick={() => setChoosing(false)}>{t('action.done')}</Button>
            </>
          )}
        >
          <p className="mb-2 text-label text-muted">{t('dashboard.customizeHint')}</p>
          <OrderedTicks
            label={editingStandard ? t('dashboard.standardTitle') : t('dashboard.title')}
            all={offered.map((tile) => tile.id)}
            chosen={chosen.map((tile) => tile.id)}
            wordOf={(tileId) => {
              const tile = offered.find((each) => each.id === tileId);
              return tile ? `${t(tile.title)} · ${t(tile.area)}` : tileId;
            }}
            onChange={(tiles) => save({ tiles })}
          />
          {/* Whoever runs the workspace shapes the standard here: directly, or
              by giving everybody the arrangement on screen — or takes it back. */}
          {runs && !editingStandard && (
            <div className="flex flex-wrap gap-2 border-t border-line pt-3">
              <Button size="sm" onClick={() => { setEditing(true); setChoosing(false); }}>{t('dashboard.editStandard')}</Button>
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
