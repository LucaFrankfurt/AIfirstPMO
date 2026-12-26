/**
 * Who a rule means.
 *
 * Selectors, not ids: "whoever leads the project" keeps meaning that after the
 * lead changes. They combine and de-duplicate, so a rule can name two people,
 * the assignees and a team at once.
 */
import type { Recipient } from '@kolibri/shared';
import { all, type Row } from '../../kernel/platform/db/index.ts';
import { canSeeProject, parseIds } from '../../kernel/write-path/repo.ts';

export interface RecipientContext {
  workspaceId: string;
  /** The task it is about, where there is one. */
  task?: Row;
  project?: Row;
  /** Whoever set it off; empty for a clock. */
  actorId: string;
  /** Leave them out — you rarely review your own work. */
  excludeActor: boolean;
  /** The project the work lands in, which everybody named has to be able to open. */
  targetProjectId?: string | null;
  /** What a button was told, by question. */
  answers?: Record<string, string>;
}

export function resolveRecipients(recipients: readonly Recipient[], context: RecipientContext): string[] {
  const out: string[] = [];
  const add = (id: unknown) => {
    if (typeof id === 'string' && id && !out.includes(id)) out.push(id);
  };
  const onIt = parseIds(context.task?.assignees);
  const lead = () => add(context.project?.lead_id);

  for (const recipient of recipients) {
    switch (recipient.kind) {
      case 'user': add(recipient.ref); break;
      case 'assignees': onIt.forEach(add); break;
      case 'creator': add(context.task?.created_by); break;
      case 'actor': add(context.actorId); break;
      case 'lead': lead(); break;
      // Most of a real team's open work has nobody on it, and "tell whoever is
      // on it" about that work told nobody.
      case 'responsible': if (onIt.length) onIt.forEach(add); else lead(); break;
      case 'reviewer': if (context.task?.reviewer_id) add(context.task.reviewer_id); else lead(); break;
      case 'answer': add(context.answers?.[String(recipient.ref ?? '')]); break;
      case 'team':
        all<Row>(
          `SELECT user_id FROM team_members WHERE team_id = ? AND workspace_id = ? AND deleted_at IS NULL`,
          recipient.ref ?? '', context.workspaceId,
        ).forEach((member) => add(member.user_id));
        break;
      case 'role':
        all<Row>(
          `SELECT user_id FROM workspace_members WHERE workspace_id = ? AND role = ? AND deleted_at IS NULL`,
          context.workspaceId, recipient.ref ?? '',
        ).forEach((member) => add(member.user_id));
        break;
      default:
    }
  }

  // `actor` asks for the actor on purpose, so an explicit selector wins over
  // the blanket exclusion — otherwise the two options would contradict.
  const wantsActor = recipients.some((recipient) => recipient.kind === 'actor' || recipient.kind === 'answer');
  const present = context.excludeActor && !wantsActor ? out.filter((id) => id !== context.actorId) : out;
  const members = new Set(all<Row>(
    `SELECT user_id FROM workspace_members WHERE workspace_id = ? AND deleted_at IS NULL`, context.workspaceId,
  ).map((row) => String(row.user_id)));

  // Nobody is given, or told about, work they cannot open.
  return present.filter((id) => members.has(id) && (!context.targetProjectId || canSeeProject(id, context.targetProjectId)));
}
