/**
 * Stage-aware Testing Brief generator (OpenRouter / Anthropic / Gemini).
 *
 * Translates engineering-heavy or sparse tickets plus linked PR metadata into
 * a plain-language test brief for QA and business testers, stored as a
 * `testBrief` entity.
 *
 * Follows `review.ts`'s two core safeguards:
 *   1. Zero-trust JSON parsing (`parseTestBrief`).
 *   2. Never invent facts the ticket or PR does not contain — if a ticket is
 *      too vague or thin to test safely, mark `readiness = 'needs_info'` and
 *      emit concrete `open_questions` for the developer instead of guessing.
 */
import {
  sourceFingerprint,
  TEST_BRIEF_READINESS,
  type CodeRef,
  type TestBriefReadiness,
  type TestStep,
} from '@kolibri/shared';
import { all, get, type Row } from '../../kernel/platform/db/index.ts';
import { env } from '../../kernel/platform/env.ts';
import { uid } from '../../kernel/platform/ids.ts';
import { serverClock } from '../../kernel/write-path/bootstrap.ts';
import { serialize, writeEntity } from '../../kernel/write-path/repo.ts';
import { AiError, modelFor, type AiRequest } from '../ai-review/model.ts';
import { recordWorkspaceUsage } from '../ai-review/usage.ts';
import { linkedFeedbackRows } from './feedback.ts';

const MAX_TOKENS = 2000;
const MAX_DESCRIPTION = 6000;
const MAX_PR_SUMMARY = 4000;

export const TEST_BRIEF_SYSTEM = `You translate software engineering tickets into clear, jargon-free testing briefs for QA engineers and non-technical business testers.

Your job:
1. Explain what changed in plain, user-facing language ("summary"). Avoid file paths, SQL table names, class names, or internal refactor jargon unless a tester needs to know a visible UI label or URL.
2. Tell the tester where to test ("where_to_test") using any preview URL, staging info, or app screen mentioned in the ticket or linked PRs.
3. List concrete preconditions ("preconditions": accounts, roles, sample data, feature switches) and ordered test steps ("steps": title, user actions in "instructions", and observable outcome in "expected").
4. Note regression risks or out-of-scope caveats ("risks").
5. If Review Checklist Criteria are provided, ensure test steps cover and verify them cleanly without copying template boilerplate verbatim.
6. If the ticket and linked PRs lack enough information to write reliable test steps (for example, a 3-word title with an empty description and no PR summary), set "readiness" to "needs_info", keep "steps" empty or minimal, and put what only the developer can answer into "open_questions".

Rules that matter more than completeness:
- Never invent URLs, credentials, menu labels, prices, or behaviors not grounded in the ticket, subtasks, or linked PR context.
- Keep steps actionable for someone who did not write the code.
- Return JSON matching the schema and nothing else.`;

export const TEST_BRIEF_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['readiness', 'summary', 'where_to_test', 'preconditions', 'steps', 'risks', 'open_questions'],
  properties: {
    readiness: { type: 'string', enum: ['ready', 'needs_info'] },
    summary: { type: 'string' },
    where_to_test: { type: ['string', 'null'] },
    preconditions: { type: 'array', items: { type: 'string' } },
    steps: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'instructions', 'expected'],
        properties: {
          title: { type: 'string' },
          instructions: { type: 'string' },
          expected: { type: 'string' },
        },
      },
    },
    risks: { type: 'array', items: { type: 'string' } },
    open_questions: { type: 'array', items: { type: 'string' } },
  },
};

export interface ParsedTestBrief {
  readiness: TestBriefReadiness;
  summary: string;
  where_to_test: string | null;
  preconditions: string[];
  steps: TestStep[];
  risks: string[];
  open_questions: string[];
  source_fingerprint: string;
  model: string;
}

function outerObject(text: string): string | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fenced ? fenced[1] : text).trim();
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  return body.slice(start, end + 1);
}

const cleanText = (value: unknown, limit: number): string =>
  (typeof value === 'string' ? value : '').trim().slice(0, limit);

const stringList = (raw: unknown, maxItems: number, maxLen: number): string[] =>
  (Array.isArray(raw) ? raw : [])
    .map((entry) => cleanText(entry, maxLen))
    .filter(Boolean)
    .slice(0, maxItems);

function readSteps(raw: unknown): TestStep[] {
  if (!Array.isArray(raw)) return [];
  const out: TestStep[] = [];
  for (let i = 0; i < raw.length && out.length < 15; i++) {
    const entry = raw[i];
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const title = cleanText(item.title, 200);
    const instructions = cleanText(item.instructions, 600);
    const expected = cleanText(item.expected, 500);
    if (!title && !instructions) continue;
    out.push({
      id: `step-${i + 1}`,
      title: title || `Step ${i + 1}`,
      instructions: instructions || title,
      expected: expected || 'Works as described without errors.',
    });
  }
  return out;
}

/**
 * Zero-trust parser for model replies. Rejects malformed responses rather than
 * writing half-baked JSON into a synced `testBrief` row.
 */
export function parseTestBrief(text: string, model: string, fingerprint: string): ParsedTestBrief {
  const json = outerObject(text);
  if (!json) throw new AiError('The model answered with something that was not a test brief', false);

  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(json) as Record<string, unknown>;
  } catch {
    throw new AiError('The model answered with something that was not a test brief', false);
  }

  const summary = cleanText(raw.summary, 1500);
  if (!summary) throw new AiError('The model returned an empty test brief summary', false);

  const whereRaw = cleanText(raw.where_to_test, 500);
  const preconditions = stringList(raw.preconditions, 12, 300);
  const steps = readSteps(raw.steps);
  const risks = stringList(raw.risks, 10, 300);
  const open_questions = stringList(raw.open_questions, 8, 300);

  let readiness: TestBriefReadiness = (TEST_BRIEF_READINESS as readonly string[]).includes(String(raw.readiness))
    ? (raw.readiness as TestBriefReadiness)
    : 'ready';
  if (readiness === 'draft') readiness = steps.length ? 'ready' : 'needs_info';
  if (steps.length === 0 && open_questions.length > 0) readiness = 'needs_info';

  return {
    readiness,
    summary,
    where_to_test: whereRaw || null,
    preconditions,
    steps,
    risks,
    open_questions,
    source_fingerprint: fingerprint,
    model,
  };
}

/**
 * Assemble task + subtask + linked PR context for the model.
 * Assignees, dates, estimates, and private comments stay inside the instance.
 */
export function describeTaskForTesting(task: Row, codeRefs: readonly Row[]): { prompt: string; fingerprint: string } {
  const project = get<Row>(`SELECT name FROM projects WHERE id = ?`, task.project_id);
  const state = get<Row>(`SELECT name FROM states WHERE id = ?`, task.state_id);

  let labelIds: string[] = [];
  try {
    const parsed = JSON.parse(String(task.labels ?? '[]'));
    if (Array.isArray(parsed)) labelIds = parsed.map(String);
  } catch {
    labelIds = [];
  }
  const labels = labelIds.length
    ? all<Row>(
      `SELECT name FROM labels WHERE id IN (${labelIds.map(() => '?').join(',')}) AND deleted_at IS NULL`,
      ...labelIds,
    ).map((row) => String(row.name))
    : [];

  const subtasks = all<Row>(
    `SELECT t.identifier, t.title, s.group_key
       FROM tasks t LEFT JOIN states s ON s.id = t.state_id
      WHERE t.parent_id = ? AND t.deleted_at IS NULL
      ORDER BY t.sort_order LIMIT 20`,
    task.id,
  );

  const description = String(task.description ?? '').trim();
  const lines = [
    `Project: ${project?.name ?? 'unknown'}`,
    `Ticket: ${String(task.identifier ?? '')}`,
    `Column: ${state?.name ?? 'unknown'}`,
    ...(labels.length ? [`Labels: ${labels.join(', ')}`] : []),
    '',
    `Title: ${String(task.title ?? '')}`,
    '',
    'Description:',
    description ? description.slice(0, MAX_DESCRIPTION) : '(empty)',
  ];

  if (subtasks.length) {
    lines.push('', 'Subtasks:');
    for (const sub of subtasks) {
      lines.push(`- [${sub.group_key === 'completed' ? 'x' : ' '}] ${sub.identifier}: ${sub.title}`);
    }
  }

  let prBudget = MAX_PR_SUMMARY;
  if (codeRefs.length) {
    lines.push('', 'Linked Pull Requests / Code References:');
    for (const ref of codeRefs.slice(0, 6)) {
      const header = `- ${ref.kind === 'pr' && ref.number ? `PR #${ref.number}` : ref.repo}: ${ref.title} (state: ${ref.state}${ref.ci_status ? `, ci: ${ref.ci_status}` : ''}${ref.branch ? `, branch: ${ref.branch}` : ''})`;
      lines.push(header);
      if (ref.preview_url) lines.push(`  Preview URL: ${ref.preview_url}`);
      const body = String(ref.summary ?? '').trim();
      if (body && prBudget > 0) {
        const snippet = body.slice(0, Math.min(prBudget, 1500));
        prBudget -= snippet.length;
        lines.push(`  PR Notes: ${snippet}`);
      }
    }
  }

  const checklistSeen = new Set<string>();
  const checklistItems: string[] = [];
  for (const fb of linkedFeedbackRows(String(task.id))) {
    for (const sub of fb.subtasks) {
      const title = sub.title.trim();
      if (!title || checklistSeen.has(title)) continue;
      checklistSeen.add(title);
      checklistItems.push(title);
      if (checklistItems.length >= 12) break;
    }
    if (checklistItems.length >= 12) break;
  }
  if (checklistItems.length) {
    lines.push('', 'Review Checklist Criteria (from linked feedback tickets):');
    for (const item of checklistItems) {
      lines.push(`- ${item}`);
    }
  }

  const fp = sourceFingerprint(
    {
      title: String(task.title ?? ''),
      description: String(task.description ?? ''),
      subtask_titles: subtasks.map((s) => String(s.title ?? '')),
    },
    codeRefs.map((ref) => ({
      external_id: String(ref.external_id ?? ''),
      head_sha: ref.head_sha ? String(ref.head_sha) : null,
      state: (ref.state ? String(ref.state) : 'open') as CodeRef['state'],
    })),
  );

  return { prompt: lines.join('\n'), fingerprint: fp };
}

export async function generateAndSaveTestBrief(
  task: Row,
  actorId: string,
  options: { system?: boolean; automatic?: boolean } = {},
): Promise<Row> {
  const chosen = modelFor(env.aiProvider);
  if (!chosen) throw new AiError('No model is configured', true);

  const codeRefs = all<Row>(
    `SELECT * FROM code_refs WHERE task_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC`,
    task.id,
  );
  const { prompt, fingerprint } = describeTaskForTesting(task, codeRefs);
  const overrideModel = env.ai.testingModel || undefined;
  const usedModel = overrideModel || chosen.model;

  const request: AiRequest = {
    system: TEST_BRIEF_SYSTEM,
    user: prompt,
    maxTokens: MAX_TOKENS,
    model: overrideModel,
    shape: { name: 'test_brief', schema: TEST_BRIEF_SCHEMA },
    onUsage: (usage) => recordWorkspaceUsage(String(task.workspace_id), 'testing', usage),
  };

  const reply = await chosen.ask(request);
  const parsed = parseTestBrief(reply, usedModel, fingerprint);

  const existing = get<Row>(
    `SELECT * FROM test_briefs WHERE task_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1`,
    task.id,
  );

  if (options.automatic) {
    // Re-check after the async AI call so we never write onto a deleted task or
    // clobber a human/MCP brief saved while the model request was in flight.
    const liveTask = get<Row>(`SELECT deleted_at FROM tasks WHERE id = ?`, task.id);
    if (!liveTask || liveTask.deleted_at) {
      return existing ? (serialize('testBrief', existing) ?? existing) : (null as unknown as Row);
    }
    if (
      existing
      && (existing.source_kind === 'mcp' || existing.source_kind === 'human')
      && String(existing.summary ?? '').trim()
    ) {
      return serialize('testBrief', existing) ?? existing;
    }
  }
  const briefId = existing ? String(existing.id) : uid();
  const { row } = writeEntity('testBrief', briefId, {
    workspace_id: task.workspace_id,
    project_id: task.project_id,
    task_id: task.id,
    readiness: parsed.readiness,
    summary: parsed.summary,
    where_to_test: parsed.where_to_test,
    preconditions: parsed.preconditions,
    steps: parsed.steps,
    risks: parsed.risks,
    open_questions: parsed.open_questions,
    source_kind: 'ai',
    model: parsed.model,
    source_fingerprint: parsed.source_fingerprint,
    authored_by: actorId || null,
  }, {
    workspaceId: String(task.workspace_id),
    actorId: actorId || String(task.created_by ?? ''),
    hlc: serverClock.now(),
    system: options.system,
  });

  return serialize('testBrief', row) ?? row;
}
