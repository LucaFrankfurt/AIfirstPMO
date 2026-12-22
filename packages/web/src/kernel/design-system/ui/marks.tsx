/** The two small marks a task carries everywhere it appears: its state and its priority. */
import type { Priority, StateGroup } from '@kolibri/shared';
import { isDoneGroup } from '@kolibri/shared';
import { PRIORITY_COLOR } from '../format';
import { priorityKey, useT } from '../../i18n/i18n';

/**
 * How far along a task is, as a shape.
 *
 * It was one ring in five colours, half-filled for "started", so *Backlog* and
 * *To do* differed by hue alone and a finished task was a coloured dot. Each
 * group is its own drawing now — dashed, a ring, half, a tick, a cross — and
 * the colour somebody gave the column is the second signal rather than the
 * only one (UX-10).
 */
export function StateDot({ group, color, size = 16 }: { group?: StateGroup | string; color?: string; size?: number }) {
  const finished = isDoneGroup(group);
  return (
    <svg
      className="state-dot" width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true"
      stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"
      style={{ color: color ?? 'var(--fg-muted)' }}
    >
      {finished ? <circle cx="8" cy="8" r="7" fill="currentColor" stroke="none" />
        : <circle cx="8" cy="8" r="6.2" strokeDasharray={group === 'backlog' ? '1.6 2.7' : undefined} />}
      {group === 'started' && <path d="M8 4.4a3.6 3.6 0 0 1 0 7.2z" fill="currentColor" stroke="none" />}
      {group === 'completed' && <path d="M5.2 8.2l1.9 1.9 3.7-4" stroke="var(--bg)" />}
      {group === 'cancelled' && <path d="M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2" stroke="var(--bg)" />}
    </svg>
  );
}

export function PriorityBars({ priority }: { priority: Priority }) {
  const t = useT();
  const level = { urgent: 3, high: 3, medium: 2, low: 1, none: 0 }[priority] ?? 0;
  return (
    <span className="priority-bars" style={{ color: PRIORITY_COLOR[priority] }} title={t(priorityKey(priority))}>
      {/* Urgent is a shape of its own, not just a redder "high" (UX-10). */}
      {priority === 'urgent' ? (
        <svg width="12" height="11" viewBox="0 0 12 11" aria-hidden="true">
          <rect width="12" height="11" rx="2.5" fill="currentColor" />
          <path d="M6 2.6v3.5M6 8.3v.01" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      ) : [1, 2, 3].map((n) => <i key={n} className={n <= level ? 'on' : ''} />)}
    </span>
  );
}
