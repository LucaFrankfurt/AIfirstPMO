/**
 * What an administrator looks up when somebody asks what happened here.
 */
import { useEffect, useState } from 'react';
import { api } from '../../kernel/sync/api';
import { relativeTime, shortDate } from '../../kernel/design-system/format';
import { useT } from '../../kernel/i18n/i18n';
import { useMemberMap, useSession } from '../../kernel/identity/session';
import { Avatar } from '../../kernel/design-system/ui/avatar';
import { Button } from '../../kernel/design-system/ui/button';
import { useMinute } from '../../kernel/design-system/minute';
import { Icon } from '../../kernel/design-system/ui/icon';
import { SectionHeading } from '../../kernel/design-system/ui/section';
import { trailLine, whoDid } from '../work/trail';

export function AuditLog() {
  useMinute(); // re-reads the ages below once a minute — `design-system/minute.ts`
  const t = useT();
  const { workspaceId } = useSession();
  const members = useMemberMap();
  const [entries, setEntries] = useState<any[]>([]);
  const [oldest, setOldest] = useState<{ at: number; id: string } | null>(null);
  const [done, setDone] = useState(false);

  const load = async (before?: { at: number; id: string }) => {
    const page = await api.audit(workspaceId, before);
    setEntries((current) => (before ? [...current, ...page.entries] : page.entries));
    setOldest(page.oldest != null && page.oldest_id ? { at: page.oldest, id: page.oldest_id } : null);
    if (page.entries.length === 0) setDone(true);
  };
  useEffect(() => { void load(); }, [workspaceId]);

  if (!entries.length) {
    return (
      <>
        <SectionHeading>{t('audit.title')}</SectionHeading>
        <p className="text-label text-muted">{t('audit.empty')}</p>
      </>
    );
  }

  return (
    <>
      <SectionHeading>{t('audit.title')}</SectionHeading>
      <p className="text-label text-muted mb-2">{t('audit.hint')}</p>
      <div className="rounded border border-line bg-raised p-0">
        {entries.map((entry) => {
          const by = whoDid(entry, entry.actor_name ?? t('common.someone'), members.get(entry.actor_id) ?? null, t);
          return (
            <div className="flex items-center gap-2 trash-row" key={entry.id} style={{ gap: 9 }}>
              {/* A rule has no face, and an account that is gone has a name and none. */}
              {by.person || by.icon === 'users' ? <Avatar user={by.person ?? undefined} size={18} /> : <span className="flex w-4.5 flex-none justify-center text-muted"><Icon name={by.icon} size={14} /></span>}
              <span className="truncate" style={{ minWidth: 110 }}>{by.who}</span>
              <span className="flex-1 min-w-0 truncate">
                {entry.verb === 'created' ? t('audit.created')
                  : entry.verb === 'deleted' ? t('audit.deleted')
                    : entry.verb === 'restored' ? t('audit.restored')
                      // On a task in the words its own trail uses, from what to what; it said "changed state_id".
                      : entry.task_id ? trailLine(entry, members, t).said : t('audit.updated', { field: entry.field ?? '' })}
                {' · '}
                {entry.task_identifier ? `${entry.task_identifier} ${entry.task_title ?? ''}` : entry.page_title ?? entry.product_name ?? entry.project_name ?? ''}
              </span>
              <span className="text-muted hide-sm text-label">{shortDate(entry.created_at)}</span>
              <span className="text-muted text-label">{relativeTime(entry.created_at)}</span>
            </div>
          );
        })}
      </div>
      {!done && oldest && (
        <Button size="sm" className="mt-2" onClick={() => void load(oldest)}>{t('audit.more')}</Button>
      )}
    </>
  );
}
