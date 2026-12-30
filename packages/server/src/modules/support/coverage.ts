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
 * the model did not answer, is no gap in the pages; and one from somebody who
 * had asked for a person by then went there because they had. Before that
 * column a conversation said once that the model had asked for a person,
 * whatever the reason and however often; one from then is counted that way
 * still, until it is older than the period or the visitor writes on after it
 * was resolved.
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
  const asked: { id: string; at: number; body: string }[] = [];
  /*
   * People write a question over several lines, and one hand-over is one
   * question: marked lines that stand together are read as one. Unless more
   * than one refusal follows them — a second question came in while the first
   * was being refused — for then which line belongs to which nobody can say,
   * and a question too many in the list costs less than one that is missing.
   */
  let lines: Row[] = [];
  let refusals = 0;
  const close = () => {
    if (lines.length) {
      const each = refusals > 1 ? lines.map((line) => [line]) : [lines];
      for (const one of each) asked.push({ id: String(one[0].id), at: Number(one.at(-1)!.at), body: one.map((line) => line.body ?? '').join(' ') });
    }
    lines = [];
    refusals = 0;
  };
  for (const line of all<Row>(
    `SELECT m.conversation_id AS id, m.created_at AS at, m.body, m.author, m.handover
       FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id AND c.deleted_at IS NULL
      WHERE m.workspace_id = ? AND m.deleted_at IS NULL AND m.created_at >= ? AND m.conversation_id IN (
        SELECT conversation_id FROM conversation_messages WHERE workspace_id = ? AND author = 'visitor' AND handover = 'unsure' AND created_at >= ?
      ) ORDER BY m.conversation_id, m.created_at, m.rowid`,
    workspaceId, since, workspaceId, since,
  )) {
    const unsure = line.handover === 'unsure';
    if (lines.length && (lines[0].id !== line.id || line.author === 'agent' || (line.author === 'visitor' && (!unsure || refusals)))) close();
    if (line.author === 'visitor' && unsure) lines.push(line);
    else if (line.author === 'bot' && unsure && lines.length) refusals += 1;
  }
  close();
  for (const row of all<Row>(
    `SELECT c.id, c.handover_at AS at, (
              SELECT body FROM conversation_messages
               WHERE conversation_id = c.id AND author = 'visitor' AND deleted_at IS NULL AND created_at <= c.handover_at
               ORDER BY created_at DESC, rowid DESC LIMIT 1
            ) AS body FROM conversations c
      WHERE c.workspace_id = ? AND c.handover_by = 'model' AND c.handover_at >= ? AND c.deleted_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM conversation_messages m
           WHERE m.conversation_id = c.id AND m.author = 'visitor' AND m.handover IS NOT NULL AND m.created_at <= c.handover_at
        )`,
    workspaceId, since,
  )) asked.push({ id: String(row.id), at: Number(row.at), body: String(row.body ?? '') });
  const seen = new Set<string>();
  const unanswered: Coverage['unanswered'] = [];
  for (const { id, at, body } of asked.sort((a, b) => b.at - a.at)) {
    const question = excerpt(body.trim(), 200);
    // Asked twice in one conversation, it is one question.
    const key = `${id}:${question.toLowerCase()}`;
    if (!question || seen.has(key)) continue;
    seen.add(key);
    unanswered.push({ conversation_id: id, at, question });
    if (unanswered.length === 50) break;
  }
  return { days, answers, sources: Object.fromEntries(sources), unanswered };
}
