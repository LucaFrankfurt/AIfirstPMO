/**
 * What meetings show on a dashboard: the ones this person is in that have not
 * happened yet, soonest first. One that started earlier today and is not
 * marked done still counts — it may be the one they are in right now — and
 * one more than half a day past is the meeting screen's "overdue", not this.
 */
import { Link } from 'react-router-dom';
import { DEFAULT_DASHBOARD_ROWS, meetingsInOrder } from '@kolibri/shared';
import { useT } from '../../kernel/i18n/i18n';
import { list, useQuery } from '../../kernel/sync/store';
import { useMe } from '../../kernel/identity/session';
import { exactTime } from '../../kernel/design-system/format';
import { now } from '../../kernel/sync/clock';
import type { TileProps } from '../../kernel/dashboard/tiles';

const HALF_A_DAY = 12 * 3_600_000;

export function MyMeetingsTile({ options }: TileProps) {
  const t = useT();
  const me = useMe();
  const shown = options.rows ?? DEFAULT_DASHBOARD_ROWS;
  const rows = useQuery(() => {
    const from = now() - HALF_A_DAY;
    const mine = list('meeting', (meeting) => Array.isArray(meeting.attendees) && meeting.attendees.includes(me));
    return meetingsInOrder(mine).open.filter((meeting) => meeting.starts_at !== null && meeting.starts_at >= from);
  }, [me]);
  if (!rows.length) return <p className="text-label text-muted">{t('dashboard.none')}</p>;
  return (
    <>
      <ul className="grid grid-cols-1 gap-0.5">
        {rows.slice(0, shown).map((meeting) => (
          <li key={meeting.id}>
            <Link className="flex min-h-6 items-center gap-2 text-fg hover:text-accent" to={`/meetings/${meeting.id}`}>
              <span className="min-w-0 flex-1 truncate text-body">{meeting.title}</span>
              <span className="text-label text-muted">{exactTime(meeting.starts_at)}</span>
            </Link>
          </li>
        ))}
      </ul>
      {rows.length > shown && <p className="text-label text-muted">{t('dashboard.more', { n: String(rows.length - shown) })}</p>}
    </>
  );
}
