/**
 * A rule's step "send it to …", over the hooks there are.
 *
 * A hook hears events somebody ticked; a rule sends one thing, at the moment
 * and under the conditions it was built for, to the hook it names. The two
 * share everything after that: the row that is retried, the signature, the
 * receiver's key, the log with *Send again*.
 *
 * The engine only knows the port. This fills it, from `wiring.ts`.
 */
import { get, type Row } from '../../kernel/platform/db/index.ts';
import { env } from '../../kernel/platform/env.ts';
import { onRuleSend, type Sending } from '../../modules/automation/engine.ts';
import { taskShape } from './effects.ts';
import { enqueue, RULE_SENT } from './webhooks.ts';
import { ruleMessage } from './wording.ts';

/** False when there is nothing to send on: the hook is gone, switched off, or somebody else's. */
export function sendForRule(hookId: string, sending: Sending): boolean {
  const hook = get<Row>(
    `SELECT * FROM webhooks WHERE id = ? AND workspace_id = ? AND direction = 'out' AND enabled = 1 AND deleted_at IS NULL`,
    hookId, sending.workspaceId,
  );
  if (!hook) return false;
  const { rule, text, task, vars, thing } = sending;
  const format = String(hook.format ?? 'kolibri');
  enqueue(hook, {
    event: RULE_SENT,
    body: JSON.stringify(format === 'kolibri'
      ? { event: RULE_SENT, at: Date.now(), instance: env.publicUrl || null, data: { rule, text, task: task ? taskShape(task) : null, vars } }
      : ruleMessage(format, text, { ...vars, rule: rule.name })),
    subject: [vars.identifier, vars.title].filter(Boolean).join(' ') || text || rule.name,
    // What an administrator has to be able to open before the log tells them the subject.
    about: JSON.stringify({
      ...(task ? { task_id: task.id } : {}), ...(sending.projectId ? { project_id: sending.projectId } : {}), ...(thing ? { of: thing.event, id: thing.id } : {}),
    }),
  });
  return true;
}

/** Hung off the engine by `wiring.ts`. */
export const installRuleSending = (): void => onRuleSend(sendForRule);
