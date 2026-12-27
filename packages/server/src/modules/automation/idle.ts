/**
 * Whether a rule that is on can still do what it says.
 *
 * What is *deleted* switches a rule off, and says so (`noticeGone`). But
 * nothing is deleted when the one person it tells leaves the workspace, the
 * connection it sends on is switched off, the project it files into is closed
 * or its template is reworded: the rule stayed on, read as it always had, and
 * did nothing for ever. Only the log knew, and nobody opens the log of a rule
 * that seems to have nothing to do.
 *
 * This is the one place that says which of that will last. A step that comes
 * to nothing because of *this* task — nobody is on it, somebody had moved it —
 * is the rule working; one that would come to nothing for the next task too,
 * until somebody changes something, is what `lookAfter` in the engine tells
 * whoever saved the rule, once, and marks in the list.
 *
 * Read from the world as it is and not from a run, so it is noticed before the
 * first thing is lost, and so the mark goes by itself when the connection is
 * on again. Only a lead nobody has named needs a run to show it: a rule for
 * whoever has a task, or else the lead, may never come to need one.
 */
import { momentSpec, type Recipient, type RuleDefinition, type RuleStep } from '@kolibri/shared';
import { all, get, type Row } from '../../kernel/platform/db/index.ts';
import { hasFeature } from '../../kernel/platform/features.ts';
import { canSeeProject, parseIds } from '../../kernel/write-path/repo.ts';
import { filesAsAgreed, isOpen, leadsAsAgreed, takesWork } from './facts.ts';

export const IDLE = ['nobody', 'lead', 'no_connection', 'no_area', 'no_access', 'template_moved', 'connection_moved'] as const;
export type Idle = (typeof IDLE)[number];

/** The reasons a step gives in the log that may be one of these: the moment to look. */
export const MAY_LAST: ReadonlySet<string> = new Set([...IDLE, 'no_project']);

export interface World {
  /** Whether the rule may touch this project; `within`, asked by whoever knows the rule. */
  within: (projectId: string) => boolean;
  /** The task a run has just come to nothing for, for want of somebody to turn to; empty where that was about none. */
  seen?: Row;
}

/** Why this rule does not do all it says in this project, or anywhere where it is about none. Null when it does. */
export function idleIn({ row, definition }: { row: Row; definition: RuleDefinition }, home: string | null, world: World): Idle | null {
  const { when } = definition;
  if ((when.on === 'call' || when.on === 'pull_request') && !switchedOn(when.hook, 'in')) return 'no_connection';
  const area = when.on === 'moment' && momentSpec(when.moment)?.feature;
  if (area && !hasFeature(String(row.workspace_id), area)) return 'no_area';
  // Once a step has moved the task, the ones after it are about a task there.
  let at = home;
  for (const step of definition.then) {
    const why = idleStep(row, step, at, world);
    if (why) return why;
    if (step.do === 'move' && step.project) at = step.project;
  }
  return null;
}

function idleStep(row: Row, step: RuleStep, at: string | null, world: World): Idle | null {
  const { workspace_id: workspaceId } = row;
  const takes = (projectId: string) => takesWork(projectId, workspaceId);
  switch (step.do) {
    case 'tell': case 'assign': case 'review': return nobodyLeft(step.who, at, workspaceId, world);
    case 'move': return step.project && !takes(step.project) ? 'no_access' : null;
    case 'task': return step.project && !(takes(step.project) && world.within(step.project)) ? 'no_access' : null;
    case 'file': {
      const template = get<Row>(`SELECT * FROM templates WHERE id = ? AND deleted_at IS NULL`, step.template);
      const target = template && ((template.target_project_id as string | null) ?? at);
      // Without the template the rule is off already, and says why.
      if (!template || !target) return null;
      if (!filesAsAgreed(step, template, at ?? '', [at])) return 'template_moved';
      if (!takes(target) || !world.within(target)) return 'no_access';
      return nobodyLeft(step.who, target, workspaceId, world);
    }
    case 'send':
      if (!switchedOn(step.hook, 'out')) return 'no_connection';
      return at && !isOpen(at) && !leadsAsAgreed(step.leads, step.hook) ? 'connection_moved' : null;
    default: return null;
  }
}

const switchedOn = (hook: string, direction: 'in' | 'out'): boolean =>
  !!get(`SELECT 1 FROM webhooks WHERE id = ? AND direction = ? AND enabled = 1 AND deleted_at IS NULL`, hook, direction);

/**
 * Whether nobody a step names can be reached whatever the task is.
 *
 * Whoever is on a task, filed it or pressed the button is another person each
 * time, so a step that names one of those is never written off. The lead is who
 * two of them turn to where the task has nobody (`resolveRecipients`), so only
 * a task that has nobody says that one is missing: somebody who was left out
 * for having done it themselves was there to be told.
 */
function nobodyLeft(who: readonly Recipient[] | undefined, at: string | null, workspaceId: unknown, { seen }: World): Idle | null {
  if (!who?.length) return null;
  const member = (userId: unknown): boolean => !!get(
    `SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND deleted_at IS NULL`, workspaceId, userId,
  );
  const reached = (userId: unknown): boolean => !!userId && member(userId) && canSeeProject(String(userId), at);
  const lead = (): boolean => !!at && reached(get<Row>(`SELECT lead_id FROM projects WHERE id = ?`, at)?.lead_id);
  let turnsToLead = false;
  for (const { kind, ref } of who) {
    switch (kind) {
      case 'user': if (reached(ref)) return null; break;
      case 'team':
        if (all<Row>(`SELECT user_id FROM team_members WHERE team_id = ? AND deleted_at IS NULL`, ref ?? '').some((row) => reached(row.user_id))) return null;
        break;
      case 'role':
        if (all<Row>(`SELECT user_id FROM workspace_members WHERE workspace_id = ? AND role = ? AND deleted_at IS NULL`, workspaceId, ref ?? '')
          .some((row) => reached(row.user_id))) return null;
        break;
      case 'lead': case 'responsible': case 'reviewer':
        if (!seen || (kind === 'responsible' && parseIds(seen.assignees).length) || (kind === 'reviewer' && seen.reviewer_id) || lead()) return null;
        turnsToLead = true;
        break;
      default: return null;
    }
  }
  return turnsToLead ? 'lead' : 'nobody';
}
