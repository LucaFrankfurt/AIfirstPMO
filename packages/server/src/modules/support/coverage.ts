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
 * A question says itself that it went to the team, and why
 * (`conversation_messages.handover`), so every one without a page is here, and
 * only those: one that went because the day's answers were spent, or because
 * the model did not answer, is no gap in the pages. Before that column a conversation said once that the
 * model had asked for a person, whatever the reason and however often; one
 * from then is counted that way still, until it is older than the period.
 */
import { excerpt } from '@kolibri/shared';
import { all, type Row } from '../../kernel/platform/db/index.ts';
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
  const asked = all<Row>(
    `SELECT m.conversation_id AS id, m.created_at AS at, m.body FROM conversation_messages m
       JOIN conversations c ON c.id = m.conversation_id AND c.deleted_at IS NULL
      WHERE m.workspace_id = ? AND m.author = 'visitor' AND m.handover = 'unsure' AND m.deleted_at IS NULL AND m.created_at >= ?
      UNION ALL
     SELECT c.id, c.handover_at, (
              SELECT body FROM conversation_messages
               WHERE conversation_id = c.id AND author = 'visitor' AND deleted_at IS NULL AND created_at <= c.handover_at
               ORDER BY created_at DESC, rowid DESC LIMIT 1
            ) FROM conversations c
      WHERE c.workspace_id = ? AND c.handover_by = 'model' AND c.handover_at >= ? AND c.deleted_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM conversation_messages m
           WHERE m.conversation_id = c.id AND m.author = 'visitor' AND m.handover IS NOT NULL AND m.created_at <= c.handover_at
        )
      ORDER BY 2 DESC LIMIT 200`,
    workspaceId, since, workspaceId, since,
  );
  const seen = new Set<string>();
  const unanswered: Coverage['unanswered'] = [];
  for (const { id, at, body } of asked) {
    const question = excerpt(String(body ?? ''), 200);
    // Asked twice in one conversation, it is one question.
    const key = `${id}:${question.toLowerCase()}`;
    if (!question || seen.has(key)) continue;
    seen.add(key);
    unanswered.push({ conversation_id: String(id), at: Number(at), question });
    if (unanswered.length === 50) break;
  }
  return { days, answers, sources: Object.fromEntries(sources), unanswered };
}
