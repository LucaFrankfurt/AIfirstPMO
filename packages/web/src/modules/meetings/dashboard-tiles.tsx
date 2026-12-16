/**
 * What meetings show on a dashboard: this person's — expected at or called by
 * them (`isMeetingOf`) — that have not happened yet, soonest first
 * (`upcomingMeetings`). Both questions are shared with `list_meetings` and the
 * calendar feed, so the tile, the assistant and the calendar name the same
 * meetings.
 */
import { Link } from 'react-router-dom';
import { DEFAULT_DASHBOARD_ROWS, isMeetingOf, upcomingMeetings } from '@kolibri/shared';
import { useT } from '../../kernel/i18n/i18n';
import { list, useQuery } from '../../kernel/sync/store';
import { useMe } from '../../kernel/identity/session';
import { exactTime } from '../../kernel/design-system/format';
import { now } from '../../kernel/sync/clock';
import type { TileProps } from '../../kernel/dashboard/tiles';

export function MyMeetingsTile({ options }: TileProps) {
  const t = useT();
  const me = useMe();
  const shown = options.rows ?? DEFAULT_DASHBOARD_ROWS;
  const rows = useQuery(() => upcomingMeetings(list('meeting', (meeting) => isMeetingOf(meeting, me)), now()), [me]);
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
