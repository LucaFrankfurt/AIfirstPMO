/**
 * Saved views.
 *
 * A view is a filter set with a name. The `view` entity has synced since the
 * first release and nothing could create one, which made it the widest gap
 * between what the data model does and what you can click.
 *
 * Two scopes, decided by where the control is rendered: a view saved on a
 * project belongs to that project, one saved on **All work** or on **My work**
 * belongs to the workspace and goes across projects. It holds no person but the
 * ones its filters name, so it opens on *All work*, where it shows what a link
 * to it or its calendar shows; on *My work* it narrows the reader's own tasks.
 *
 * Shared is the default. A view is a way of looking, and a team that looks at
 * the same things agrees faster; the private option is there for the half-built
 * one you are still fiddling with.
 */
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { Filters, Layout, View } from '@kolibri/shared';
import { orderKey } from '@kolibri/shared';
import { useT } from '../../kernel/i18n/i18n';
import { byOrder, create, remove, update } from '../../kernel/sync/mutations';
import { byId, list, useQuery } from '../../kernel/sync/store';
import { useCanWrite, useMe, useSession } from '../../kernel/identity/session';
import { Icon, type IconName } from '../../kernel/design-system/ui/icon';
import { MenuButton, type MenuItem } from '../../kernel/design-system/ui/menu-button';
import { navItem } from '../../kernel/design-system/ui/nav';
import { Sheet, useConfirm } from '../../kernel/design-system/ui/sheet';
import { useToast } from '../../kernel/design-system/ui/toast';
import { DEFAULT_VIEW, type GroupBy, type ViewConfig } from './task-parts';
import { ShareSheet, type ShareTarget } from '../share/share';
import { Button } from '../../kernel/design-system/ui/button';
import { buttonVariants } from '../../kernel/design-system/ui/button';
import { cn } from '../../kernel/design-system/cn';
import { Input, checkRow, formField } from '../../kernel/design-system/ui/field';

/** The stored row, read back as the shape the screens work in. */
export function configOf(row: View): ViewConfig {
  return {
    layout: (row.layout ?? DEFAULT_VIEW.layout) as Layout,
    groupBy: (row.group_by ?? DEFAULT_VIEW.groupBy) as GroupBy,
    orderBy: (row.order_by ?? DEFAULT_VIEW.orderBy) as ViewConfig['orderBy'],
    filters: (row.filters ?? {}) as Filters,
    showDone: row.show_done !== 0,
  };
}

const rowOf = (config: ViewConfig) => ({
  layout: config.layout,
  group_by: config.groupBy,
  order_by: config.orderBy,
  filters: config.filters,
  show_done: config.showDone ? 1 : 0,
});

/** Same view, ignoring key order — used to tell "saved" from "saved, then changed". */
const sameConfig = (a: ViewConfig, b: ViewConfig): boolean =>
  a.layout === b.layout && a.groupBy === b.groupBy && a.orderBy === b.orderBy && a.showDone === b.showDone
  && JSON.stringify(sortedFilters(a.filters)) === JSON.stringify(sortedFilters(b.filters));

function sortedFilters(filters: Filters): [string, unknown][] {
  return Object.entries(filters)
    .filter(([, value]) => (Array.isArray(value) ? value.length : value !== undefined))
    .map(([key, value]) => [key, Array.isArray(value) ? [...value].sort() : value] as [string, unknown])
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

/** Remembering which view is open is a per-device preference, not shared state. */
const ACTIVE_KEY = (scope: string) => `kolibri.view.active.${scope}`;

/**
 * Icons a view can wear.
 *
 * A short list rather than an open field: the point of an icon here is to make
 * one row in a menu findable at a glance, which a hundred choices actively work
 * against. Chosen for the shapes of work people actually save a view for.
 */
export const VIEW_ICONS: readonly IconName[] = [
  'bookmark', 'bolt', 'target', 'bell', 'shield', 'sparkle',
  'board', 'calendar', 'users', 'inbox', 'cycle', 'archive',
];

/** A view's drawing, or the bookmark: a row written by an import or an older version may name one that is not here. */
const viewIcon = (icon: string | null | undefined): IconName => VIEW_ICONS.find((one) => one === icon) ?? 'bookmark';

/**
 * The view a project opens on, if somebody pinned one.
 *
 * Stored on the *project* rather than as a flag on the view, so two people
 * pinning two different views merge into one answer instead of leaving two rows
 * each claiming to be the default. A pin pointing at a view that has since been
 * deleted or made private simply finds nothing, which is the right amount of
 * fuss to make about it.
 */
export function useProjectDefaultView(projectId: string | undefined, me: string): View | undefined {
  return useQuery(() => {
    if (!projectId) return undefined;
    const pinned = byId('project', projectId)?.default_view_id;
    if (!pinned) return undefined;
    const view = byId('view', pinned);
    return view && (view.shared !== 0 || view.owner_id === me) ? view : undefined;
  }, [projectId, me]);
}

/** The views somebody may open at one scope: a project's, or the workspace's own. */
function useViews(workspaceId: string, projectId: string | undefined, me: string): View[] {
  return useQuery(
    () => list('view', (row) => row.workspace_id === workspaceId
      && (row.project_id ?? null) === (projectId ?? null)
      // A private view is nobody else's business, including in the list.
      && (row.shared !== 0 || row.owner_id === me)).sort(byOrder),
    [workspaceId, projectId, me],
  );
}

/** The query parameter a link opens a view by. Read once, then taken off the address again. */
const VIEW_PARAM = 'view';

/**
 * The saved views as places to go, for the panel beside the rail.
 *
 * A view is a filter with a name, and until now the name was only in a menu on
 * the screen it filters — so "what is overdue everywhere" was: open the
 * project, find the button, find the name. It is a link now, like every other
 * thing in that panel.
 */
export function SavedViewLinks({ projectId }: { projectId?: string }) {
  const t = useT();
  const me = useMe();
  const { workspaceId } = useSession();
  const views = useViews(workspaceId, projectId, me);
  if (!views.length) return null;
  return (
    <>
      <div className="nav-section">{t('view.saved')}</div>
      {views.map((row) => (
        <Link key={row.id} className={navItem()} to={`${projectId ? `/projects/${projectId}` : '/work'}?${VIEW_PARAM}=${row.id}`}>
          <Icon name={viewIcon(row.icon)} size={16} />
          <span className="flex-1 min-w-0 truncate">{row.name}</span>
        </Link>
      ))}
    </>
  );
}

export function SavedViews({
  view, onChange, projectId, place = projectId ?? 'workspace', home = DEFAULT_VIEW,
}: {
  view: ViewConfig;
  onChange: (next: ViewConfig) => void;
  projectId?: string;
  /** Which screen remembers what is open: two of them offer the workspace's views. */
  place?: string;
  /** What this screen shows with no view open. */
  home?: ViewConfig;
}) {
  const t = useT();
  const me = useMe();
  const { workspaceId } = useSession();
  const toast = useToast();
  const { confirm, dialog } = useConfirm();
  const [activeId, setActiveId] = useState<string>(() => localStorage.getItem(ACTIVE_KEY(place)) ?? '');
  const [editing, setEditing] = useState<{ id?: string; name: string; shared: boolean; icon: string | null } | null>(null);
  const [sharing, setSharing] = useState<ShareTarget | null>(null);
  const canWrite = useCanWrite();
  const pinned = useProjectDefaultView(projectId, me);

  const views = useViews(workspaceId, projectId, me);

  // What is open: this device's own choice, or — if it has never made one —
  // the view the project is pinned to. A fallback rather than a write, so
  // clearing the pin puts everybody back on the plain list without leaving a
  // stale name in the button.
  const active = views.find((row) => row.id === (activeId || pinned?.id));
  // Applying a view then nudging a filter should not silently rewrite it.
  const modified = useMemo(() => !!active && !sameConfig(view, configOf(active)), [active, view]);

  const select = (id: string) => {
    setActiveId(id);
    if (id) localStorage.setItem(ACTIVE_KEY(place), id);
    else localStorage.removeItem(ACTIVE_KEY(place));
  };

  const apply = (row: View) => {
    select(row.id);
    onChange(configOf(row));
  };

  // A link from the panel: apply what it names, then leave the address as the
  // screen's own, so a reload does not throw away whatever was changed since.
  const [search, setSearch] = useSearchParams();
  const wanted = search.get(VIEW_PARAM);
  useEffect(() => {
    if (!wanted) return;
    const row = views.find((one) => one.id === wanted);
    if (row) apply(row);
    setSearch((now) => { now.delete(VIEW_PARAM); return now; }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per link, not per render of what it applied
  }, [wanted]);

  const save = (name: string, shared: boolean, icon: string | null, id?: string) => {
    if (id) {
      update('view', id, { name, icon, shared: shared ? 1 : 0, ...rowOf(view) });
      toast(t('view.saveUpdated', { name }));
      return;
    }
    const created = create('view', {
      workspace_id: workspaceId,
      project_id: projectId ?? null,
      team_id: null,
      name,
      icon,
      owner_id: me,
      shared: shared ? 1 : 0,
      sort_order: orderKey(views[views.length - 1]?.sort_order ?? null, null),
      ...rowOf(view),
    });
    select(created);
    toast(t('view.saveCreated', { name }));
  };

  /**
   * Pin this view as what the project opens on.
   *
   * Only for a shared view: a default nobody else can see is a project that
   * opens on an empty list for everybody but its author.
   */
  const pin = (row: View | undefined) => {
    if (!projectId) return;
    update('project', projectId, { default_view_id: row?.id ?? null });
    toast(row ? t('view.pinned', { name: row.name }) : t('view.unpinned'));
  };

  const items: MenuItem[] = [
    ...views.map((row) => ({
      id: row.id,
      section: t('view.saved'),
      label: row.name,
      icon: <Icon name={viewIcon(row.icon)} size={14} />,
      selected: row.id === activeId,
      hint: row.id === pinned?.id ? t('view.isDefault')
        : row.shared === 0 ? t('view.private') : undefined,
      onSelect: () => apply(row),
    })),
    ...(active
      ? [
        {
          id: 'update',
          section: t('view.savedActions'),
          label: t('view.updateSaved', { name: active.name }),
          onSelect: () => save(active.name, active.shared !== 0, active.icon, active.id),
        },
        {
          id: 'rename',
          section: t('view.savedActions'),
          label: t('view.renameSaved'),
          onSelect: () => setEditing({ id: active.id, name: active.name, shared: active.shared !== 0, icon: active.icon }),
        },
        // Only where a project can hold one, and only for a view everybody has.
        ...(projectId && canWrite && active.shared !== 0
          ? [{
            id: 'pin',
            section: t('view.savedActions'),
            label: active.id === pinned?.id ? t('view.unpin') : t('view.pin'),
            onSelect: () => pin(active.id === pinned?.id ? undefined : active),
          }]
          : []),
        {
          id: 'share',
          section: t('view.savedActions'),
          label: t('share.action'),
          // A share points at a *saved* view: an unsaved set of filters is not
          // a thing a link can keep meaning tomorrow.
          onSelect: () => setSharing({ kind: 'tasks', view_id: active.id, project_id: projectId ?? null, name: active.name }),
        },
        {
          id: 'delete',
          section: t('view.savedActions'),
          label: t('view.deleteSaved'),
          danger: true,
          onSelect: async () => {
            if (!(await confirm(t('view.deleteConfirm', { name: active.name })))) return;
            remove('view', active.id);
            select('');
            toast(t('view.deleted', { name: active.name }));
          },
        },
      ]
      : []),
    {
      id: 'save-new',
      section: t('view.savedActions'),
      label: t('view.saveAsNew'),
      onSelect: () => setEditing({ name: '', shared: true, icon: null }),
    },
    // "Back to the default view" means whatever this project opens on: the
    // pinned view where there is one, the plain list where there is not. It is
    // hidden when the open view already *is* the pin, where it would do nothing.
    ...(activeId && activeId !== pinned?.id
      ? [{
        id: 'clear-active',
        section: t('view.savedActions'),
        label: t('view.leaveSaved'),
        onSelect: () => { select(''); onChange(pinned ? configOf(pinned) : home); },
      }]
      : []),
  ];

  return (
    <>
      <MenuButton variant="ghost" size="sm" align="end" title={t('view.saved')} items={items} search={views.length > 6}>
        <Icon name={viewIcon(active?.icon)} size={14} />
        {/* Capped for a long view name, and at a width the button's own
            words fit under: at 140px "Gespeicherte Ansichten" was cut off on
            every screen in German, the name of the menu shortened to make room
            for nothing. Narrower on a phone, where the active view's name is
            shown and the rest of the row still has to fit beside it. */}
        <span className={cn('truncate max-w-36 sm:max-w-60', !active && 'hide-sm')}>
          {active ? active.name : t('view.saved')}
        </span>
        {/* A dot rather than a word: it says "not saved" without taking a line. */}
        {modified && <span className="dot-modified" title={t('view.unsavedChanges')} aria-label={t('view.unsavedChanges')} />}
      </MenuButton>
      {sharing && <ShareSheet target={sharing} onClose={() => setSharing(null)} />}
      {editing && (
        <ViewNameSheet
          initial={editing}
          existing={views.filter((row) => row.id !== editing.id).map((row) => row.name)}
          onClose={() => setEditing(null)}
          onSave={(name, shared, icon) => { save(name, shared, icon, editing.id); setEditing(null); }}
        />
      )}
      {dialog}
    </>
  );
}

function ViewNameSheet({
  initial, existing, onClose, onSave,
}: {
  initial: { id?: string; name: string; shared: boolean; icon: string | null };
  existing: string[];
  onClose: () => void;
  onSave: (name: string, shared: boolean, icon: string | null) => void;
}) {
  const t = useT();
  const [name, setName] = useState(initial.name);
  const [shared, setShared] = useState(initial.shared);
  const [icon, setIcon] = useState<string | null>(initial.icon);
  const trimmed = name.trim();
  // Two views called "Mine" in one menu is a trap, so say so before saving.
  const duplicate = existing.some((other) => other.toLowerCase() === trimmed.toLowerCase());
  const done = () => onSave(trimmed, shared, icon);

  return (
    <Sheet
      title={initial.id ? t('view.renameSaved') : t('view.saveAsNew')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary" disabled={!trimmed || duplicate} onClick={done}>
            {t('action.save')}
          </Button>
        </>
      }
    >
      <div className={formField}>
        <label htmlFor="view-name">{t('view.name')}</label>
        <Input
          id="view-name"
          autoFocus
          value={name}
          placeholder={t('view.namePlaceholder')}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter' && trimmed && !duplicate) done(); }}
        />
        {duplicate && <span className="text-label text-danger">{t('view.nameTaken')}</span>}
      </div>

      {/* A dozen shapes, not a picker: the icon is here to make one row in a
          menu findable at a glance, and more choices make that harder. */}
      <div className={formField}>
        <label id="sv-icon">{t('view.icon')}</label>
        <div className="flex items-center gap-2 flex-wrap icon-choices" role="radiogroup" aria-labelledby="sv-icon">
          {VIEW_ICONS.map((choice) => (
            <button
              key={choice}
              type="button"
              role="radio"
              aria-checked={icon === choice}
              aria-label={choice}
              className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }), icon === choice && 'bg-active text-fg')}
              style={icon === choice ? { background: 'var(--bg-active)' } : undefined}
              onClick={() => setIcon(icon === choice ? null : choice)}
            >
              <Icon name={choice} size={15} />
            </button>
          ))}
        </div>
        <span className="text-label text-muted">{t('view.iconHint')}</span>
      </div>

      <label className={checkRow}>
        <input type="checkbox" checked={shared} onChange={(event) => setShared(event.target.checked)} />
        <span>
          <span>{t('view.shareWithTeam')}</span>
          <span className="text-label text-muted">{shared ? t('view.sharedHint') : t('view.privateHint')}</span>
        </span>
      </label>
    </Sheet>
  );
}
