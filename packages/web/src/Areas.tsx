/**
 * What is in an area, drawn once and shown in three places.
 *
 * The panel beside the rail on a wide window, the same panel opened from the
 * rail on a narrower one, and a screen of its own on a phone, where an area is
 * a button in the bottom bar. All three are `AreaPlaces`, so an area cannot
 * offer something in one of them that it leaves out of another — which is the
 * mistake `kernel/design-system/nav.ts` exists because of.
 *
 * Shell, like `AppShell.tsx`: it puts work, chat and the guide next to each
 * other, which nothing further in is allowed to do.
 */
import { useParams, Link, Navigate, NavLink } from 'react-router-dom';
import { isDoneGroup } from '@kolibri/shared';
import { byId, list, useQuery } from './kernel/sync/store';
import { useCanWrite, useFeatures, useMe, useSession } from './kernel/identity/session';
import { useT } from './kernel/i18n/i18n';
import { Header, THEME_KEY, useTheme } from './kernel/design-system/chrome';
import { useActiveProject } from './kernel/design-system/active-project';
import { useOpenTask } from './kernel/design-system/navigation';
import { AREAS, DESTINATIONS, enabled, type Area, type AreaId, type Destination } from './kernel/design-system/nav';
import { cn } from './kernel/design-system/cn';
import { Avatar } from './kernel/design-system/ui/avatar';
import { Button } from './kernel/design-system/ui/button';
import { Icon } from './kernel/design-system/ui/icon';
import { navCount, navItem } from './kernel/design-system/ui/nav';
import { pageBody } from './kernel/design-system/ui/page';
import { useRecents } from './kernel/search/recents';
import { ChatList } from './modules/chat/chat-list';
import { useUnreadMessages } from './modules/chat/unread';
import { SetupChecklist } from './modules/guide/tour';
import { PhoneTools } from './modules/work/new-task';
import { ProjectTree } from './modules/work/project-tree';
import { SavedViewLinks } from './modules/work/saved-views';

/** How many of the last places the Today panel lists. */
const RECENT = 6;

/** Every place this workspace has, which is every place any navigation may show. */
export function usePlaces(): Destination[] {
  const has = useFeatures();
  const { workspaceId } = useSession();
  const projects = useQuery(
    () => list('project', (row) => row.workspace_id === workspaceId && !row.archived).length,
    [workspaceId],
  );
  return enabled(DESTINATIONS, has, projects);
}

/** The areas with something in them. A workspace with every business module off has four. */
export function useAreas(): Area[] {
  const places = usePlaces();
  return AREAS.filter((area) => places.some((place) => place.area === area.id));
}

/** What is waiting, by the place it is waiting in. */
export function useWaiting(): Record<string, number> {
  const me = useMe();
  const messages = useUnreadMessages(me);
  const inbox = useQuery(() => list('notification', (row) => row.user_id === me && !row.read_at && !row.archived_at).length, [me]);
  return { '/inbox': inbox, '/chat': messages };
}

const Place = ({ to, icon, label, count }: { to: string; icon: string; label: string; count?: number }) => (
  <NavLink to={to} className={navItem()} end={to === '/' || to === '/chat'}>
    <Icon name={icon} size={17} />
    <span className="flex-1 min-w-0 truncate">{label}</span>
    {count ? <span className={navCount}>{count}</span> : null}
  </NavLink>
);

/** The places of one area, and what that area adds to them. */
export function AreaPlaces({ area }: { area: AreaId }) {
  const t = useT();
  const me = useMe();
  const places = usePlaces().filter((place) => place.area === area);
  const waiting = useWaiting();
  // Open ones only: it was every task ever assigned, finished included, so
  // the number beside "My work" went up when somebody finished something.
  const mine = useQuery(
    () => list('task', (task) => !task.archived && (task.assignees ?? []).includes(me)
      && !isDoneGroup(byId('state', task.state_id)?.group_key)).length,
    [me],
  );
  const project = useActiveProject();

  return (
    <>
      {places.map((place) => (
        <Place
          key={place.to} to={place.to} icon={place.icon} label={t(place.label)}
          count={place.to === '/' ? mine : waiting[place.to]}
        />
      ))}
      {area === 'today' && <><SavedViewLinks /><Recents /></>}
      {area === 'talk' && <ChatList />}
      {area === 'projects' && <><ProjectTree />{project && <SavedViewLinks projectId={project} />}</>}
    </>
  );
}

function Recents() {
  const t = useT();
  const { workspaceId } = useSession();
  const recents = useRecents(workspaceId, RECENT);
  const openTask = useOpenTask();
  if (!recents.length) return null;
  return (
    <>
      <div className="nav-section">{t('nav.recent')}</div>
      {recents.map((item) => (
        // A task opens over the screen this list stands beside and takes the
        // place of one already open, the way it does from every other list; the
        // rest are screens, and a key held down means a new tab for both.
        <Link
          key={item.key} className={navItem()} to={item.to} title={item.label}
          onClick={(event) => {
            if (!item.to.startsWith('/t/') || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            openTask({ id: item.to.slice('/t/'.length) });
          }}
        >
          <Icon name={item.icon} size={17} />
          <span className="flex-1 min-w-0 truncate">{item.label}</span>
        </Link>
      ))}
    </>
  );
}

/* ----------------------------------------------------------------- phone */

/** Rows a thumb can hit; the panel's are sized for a pointer. */
const touchRows = 'flex flex-col gap-0.5 [&_a]:min-h-[46px] [&_a]:text-title [&_.chat-list>button]:min-h-[46px] [&_.chat-list>button]:text-title [&_.nav-section]:text-label';

/**
 * An area on a phone: what the panel shows, as a screen.
 *
 * It replaced one "More" screen that held everything the bottom bar had no room
 * for — nineteen links and every project in one scroll, on the device where a
 * long list costs most.
 */
export function AreaScreen() {
  const t = useT();
  const { area: id } = useParams();
  const area = AREAS.find((one) => one.id === id);
  if (!area) return <Navigate to="/" replace />;
  return (
    <>
      <Header title={t(area.label)}><PhoneTools /></Header>
      <div className={pageBody}>
        <div className={touchRows}><AreaPlaces area={area.id} /></div>
      </div>
    </>
  );
}

/**
 * The person's own corner on a phone: what the rail keeps behind their face.
 *
 * The Today area's other places are here as well. Its button in the bottom bar
 * goes straight to the day, which is what it is pressed for, so its list needs
 * somewhere else to stand.
 */
export function More() {
  const t = useT();
  const { session, workspaceId, setWorkspace, signOut, user } = useSession();
  const [theme, setTheme] = useTheme();
  const canWrite = useCanWrite();

  return (
    <>
      <Header title={t('nav.account')} />
      <div className={pageBody}>
        <div className="flex items-center gap-3 mb-4 px-2.5">
          <Avatar user={user ?? undefined} size={40} />
          <div className="flex-1 min-w-0">
            <strong>{user?.name}</strong>
            <div className="text-muted text-label truncate">{user?.email}</div>
          </div>
        </div>

        <SetupChecklist />

        {/* Links rather than buttons that navigate: a long-press to open in a
            new tab is a thing people do, and it also means "can a phone reach
            this?" is a question about hrefs that a test can ask. */}
        <div className={touchRows}>
          <AreaPlaces area="today" />
          <div className="nav-section">{t('nav.settings')}</div>
          {canWrite && <Link className={navItem()} to="/projects/new"><Icon name="plus" size={17} /> {t('nav.newProject')}</Link>}
          <Link className={navItem()} to="/settings"><Icon name="settings" size={17} /> {t('nav.settings')}</Link>
          {/* The way back from a delete, one tap from here rather than three (UX-04). */}
          <Link className={navItem()} to="/settings?tab=data"><Icon name="trash" size={17} /> {t('trash.title')}</Link>
          <button className={`${navItem()} min-h-[46px] text-title`} onClick={() => setTheme(nextTheme(theme))}>
            <Icon name="theme" size={17} /> {t('nav.theme', { theme: t(THEME_KEY[theme]) })}
          </button>
        </div>

        {(session?.workspaces.length ?? 0) > 1 && (
          <div className="flex flex-col gap-0.5">
            <div className="nav-section text-label">{t('nav.workspaces')}</div>
            {session?.workspaces.map((workspace) => (
              <button
                key={workspace.id}
                className={cn(navItem({ active: workspace.id === workspaceId }), 'min-h-[46px] text-title')}
                onClick={() => setWorkspace(workspace.id)}
              >
                {workspace.name}
              </button>
            ))}
          </div>
        )}

        <Button variant="danger" className="mt-5" onClick={() => void signOut()}>
          <Icon name="logout" size={15} /> {t('nav.signOut')}
        </Button>
      </div>
    </>
  );
}

/** Follow the device, then light, then dark, then around again. */
export const nextTheme = (theme: 'system' | 'light' | 'dark'): 'system' | 'light' | 'dark' =>
  (theme === 'system' ? 'light' : theme === 'light' ? 'dark' : 'system');
