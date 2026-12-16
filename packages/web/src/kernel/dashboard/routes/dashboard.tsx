/**
 * The dashboard: what somebody keeps an eye on, from every area, chosen and
 * ordered by them.
 *
 * The tiles are the areas' (`tiles.ts`); which ones show and in what order is
 * the person's, kept as a `dashboard` row that reaches only their own devices
 * — so the dashboard on the phone is the one arranged on the laptop. Somebody
 * who has never arranged it gets the tiles their areas call standard; an area
 * the workspace has switched off offers nothing.
 *
 * What is stored is a list of tile ids and nothing else, read defensively: a
 * row synced before the field, or holding an id this build does not know, is
 * drawn as what this build can draw — and saving from here keeps the ids it
 * could not draw, so an older laptop does not undo a newer phone's choice.
 */
import { Suspense, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { dashboardId } from '@kolibri/shared';
import { dashboardTiles, type DashboardTile } from '../tiles';
import { Header } from '../../design-system/chrome';
import { Button } from '../../design-system/ui/button';
import { Empty } from '../../design-system/ui/empty';
import { Icon } from '../../design-system/ui/icon';
import { OrderedTicks } from '../../design-system/ui/ordered-ticks';
import { Sheet } from '../../design-system/ui/sheet';
import { pageBody } from '../../design-system/ui/page';
import { useT } from '../../i18n/i18n';
import { useFeatures, useMe, useSession } from '../../identity/session';
import { create, update } from '../../sync/mutations';
import { byId, useQuery } from '../../sync/store';

/** The ids in a stored row, whatever shape the device holds it in. */
const storedTiles = (value: unknown): string[] | null => {
  let parsed = value;
  if (typeof parsed === 'string') { try { parsed = JSON.parse(parsed); } catch { return null; } }
  return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : null;
};

export function Dashboard() {
  const t = useT();
  const me = useMe();
  const { workspaceId } = useSession();
  const features = useFeatures();
  const [choosing, setChoosing] = useState(false);
  const id = dashboardId(workspaceId, me);
  const row = useQuery(() => byId('dashboard', id), [id]);

  const offered = dashboardTiles().filter((tile) => !tile.feature || features(tile.feature));
  const stored = storedTiles(row?.tiles);
  const chosen = useMemo(() => {
    const ids = stored ?? offered.filter((tile) => tile.standard).map((tile) => tile.id);
    return ids.map((tileId) => offered.find((tile) => tile.id === tileId)).filter((tile): tile is DashboardTile => !!tile);
  }, [stored?.join(','), offered.length]);

  const save = (next: string[]) => {
    // What this build cannot draw — a newer tile, an area switched off here —
    // is kept behind what it can, rather than dropped by saving.
    const kept = (stored ?? []).filter((tileId) => !offered.some((tile) => tile.id === tileId));
    const tiles = [...next, ...kept];
    if (row) update('dashboard', id, { tiles });
    else create('dashboard', { workspace_id: workspaceId, tiles }, id);
  };

  return (
    <>
      <Header title={t('dashboard.title')}>
        <Button size="sm" onClick={() => setChoosing(true)}>
          <Icon name="sliders" size={14} /> {t('dashboard.customize')}
        </Button>
      </Header>
      <div className={pageBody}>
        <p className="mb-3.5 text-label text-muted">{t('dashboard.hint')}</p>
        {!chosen.length ? (
          <Empty
            emoji="🧩"
            title={t('dashboard.emptyTitle')}
            hint={t('dashboard.emptyHint')}
            action={<Button variant="primary" onClick={() => setChoosing(true)}>{t('dashboard.customize')}</Button>}
          />
        ) : (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {chosen.map((tile) => (
              // `grid-cols-1`, which is `minmax(0, 1fr)`: a tile's column was sized to
              // its longest task title, truncated or not, and on a phone pushed
              // the whole dashboard 127 pixels past the edge.
              <section key={tile.id} aria-label={t(tile.title)} className="grid grid-cols-1 content-start gap-2 rounded border border-line bg-raised p-3.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="min-w-0 flex-1 text-body font-semibold">{t(tile.title)}</h2>
                  <span className="text-caption text-muted">{t(tile.area)}</span>
                  <Link
                    className="inline-flex min-h-6 items-center text-label text-accent"
                    to={tile.href}
                    aria-label={t('dashboard.openNamed', { title: t(tile.title) })}
                  >
                    {t('dashboard.open')}
                  </Link>
                </div>
                <Suspense fallback={<p className="text-label text-muted">{t('dashboard.loading')}</p>}>
                  <tile.Body />
                </Suspense>
              </section>
            ))}
          </div>
        )}
      </div>
      {choosing && (
        <Sheet
          title={t('dashboard.customizeTitle')}
          onClose={() => setChoosing(false)}
          footer={(
            <>
              <Button onClick={() => save(offered.filter((tile) => tile.standard).map((tile) => tile.id))}>{t('dashboard.reset')}</Button>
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
            onChange={save}
          />
        </Sheet>
      )}
    </>
  );
}
