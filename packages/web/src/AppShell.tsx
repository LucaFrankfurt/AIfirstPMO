/**
 * The frame every screen is drawn inside: the rail with the five areas, the
 * panel with the places of one of them, a phone's bottom bar, the command
 * palette and the quick-add sheet.
 *
 * Shell, not design system. It composes work, chat and the guide — which is
 * what a shell is for and what a design system must never do; it sat in
 * `kernel/design-system/` and was the last thing making the kernel depend on a
 * capability. What every route actually wanted from it — `Header`, the theme —
 * stayed behind in `kernel/design-system/chrome.tsx`.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { byId, list, useQuery } from './kernel/sync/store';
import { useSession } from './kernel/identity/session';
import { useT } from './kernel/i18n/i18n';
import { areaOf, placeOf, type Area, type AreaId } from './kernel/design-system/nav';
import { Avatar } from './kernel/design-system/ui/avatar';
import { Icon } from './kernel/design-system/ui/icon';
import { MenuButton, type MenuItem } from './kernel/design-system/ui/menu-button';
import { useActiveProject } from './kernel/design-system/active-project';
import { backgroundOf } from './kernel/design-system/navigation';
import { useRecordVisits } from './kernel/search/recents';
import { Button } from './kernel/design-system/ui/button';
import { Divider } from './kernel/design-system/ui/divider';
import { railItem } from './kernel/design-system/ui/nav';
import { Popover, PopoverContent, PopoverTrigger } from './kernel/design-system/ui/popover';
import { THEME_KEY, useTheme } from './kernel/design-system/chrome';
import { CommandPalette } from './CommandPalette';
import { AreaPlaces, nextTheme, useAreas, usePlaces, useWaiting } from './Areas';
import { QuickAdd } from './modules/work/QuickAdd';
import { PeopleSheet } from './modules/planning/people';
import { PEOPLE_EVENT } from './kernel/identity/project-people';
import { SetupChecklist } from './modules/guide/tour';
import { PANEL_QUERY, PanelStands, useMedia } from './kernel/design-system/narrow';
import { ChatSheets } from './modules/chat/chat-sheets';

/**
 * What is inside believes it is where the screen is.
 *
 * With a task open over a list or beside it, the address is the task's, and
 * every `NavLink` asks the address: the list somebody was looking at lost its
 * mark in the panel the moment they opened something from it.
 */
function Standing({ children }: { children: ReactNode }) {
  const location = useLocation();
  return <Routes location={backgroundOf(location) ?? location}><Route path="*" element={children} /></Routes>;
}

/** Whether this device has the area panel folded away. Never synced. */
const FOLDED_KEY = 'kolibri.sidebar-folded';
/** Where this device last was in each area, by workspace. Never synced either. */
const LAST_KEY = (workspaceId: string) => `kolibri.area-last.${workspaceId}`;

/* ------------------------------------------------------------------ shell */

/** The screen's own heading, or the content area when it has none yet. */
function focusScreen(main: HTMLElement): void {
  const heading = main.querySelector('h1');
  if (heading) heading.tabIndex = -1;
  (heading ?? main).focus({ preventScroll: true });
}

/**
 * Where each area was left, so its button goes back there.
 *
 * Kept as the *place* rather than the exact address: "Talk" returning to a
 * meeting from three weeks ago would be a memory doing somebody a disservice.
 * A project is the exception, because a project is a place — it is what most
 * people mean by "Projects", and it is the one the panel lists by name.
 */
function useLastPlaces(workspaceId: string, screen: string): Partial<Record<AreaId, string>> {
  const [last, setLast] = useState<Partial<Record<AreaId, string>>>({});
  useEffect(() => {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(LAST_KEY(workspaceId)) ?? '{}');
      setLast(stored && typeof stored === 'object' ? stored : {});
    } catch { setLast({}); }
  }, [workspaceId]);
  useEffect(() => {
    const area = areaOf(screen);
    const project = /^\/projects\/([^/]+)/.exec(screen)?.[1];
    const to = project && project !== 'new' ? `/projects/${project}` : placeOf(screen)?.to;
    if (!area || !to) return;
    setLast((now) => {
      if (now[area] === to) return now;
      const next = { ...now, [area]: to };
      try { localStorage.setItem(LAST_KEY(workspaceId), JSON.stringify(next)); } catch { /* private window */ }
      return next;
    });
  }, [screen, workspaceId]);
  return last;
}

export function AppShell({ children, beside }: { children: React.ReactNode; /** What stands to the right of the screen, or over it. */ beside?: React.ReactNode }) {
  const t = useT();
  const { session, workspaceId, setWorkspace, signOut, user } = useSession();
  const navigate = useNavigate();
  const [theme, setTheme] = useTheme();
  const [adding, setAdding] = useState<{ cycleId?: string } | null>(null);
  /** The project whose people somebody asked for, from a list they were not in. */
  const [peopleOf, setPeopleOf] = useState<string | null>(null);
  const activeProject = useActiveProject();
  // The shell outlives every route, so this is the one place that sees all of
  // them — including a project reached by a link inside a task sheet.
  useRecordVisits(workspaceId);
  const [palette, setPalette] = useState(false);

  /**
   * The panel beside the rail, folded away by choice.
   *
   * The rail stays either way. Folded, or on a window too narrow for both, an
   * area's button opens the same panel over the content instead of going
   * somewhere — so nothing the panel lists is ever out of reach.
   */
  const [folded, setFolded] = useState(() => {
    try { return localStorage.getItem(FOLDED_KEY) === '1'; } catch { return false; }
  });
  const fold = (next: boolean) => {
    setFolded(next);
    setFlyout(null);
    try { localStorage.setItem(FOLDED_KEY, next ? '1' : '0'); } catch { /* private window */ }
  };
  const roomy = useMedia(PANEL_QUERY);
  const panel = roomy && !folded;
  const [flyout, setFlyout] = useState<AreaId | null>(null);
  const went = useRef(false);

  const areas = useAreas();
  const places = usePlaces();
  const waiting = useWaiting();
  const dot: Partial<Record<AreaId, boolean>> = { today: waiting['/inbox'] > 0, talk: waiting['/chat'] > 0 };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // The HTML page editor is a contentEditable, and a select takes letters too.
      const typing = event.target instanceof Element
        && event.target.closest('input, textarea, select, [contenteditable], [role="textbox"]') !== null;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPalette(true);
      } else if (event.key === 'c' && !typing && !event.metaKey && !event.ctrlKey) {
        event.preventDefault();
        setAdding({});
      } else if (event.key === '?' && !typing && !event.metaKey && !event.ctrlKey) {
        event.preventDefault();
        navigate('/guide');
      }
    };
    // The setup checklist asks for the quick-add sheet from outside the shell.
    const openQuickAdd = (event: Event) => setAdding({ cycleId: (event as CustomEvent<string | null>).detail ?? undefined });
    const openPeople = (event: Event) => setPeopleOf((event as CustomEvent<string>).detail);
    document.addEventListener('keydown', onKey);
    window.addEventListener('kolibri:new-task', openQuickAdd);
    window.addEventListener(PEOPLE_EVENT, openPeople);
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('kolibri:new-task', openQuickAdd);
      window.removeEventListener(PEOPLE_EVENT, openPeople);
    };
  }, [navigate]);

  // A task sheet opens over the screen behind it, so that screen is still the one shown.
  const location = useLocation();
  const screen = (backgroundOf(location) ?? location).pathname;
  const lastScreen = useRef(screen);

  // The settings and the search are in no area; the panel keeps the last one.
  const at = areaOf(screen);
  const [held, setHeld] = useState<AreaId>(at ?? 'today');
  useEffect(() => { if (at) setHeld(at); }, [at]);
  const current = at ?? held;
  const last = useLastPlaces(workspaceId, screen);
  const projectAlive = useQuery(() => {
    const id = /^\/projects\/(.+)$/.exec(last.projects ?? '')?.[1];
    const project = byId('project', id);
    return !!project && !project.archived && project.workspace_id === workspaceId;
  }, [last.projects, workspaceId]);
  const onlyProject = useQuery(() => {
    const live = list('project', (row) => row.workspace_id === workspaceId && !row.archived);
    return live.length === 1 ? `/projects/${live[0].id}` : undefined;
  }, [workspaceId]);

  /** Where an area's button goes: back to where it was left, or to its front from inside it. */
  const homeOf = (area: Area): string => {
    const front = area.id === 'projects'
      ? onlyProject ?? (places.some((place) => place.to === '/portfolio') ? '/portfolio' : '/projects')
      : places.find((place) => place.area === area.id)!.to;
    const left = last[area.id];
    if (area.id === at || !left) return front;
    if (left.startsWith('/projects/')) return projectAlive ? left : front;
    return places.some((place) => place.to === left) ? left : front;
  };
  // The tab is named after the screen's h1, and a new screen (not the first) takes focus there.
  useEffect(() => {
    const main = document.getElementById('content');
    if (!main) return undefined;
    const name = t('app.name');
    // 'wait': the content area holds focus until a lazy screen draws its h1.
    let focus: 'move' | 'wait' | null = lastScreen.current === screen ? null : 'move';
    lastScreen.current = screen;
    const sync = () => {
      const heading = main.querySelector('h1');
      const text = heading?.textContent?.trim();
      const title = text && text !== name ? `${text} · ${name}` : name;
      if (document.title !== title) document.title = title;

      if (focus === 'wait' && document.activeElement !== main) focus = null;
      if (!focus) return;
      const at = document.activeElement;
      // A screen that focuses its own field (search, a new project's name) keeps it.
      if (at && at !== main && (main.contains(at) || at.closest('[role="dialog"]'))) {
        focus = null;
        return;
      }
      focusScreen(main);
      focus = heading ? null : 'wait';
    };
    sync();
    const watch = new MutationObserver(sync);
    watch.observe(main, { childList: true, subtree: true, characterData: true });
    return () => {
      watch.disconnect();
      document.title = name;
    };
  }, [screen, t]);

  const workspaceItems: MenuItem[] = [
    ...(session?.workspaces ?? []).map((workspace) => ({
      id: workspace.id,
      label: workspace.name,
      selected: workspace.id === workspaceId,
      hint: workspace.role,
      onSelect: () => setWorkspace(workspace.id),
    })),
    { id: 'new', section: t('nav.workspaces'), label: t('nav.newWorkspace'), icon: <Icon name="plus" size={14} />, onSelect: () => navigate('/settings/workspaces') },
  ];

  const accountItems: MenuItem[] = [
    { id: 'guide', label: t('nav.guide'), icon: <Icon name="help" size={14} />, onSelect: () => navigate('/guide') },
    { id: 'profile', label: t('nav.settings'), icon: <Icon name="settings" size={14} />, onSelect: () => navigate('/settings') },
    {
      id: 'theme',
      label: t('nav.theme', { theme: t(THEME_KEY[theme]) }),
      icon: <Icon name="theme" size={14} />,
      onSelect: () => setTheme(nextTheme(theme)),
    },
    { id: 'signout', label: t('nav.signOut'), icon: <Icon name="logout" size={14} />, danger: true, onSelect: () => void signOut() },
  ];

  const workspaceName = session?.workspaces.find((workspace) => workspace.id === workspaceId)?.name ?? t('app.name');
  const areaName = (id: AreaId): string => t(areas.find((area) => area.id === id)?.label ?? 'app.name');

  /** The panel's heading: the area, and the workspace where there is a choice of one. */
  const heading = (id: AreaId) => (
    <div className="panel-head">
      <span className="flex-1 min-w-0">
        <strong className="block truncate text-title">{areaName(id)}</strong>
        {(session?.workspaces.length ?? 0) > 1 && <span className="block truncate text-caption text-muted">{workspaceName}</span>}
      </span>
      {roomy && (
        <Button
          variant="ghost" size="iconSm" className="shrink-0"
          onClick={() => fold(panel)}
          title={t(panel ? 'nav.foldSidebar' : 'nav.unfoldSidebar')} aria-label={t(panel ? 'nav.foldSidebar' : 'nav.unfoldSidebar')}
        >
          <Icon name="sidebar" size={16} />
        </Button>
      )}
    </div>
  );

  const face = (area: Area) => (
    <>
      <Icon name={area.icon} size={20} />
      <span>{t(area.label)}</span>
      {/* Out of the flow, so the one item that has it is not a pixel taller. */}
      {dot[area.id] && <span className="badge-dot absolute end-3.5 top-1.5 size-2 rounded-full bg-rail-dot ring-2 ring-rail" />}
    </>
  );

  return (
    <div className={`shell${panel ? '' : ' nav-folded'}`}>
      <a
        className="skip-link" href="#content"
        onClick={(event) => {
          // Focus, not the hash: a hash change would add a history entry.
          event.preventDefault();
          const main = document.getElementById('content');
          if (main) focusScreen(main);
        }}
      >
        {t('nav.skipToContent')}
      </a>
      {/* Labelled, because a second `<aside>` appears on the chat screen and a
          rotor listing "complementary" twice tells nobody which is which. */}
      <aside className="sidebar" aria-label={t('nav.sidebar')}>
        <div className="rail">
          <MenuButton items={workspaceItems} className="rail-logo" title={t('nav.switchWorkspace')} label={`${workspaceName} — ${t('nav.switchWorkspace')}`}>
            <img src="/icon.svg" alt="" width={36} height={36} className="size-9 max-w-none flex-none rounded-sm" />
          </MenuButton>
          <nav className="contents" aria-label={t('nav.areas')}>
            {areas.map((area) => (panel ? (
              <Link key={area.id} to={homeOf(area)} className={railItem} aria-current={area.id === current ? 'true' : undefined}>
                {face(area)}
              </Link>
            ) : (
              <Popover
                key={area.id} open={flyout === area.id}
                onOpenChange={(open) => { went.current = false; setFlyout(open ? area.id : null); }}
              >
                <PopoverTrigger asChild>
                  <button type="button" className={railItem} aria-current={area.id === current ? 'true' : undefined}>
                    {face(area)}
                  </button>
                </PopoverTrigger>
                <PopoverContent
                  side="right" align="start" sideOffset={12} className="flyout" aria-label={t(area.label)}
                  onClick={(event) => {
                    if (!(event.target as Element).closest('a[href]')) return;
                    went.current = true;
                    setFlyout(null);
                  }}
                  onCloseAutoFocus={(event) => {
                    if (!went.current) return;
                    // It closed because somebody went somewhere: the reading
                    // position is the new screen's, not the button they left by.
                    event.preventDefault();
                    const main = document.getElementById('content');
                    if (main) focusScreen(main);
                  }}
                >
                  {heading(area.id)}
                  <Standing><AreaPlaces area={area.id} /></Standing>
                  {area.id === 'today' && <SetupChecklist />}
                </PopoverContent>
              </Popover>
            )))}
          </nav>
          <div className="flex-1" />
          <button type="button" className={railItem} onClick={() => setPalette(true)} title={`${t('nav.search')} · ⌘K`}>
            <Icon name="search" size={20} />
            <span>{t('nav.search')}</span>
          </button>
          <MenuButton items={accountItems} className="rail-face" title={user?.name ?? t('nav.account')} label={user?.name ?? t('nav.account')}>
            <Avatar user={user ?? undefined} size={32} />
          </MenuButton>
        </div>

        {panel && (
          <nav className="panel" aria-label={areaName(current)}>
            {heading(current)}
            <Standing><AreaPlaces area={current} /></Standing>
            <div className="flex-1" />
            {current === 'today' && <SetupChecklist />}
          </nav>
        )}
        {panel && <Divider name="panel" side="end" label={t('nav.sidebar')} />}
      </aside>

      <div className="main">
        {/* A real landmark rather than a styled `div`. "Skip to content" and
            every screen reader's jump-to-main both need something to aim at,
            and `.main` was only ever a class name. */}
        <main className="content" id="content" tabIndex={-1}>
          <PanelStands.Provider value={panel}>{children}</PanelStands.Provider>
        </main>
        {/*
          * The same five areas as the rail, under the thumb. It held My work,
          * Inbox, Chat, Search and "More" — four places and a drawer with the
          * other nineteen in it. An area opens its own short list instead
          * (`AreaScreen`), except Today, which opens the day.
          *
          * The words are `area.*`, one each, chosen to fit a fifth of a 340px
          * phone in every language: a label that wraps stretches the bar and
          * drops the others half a line.
          */}
        <nav className="tabbar" aria-label={t('nav.areas')}>
          {areas.map((area) => (
            <Link key={area.id} to={area.id === 'today' ? '/' : `/area/${area.id}`} aria-current={area.id === current ? 'true' : undefined}>
              <span className="tab-icon">
                <Icon name={area.icon} size={21} />
                {dot[area.id] && <span className="badge-dot size-2 rounded-full bg-accent" />}
              </span>
              <span className="tab-label">{t(area.label)}</span>
            </Link>
          ))}
        </nav>
      </div>

      {beside}
      <ChatSheets />

      {/* The board's own button always knew which project it was on. This one —
          the keyboard shortcut, the phone's +, the header button — did not, and
          fell back to whichever project was used last. It reads the address bar
          now, and still falls back to the last one from a screen that is not
          about a project. */}
      {adding && <QuickAdd projectId={activeProject} cycleId={adding.cycleId} onClose={() => setAdding(null)} />}
      {peopleOf && <PeopleSheet projectId={peopleOf} onClose={() => setPeopleOf(null)} />}
      {palette && <CommandPalette onClose={() => setPalette(false)} />}
    </div>
  );
}
