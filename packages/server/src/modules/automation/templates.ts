/**
 * Templates: a task, written in advance.
 *
 * Useful on its own — picked by hand, from the quick-add sheet or by an
 * assistant — and what a rule files. All of them come through here, so what
 * you get from the button is what the rule makes.
 */
import { addDays, fillText } from '@kolibri/shared';
import type { Row } from '../../kernel/platform/db/index.ts';
import { env } from '../../kernel/platform/env.ts';
import { uid } from '../../kernel/platform/ids.ts';
import { todayFor } from '../../kernel/i18n/i18n.ts';
import { serverClock } from '../../kernel/write-path/bootstrap.ts';
import { canSeeProject, parseIds, quote, writeEntity, type Cause, type WriteOpts } from '../../kernel/write-path/repo.ts';
import { labelIn } from './facts.ts';

/** Values a text can refer to when it is about a task. Unknown names are left alone. */
export function taskVars(task: Row, project: Row | undefined, actorName: string, state: Row | undefined, days = 0): Record<string, string> {
  return {
    identifier: String(task.identifier ?? ''),
    title: String(task.title ?? ''),
    project: String(project?.name ?? ''),
    actor: actorName,
    state: String(state?.name ?? ''),
    url: `${env.publicUrl || ''}/t/${task.id}`,
    days: String(days),
  };
}

/**
 * The fields of a new task somebody can have filled in before they pick a
 * template for it. The names the task itself has, so what is sent is what is
 * written.
 */
export const TYPED_FIELDS = ['title', 'description', 'priority', 'labels', 'due_date', 'state_id', 'cycle_id', 'recurrence'] as const;
export type TypedFields = Partial<Record<(typeof TYPED_FIELDS)[number], unknown>>;

export interface InstantiateOptions {
  workspaceId: string;
  actorId: string;
  /** Where the task goes. */
  projectId: string;
  assignees?: string[];
  /** What somebody using it by hand has written already. */
  typed?: TypedFields;
  vars?: Record<string, string>;
  /** Those of them somebody here wrote, whose handles name people. What the others bring along is quoted. */
  own?: Record<string, string>;
  /** The rule that files it. Written as the server then, on the rule's own authority. */
  ruleId?: string;
  /** The door it came through, where that was not somebody's own hand. */
  cause?: Cause;
  /** Called before each row is written, so a chain of rules counts a template's parts as well. */
  spend?: () => void;
}

/**
 * Create one real task from a template.
 *
 * The checklist becomes lines to tick in the description, unless the template
 * asks for sub-tasks — and those are given to whoever has the task. They used
 * to be filed with nobody on them, on no project screen, and stayed open for
 * good after the review they belonged to was finished.
 *
 * Whoever it is for hears of it once. A list of five is one piece of work that
 * was handed over, not six.
 *
 * **What somebody has typed stands, and the template fills in the rest.** One
 * title, one priority and one date is theirs or the template's. Of people and
 * labels a task has several, so the template's come on top, and its text under
 * what was written: it is a form to fill in more often than an answer.
 */
export function instantiateTemplate(template: Row, options: InstantiateOptions): Row {
  const { labels, description, ...typed } = options.typed ?? {};
  const vars = options.vars ?? {};
  const prose = (source: string): string => quote(options.workspaceId, fillText(source, vars), fillText(source, options.own ?? {}));
  const opts = (): WriteOpts => (options.spend?.(), {
    workspaceId: options.workspaceId,
    actorId: options.actorId,
    hlc: serverClock.now(),
    ...(options.ruleId ? { system: true, announce: true } : {}),
    ...(options.cause ? { cause: options.cause } : {}),
  });
  const filed = options.ruleId ? { rule_id: options.ruleId, created_by: options.actorId } : {};

  const asTasks = Number(template.as_subtasks ?? 1) !== 0;
  const lines = parseIds(template.subtasks).map((line) => (asTasks ? fillText(line, vars) : prose(line)).trim()).filter(Boolean);
  const written = template.description ? prose(String(template.description)) : '';
  const ticks = asTasks || !lines.length ? '' : lines.map((line) => `- [ ] ${line}`).join('\n');
  // "Always assigned on top of whatever a rule resolves" — said by the type,
  // and until now true only of a template used by hand.
  // Nobody is given work they cannot open: a template is written once and used
  // in projects its people were never in.
  const people = [...new Set([...(options.assignees ?? []), ...parseIds(template.assignees)])]
    .filter((id) => canSeeProject(id, options.projectId));
  const dueDays = template.due_in_days == null ? null : Number(template.due_in_days);

  const { row } = writeEntity('task', uid(), {
    workspace_id: options.workspaceId,
    project_id: options.projectId,
    title: fillText(String(template.title ?? template.name ?? ''), vars) || String(template.name ?? ''),
    description: [description, written, ticks].filter(Boolean).join('\n\n') || null,
    priority: template.priority ?? 'none',
    // The label it means where the task lands: a template for the whole
    // workspace names one by the project it was written in.
    labels: [...new Set([...parseIds(labels), ...parseIds(template.labels)].flatMap((id) => labelIn(options.projectId, id) ?? []))],
    assignees: people,
    estimate: template.estimate ?? null,
    due_date: dueDays == null ? null : addDays(todayFor(options.actorId), dueDays),
    template_id: template.id,
    ...typed,
    ...filed,
  }, opts());

  if (asTasks) {
    for (const title of lines) {
      writeEntity('task', uid(), {
        workspace_id: options.workspaceId,
        project_id: options.projectId,
        title,
        parent_id: row.id,
        assignees: people,
        ...filed,
      }, { ...opts(), part: true });
    }
  }
  return row;
}
