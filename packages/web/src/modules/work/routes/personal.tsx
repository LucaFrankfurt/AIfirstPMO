import { useState } from 'react';
import { Link } from 'react-router-dom';
import { printQuery } from '@kolibri/shared';
import { Header } from '../../../kernel/design-system/chrome';
import { TaskRow, DEFAULT_VIEW, type ViewConfig } from '../task-parts';
import { untouched, TaskViews, useVisibleTasks, ViewControls } from '../views';
import { visibleTasks, waitingOnOthers, workOf } from '../visible';
import { useSelection } from '../../../kernel/design-system/selection';
import { SelectionBar } from '../selection-bar';
import { Avatar } from '../../../kernel/design-system/ui/avatar';
import { Button } from '../../../kernel/design-system/ui/button';
import { Divider } from '../../../kernel/design-system/ui/divider';
import { Empty } from '../../../kernel/design-system/ui/empty';
import { Icon } from '../../../kernel/design-system/ui/icon';
import { dayName } from '../../../kernel/design-system/format';
import { useNarrow } from '../../../kernel/design-system/narrow';
import { useMinute } from '../../../kernel/design-system/minute';
import { useOpenTask } from '../../../kernel/design-system/navigation';
import { pageBody } from '../../../kernel/design-system/ui/page';
import { useTabStrip } from '../../../kernel/design-system/tab-strip';
import { TabButton, TabList } from '../../../kernel/design-system/ui/tabs';
import { useMe, useMemberMap, useSession } from '../../../kernel/identity/session';
import { useT } from '../../../kernel/i18n/i18n';
import { markAllRead } from '../../../kernel/sync/mutations';
import { list, useQuery } from '../../../kernel/sync/store';
import { ActiveIncidents } from '../../incidents/incident-parts';
import { TodayMeetings } from '../../meetings/today';
import { MyPageLines, useMyPageLines } from '../../pages/my-lines';
import { InboxList, useInbox } from '../inbox';
import { NewTaskButton, PhoneTools } from '../new-task';
import { WaitingReviews } from '../review-parts';

/* ----------------------------------------------------------------- today */

const START: ViewConfig = { ...DEFAULT_VIEW, groupBy: 'due', orderBy: 'due_date', showDone: false };

/** How many of the tasks waiting on others the day shows. The rest are one press away, with the tools to do something about them. */
const WAITING_SHOWN = 6;

/**
 * The day: what is burning, what is on, what is due, and what came in.
 *
 * It opened with a greeting, a setup card, four figures and a strip of recently
 * viewed projects, and the first task somebody actually had stood 824px down a
 * 900px window — one of five on screen. The figures were the lengths of the
 * lists below them, the history is in the panel beside this screen, and the
 * date says "hello" in as much room as the screen's name used to.
 *
 * The inbox stands beside it where there is room: the two are one morning's
 * reading, and the way between them was a trip through the navigation each time.
 */
export function MyWork() {
  useMinute(); // past midnight this is another day — `design-system/minute.ts`
  const t = useT();
  const me = useMe();
  const openTask = useOpenTask();
  const { workspaceId, user } = useSession();
  const [view, setView] = useState<ViewConfig>(START);
  const selection = useSelection();
  const narrow = useNarrow();
  const inbox = useInbox();
  const unread = inbox.filter((one) => !one.read_at);

  const mine = useQuery(
    () => list('task', (t) => t.workspace_id === workspaceId && !t.archived && (t.assignees ?? []).includes(me)),
    [workspaceId, me],
  );
  const visible = useVisibleTasks(mine, view);
  const people = useMemberMap();
  /*
   * What this person asked for and somebody else has, longest untouched first.
   *
   * It was "Created by you": eight of everything they had ever written down, in
   * no order, finished ones included — which answers nothing. What somebody
   * wants to know about work they handed over is what has become of it, and the
   * one nobody has touched for three weeks is the one to ask about.
   */
  const waiting = useQuery(
    () => visibleTasks(workOf(workspaceId), { filters: waitingOnOthers(me), showDone: false, orderBy: 'quiet' }),
    [workspaceId, me],
  );
  // Lines of pages given to this person — `{@you}` on a finding. Work too,
  // and drawn here for that reason, though no task stands behind them.
  const pageLines = useMyPageLines();

  return (
    <>
      <Header title={dayName(narrow)}>
        <PhoneTools>
          <Link to="/more" className="grid size-9 place-items-center" aria-label={t('nav.account')}>
            <Avatar user={user ?? undefined} size={28} />
          </Link>
        </PhoneTools>
        <NewTaskButton />
      </Header>
      <div className="day">
        <div className="day-work">
          {/* What is still burning, above everybody's own list: an outage is
              the one thing on this page that is more urgent than their work.
              Absent when nothing is active — see `ActiveIncidents`. */}
          <ActiveIncidents />

          {/* The way to the inbox where it does not stand beside this. */}
          <Link to="/inbox" className="day-inbox-link">
            <Icon name="inbox" size={17} />
            <span className="flex-1">{t('inbox.title')}</span>
            {unread.length > 0 && <strong className="text-accent">{t('inbox.new', { count: unread.length })}</strong>}
            <Icon name="chevronRight" size={15} className="text-muted" />
          </Link>

          <WaitingReviews />

          <TodayMeetings />

          <ViewControls view={view} onChange={setView} saveable home={START} className="list-bar" />
          {visible.length === 0 ? (
            // "Nothing assigned to you" is not true of somebody holding three
            // findings in an audit, so it is not said to them.
            !(mine.length === 0 && pageLines.open.length) && (
              <Empty icon="mywork" title={t('myWork.emptyTitle')} hint={t('myWork.emptyHint')} guide="capture" />
            )
          ) : (
            <div className="my-work-list">
              <TaskViews tasks={visible} view={view} onOpen={openTask} showProject onChange={setView} selection={selection} />
            </div>
          )}

          <SelectionBar selection={selection} tasks={visible} />

          <MyPageLines lines={pageLines} />

          {waiting.length > 0 && (
            <section className="mt-6" aria-labelledby="waiting-on-others">
              <div className="day-heading">
                <h2 id="waiting-on-others" className="flex-1 text-label">
                  {t('myWork.waitingOnOthers')}<span className="count">{waiting.length}</span>
                </h2>
                <Link className="me-1.5 max-sm:me-0 inline-flex min-h-6 items-center font-normal text-accent" to={`/work?q=${encodeURIComponent(printQuery(waitingOnOthers(me), { meId: me }))}`}>
                  {t('myWork.showAll')}
                </Link>
              </div>
              {waiting.slice(0, WAITING_SHOWN).map((task) => (
                <TaskRow
                  key={task.id} task={task} onOpen={openTask} showPeople={false}
                  // By name: "who has it" is the question, and a face is an answer only to whoever knows it.
                  note={`${(task.assignees ?? []).map((id) => people.get(id)?.name ?? t('common.someone')).join(', ')} · ${untouched(t, task)}`}
                />
              ))}
            </section>
          )}
        </div>

        <aside className="day-inbox" aria-label={t('inbox.title')}>
          <Divider name="inbox" side="start" label={t('inbox.title')} />
          <div className="day-inbox-head">
            <h2 className="flex-1 text-title font-semibold">
              <Link to="/inbox" className="inline-flex min-h-6 items-center">{t('inbox.title')}</Link>
              {unread.length > 0 && <span className="count">{unread.length}</span>}
            </h2>
            {unread.length > 0 && <Button size="sm" variant="ghost" onClick={() => markAllRead(me)}>{t('inbox.markAllRead')}</Button>}
          </div>
          <div className="day-inbox-list">
            {unread.length > 0
              ? <InboxList items={unread} />
              : <p className="px-4 py-3 text-label text-muted">{t('inbox.nothingNew')}</p>}
          </div>
        </aside>
      </div>
    </>
  );
}

/* ----------------------------------------------------------------- inbox */

export function Inbox() {
  const t = useT();
  const me = useMe();
  const [filter, setFilter] = useState<'unread' | 'all'>('unread');
  const strip = useTabStrip(filter);
  const notifications = useInbox();
  const unread = notifications.filter((n) => !n.read_at);
  const shown = filter === 'unread' ? unread : notifications;

  return (
    <>
      <Header
        title={t('inbox.title')}
        tabs={(
          <TabList ref={strip} className="tabs">
            <TabButton active={filter === 'unread'} onClick={() => setFilter('unread')}>{t('inbox.unread')}</TabButton>
            <TabButton active={filter === 'all'} onClick={() => setFilter('all')}>{t('inbox.all')}</TabButton>
          </TabList>
        )}
      >
        <Button size="sm" onClick={() => markAllRead(me)} disabled={!unread.length} title={t('inbox.markAllRead')}>
          <Icon name="clearAll" size={14} /> <span className="hide-sm">{t('inbox.markAllRead')}</span>
        </Button>
      </Header>
      <div className={pageBody}>
        {shown.length === 0
          ? <Empty icon="inbox" title={t('inbox.emptyTitle')} hint={t('inbox.emptyHint')} guide="collab" />
          : <div className="mx-auto max-w-[720px]"><InboxList items={shown} /></div>}
      </div>
    </>
  );
}
