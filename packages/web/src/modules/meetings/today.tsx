/**
 * The meetings of today, among the work of today.
 *
 * A task that is due by noon and a meeting at eleven are one plan for one
 * morning, and they were on two screens in two areas. Only what this person is
 * expected at, only today, and only what has not been held: the rest is the
 * meetings screen's to list.
 */
import { Link } from 'react-router-dom';
import type { Meeting } from '@kolibri/shared';
import { list, useQuery } from '../../kernel/sync/store';
import { now } from '../../kernel/sync/clock';
import { useFeature, useMe, useSession } from '../../kernel/identity/session';
import { useT } from '../../kernel/i18n/i18n';
import { clockTime, relativeTime } from '../../kernel/design-system/format';
import { useMinute } from '../../kernel/design-system/minute';
import { Icon } from '../../kernel/design-system/ui/icon';

const sameDay = (a: number, b: number): boolean => new Date(a).toDateString() === new Date(b).toDateString();

/** How long after its start a meeting is still what somebody might be looking for. */
const STILL_ON_MS = 60 * 60_000;

export function TodayMeetings() {
  useMinute(); // "in 48 minutes" moves — `design-system/minute.ts`
  const t = useT();
  const me = useMe();
  const { workspaceId } = useSession();
  const enabled = useFeature('meetings');
  const meetings = useQuery(
    () => (list('meeting', (row) => row.workspace_id === workspaceId && row.status !== 'done' && !!row.starts_at
      && sameDay(row.starts_at, now()) && row.starts_at > now() - STILL_ON_MS
      && ((row.attendees ?? []).includes(me) || row.created_by === me)) as Meeting[])
      .sort((a, b) => a.starts_at! - b.starts_at!),
    [workspaceId, me],
  );
  if (!enabled || !meetings.length) return null;
  return (
    <section aria-label={t('meeting.todayTitle')}>
      <h2 className="day-heading">{t('meeting.todayTitle')} <span className="count">{meetings.length}</span></h2>
      {meetings.map((meeting) => (
        <Link key={meeting.id} to={`/meetings/${meeting.id}`} className="task-row">
          <span className="state"><Icon name="calendar" size={16} className="text-accent" /></span>
          <span className="title">{meeting.title || t('meeting.untitled')}</span>
          {meeting.location && <span className="where"><span className="project">{meeting.location}</span></span>}
          <span className="meta">
            <span className="text-label text-muted">{relativeTime(meeting.starts_at)}</span>
            <strong className="text-label tabular-nums">{clockTime(meeting.starts_at!)}</strong>
          </span>
        </Link>
      ))}
    </section>
  );
}
