/**
 * What decisions show on a dashboard: the questions still open, the one that
 * closes soonest first, each saying whether this person has had their say.
 * "Open" is `isOpen`, the same reading the decision screen uses — a deadline
 * that passed with nobody closing it is not open, whatever its status says.
 */
import { Link } from 'react-router-dom';
import { DEFAULT_DASHBOARD_ROWS, isOpen } from '@kolibri/shared';
import { useT } from '../../kernel/i18n/i18n';
import { list, useQuery } from '../../kernel/sync/store';
import { useMe } from '../../kernel/identity/session';
import { shortDate } from '../../kernel/design-system/format';
import { Chip } from '../../kernel/design-system/ui/chip';
import { now } from '../../kernel/sync/clock';
import type { TileProps } from '../../kernel/dashboard/tiles';

export function OpenDecisionsTile({ options }: TileProps) {
  const t = useT();
  const me = useMe();
  const shown = options.rows ?? DEFAULT_DASHBOARD_ROWS;
  const rows = useQuery(() => {
    const at = now();
    const voted = new Set(list('decisionVote', (vote) => vote.voter_id === me).map((vote) => vote.decision_id));
    return list('decision', (row) => isOpen(row, at))
      .map((decision) => ({ decision, voted: voted.has(decision.id) }))
      .sort((a, b) => (a.decision.closes_at ?? Number.MAX_SAFE_INTEGER) - (b.decision.closes_at ?? Number.MAX_SAFE_INTEGER));
  }, [me]);
  if (!rows.length) return <p className="text-label text-muted">{t('dashboard.none')}</p>;
  return (
    <>
      <ul className="grid grid-cols-1 gap-0.5">
        {rows.slice(0, shown).map(({ decision, voted }) => (
          <li key={decision.id} className="flex flex-wrap items-center gap-2">
            {/* A basis, so on a phone the date and the chip wrap under the
                question rather than squeezing it down to its first word. */}
            <Link className="inline-flex min-h-6 min-w-0 grow basis-48 items-center truncate text-body text-fg hover:text-accent" to={`/decisions/${decision.id}`}>
              {decision.question}
            </Link>
            {decision.closes_at && <span className="text-label text-muted">{t('dashboard.closes', { date: shortDate(decision.closes_at) })}</span>}
            {/* Words as well as the tone: "you have not had your say" is the
                thing this tile exists to say, and it is never a colour alone. */}
            <Chip tone={voted ? 'default' : 'on'}>{voted ? t('dashboard.voted') : t('dashboard.notVoted')}</Chip>
          </li>
        ))}
      </ul>
      {rows.length > shown && <p className="text-label text-muted">{t('dashboard.more', { n: String(rows.length - shown) })}</p>}
    </>
  );
}
