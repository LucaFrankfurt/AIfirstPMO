/**
 * The model's housekeeping, on the hourly sweep: a workspace's days of usage
 * past the thirty anything reads.
 *
 * Here rather than in the AI module for the reason support's chores are in the
 * widget adapter (`adapters/widget/chores.ts`): the sweep is a port of the
 * scheduler, a capability, and a capability filling another's port is a direct
 * import wearing a costume.
 */
import { onSweep } from '../../modules/automation/scheduler.ts';
import { forgetOldWorkspaceUsage } from '../../modules/ai-review/usage.ts';

/** Hung off the sweep by `wiring.ts`. */
export function installAiChores(): void {
  onSweep({ name: 'model usage days', run: (now) => forgetOldWorkspaceUsage(now) });
}
