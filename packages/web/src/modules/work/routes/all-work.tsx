/**
 * All work: every open task of every project somebody can open, and the lists
 * to clean up from.
 *
 * The app had two places for tasks, one project and one's own. "What is lying
 * around that nobody is on" was therefore a question for each project in turn,
 * and in practice for nobody. Here it is one list with the tools a project has
 * — views, filters, grouping, saved views, the bar for many at once — and the
 * five questions a clean-up starts with as tabs, each with its number.
 *
 * A tab *sets the filter* and is nothing besides: what it asks stands in the
 * box, can be narrowed there and saved as a view. So a tab is lit while the
 * list still asks what it asks, whatever has been added to it since.
 *
 * The address can say what to show, because the ways in are links: a tile on
 * the dashboard (`?list=stuck`), "Show all" on My work (`?q=…`, the filter as
 * text), a saved view in the panel (`?view=`).
 */
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { isWorkList, WORK_LISTS, workList, type WorkList } from '@kolibri/shared';
import { Header } from '../../../kernel/design-system/chrome';
import { today } from '../../../kernel/design-system/format';
import { useMinute } from '../../../kernel/design-system/minute';
import { useOpenTask } from '../../../kernel/design-system/navigation';
import { useSelection } from '../../../kernel/design-system/selection';
import { useTabStrip } from '../../../kernel/design-system/tab-strip';
import { Empty } from '../../../kernel/design-system/ui/empty';
import { TabButton, TabList } from '../../../kernel/design-system/ui/tabs';
import { useMe, useSession } from '../../../kernel/identity/session';
import { useT, type TranslationKey } from '../../../kernel/i18n/i18n';
import { readQuery } from '../../../kernel/search/search-query';
import { useFacetOptions, useVocabulary } from '../../../kernel/search/search-box';
import { useQuery } from '../../../kernel/sync/store';
import { NewTaskButton, PhoneTools } from '../new-task';
import { SelectionBar } from '../selection-bar';
import { DEFAULT_VIEW, type ViewConfig } from '../task-parts';
import { TaskViews, useVisibleTasks, ViewControls } from '../views';
import { asks, visibleTasks, workOf } from '../visible';

const NAME: Record<WorkList, TranslationKey> = {
  unassigned: 'task.unassigned', stuck: 'work.stuck', blocked: 'work.blocked', review: 'work.review', overdue: 'work.overdue',
};
/** An empty one is good news, and says which. */
const NONE: Record<WorkList, TranslationKey> = {
  unassigned: 'work.noneUnassigned', stuck: 'work.noneStuck', blocked: 'work.noneBlocked',
  review: 'work.noneReview', overdue: 'work.noneOverdue',
};

/** Under their projects, and in each the ones that have lain there longest first: this is where somebody clears up. */
const START: ViewConfig = { ...DEFAULT_VIEW, groupBy: 'project', orderBy: 'quiet', showDone: false };

/**
 * What this device last looked at here, the way a project's screen keeps it:
 * somebody who switched to the table and came back tomorrow meant it.
 */
const KEPT = 'kolibri.view.work';
const kept = (): ViewConfig => {
  try {
    return { ...START, ...JSON.parse(localStorage.getItem(KEPT) ?? '{}') };
  } catch {
    return START;
  }
};

export function AllWork() {
  const minute = useMinute(); // what is stuck, and past midnight what is late, changes on its own — `design-system/minute.ts`
  const t = useT();
  const me = useMe();
  const openTask = useOpenTask();
  const { workspaceId } = useSession();
  const [params, setParams] = useSearchParams();
  const selection = useSelection();
  const options = useFacetOptions();
  const vocabulary = useVocabulary();

  /**
   * What the address asks for, or nothing — with a project where a tile was
   * narrowed to one. Every one of these is a list of open work, so finished
   * tasks go out of it even where this device last showed them: a tile that
   * says three opened a list of forty.
   */
  const asked = (): Pick<ViewConfig, 'filters' | 'showDone'> | undefined => {
    const one = params.get('list');
    const text = params.get('q');
    const project = params.get('project');
    if (!isWorkList(one) && !text && !project) return undefined;
    return {
      filters: {
        ...(isWorkList(one) ? workList(one) : text ? readQuery(text, options, vocabulary).filters : {}),
        ...(project ? { project: [project] } : {}),
      },
      showDone: false,
    };
  };
  const [view, show] = useState<ViewConfig>(() => ({ ...kept(), ...asked() }));
  const keep = (next: ViewConfig) => {
    show(next);
    try { localStorage.setItem(KEPT, JSON.stringify(next)); } catch { /* private window: it lasts as long as the tab */ }
  };
  /**
   * What the reader changes is theirs, and the address no longer says what is
   * on the screen. Left standing, `?list=overdue` won over it on every reload
   * and on every way back, and took away what had been added to the tab.
   */
  const setView = (next: ViewConfig) => {
    keep(next);
    if (!asked() || (next.filters === view.filters && next.showDone === view.showDone)) return;
    setParams((now) => { for (const key of ['list', 'q', 'project']) now.delete(key); return now; }, { replace: true });
  };
  const link = params.toString();
  useEffect(() => {
    const wanted = asked();
    if (wanted) show((now) => ({ ...now, ...wanted }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per link: what is changed on the screen afterwards is the reader's
  }, [link, me]);

  const all = useQuery(() => workOf(workspaceId), [workspaceId]);
  const named = view.filters.project;
  const visible = useVisibleTasks(useQuery(() => workOf(workspaceId, named), [workspaceId, named]), view);
  const counts = useQuery(
    () => Object.fromEntries(WORK_LISTS.map((one) => [one, visibleTasks(all, { ...START, filters: workList(one) }).length])),
    [all, today(), minute],
  ) as Record<WorkList, number>;
  const open = useQuery(() => visibleTasks(all, START).length, [all]);

  const active = WORK_LISTS.find((one) => asks(view.filters, workList(one)));
  const strip = useTabStrip(active ?? 'all');
  const press = (one: WorkList | null) => {
    keep({ ...view, filters: one ? workList(one) : {}, showDone: false });
    setParams(one ? { list: one } : {}, { replace: true });
    selection.clear();
  };

  /** Nothing in the list as it came, rather than nothing left by what was added to it. */
  const clear = active && !counts[active] && !visible.length;

  return (
    <>
      <Header
        title={t('nav.allWork')}
        tabs={(
          <TabList ref={strip} className="tabs">
            <TabButton active={!active} onClick={() => press(null)}>
              {t('work.all')} <span className="tabular-nums">{open}</span>
            </TabButton>
            {WORK_LISTS.map((one) => (
              <TabButton key={one} active={active === one} onClick={() => press(one)}>
                {t(NAME[one])} <span className="tabular-nums">{counts[one]}</span>
              </TabButton>
            ))}
          </TabList>
        )}
      >
        <PhoneTools />
        <NewTaskButton />
      </Header>
      <ViewControls view={view} onChange={setView} saveable place="work" home={START} className="list-bar" />
      {clear ? (
        <Empty icon="check" title={t(NONE[active])} hint={active === 'review' ? t('work.reviewHint') : undefined} />
      ) : (
        <div className={view.layout === 'board' ? 'board-screen' : 'pb-20'}>
          <TaskViews
            tasks={visible} view={view} onOpen={openTask} showProject showPeople
            onChange={setView} selection={selection}
          />
        </div>
      )}
      <SelectionBar selection={selection} tasks={visible} />
    </>
  );
}
