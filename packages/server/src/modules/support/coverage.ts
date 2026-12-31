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
 *
 * And what became of the conversations a model answered first (`outcomes`).
 */
import { excerpt } from '@kolibri/shared';
import { all, type Row } from '../../kernel/platform/db/index.ts';
import { env } from '../../kernel/platform/env.ts';
import { hasFeature } from '../../kernel/platform/features.ts';
import { canSeeProject, pageIsVisible, parseIds } from '../../kernel/write-path/repo.ts';
import { FIXED_LINES } from './said.ts';
import { CHOSEN_PAGES, KNOWLEDGE_PAGES_MAX, knowledgeOf, type KnowledgeMode, type KnowledgeSkip } from './knowledge.ts';

export interface Coverage {
  days: number;
  /** The model's answers in the period. */
  answers: number;
  /** Page id → answers that named it as a source. */
  sources: Record<string, number>;
  /** The newest questions the model handed over, as the visitor wrote them. */
  unanswered: { conversation_id: string; at: number; question: string }[];
  /** Whether one of those can be made an article: a model is configured, and the workspace allows it. */
  can_draft: boolean;
  outcomes: Outcomes;
}

/** How the conversations a model answered first came out, each counted once. */
export interface Outcomes {
  conversations: number;
  solved: number;
  handed: number;
  given_up: number;
  no_signal: number;
  /** Of those without a signal: closed before it was kept who closes one, so perhaps by a visitor who was done. */
  unrecorded: number;
}

/**
 * The conversations begun in the period in which the first word after the
 * visitor's was the model's, each under the first of these it fits:
 *
 * 1. **solved** — the visitor closed it. Their word, so it stands before the
 *    rest: a question that went to a person and was then closed by who asked
 *    it is solved, whoever solved it.
 * 2. **handed** — a person was needed: a line went to the team, the visitor
 *    asked for somebody, or a member wrote or gave the model the fact. Read
 *    off the lines as well as off `handover_at`, which is emptied when the
 *    conversation is given back or answered from a fact. Before a "that
 *    helped", because one good answer is not a conversation the model
 *    managed.
 * 3. **solved** — an answer was rated as having helped.
 * 4. **given up** — the last answer was not right, or was the second try at one
 *    that was not. The one before it counts because "not quite" is itself a
 *    line the model answers: the answer that was rated is hardly ever the last.
 * 5. **no signal** — everything else. Silence is in here and nowhere else:
 *    nobody knows whether who said nothing was helped.
 */
function outcomes(workspaceId: string, since: number): Outcomes {
  const chats = new Map<string, Row[]>();
  for (const line of all<Row>(
    `SELECT c.id, c.status, c.resolved_by, c.handover_at, m.author, m.handover, m.rating, m.confirmed_by
       FROM conversations c JOIN conversation_messages m ON m.conversation_id = c.id AND m.deleted_at IS NULL
      WHERE c.workspace_id = ? AND c.deleted_at IS NULL AND c.created_at >= ? ORDER BY m.created_at, m.rowid`,
    workspaceId, since,
  )) {
    const id = String(line.id);
    if (!chats.get(id)?.push(line)) chats.set(id, [line]);
  }
  const counted: Outcomes = { conversations: 0, solved: 0, handed: 0, given_up: 0, no_signal: 0, unrecorded: 0 };
  for (const lines of chats.values()) {
    if (lines.find((line) => line.author !== 'visitor')?.author !== 'bot') continue;
    counted.conversations += 1;
    const [chat] = lines;
    if (chat.resolved_by === 'visitor') counted.solved += 1;
    else if (chat.handover_at || lines.some((line) => line.handover || line.confirmed_by || line.author === 'agent')) counted.handed += 1;
    else if (lines.some((line) => line.rating === 'helped')) counted.solved += 1;
    // Every rating that is left says it was not right.
    else if (lines.filter((line) => line.author === 'bot').slice(-2).some((line) => line.rating)) counted.given_up += 1;
    else {
      counted.no_signal += 1;
      if (chat.status === 'resolved' && !chat.resolved_by) counted.unrecorded += 1;
    }
  }
  return counted;
}

/**
 * The model's lines that answer something: not the ones that only say a person
 * will reply, which the server writes in its name. One that answers a part and
 * hands over the rest names its pages, and is an answer. A line from before
 * `handover` was kept is told by its words, as `handsOver` tells it.
 */
const ANSWERS = `m.author = 'bot' AND m.deleted_at IS NULL AND (COALESCE(m.source_ids, '[]') <> '[]'
  OR (m.handover IS NULL AND m.body NOT IN (${[...FIXED_LINES].map((line) => `'${line.replaceAll("'", "''")}'`).join(', ')})))`;

export function knowledgeCoverage(workspaceId: string, days = 30, now = Date.now()): Coverage {
  const since = now - days * 86_400_000;
  const sources = new Map<string, number>();
  let answers = 0;
  for (const row of all<Row>(
    `SELECT m.source_ids FROM conversation_messages m WHERE m.workspace_id = ? AND ${ANSWERS} AND m.created_at >= ?`,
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
  let question: Row | undefined;
  let answered: Row | undefined;
  const close = () => {
    if (lines.length) {
      const each = refusals > 1 ? lines.map((line) => [line]) : [lines];
      for (const one of each) asked.push({ id: String(one[0].id), at: Number(one.at(-1)!.at), body: one.map((line) => line.body ?? '').join(' ') });
    }
    lines = [];
    refusals = 0;
  };
  for (const line of all<Row>(
    `SELECT m.conversation_id AS id, m.created_at AS at, m.body, m.author, m.handover, m.rating, m.suggestions
       FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id AND c.deleted_at IS NULL
      WHERE m.workspace_id = ? AND m.deleted_at IS NULL AND m.created_at >= ? AND m.conversation_id IN (
        SELECT conversation_id FROM conversation_messages WHERE workspace_id = ? AND author = 'visitor' AND handover = 'unsure' AND created_at >= ?
      ) ORDER BY m.conversation_id, m.created_at, m.rowid`,
    workspaceId, since, workspaceId, since,
  )) {
    const unsure = line.handover === 'unsure';
    if (lines.length && (lines[0].id !== line.id || line.author === 'agent' || (line.author === 'visitor' && (!unsure || refusals)))) close();
    if (line.author === 'visitor') {
      // "That is not right", or an answer tapped to a question asked back, is
      // no question by itself: the one it goes on from says what it is about.
      // A question tapped to go on with is one, and so is whatever ends in a
      // question mark; and one that is on the list already is not said twice.
      const asks = (row: Row) => /\?\s*$/.test(String(row.body ?? ''));
      const goesOn = !!answered && !!question && answered.id === line.id && question.id === line.id && question.handover !== 'unsure' && !asks(line)
        && (['wrong', 'incomplete', 'beside'].includes(String(answered.rating)) || (asks(answered) && parseIds(answered.suggestions).includes(String(line.body))));
      question = goesOn ? { ...line, body: `${excerpt(String(question!.body ?? ''), 100)} ${line.body}` } : line;
      if (unsure) lines.push(question);
    } else {
      if (line.author === 'bot') answered = line;
      if (line.author === 'bot' && unsure && lines.length) refusals += 1;
    }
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
  return {
    days, answers, sources: Object.fromEntries(sources), unanswered,
    can_draft: env.aiEnabled && hasFeature(workspaceId, 'ai'),
    outcomes: outcomes(workspaceId, since),
  };
}

/** What one widget's assistant has to read, and which of it its answers rested on. */
export interface WidgetKnowledge {
  widget_id: string;
  mode: KnowledgeMode;
  /** The model's answers in this widget in the period. */
  answers: number;
  pages: {
    id: string;
    /** Null for a page the reader may not open: that it is there is said, what it is called is not. */
    title: string | null;
    /** The page it was reached through; null for one the widget names and had not reached before. */
    under: string | null;
    skipped: KnowledgeSkip | null;
    chars: number;
    chars_read: number;
    /** Answers in the period that named it as a source. */
    used: number;
  }[];
}

/**
 * Which pages each widget reads, for the knowledge screen.
 *
 * Out of `knowledgeOf`, which is what an answer is given: a second reading of
 * the tree on the device would agree with it until the first rule changed in
 * one of the two. The pages come in reading order, each after the one it was
 * reached through.
 */
export function knowledgeByWidget(workspaceId: string, userId: string, days = 30, now = Date.now()): {
  days: number; pages_a_question: number; pages_max: number;
  /** Whether any of it is read: a model is configured, and the workspace allows it. */
  model: boolean;
  widgets: WidgetKnowledge[];
  /** Widgets of projects closed to the reader: what those read is not here, and "no widget reads it" is not known. */
  closed: number;
} {
  const answers = new Map<string, number>();
  const used = new Map<string, number>();
  for (const row of all<Row>(
    `SELECT c.widget_id, m.source_ids FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id
      WHERE m.workspace_id = ? AND ${ANSWERS} AND m.created_at >= ?`,
    workspaceId, now - days * 86_400_000,
  )) {
    const widget = String(row.widget_id);
    answers.set(widget, (answers.get(widget) ?? 0) + 1);
    for (const id of new Set(parseIds(row.source_ids))) used.set(`${widget}:${id}`, (used.get(`${widget}:${id}`) ?? 0) + 1);
  }
  const every = all<Row>(`SELECT * FROM widgets WHERE workspace_id = ? AND deleted_at IS NULL ORDER BY name COLLATE NOCASE, id`, workspaceId);
  const mine = every.filter((widget) => canSeeProject(userId, String(widget.project_id)));
  const widgets = mine.map((widget): WidgetKnowledge => {
    const id = String(widget.id);
    const { mode, pages } = knowledgeOf(widget);
    // Asked of the row, deleted or not, and not read off `skipped`: a page in a
    // project closed to this admin is read by the model all the same.
    const visible = new Set(all<Row>(
      `SELECT id, project_id, access, created_by FROM pages WHERE workspace_id = ? AND id IN (${pages.map(() => '?').join(',')})`,
      workspaceId, ...pages.map((page) => page.id),
    ).filter((row) => pageIsVisible(userId, row)).map((row) => String(row.id)));
    return {
      widget_id: id, mode, answers: answers.get(id) ?? 0,
      pages: pages.map((page) => ({
        id: page.id, title: visible.has(page.id) ? page.title : null, under: page.under, skipped: page.skipped,
        chars: page.chars, chars_read: page.text.length, used: used.get(`${id}:${page.id}`) ?? 0,
      })),
    };
  });
  return {
    days, pages_a_question: CHOSEN_PAGES, pages_max: KNOWLEDGE_PAGES_MAX, model: env.aiEnabled && hasFeature(workspaceId, 'ai'),
    widgets, closed: every.length - mine.length,
  };
}
