/** What has happened to a task, newest first — the pane's second tab. The sentences are in `trail.ts`. */
import { useEffect, useState } from 'react';
import type { Activity, Task } from '@kolibri/shared';
import { exactTime, relativeTime } from '../../kernel/design-system/format';
import { useMinute } from '../../kernel/design-system/minute';
import { Avatar } from '../../kernel/design-system/ui/avatar';
import { Icon } from '../../kernel/design-system/ui/icon';
import { usePeople } from '../../kernel/identity/session';
import { useT } from '../../kernel/i18n/i18n';
import { api } from '../../kernel/sync/api';
import { trailLine } from './trail';

export function TaskTrail({ task }: { task: Task }) {
  useMinute(); // re-reads the ages below once a minute — `design-system/minute.ts`
  const t = useT();
  // Everybody known, not the members alone: somebody who has left the
  // workspace is still who moved the card in March.
  const people = usePeople();
  // Kept with the task it belongs to, so switching tasks never shows the last one's trail.
  const [trail, setTrail] = useState<{ of: string; rows: Activity[] }>({ of: '', rows: [] });

  // Again whenever the server's copy of the task has moved on: the trail is
  // read rather than mirrored, and it is open beside the field being changed.
  useEffect(() => {
    let live = true;
    api.activity(task.id)
      .then((rows) => { if (live) setTrail({ of: task.id, rows }); })
      .catch(() => { if (live) setTrail((was) => (was.of === task.id ? was : { of: task.id, rows: [] })); });
    return () => { live = false; };
  }, [task.id, task.seq]);

  if (trail.of !== task.id) return null;
  if (!trail.rows.length) return <span className="text-label text-muted">{t('task.noActivity')}</span>;
  return (
    <ul className="grid gap-2">
      {trail.rows.map((entry) => {
        const line = trailLine(entry, people, t);
        return (
          <li key={entry.id} className="flex items-start gap-2 text-label">
            {line.person
              ? <Avatar user={line.person} size={18} />
              : <span className="grid size-4.5 flex-none place-items-center text-muted"><Icon name={line.icon} size={14} /></span>}
            <span className="min-w-0 flex-1 text-soft"><strong>{line.who}</strong> {line.said}</span>
            <span className="flex-none text-muted" title={exactTime(entry.created_at)}>{relativeTime(entry.created_at)}</span>
          </li>
        );
      })}
    </ul>
  );
}
