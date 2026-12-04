/**
 * Which knowledge pages the support model's answers rested on, and how often —
 * and the questions it handed over because no page answered them.
 *
 * Every answer has stored the ids of the pages it rested on since sources
 * became checkable (`conversation_messages.source_ids`), and every hand-over
 * the question before it; nothing read either back. So a knowledge base of a
 * hundred pages was kept by guesswork: which pages carry the answers, which
 * no answer has ever needed, and what visitors ask that no page says. Counted
 * here from what is already stored, for the library and the knowledge screen.
 *
 * A hand-over is counted once per conversation, at the first time the model
 * asked for a person (`handover_at`): the later ones in the same conversation
 * leave no time of their own.
 */
import { excerpt } from '@kolibri/shared';
import { all, get, type Row } from '../../kernel/platform/db/index.ts';
import { parseIds } from '../../kernel/write-path/repo.ts';

export interface Coverage {
  days: number;
  /** The model's answers in the period. */
  answers: number;
  /** Page id → answers that named it as a source. */
  sources: Record<string, number>;
  /** The newest questions the model handed over, as the visitor wrote them. */
  unanswered: { conversation_id: string; at: number; question: string }[];
}

export function knowledgeCoverage(workspaceId: string, days = 30, now = Date.now()): Coverage {
  const since = now - days * 86_400_000;
  const sources = new Map<string, number>();
  let answers = 0;
  for (const row of all<Row>(
    `SELECT source_ids FROM conversation_messages
      WHERE workspace_id = ? AND author = 'bot' AND deleted_at IS NULL AND created_at >= ?`,
    workspaceId, since,
  )) {
    answers += 1;
    for (const id of new Set(parseIds(row.source_ids))) sources.set(id, (sources.get(id) ?? 0) + 1);
  }
  const unanswered = all<Row>(
    `SELECT id, handover_at FROM conversations
      WHERE workspace_id = ? AND handover_by = 'model' AND handover_at >= ? AND deleted_at IS NULL
      ORDER BY handover_at DESC LIMIT 50`,
    workspaceId, since,
  ).map((conversation) => {
    const line = get<Row>(
      `SELECT body FROM conversation_messages
        WHERE conversation_id = ? AND author = 'visitor' AND deleted_at IS NULL AND created_at <= ?
        ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      conversation.id, conversation.handover_at,
    );
    return { conversation_id: String(conversation.id), at: Number(conversation.handover_at), question: excerpt(String(line?.body ?? ''), 200) };
  }).filter((one) => one.question);
  return { days, answers, sources: Object.fromEntries(sources), unanswered };
}
