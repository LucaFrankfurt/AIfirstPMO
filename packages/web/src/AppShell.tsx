/**
 * The frame every screen is drawn inside: the sidebar, the navigation, the
 * project tree, the command palette and the quick-add sheet.
 *
 * Shell, not design system. It composes work, chat and the guide — which is
 * what a shell is for and what a design system must never do; it sat in
 * `kernel/design-system/` and was the last thing making the kernel depend on a
 * capability. What every route actually wanted from it — `Header`, the theme —
 * stayed behind in `kernel/design-system/chrome.tsx`.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, useLocation, useNavigate, type NavLinkProps } from 'react-router-dom';
import { byId as byIdStore, list, useQuery } from './kernel/sync/store';
import { update } from './kernel/sync/mutations';
import { useCanWrite, useFeatures, useMe, useSession } from './kernel/identity/session';
import { useT } from './kernel/i18n/i18n';
import { enabled, PLANNING_DESTINATIONS, WORKSPACE_DESTINATIONS } from './kernel/design-system/nav';
import { Avatar } from './kernel/design-system/ui/avatar';
import { Icon } from './kernel/design-system/ui/icon';
import { MenuButton, type MenuItem } from './kernel/design-system/ui/menu-button';
import { useActiveProject } from './kernel/design-system/active-project';
import { backgroundOf } from './kernel/design-system/navigation';
import { isDrag, idFrom, PROJECT_DRAG, startDrag, TASK_DRAG } from './kernel/design-system/drag';
import { useRecordVisits } from './kernel/search/recents';
import { Button } from './kernel/design-system/ui/button';
import { navCount, navItem, navRailItem } from './kernel/design-system/ui/nav';
import { THEME_KEY, useTheme } from './kernel/design-system/chrome';
import { CommandPalette } from './CommandPalette';
import { QuickAdd } from './modules/work/QuickAdd';
import { useRefile } from './modules/work/task-parts';
import { useUnreadMessages } from './modules/chat/unread';
import { RAIL_QUERY, useMedia } from './kernel/design-system/narrow';

/** Which project branches this device has folded. Never synced — see below. */
const COLLAPSED_KEY = 'kolibri.collapsed-projects';
/** Whether this device has the whole sidebar folded away. Never synced either. */
const FOLDED_KEY = 'kolibri.sidebar-folded';

/* ------------------------------------------------------------------ shell */

/** The screen's own heading, or the content area when it has none yet. */
function focusScreen(main: HTMLElement): void {
  const heading = main.querySelector('h1');
  if (heading) heading.tabIndex = -1;
  (heading ?? main).focus({ preventScroll: true });
}

const Item =({ to, icon, children, count }: { to: string; icon: string; children: React.ReactNode; count?: number } & Partial<NavLinkProps>) => (
  <NavLink to={to} className={navItem()} end={to === '/'}>
    <Icon name={icon} size={16} />
    <span className="flex-1 min-w-0 truncate">{children}</span>
    {count ? <span className={navCount}>{count}</span> : null}
  </NavLink>
);

/**
 * One destination in the folded rail.
 *
 * The name is not dropped, only the sight of it: it is the `title` a pointer
 * reads and the `aria-label` a screen reader announces, so the rail is the
 * same navigation with the words moved rather than a second, poorer one.
 */
const RailItem = ({ to, icon, label, dot }: { to: string; icon: string; label: string; dot?: boolean }) => (
  <NavLink to={to} className={navRailItem} end={to === '/'} title={label} aria-label={label}>
    <Icon name={icon} size={17} />
    {/* Out of the flow, so the one item that has it is not a pixel taller than
        the rest — the tab bar learnt this the same way. */}
    {dot && <span className="badge-dot absolute end-1.5 top-1.5 size-1.5 rounded-full bg-accent" />}
  </NavLink>
);

/** The same square, for the two things in the rail that act rather than go somewhere. */
const RailButton = ({ icon, label, accent, onClick }: {
  icon: string; label: string; accent?: boolean; onClick: () => void;
}) => (
  <button type="button" className={navRailItem} onClick={onClick} title={label} aria-label={label}>
    {accent ? (
      // The create action in the accent's container, as it is in the open
      // sidebar and on the phone's bar: one shape for "new" everywhere.
      <span className="grid size-9 place-items-center rounded bg-accent-soft text-accent">
        <Icon name={icon} size={18} />
      </span>
    ) : (
      <Icon name={icon} size={16} />
    )}
  </button>
);

export function AppShell({ children }: { children: React.ReactNode }) {
  const t = useT();
  const { session, workspaceId, setWorkspace, signOut, user } = useSession();
  const me = useMe();
  const navigate = useNavigate();
  const [theme, setTheme] = useTheme();
  const [adding, setAdding] = useState(false);
  const activeProject = useActiveProject();
  // The shell outlives every route, so this is the one place that sees all of
  // them — including a project reached by a link inside a task sheet.
  useRecordVisits(workspaceId);
  const canWrite = useCanWrite();
  /* One predicate the nav list is filtered through, rather than a `const` per
     switch that has to be threaded to each place that renders one. */
  const has = useFeatures();
  const [palette, setPalette] = useState(false);
  // The same move the card's own menu makes — see `useRefile`.
  const refile = useRefile();

  const projects = useQuery(
    () => list('project', (p) => p.workspace_id === workspaceId && !p.archived).sort((a, b) => a.name.localeCompare(b.name)),
    [workspaceId],
  );
  // Sub-projects sit under their parent, and a project whose parent is archived
  // or invisible comes back to the top rather than disappearing with it.
  /**
   * Which branches are folded, kept on this device.
   *
   * Not synced, and that is the point: whether *I* have the marketing tree
   * collapsed is not a fact about the workspace, and pushing it as one would
   * mean two people fighting over a chevron.
   */
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]') as string[]);
    } catch {
      return new Set();
    }
  });
  const toggleCollapsed = (id: string) => setCollapsed((current) => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next])); } catch { /* private window */ }
    return next;
  });

  /**
   * The whole sidebar, folded down to the one button that brings it back.
   *
   * A rail with only that button rather than gone entirely: the button needs
   * somewhere to live that is not inside every route's own header.
   */
  const [folded, setFolded] = useState(() => {
    try { return localStorage.getItem(FOLDED_KEY) === '1'; } catch { return false; }
  });
  const fold = (next: boolean) => {
    setFolded(next);
    try { localStorage.setItem(FOLDED_KEY, next ? '1' : '0'); } catch { /* private window */ }
  };
  // The rail is the sidebar folded — by choice on a wide screen, by the width
  // of the window between a phone and a desktop.
  const tablet = useMedia(RAIL_QUERY);
  const rail = folded || tablet;

  const [dragging, setDragging] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  const nested = useMemo(() => {
    const known = new Set(projects.map((project) => project.id));
    const children = new Map<string | null, typeof projects>();
    for (const project of projects) {
      const parent = project.parent_id && known.has(project.parent_id) ? project.parent_id : null;
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent)!.push(project);
    }
    const out: { project: (typeof projects)[number]; depth: number; hasChildren: boolean }[] = [];
    const walk = (parent: string | null, depth: number): void => {
      for (const project of children.get(parent) ?? []) {
        const hasChildren = (children.get(project.id) ?? []).length > 0;
        out.push({ project, depth, hasChildren });
        // A folded branch is not walked, so its children are absent from the
        // list rather than hidden by CSS — which is what keeps the keyboard
        // and a screen reader agreeing with what is on screen.
        if (hasChildren && !collapsed.has(project.id) && depth < 3) walk(project.id, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  }, [projects, collapsed]);

  /**
   * Move the dragged project under another one, or out to the top.
   *
   * The two refusals are the whole of the rule: a project cannot be its own
   * parent, and it cannot be moved under something it already contains — that
   * makes a ring, and a ring is a sidebar that renders until the stack runs
   * out. The server refuses a longer loop as well; this is the half that can
   * refuse it before anything is written.
   */
  const reparent = (parentId: string | null) => {
    const id = dragging;
    setDragging(null);
    setDropTarget(null);
    if (!id || id === parentId) return;

    if (parentId) {
      const byId = new Map(projects.map((project) => [project.id, project]));
      for (let at: string | null | undefined = parentId; at; at = byId.get(at)?.parent_id) {
        if (at === id) return;   // dropping a branch onto its own leaf
      }
    }
    if ((byIdStore('project', id) as { parent_id?: string | null } | undefined)?.parent_id === parentId) return;
    update('project', id, { parent_id: parentId });
  };
  const unread = useQuery(() => list('notification', (n) => n.user_id === me && !n.read_at).length, [me]);
  const unreadMessages = useUnreadMessages(me);
  const myOpen = useQuery(
    () => list('task', (t) => (t.assignees ?? []).includes(me) && !t.archived).length,
    [me],
  );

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
        setAdding(true);
      } else if (event.key === '?' && !typing && !event.metaKey && !event.ctrlKey) {
        event.preventDefault();
        navigate('/guide');
      }
    };
    // The setup checklist asks for the quick-add sheet from outside the shell.
    const openQuickAdd = () => setAdding(true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('kolibri:new-task', openQuickAdd);
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('kolibri:new-task', openQuickAdd);
    };
  }, [navigate]);

  // A task sheet opens over the screen behind it, so that screen is still the one shown.
  const location = useLocation();
  const screen = (backgroundOf(location) ?? location).pathname;
  const lastScreen = useRef(screen);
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
      icon: <Icon name={theme === 'dark' ? 'moon' : 'sun'} size={14} />,
      onSelect: () => setTheme(theme === 'system' ? 'light' : theme === 'light' ? 'dark' : 'system'),
    },
    { id: 'signout', label: t('nav.signOut'), icon: <Icon name="logout" size={14} />, danger: true, onSelect: () => void signOut() },
  ];

  return (
    <div className={`shell${rail ? ' nav-folded' : ''}`}>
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
        {rail ? (
          <>
            {/* Between 600 and 900px the rail is the layout, not a choice, and
                there is no room to unfold into. */}
            {!tablet && <RailButton icon="sidebar" label={t('nav.unfoldSidebar')} onClick={() => fold(false)} />}
            {canWrite && (
              <RailButton icon="plus" label={t('nav.newTask')} accent onClick={() => setAdding(true)} />
            )}

            {/* The same destinations the open sidebar lists, read from the same
                two sources, so a screen added to one cannot go missing from the
                other. What the rail drops is the words, the counts and the
                project tree's shape — a column of numbers does not fit in 36px
                and nesting cannot be drawn with icons. An unread count becomes
                a dot, which is the tab bar's answer to the same problem. */}
            <RailItem to="/" icon="home" label={t('nav.myWork')} />
            <RailItem to="/inbox" icon="inbox" label={t('nav.inbox')} dot={unread > 0} />
            <RailItem to="/search" icon="search" label={t('nav.search')} />
            {enabled(WORKSPACE_DESTINATIONS, has).map((item) => (
              <RailItem
                key={item.to} to={item.to} icon={item.icon} label={t(item.label)}
                dot={item.to === '/chat' && unreadMessages > 0}
              />
            ))}

            {projects.length > 1 && <RailItem to="/portfolio" icon="target" label={t('nav.portfolio')} />}
            {enabled(PLANNING_DESTINATIONS, has).map((item) => (
              <RailItem key={item.to} to={item.to} icon={item.icon} label={t(item.label)} />
            ))}

            {nested.length > 0 && <div className="my-1.5 h-px w-full bg-line" />}
            {/* Its own emoji rather than a generic folder, because that is what
                tells two projects apart once the names are gone. The fallback
                dot is the one the open sidebar uses. */}
            {nested.map(({ project }) => (
              <NavLink
                key={project.id} to={`/projects/${project.id}`} className={navRailItem}
                title={project.name} aria-label={project.name}
              >
                <span className="text-title leading-none">{project.icon ?? '•'}</span>
              </NavLink>
            ))}

            <div className="flex-1" />
            <div className="my-2 h-px w-full bg-line" />
            <MenuButton items={accountItems} className={navRailItem} title={user?.name ?? t('nav.account')}>
              <Avatar user={user ?? undefined} size={22} />
            </MenuButton>
          </>
        ) : (
          <>
            <div className="flex items-center gap-0.5">
              <MenuButton items={workspaceItems} className={navItem()} title={t('nav.switchWorkspace')}>
                <img src="/icon.svg" alt="" width={20} height={20} className="rounded-sm" />
                <span className="flex-1 min-w-0 truncate font-semibold">
                  {session?.workspaces.find((w) => w.id === workspaceId)?.name ?? t('app.name')}
                </span>
                <Icon name="chevronDown" size={14} />
              </MenuButton>
              <Button variant="ghost" size="iconSm" className="shrink-0" onClick={() => fold(true)} title={t('nav.foldSidebar')} aria-label={t('nav.foldSidebar')}>
                <Icon name="sidebar" size={16} />
              </Button>
            </div>

            {canWrite && (
              <Button variant="soft" size="lg" className="mx-1 mb-2.5 mt-1.5 justify-start gap-3 rounded-lg px-4 font-semibold" onClick={() => setAdding(true)}>
                <Icon name="plus" size={18} /> {t('nav.newTask')}
              </Button>
            )}

            <Item to="/" icon="home" count={myOpen}>{t('nav.myWork')}</Item>
            <Item to="/inbox" icon="inbox" count={unread}>{t('nav.inbox')}</Item>
            <Item to="/search" icon="search">{t('nav.search')}</Item>
            {/* From `lib/nav.ts`, which the More screen renders too — see the note
                there about the screens a phone could not reach. */}
            {enabled(WORKSPACE_DESTINATIONS, has).map((item) => (
              <Item key={item.to} to={item.to} icon={item.icon} count={item.to === '/chat' ? unreadMessages : undefined}>
                {t(item.label)}
              </Item>
            ))}

            {/* Above the projects, so a growing project list cannot push whole modules below the fold (UI-01). */}
            {projects.length > 1 && (
              <NavLink to="/portfolio" className={navItem()}>
                <Icon name="target" size={15} />
                <span className="flex-1 min-w-0 truncate">{t('nav.portfolio')}</span>
              </NavLink>
            )}
            {enabled(PLANNING_DESTINATIONS, has).map((item) => (
              <NavLink key={item.to} to={item.to} className={navItem()}>
                <Icon name={item.icon} size={15} />
                <span className="flex-1 min-w-0 truncate">{t(item.label)}</span>
              </NavLink>
            ))}

            <div className="nav-section">
              {t('nav.projects')}
              <Button variant="ghost" size="iconSm" onClick={() => navigate('/projects/new')} title={t('nav.newProject')}>
                <Icon name="plus" size={13} />
              </Button>
            </div>
            {nested.map(({ project, depth, hasChildren }) => (
              <ProjectRow
                key={project.id}
                project={project}
                depth={depth}
                hasChildren={hasChildren}
                collapsed={collapsed.has(project.id)}
                onToggle={() => toggleCollapsed(project.id)}
                canWrite={canWrite}
                dropping={dropTarget === project.id}
                onDragStart={() => setDragging(project.id)}
                onDragEnd={() => { setDragging(null); setDropTarget(null); }}
                onDragOver={() => setDropTarget(project.id)}
                onDrop={() => reparent(project.id)}
                onTaskDrop={(taskId) => { setDropTarget(null); refile(taskId, project.id); }}
                dragging={dragging === project.id}
              />
            ))}
            {/* The only way to say "no parent" with a pointer. A row is a project,
                so dropping onto one nests; this strip is the outdent, and it only
                appears while something is actually being dragged. */}
            {dragging && (
              <div
                className={`nav-root-drop${dropTarget === '' ? ' over' : ''}`}
                /* Projects only. "Move to the top" is a thing a project can be and
                   a task cannot — a task always belongs to one. */
                onDragOver={(event) => {
                  if (!isDrag(event, PROJECT_DRAG)) return;
                  event.preventDefault();
                  setDropTarget('');
                }}
                onDrop={(event) => {
                  if (!isDrag(event, PROJECT_DRAG)) return;
                  event.preventDefault();
                  reparent(null);
                }}
              >
                {t('nav.moveToTop')}
              </div>
            )}
            {!projects.length && (
              <button className={navItem()} onClick={() => navigate('/projects/new')}>
                <Icon name="plus" size={15} /> {t('nav.firstProject')}
              </button>
            )}

            <div className="flex-1 min-w-0" />
            <div className="my-2 h-px bg-line" />
            <MenuButton items={accountItems} className={navItem()}>
              <Avatar user={user ?? undefined} size={22} />
              <span className="flex-1 min-w-0 truncate">{user?.name ?? t('nav.account')}</span>
              <Icon name="dots" size={14} />
            </MenuButton>
          </>
        )}
      </aside>

      <div className="main">
        {/* A real landmark rather than a styled `div`. "Skip to content" and
            every screen reader's jump-to-main both need something to aim at,
            and `.main` was only ever a class name. */}
        <main className="content" id="content" tabIndex={-1}>{children}</main>
        {/*
          * The bar's own words, not the sidebar's.
          *
          * A column in a sidebar can afford "Meine Aufgaben"; a sixth of a
          * 390px phone cannot, and it wrapped to two lines — which stretched
          * every other item to match and left the labels sitting at different
          * heights. `nav.bar.*` are the short forms, so the constraint is
          * something a translator can see rather than something they discover.
          */}
        <nav className="tabbar" aria-label={t('nav.tabbar')}>
          {/* Each icon sits in a `tab-icon`: the pill that marks the current
              tab, Material's active indicator, drawn behind the icon rather
              than as a colour on the word. */}
          <NavLink to="/" end>
            <span className="tab-icon"><Icon name="home" size={20} /></span>
            <span className="tab-label">{t('nav.bar.myWork')}</span>
          </NavLink>
          <NavLink to="/inbox">
            <span className="tab-icon">
              <Icon name="inbox" size={20} />
              {/* Out of the flow, or it pushes the label down and this one item
                  stands a few pixels lower than the five beside it. */}
              {unread > 0 && <span className="badge-dot size-1.5 rounded-full bg-accent" />}
            </span>
            <span className="tab-label">{t('nav.bar.inbox')}</span>
          </NavLink>
          {/* Beside the inbox, because they are the two surfaces other people
              write to. It was behind "More" — the one part of this app that is
              answered in seconds, filed under the menu you open last, on the
              device most likely to be the only one somebody has. */}
          <NavLink to="/chat">
            <span className="tab-icon">
              <Icon name="chat" size={20} />
              {unreadMessages > 0 && <span className="badge-dot size-1.5 rounded-full bg-accent" />}
            </span>
            <span className="tab-label">{t('nav.bar.chat')}</span>
          </NavLink>
          {/*
            * In the bar, shaped like a floating action button, rather than
            * floating. A button over the content is what Material draws, and on
            * this app it would sit on the chat composer, the selection bar and
            * the messages at the foot of the screen — all three live exactly
            * where a FAB goes. Here it covers nothing.
            */}
          <button
            type="button" className="tab-add"
            onClick={() => setAdding(true)} aria-label={t('nav.newTask')}
            hidden={!canWrite}
          >
            <span className="grid h-10 w-12 place-items-center rounded-lg bg-accent-soft text-accent">
              <Icon name="plus" size={22} />
            </span>
          </button>
          <NavLink to="/search">
            <span className="tab-icon"><Icon name="search" size={20} /></span>
            <span className="tab-label">{t('nav.bar.search')}</span>
          </NavLink>
          <NavLink to="/more">
            <span className="tab-icon"><Icon name="menu" size={20} /></span>
            <span className="tab-label">{t('nav.bar.more')}</span>
          </NavLink>
        </nav>
      </div>

      {/* The board's own button always knew which project it was on. This one —
          the keyboard shortcut, the phone's +, the header button — did not, and
          fell back to whichever project was used last. It reads the address bar
          now, and still falls back to the last one from a screen that is not
          about a project. */}
      {adding && <QuickAdd projectId={activeProject} onClose={() => setAdding(false)} />}
      {palette && <CommandPalette onClose={() => setPalette(false)} />}
    </div>
  );
}

/**
 * One project in the sidebar.
 *
 * Three things a flat `NavLink` could not do, and all three are what the
 * complaint was about: fold a branch, drag a project under another, and reach
 * "new sub-project" without going through a settings page.
 *
 * The chevron sits in the same 16px slot whether or not there is anything to
 * fold, so a project with children and one without line up — a tree whose rows
 * shift sideways by the width of a chevron reads as two lists.
 */
function ProjectRow({
  project, depth, hasChildren, collapsed, onToggle, canWrite,
  dragging, dropping, onDragStart, onDragEnd, onDragOver, onDrop, onTaskDrop,
}: {
  project: { id: string; name: string; icon?: string | null; is_container?: number };
  depth: number;
  hasChildren: boolean;
  collapsed: boolean;
  onToggle: () => void;
  canWrite: boolean;
  dragging: boolean;
  dropping: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDragOver: () => void;
  onDrop: () => void;
  /** A task was let go over this row. */
  onTaskDrop: (taskId: string) => void;
}) {
  const t = useT();
  const navigate = useNavigate();

  return (
    <div
      className={`nav-project${dropping ? ' drop-into' : ''}${dragging ? ' dragging' : ''}`}
      style={{ paddingInlineStart: depth * 13 }}
      draggable={canWrite}
      onDragStart={(event) => {
        startDrag(event, PROJECT_DRAG, project.id);
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      /* Two kinds of thing can land here and they mean different things, so the
         row says which it will take before it takes it: `preventDefault` is
         what turns the cursor into a drop cursor, and skipping it is the only
         way to say no. A container holds projects, not tasks, and the row is
         allowed to refuse a task on that ground alone. */
      onDragOver={(event) => {
        if (isDrag(event, TASK_DRAG)) {
          if (!canWrite || project.is_container) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          onDragOver();
          return;
        }
        if (!isDrag(event, PROJECT_DRAG)) return;
        event.preventDefault();
        onDragOver();
      }}
      onDrop={(event) => {
        if (isDrag(event, TASK_DRAG)) {
          event.preventDefault();
          onTaskDrop(idFrom(event, TASK_DRAG));
          return;
        }
        if (!isDrag(event, PROJECT_DRAG)) return;
        event.preventDefault();
        onDrop();
      }}
    >
      {hasChildren ? (
        <button
          type="button"
          className="nav-twist"
          onClick={onToggle}
          aria-expanded={!collapsed}
          aria-label={collapsed ? t('nav.expand', { name: project.name }) : t('nav.collapse', { name: project.name })}
        >
          <Icon name={collapsed ? 'chevronRight' : 'chevronDown'} size={13} />
        </button>
      ) : (
        <span className="nav-twist" aria-hidden="true" />
      )}

      <NavLink to={`/projects/${project.id}`} className={navItem()}>
        <span style={{ width: 16, textAlign: 'center' }}>{project.icon ?? '•'}</span>
        <span className="flex-1 min-w-0 truncate">{project.name}</span>
      </NavLink>

      {canWrite && (
        <MenuButton
          className="nav-project-menu"
          variant="ghost"
          size="iconSm"
          label={t('common.moreActions')}
          items={[
            {
              id: 'sub',
              label: t('project.newSub'),
              icon: <Icon name="plus" size={13} />,
              onSelect: () => navigate(`/projects/new?parent=${project.id}`),
            },
            {
              id: 'settings',
              label: t('nav.projectSettings'),
              icon: <Icon name="settings" size={13} />,
              onSelect: () => navigate(`/projects/${project.id}?tab=settings`),
            },
          ]}
        >
          <Icon name="dots" size={13} />
        </MenuButton>
      )}
    </div>
  );
}
