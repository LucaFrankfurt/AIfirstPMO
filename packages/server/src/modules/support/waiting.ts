/**
 * Visitors who are still waiting for a person, and saying so once more.
 *
 * The team hears of a question when it comes and, if nobody picks it up, never
 * again: on the live instance three conversations had waited for between three
 * days and a month by the end of December 2026, each of them told that a person
 * would reply.
 */
import { WAIT_FORGOTTEN_MS, visitorLabel, waitingSince, waitsForTeam, type Conversation } from '@kolibri/shared';
import { hourFor, translatorFor } from '../../kernel/i18n/i18n.ts';
import { all, get, run, type Row } from '../../kernel/platform/db/index.ts';
import { hasFeature } from '../../kernel/platform/features.ts';
import { createNotification } from '../notifications/notify.ts';
import { answersFirst } from './assistant.ts';
import { teamOf } from './support.ts';

const HOUR = 3_600_000;
/** How long before somebody is reminded. A working morning; chosen, not measured. */
export const REMIND_AFTER_MS = 4 * HOUR;
/** The hours of the recipient's day in which it is said. A question at eleven at night is one for the morning. */
const FROM_HOUR = 8;
const TO_HOUR = 20;

/**
 * Remind whoever looks after them of the conversations that have waited four
 * hours or more. Once a person and a wait: answered and asked again, it is a
 * new one. Not one older than a week: that is a matter for the inbox's list,
 * and an instance that upgrades is not told of every conversation it ever left
 * open. Returns how many were told.
 */
export function remindOfWaiting(now = Date.now()): number {
  let told = 0;
  for (const row of all<Row>(
    `SELECT * FROM conversations
      WHERE status = 'open' AND deleted_at IS NULL AND last_message_at IS NOT NULL
        AND (last_author = 'visitor' OR handover_by IN ('model', 'visitor'))
        AND (last_message_at >= ? OR waiting_since >= ?)`,
    // The second for somebody who comes back after days and asks for a person without a word.
    now - WAIT_FORGOTTEN_MS, now - WAIT_FORGOTTEN_MS,
  )) {
    const conversation = row as Conversation;
    const since = waitingSince(conversation);
    if (since > now - REMIND_AFTER_MS || since < now - WAIT_FORGOTTEN_MS) continue;
    const widget = get<Row>(`SELECT * FROM widgets WHERE id = ? AND deleted_at IS NULL`, row.widget_id);
    if (!widget || !hasFeature(String(row.workspace_id), 'support') || !waitsForTeam(conversation, answersFirst(widget, row), now)) continue;
    const marker = `support:${row.id}:${since}`;
    for (const userId of teamOf(widget, row)) {
      const hour = hourFor(userId, now);
      if (hour < FROM_HOUR || hour >= TO_HOUR) continue;
      if (get(`SELECT 1 FROM reminders WHERE marker = ? AND user_id = ?`, marker, userId)) continue;
      createNotification({
        workspaceId: String(row.workspace_id),
        userId,
        kind: 'support',
        title: translatorFor(userId)('notify.supportWaiting', {
          name: visitorLabel(conversation), widget: String(widget.name), hours: Math.floor((now - since) / HOUR),
        }),
        projectId: String(row.project_id),
        conversationId: String(row.id),
      });
      run(`INSERT OR IGNORE INTO reminders (marker, user_id, created_at) VALUES (?, ?, ?)`, marker, userId, now);
      told += 1;
    }
  }
  return told;
}
