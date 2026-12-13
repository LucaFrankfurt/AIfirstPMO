import { Component, Suspense, lazy, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { AppShell } from './AppShell';
import { AreaScreen, More } from './Areas';
import { TaskDetail } from './modules/work/TaskDetail';
import { Empty } from './kernel/design-system/ui/empty';
import { Sheet } from './kernel/design-system/ui/sheet';
import { ToastHost } from './kernel/design-system/ui/toast';
import { RuleHost } from './modules/automation/host';
import { PersonCards } from './kernel/identity/person-card';
import { Button } from './kernel/design-system/ui/button';
import { WelcomeTour } from './modules/guide/tour';
import { AcceptInvite, Login } from './kernel/identity/routes/Login';
import { ServerPicker } from './kernel/identity/routes/ServerPicker';
import { needsServer } from './kernel/sync/server';
import { Portfolio } from './modules/planning/portfolio';
import { Planner } from './modules/planning/planner';
import { Inbox, MyWork } from './modules/work/routes/personal';
import { AllWork } from './modules/work/routes/all-work';
import { Search } from './kernel/search/routes/search';
import { ProjectList, ProjectNew, ProjectPage } from './modules/planning/routes/projects';
import { CyclePage } from './modules/planning/routes/cycle';
import { ModulePage } from './modules/planning/routes/module';
import { PageDetail, PageFromLink, PagesIndex } from './modules/pages/routes/pages';
import { Chat } from './modules/chat/routes/chat';
import { Teams } from './modules/work/routes/teams';
import { ReviewAssignHost } from './modules/testing/testing-parts';

/**
 * The screens that are not in the first load.
 *
 * Two kinds, and the line between them is deliberate. Four are behind a
 * workspace switch — a workspace with budgets off has no link to budgets on
 * either navigation, and used to download all 2 234 lines of them anyway. The
 * other two are simply never open when the app starts: nobody boots into the
 * manual or into settings, and between them they are another 2 568 lines.
 *
 * Everything else stays eager on purpose. A screen somebody reaches several
 * times an hour — the board, chat, a page, the search box — must not spend a
 * frame on a spinner to save bytes on a file they were always going to need.
 */
const TimesheetPage = lazy(() => import('./modules/time/routes/timesheet').then((m) => ({ default: m.TimesheetPage })));
const DesignCatalog = lazy(() => import('./kernel/design-system/routes/catalog').then((m) => ({ default: m.DesignCatalog })));
const Dashboard = lazy(() => import('./kernel/dashboard/routes/dashboard').then((m) => ({ default: m.Dashboard })));
const Infrastructure = lazy(() => import('./modules/infrastructure/routes/infrastructure').then((m) => ({ default: m.Infrastructure })));
const MailScreen = lazy(() => import('./modules/mail/routes/mail').then((m) => ({ default: m.MailScreen })));
const SupportInbox = lazy(() => import('./modules/support/routes/support').then((m) => ({ default: m.SupportInbox })));
const SecretsIndex = lazy(() => import('./modules/secrets/routes/secrets').then((m) => ({ default: m.SecretsIndex })));
const KpiIndex = lazy(() => import('./modules/kpis/routes/kpis').then((m) => ({ default: m.KpiIndex })));
const KpiDetail = lazy(() => import('./modules/kpis/routes/kpis').then((m) => ({ default: m.KpiDetail })));
const DecisionIndex = lazy(() => import('./modules/decisions/routes/decisions').then((m) => ({ default: m.DecisionIndex })));
const DecisionDetail = lazy(() => import('./modules/decisions/routes/decisions').then((m) => ({ default: m.DecisionDetail })));
const MeetingIndex = lazy(() => import('./modules/meetings/routes/meetings').then((m) => ({ default: m.MeetingIndex })));
const MeetingDetail = lazy(() => import('./modules/meetings/routes/meetings').then((m) => ({ default: m.MeetingDetail })));
const IncidentIndex = lazy(() => import('./modules/incidents/routes/incidents').then((m) => ({ default: m.IncidentIndex })));
const IncidentDetail = lazy(() => import('./modules/incidents/routes/incidents').then((m) => ({ default: m.IncidentDetail })));
const TestingIndex = lazy(() => import('./modules/testing/routes/testing').then((m) => ({ default: m.TestingIndex })));
const TestingDetail = lazy(() => import('./modules/testing/routes/testing').then((m) => ({ default: m.TestingDetail })));
const BudgetIndex = lazy(() => import('./modules/budgets/routes/budgets').then((m) => ({ default: m.BudgetIndex })));
const BudgetDetail = lazy(() => import('./modules/budgets/routes/budgets').then((m) => ({ default: m.BudgetDetail })));
const ProductIndex = lazy(() => import('./modules/products/routes/products').then((m) => ({ default: m.ProductIndex })));
const ProductDetail = lazy(() => import('./modules/products/routes/products').then((m) => ({ default: m.ProductDetail })));
const RoadmapPage = lazy(() => import('./modules/products/routes/products').then((m) => ({ default: m.RoadmapPage })));
// Tidying up is a screen somebody opens when they have decided to tidy up, and
// not otherwise — the one page in the wiki that is lazy by the rule above.
const PagesTidy = lazy(() => import('./modules/pages/routes/tidy').then((m) => ({ default: m.PagesTidy })));
const KnowledgeWidget = lazy(() => import('./modules/pages/routes/knowledge-widget').then((m) => ({ default: m.KnowledgeWidget })));
const PagesKnowledge = lazy(() => import('./modules/pages/routes/knowledge').then((m) => ({ default: m.PagesKnowledge })));
const PagesFiles = lazy(() => import('./modules/pages/routes/files').then((m) => ({ default: m.PagesFiles })));
const Help = lazy(() => import('./modules/guide/routes/help').then((m) => ({ default: m.Help })));
const Settings = lazy(() => import('./modules/operations/routes/settings').then((m) => ({ default: m.Settings })));
import { backgroundOf, ShownTask, stackDepth, useOpenTask, useTaskRef } from './kernel/design-system/navigation';
import { useFeatures, useSession } from './kernel/identity/session';
import { useI18n, useT, type Locale, type TranslationKey } from './kernel/i18n/i18n';
import { warmFrame } from './modules/pages/frame';

/** Tasks are addressable, so a link into a task opens it over the last screen. */
function TaskRoute() {
  const { id = '' } = useParams();
  const taskId = useTaskRef(id);
  const navigate = useNavigate();
  const location = useLocation();
  const openTask = useOpenTask();
  const t = useT();
  const close = () => {
    // Went straight to the link: there is nothing to go back to.
    // Otherwise pop the whole stack — a sub-task opened from a task is a second
    // history entry, and closing should not make somebody dismiss the sheet
    // they came from as well. Browser Back still walks them one at a time.
    if (backgroundOf(location)) navigate(-stackDepth(location));
    else navigate('/', { replace: true });
  };
  return (
    <ScreenBoundary screen={id} sheet={close} {...failure(t)}>
      <TaskDetail
        taskId={taskId} onClose={close} onOpen={openTask}
        onStep={(next) => navigate(`/t/${next}`, { replace: true, state: { ...location.state as object, reply: undefined } })}
        reply={!!(location.state as { reply?: boolean } | null)?.reply}
      />
    </ScreenBoundary>
  );
}

function Boot() {
  return (
    <div className="auth">
      <div className="flex flex-col gap-3.5" style={{ alignItems: 'center' }}>
        <img src="/icon.svg" width={46} height={46} alt="" className="rounded" />
        <div className="skeleton" style={{ width: 160, height: 10 }} />
      </div>
    </div>
  );
}

/**
 * Whether an error is a screen's code failing to arrive, rather than failing.
 *
 * The messages are the browsers' own for a dynamic import that did not load —
 * Chromium, Safari and Firefox spell it three ways — plus the bundlers'
 * `ChunkLoadError`. Anything else is a bug in a screen, and saying "the
 * network got in the way" about a bug sends the reader to look at their wifi.
 */
const isChunkError = (error: unknown): boolean =>
  /dynamically imported module|Importing a module script failed|error loading dynamically imported|ChunkLoadError|Loading chunk/i
    .test(error instanceof Error ? `${error.name} ${error.message}` : String(error));

/**
 * What a screen that could not be shown looks like.
 *
 * Splitting the optional screens out of the bundle bought a smaller first load
 * and one new way to fail: a chunk can be missing. Two ways, really — the
 * network went away before the idle warm-up reached it, or a deploy replaced
 * the file whose fingerprinted name this tab still remembers. The second is the
 * common one and reloading genuinely fixes it, which is why the button says so
 * rather than apologising.
 *
 * It catches every other render error too, because it is the only boundary
 * around the screens, and it used to describe all of them as a chunk that did
 * not arrive. The first one it caught that was not — a meeting whose rows this
 * device had synced before a column existed — read as a network problem, and
 * stayed on screen through every link in the sidebar, because nothing ever
 * cleared it: `failed` was set once and the boundary outlives the route. So
 * the two are told apart, and moving to another screen tries again; one broken
 * screen should cost that screen, not the whole app until a reload.
 *
 * A class because that is the only thing React lets catch a render error, and
 * `Empty` does the actual talking so it looks like every other empty screen.
 */
export class ScreenBoundary extends Component<
  {
    children: ReactNode; screen: string; copy: { missing: [string, string]; broken: [string, string] }; retry: string;
    /** Draw the failure as a sheet, for what sits over a screen; closing it calls this. */
    sheet?: () => void;
  },
  { failed: false | 'missing' | 'broken' | 'closed' }
> {
  state: { failed: false | 'missing' | 'broken' | 'closed' } = { failed: false };

  static getDerivedStateFromError(error: unknown) {
    return { failed: isChunkError(error) ? 'missing' as const : 'broken' as const };
  }

  componentDidUpdate(previous: { screen: string }) {
    if (this.state.failed && previous.screen !== this.props.screen) this.setState({ failed: false });
  }

  render() {
    const { failed } = this.state;
    if (!failed) return this.props.children;
    if (failed === 'closed') return null;
    const [title, hint] = this.props.copy[failed];
    const empty = (
      <Empty
        icon={failed === 'missing' ? 'offline' : 'incident'}
        title={title}
        hint={hint}
        action={<Button onClick={() => window.location.reload()}>{this.props.retry}</Button>}
      />
    );
    const { sheet } = this.props;
    if (!sheet) return empty;
    return <Sheet onClose={() => { this.setState({ failed: 'closed' }); sheet(); }}>{empty}</Sheet>;
  }
}

/** What a `ScreenBoundary` says, in the reader's words. */
export const failure = (t: (key: TranslationKey) => string, broken: TranslationKey = 'misc.screenFailedHint') => ({
  copy: {
    missing: [t('misc.screenUnavailableTitle'), t('misc.screenUnavailableHint')] as [string, string],
    broken: [t('misc.screenFailedTitle'), t(broken)] as [string, string],
  },
  retry: t('misc.reload'),
});

export default function App() {
  const { t, adoptLocale } = useI18n();
  /*
   * Asked before anything reaches for the API, because until an address is
   * known a relative `/api/…` addresses the app's own bundle: the session
   * lookup would 404 against itself and the app would show a sign-in form for
   * a server it has never heard of. A browser is never in this state — its
   * origin is the page it came from — so this is dead weight there and the
   * condition says so.
   */
  const [askingForServer, setAskingForServer] = useState(needsServer());
  const { ready, session, workspaceId } = useSession();
  const has = useFeatures();
  const location = useLocation();
  const background = backgroundOf(location);
  // Which task is open, for the list behind it: its row says so, and the next
  // one pressed takes its place (`useOpenTask`).
  const shownRef = /^\/t\/([^/]+)$/.exec(location.pathname)?.[1] ?? '';
  const shownId = useTaskRef(decodeURIComponent(shownRef));
  const shownTask = useMemo(() => (shownId ? { id: shownId, location } : null), [shownId, location]);

  useEffect(() => {
    if ('serviceWorker' in navigator && import.meta.env.PROD) {
      navigator.serviceWorker.register('/sw.js').catch(() => undefined);
      // The one file the service worker is never asked for: see `warmFrame`.
      warmFrame();
    }
  }, []);

  /**
   * Fetch the screens that were kept out of the first load, once there is
   * nothing better for the browser to do.
   *
   * Without this, splitting them would have quietly cost the thing this app is
   * built around: the service worker caches `/assets/` on first request, so a
   * chunk nobody has opened yet is a chunk that is not on the device — and
   * opening Settings on a train would have found nothing to load. Warming them
   * in the idle callback keeps both halves: they are off the critical path, and
   * they are on disk a second or two later.
   *
   * Narrowed by the same switches the navigation uses, because a workspace with
   * budgets off has no way to reach that screen and no reason to hold it.
   */
  useEffect(() => {
    if (!session || !workspaceId) return undefined;
    const warm = () => {
      const fetchQuietly = (load: () => Promise<unknown>) => void load().catch(() => undefined);
      fetchQuietly(() => import('./modules/guide/routes/help'));
      fetchQuietly(() => import('./modules/operations/routes/settings'));
      if (has('time')) fetchQuietly(() => import('./modules/time/routes/timesheet'));
      if (has('infrastructure')) fetchQuietly(() => import('./modules/infrastructure/routes/infrastructure'));
      if (has('mail')) fetchQuietly(() => import('./modules/mail/routes/mail'));
      if (has('support')) fetchQuietly(() => import('./modules/support/routes/support'));
      if (has('kpi')) fetchQuietly(() => import('./modules/kpis/routes/kpis'));
      if (has('decisions')) fetchQuietly(() => import('./modules/decisions/routes/decisions'));
      if (has('meetings')) fetchQuietly(() => import('./modules/meetings/routes/meetings'));
      if (has('secrets')) fetchQuietly(() => import('./modules/secrets/routes/secrets'));
      if (has('budget')) fetchQuietly(() => import('./modules/budgets/routes/budgets'));
      if (has('products')) fetchQuietly(() => import('./modules/products/routes/products'));
      if (has('testing')) fetchQuietly(() => import('./modules/testing/routes/testing'));
    };
    const idle = window.requestIdleCallback;
    if (idle) {
      const handle = idle(warm, { timeout: 5000 });
      return () => window.cancelIdleCallback?.(handle);
    }
    const timer = window.setTimeout(warm, 2000);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `has` is a fresh closure each render
  }, [session, workspaceId]);

  // A device that has never been told otherwise follows the account's language,
  // so signing in on a new phone does not land in the wrong one.
  const accountLocale = session?.user?.locale;
  useEffect(() => {
    if (accountLocale) adoptLocale(accountLocale as Locale);
  }, [accountLocale, adoptLocale]);

  // Before `ready`: the session lookup this waits on is the request that would
  // go to the wrong place.
  if (askingForServer) return <ServerPicker onReady={() => setAskingForServer(false)} />;

  if (!ready) return <Boot />;

  if (!session) {
    return (
      <ToastHost>
        <Routes>
          <Route path="/invite/:code" element={<Login />} />
          <Route path="*" element={<Login />} />
        </Routes>
      </ToastHost>
    );
  }

  // An invite is accepted on a screen of its own rather than inside the app
  // shell: the workspace it is about is not the one open behind it, so the
  // sidebar beside it would be pointing at the wrong place — and an account
  // with no workspace at all still has to be able to join one.
  if (location.pathname.startsWith('/invite/')) {
    return (
      <ToastHost>
        <Routes>
          <Route path="/invite/:code" element={<AcceptInvite />} />
        </Routes>
      </ToastHost>
    );
  }

  if (!workspaceId) {
    return (
      <ToastHost>
        <Empty icon="stack" title={t('misc.noWorkspaceTitle')} hint={t('misc.noWorkspaceHint')} />
      </ToastHost>
    );
  }

  return (
    <ToastHost>
      <RuleHost />
      <ShownTask.Provider value={shownTask}>
      <AppShell
        beside={(
          // The task, in its own switch so it can stand beside any screen or
          // over it (`ui/pane.tsx` decides). The catch-all is the "nothing
          // here, on purpose" — without it every location that is not a task
          // logs a warning about matching nothing.
          <Routes>
            <Route path="/t/:id" element={<TaskRoute />} />
            <Route path="*" element={null} />
          </Routes>
        )}
      >
        {/* The sheet renders over the screen recorded in the router state, so
            the page behind it never flickers or falls back to a 404. */}
        <ScreenBoundary screen={(background ?? location).pathname} {...failure(t)}>
        <Suspense fallback={<Boot />}>
        <Routes location={background ?? location}>
          <Route path="/" element={<MyWork />} />
          <Route path="/work" element={<AllWork />} />
          <Route path="/inbox" element={<Inbox />} />
          <Route path="/search" element={<Search />} />
          <Route path="/more" element={<More />} />
          <Route path="/area/:area" element={<AreaScreen />} />
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/portfolio" element={<Portfolio />} />
          <Route path="/planner" element={<Planner />} />
          <Route path="/projects" element={<ProjectList />} />
          <Route path="/projects/new" element={<ProjectNew />} />
          <Route path="/projects/:id" element={<ProjectPage />} />
          <Route path="/cycles/:id" element={<CyclePage />} />
          <Route path="/modules/:id" element={<ModulePage />} />
          <Route path="/chat" element={<Chat />} />
          <Route path="/chat/:id" element={<Chat />} />
          <Route path="/timesheet" element={<TimesheetPage />} />
          <Route path="/infrastructure" element={<Infrastructure />} />
          <Route path="/mail" element={<MailScreen />} />
          <Route path="/support" element={<SupportInbox />} />
          <Route path="/support/:id" element={<SupportInbox />} />
          <Route path="/secrets" element={<SecretsIndex />} />
          <Route path="/kpis" element={<KpiIndex />} />
          <Route path="/kpis/:id" element={<KpiDetail />} />
          <Route path="/decisions" element={<DecisionIndex />} />
          <Route path="/decisions/:id" element={<DecisionDetail />} />
          <Route path="/meetings" element={<MeetingIndex />} />
          <Route path="/meetings/:id" element={<MeetingDetail />} />
          <Route path="/incidents" element={<IncidentIndex />} />
          <Route path="/incidents/:id" element={<IncidentDetail />} />
          <Route path="/testing" element={<TestingIndex />} />
          <Route path="/testing/:id" element={<TestingDetail />} />
          <Route path="/budgets" element={<BudgetIndex />} />
          <Route path="/budgets/:id" element={<BudgetDetail />} />
          <Route path="/products" element={<ProductIndex />} />
          <Route path="/products/:id" element={<ProductDetail />} />
          <Route path="/roadmap" element={<RoadmapPage />} />
          {/* A topic's own address: it is on the roadmap and not in the
              catalogue, so its screen is under the one it belongs to. The same
              component as a product's, which knows which it is holding. */}
          <Route path="/roadmap/:id" element={<ProductDetail />} />
          <Route path="/pages" element={<PagesIndex />} />
          {/* Above `:id` in the file for a reader; the router ranks the literal
              segment higher either way. This is where a link to a page nobody
              has written yet lands. */}
          <Route path="/pages/new" element={<PageFromLink />} />
          <Route path="/pages/tidy" element={<PagesTidy />} />
          <Route path="/pages/knowledge" element={<PagesKnowledge />} />
          <Route path="/pages/knowledge/:id" element={<KnowledgeWidget />} />
          <Route path="/pages/files" element={<PagesFiles />} />
          <Route path="/pages/:id" element={<PageDetail />} />
          <Route path="/teams" element={<Teams />} />
          <Route path="/guide" element={<Help />} />
          <Route path="/design" element={<DesignCatalog />} />
          <Route path="/settings/*" element={<Settings />} />
          <Route path="/t/:id" element={<MyWork />} />
          <Route path="*" element={<Empty icon="search" title={t('misc.pageNotFound')} />} />
        </Routes>
        </Suspense>
        </ScreenBoundary>
      </AppShell>
      </ShownTask.Provider>
      <ScreenBoundary screen="tour" sheet={() => undefined} {...failure(t)}>
        <WelcomeTour />
      </ScreenBoundary>
      {/* Who a name is, wherever one is drawn: a mention, a line's owner, a
          comment's author. One listener for the app — see `person-card.tsx`. */}
      <PersonCards />
      <ReviewAssignHost />
    </ToastHost>
  );
}
