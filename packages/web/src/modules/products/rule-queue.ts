/**
 * The roadmap's rule on this device: what the server last said it was, and a
 * change decided here that the server has not taken yet.
 *
 * The rule is a setting of the workspace, not a row, so it has no place in the
 * mirror or the outbox — and the first version simply could not be changed
 * offline, which is the one thing an offline-first app is not allowed to say.
 * So a change made without a connection is kept here with the moment it was
 * decided, and sent the next time the sync layer reports a good pull: not on
 * `online` alone, because a network that is up is not yet a session that is
 * signed in, and a refusal for that would throw the change away.
 *
 * The moment matters because somebody else may change the rule meanwhile. The
 * server keeps the later *decision* (`setRoadmapRule`), and when this one turns
 * out to be older it says so rather than quietly winning or quietly losing;
 * the screen then shows what stands and that this change was not taken.
 *
 * Without React on purpose: `installRoadmapRuleQueue` runs at start from the
 * shell's wiring, and pulling the roadmap's screens into the first load to
 * flush one number would be the wrong trade.
 */
import { api, ApiError, isOffline } from '../../kernel/sync/api';
import { now } from '../../kernel/sync/clock';
import { subscribeSync } from '../../kernel/sync/sync';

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
export type Outcome = { kind: 'overruled'; rule: Rule } | { kind: 'refused'; reason: string };

const RULE = 'kolibri.roadmapRule.';
const PENDING = 'kolibri.roadmapRule.pending.';
const OUTCOME = 'kolibri.roadmapRule.outcome.';

const read = <T>(key: string): T | undefined => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) as T : undefined;
  } catch {
    return undefined;
  }
};
const write = (key: string, value: unknown): void => {
  try {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage refused: it is asked again next time */
  }
};

const validDays = (days: unknown): days is number | null => days === null || (typeof days === 'number' && days > 0);

/**
 * The rule as this device last heard it. Anything but the one shape is nothing
 * remembered: a corrupt entry must not say a rule exists that nobody set.
 */
export function rememberedRule(workspaceId: string): Rule | undefined {
  const rule = read<Rule>(RULE + workspaceId);
  return rule && validDays(rule.hide_available_after_days) ? rule : undefined;
}

/**
 * Keep the rule as the server said it, and tell whoever draws it. The telling
 * is the point: the line under the roadmap read the remembered rule only when
 * something else redrew the screen, and on a screen nothing else redrew it
 * never appeared at all — the walkthrough found that, a person could have.
 */
export const rememberRule = (workspaceId: string, rule: Rule): void => {
  write(RULE + workspaceId, rule);
  tell();
};

export function pendingRule(workspaceId: string): Pending | undefined {
  const pending = read<Pending>(PENDING + workspaceId);
  return pending && validDays(pending.hide_available_after_days) && typeof pending.decided_at === 'number' ? pending : undefined;
}

export const lastOutcome = (workspaceId: string): Outcome | undefined => read<Outcome>(OUTCOME + workspaceId);
export const forgetOutcome = (workspaceId: string): void => { write(OUTCOME + workspaceId, undefined); tell(); };

const listeners = new Set<() => void>();
/** Told when the remembered rule, the queued change or its outcome moves. */
export function onRuleChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
const tell = (): void => { for (const listener of listeners) listener(); };

/**
 * Send a decision. Returns the rule as it now stands and how many it took off;
 * throws what the request threw, with a decision somebody overruled turned
 * into an `overruled` outcome rather than an error.
 */
export async function sendRule(workspaceId: string, decision: Pending): Promise<{ rule: Rule; hidden: number } | { overruled: Rule }> {
  try {
    const saved = await api.patch<Rule & { hidden_now: number }>(`/api/workspaces/${workspaceId}/roadmap-rule`, decision);
    const rule: Rule = { hide_available_after_days: saved.hide_available_after_days, decided_at: saved.decided_at, decided_by: saved.decided_by };
    rememberRule(workspaceId, rule);
    // A decision that waited and is older than this one has been overtaken by
    // it — sending it later would only be refused as older anyway.
    if ((pendingRule(workspaceId)?.decided_at ?? Infinity) <= decision.decided_at) write(PENDING + workspaceId, undefined);
    tell();
    return { rule, hidden: saved.hidden_now };
  } catch (error) {
    if (error instanceof ApiError && error.code === 'roadmap_rule_newer') {
      const standing = await api.get<Rule>(`/api/workspaces/${workspaceId}/roadmap-rule`);
      rememberRule(workspaceId, standing);
      tell();
      return { overruled: standing };
    }
    throw error;
  }
}

/** Keep a decision for later, and show it as the rule meanwhile. */
export function queueRule(workspaceId: string, days: number | null): Pending {
  const pending: Pending = { hide_available_after_days: days, decided_at: now() };
  write(PENDING + workspaceId, pending);
  write(OUTCOME + workspaceId, undefined);
  tell();
  return pending;
}

let flushing = false;

/**
 * Send every queued decision this device holds, one workspace at a time.
 *
 * Kept on anything that looks like the connection or the session rather than
 * the decision — offline, a 401, a 5xx — and dropped only on an answer about
 * the decision itself: overruled by a later one, or refused (no longer an
 * admin, a number the server will not take), which is remembered as the
 * outcome so the screen can say what happened to it.
 */
export async function flushRules(): Promise<void> {
  if (flushing) return;
  flushing = true;
  try {
    const keys: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(PENDING)) keys.push(key);
    }
    for (const key of keys) {
      const workspaceId = key.slice(PENDING.length);
      const pending = pendingRule(workspaceId);
      if (!pending) { write(key, undefined); continue; }
      try {
        const sent = await sendRule(workspaceId, pending);
        write(key, undefined);
        if ('overruled' in sent) write(OUTCOME + workspaceId, { kind: 'overruled', rule: sent.overruled } satisfies Outcome);
      } catch (error) {
        if (isOffline(error) || !(error instanceof ApiError) || error.status === 401 || error.status >= 500) break;
        write(key, undefined);
        write(OUTCOME + workspaceId, { kind: 'refused', reason: error.message } satisfies Outcome);
      }
    }
  } finally {
    flushing = false;
    tell();
  }
}

const anyPending = (): boolean => {
  for (let index = 0; index < localStorage.length; index += 1) {
    if (localStorage.key(index)?.startsWith(PENDING)) return true;
  }
  return false;
};

/**
 * Hung off the sync layer by the shell: every good pull is a moment the
 * session is known to work, so a queued decision goes then — including one
 * left from before the app was closed.
 */
export function installRoadmapRuleQueue(): void {
  subscribeSync((status) => {
    if (status.state === 'synced' && anyPending()) void flushRules();
  });
}
