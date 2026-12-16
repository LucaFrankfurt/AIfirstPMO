/**
 * The roadmap's rule on this device: what the server last said it was, and a
 * change decided here that the server has not taken yet.
 *
 * The queue itself — kept with its moment, sent with the next good sync, the
 * later decision standing — is `settingQueue` in the kernel, which this was
 * the first version of; the standard dashboard is the second setting on it.
 * What is the roadmap's here is the shape of the rule, its address, and the
 * count of products a rule took off at once.
 */
import { settingQueue, type SettingOutcome } from '../../kernel/sync/setting-queue';

/** The rule as the server states it. */
export interface Rule {
  hide_available_after_days: number | null;
  decided_at?: number | null;
  decided_by?: string | null;
}

/** A change decided on this device and not yet taken. */
export interface Pending {
  hide_available_after_days: number | null;
  decided_at: number;
}

/** What became of the last change this device sent from its queue. */
export type Outcome = SettingOutcome<Rule>;

const validDays = (days: unknown): days is number | null => days === null || (typeof days === 'number' && days > 0);

const rules = settingQueue<{ hide_available_after_days: number | null }, Rule, Rule & { hidden_now?: number }>({
  prefix: 'kolibri.roadmapRule.',
  path: (workspaceId) => `/api/workspaces/${workspaceId}/roadmap-rule`,
  method: 'PATCH',
  read: (raw) => {
    const rule = raw as Rule | undefined;
    return rule && typeof rule === 'object' && validDays(rule.hide_available_after_days) ? rule : undefined;
  },
  readDecision: (raw) => {
    const days = (raw as { hide_available_after_days?: unknown } | undefined)?.hide_available_after_days;
    return validDays(days) ? { hide_available_after_days: days } : undefined;
  },
  standing: (answer) => ({ hide_available_after_days: answer.hide_available_after_days, decided_at: answer.decided_at, decided_by: answer.decided_by }),
  newerCode: 'roadmap_rule_newer',
});

export const rememberedRule = rules.remembered;
export const rememberRule = rules.remember;
export const pendingRule = (workspaceId: string): Pending | undefined => rules.pending(workspaceId);
export const lastOutcome = rules.lastOutcome;
export const forgetOutcome = rules.forgetOutcome;
export const onRuleChange = rules.onChange;
export const queueRule = (workspaceId: string, days: number | null): Pending => rules.queue(workspaceId, { hide_available_after_days: days });
export const flushRules = rules.flush;
export const installRoadmapRuleQueue = rules.install;

/**
 * Send a decision. Returns the rule as it now stands and how many it took off;
 * throws what the request threw, with a decision somebody overruled turned
 * into an `overruled` outcome rather than an error.
 */
export async function sendRule(workspaceId: string, decision: Pending): Promise<{ rule: Rule; hidden: number } | { overruled: Rule }> {
  const sent = await rules.send(workspaceId, decision);
  if ('overruled' in sent) return sent;
  return { rule: rules.remembered(workspaceId) ?? { hide_available_after_days: sent.saved.hide_available_after_days }, hidden: sent.saved.hidden_now ?? 0 };
}
