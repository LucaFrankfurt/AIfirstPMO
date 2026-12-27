/**
 * What somebody else has told you, as a list to get through.
 *
 * Drawn in two places from here: the inbox's own screen, and beside the day's
 * work on a window with room. It was one screen of grey rows, half of them led
 * by a round "?" — the avatar of nobody, for a reminder no person had sent —
 * and nothing on a row could be done to it but open it.
 */
import { useNavigate } from 'react-router-dom';
import { excerpt, type Notification } from '@kolibri/shared';
import { relativeTime, shortDate } from '../../kernel/design-system/format';
import { useMinute } from '../../kernel/design-system/minute';
import { useOpenTask } from '../../kernel/design-system/navigation';
import { Avatar } from '../../kernel/design-system/ui/avatar';
import { Button } from '../../kernel/design-system/ui/button';
import { Icon, type IconName } from '../../kernel/design-system/ui/icon';
import { useToast } from '../../kernel/design-system/ui/toast';
import { useMe, usePeople, useSession } from '../../kernel/identity/session';
import { useI18n, useT } from '../../kernel/i18n/i18n';
import { markNotificationRead } from '../../kernel/sync/mutations';
import { byId, list, useQuery } from '../../kernel/sync/store';
import { finishFrom, finishedColumnFor } from './finish';
import { gate, gateSentence } from '../planning/needs';

/** Everything addressed to this person and not put away, newest first. */
export function useInbox(): Notification[] {
  const me = useMe();
  return useQuery(
    () => list('notification', (n) => n.user_id === me && !n.archived_at)
      .sort((a, b) => b.created_at - a.created_at),
    [me],
  );
}

/** What stands where a face would, on a notification no person sent — a reminder, a rule, the reader's own assistant. */
const KIND_ICON: Record<string, IconName> = {
  assigned: 'mywork', due_soon: 'clock', overdue: 'clock', page_changed: 'page', decision: 'vote', agenda: 'calendar',
  incident: 'incident', incident_major: 'alert', support: 'headset', intake: 'inbox', product: 'product',
  rule: 'bolt', rule_problem: 'alert', finished: 'check', dropped: 'close', sent_back: 'undo', put_back: 'undo', unblocked: 'play', date_moved: 'gantt',
  review_requested: 'eye', invite: 'users',
  incident_over: 'check', support_task: 'headset', kpi_missed: 'target', budget_over: 'wallet',
};

/** The kinds that are somebody saying something, and so can be answered. */
const ANSWERABLE = new Set(['comment', 'mention', 'message', 'support']);

/** Opens what a notification is about. The order of the questions is most of what is in here. */
function useFollow(): (notification: Notification, how?: { reply?: boolean }) => void {
  const navigate = useNavigate();
  const openTask = useOpenTask();
  return (notification, how) => {
    markNotificationRead(notification.id);
    if (notification.task_id) openTask({ id: notification.task_id }, how);
    else if (notification.page_id) navigate(`/pages/${notification.page_id}`);
    // Something somebody said opens the conversation they said it in. Without
    // this the row announces a message and then does nothing when pressed,
    // which is worse than not sending it.
    else if (notification.channel_id) navigate(`/chat/${notification.channel_id}`);
    // Before the project, and that order is the whole of it: a ballot carries a
    // project as well, so the branch below would take somebody to an intake
    // queue instead of to the question they were asked.
    else if (notification.decision_id) navigate(`/decisions/${notification.decision_id}`);
    // A point somebody was made responsible for: the meeting it is on, which
    // carries no project for the branch below.
    else if (notification.meeting_id) navigate(`/meetings/${notification.meeting_id}`);
    // A visitor wrote through a widget: their conversation, or — on a row from
    // before notifications named one — the inbox, where the newest unanswered
    // conversation is at the top.
    else if (notification.conversation_id) navigate(`/support/${notification.conversation_id}`);
    else if (notification.kind === 'support') navigate('/support');
    // A rule stopped working: the rules, which say why. Or the project it
    // waits to be let into, which the notice names itself.
    else if (notification.kind === 'rule_problem') navigate(notification.link ?? '/settings?tab=automation');
    // Put on an incident, or a P1 opened: the incident itself. Read
    // defensively — older rows have no such field.
    else if (notification.incident_id) navigate(`/incidents/${notification.incident_id}`);
    // A product or topic moved on the roadmap: where it stands. A topic opens
    // at its own address under the roadmap.
    else if (notification.product_id) {
      navigate(byId('product', notification.product_id)?.kind === 'topic'
        ? `/roadmap/${notification.product_id}`
        : `/products/${notification.product_id}?tab=roadmap`);
    }
    // Something with no field of its own here — a KPI, a budget, a mail — says
    // where it is itself.
    else if (notification.link) navigate(notification.link);
    // A report from outside is about a project's queue rather than a row, so it
    // opens the tab that holds it.
    else if (notification.project_id) navigate(`/projects/${notification.project_id}?tab=intake`);
  };
}

/**
 * A stored title with its dates said the way the rest of the screen says them.
 * The sentence is the server's, written once for the mail and the phone as
 * well, and it carries the day as `2026-12-23`.
 */
const withDays = (title: string): string => title.replace(/\b\d{4}-\d{2}-\d{2}\b/g, (day) => shortDate(day));

/**
 * "Finish task", on a notification about one that is still open.
 *
 * Quiet beside "Mark as read", because most of what lands here is read and put
 * away. It names the column in the toast: a project can have more than one that
 * counts as finished, and this picked one of them.
 */
function FinishTask({ notification }: { notification: Notification }) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const { session } = useSession();
  // The role in the workspace the task is in — the inbox holds all of them.
  const role = session?.workspaces.find((workspace) => workspace.id === notification.workspace_id)?.role;
  const column = useQuery(() => finishedColumnFor(notification, role), [notification.id, notification.task_id, role]);
  if (!column) return null;
  return (
    <Button
      size="sm" variant="ghost"
      onClick={() => {
        const task = byId('task', notification.task_id);
        if (!task) return;
        // A column that insists on something is asked here as on the board, and
        // the notice stays: the task is as open as it was.
        const asked = gate([task], () => ({ state_id: column.id }));
        if (asked.kept.length) { toast(gateSentence(asked, t, locale)); return; }
        const undo = finishFrom(notification, task, column);
        toast(t('inbox.finished', { task: task.identifier, state: column.name }), { label: t('action.undo'), run: undo });
      }}
    >
      {t('inbox.finish')}
    </Button>
  );
}

export function InboxList({ items }: { items: Notification[] }) {
  useMinute(); // re-reads the ages below once a minute — `design-system/minute.ts`
  const t = useT();
  const follow = useFollow();
  // Everybody known rather than the workspace's members: a direct message can
  // come from somebody in none of your workspaces, and a notification from a
  // nameless "?" is worse than the message it announces.
  const people = usePeople();
  return (
    <div>
      {items.map((notification) => {
        const actor = people.get(notification.actor_id ?? '');
        return (
          <article key={notification.id} className={`inbox-item${notification.read_at ? ' read' : ''}`}>
            {actor ? <Avatar user={actor} size={28} /> : (
              <span className="inbox-mark"><Icon name={KIND_ICON[notification.kind] ?? 'bell'} size={15} /></span>
            )}
            <div className="min-w-0 flex-1">
              {/* The whole of the entry above its buttons, so the largest thing
                  on it is the way in. Its name is its title. */}
              <button type="button" className="inbox-open" onClick={() => follow(notification)}>
                <span className="inbox-title">{withDays(notification.title)}</span>
                <span className="inbox-when">{relativeTime(notification.created_at)}</span>
                {notification.body && <span className="inbox-text">{excerpt(withDays(notification.body), 160)}</span>}
              </button>
              {!notification.read_at && (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {ANSWERABLE.has(notification.kind) && (
                    <Button size="sm" onClick={() => follow(notification, { reply: true })}>
                      <Icon name="reply" size={13} /> {t('inbox.reply')}
                    </Button>
                  )}
                  <Button
                    size="sm" variant={ANSWERABLE.has(notification.kind) ? 'ghost' : 'secondary'}
                    title={t('inbox.markRead')} aria-label={t('inbox.markRead')}
                    onClick={() => markNotificationRead(notification.id)}
                  >
                    <Icon name="check" size={13} /> {t('inbox.markReadShort')}
                  </Button>
                  <FinishTask notification={notification} />
                </div>
              )}
            </div>
          </article>
        );
      })}
    </div>
  );
}
