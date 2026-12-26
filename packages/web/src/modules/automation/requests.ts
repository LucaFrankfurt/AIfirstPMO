/**
 * The questions about rules only the server can answer, and the one change
 * that is not an ordinary edit.
 *
 * A rule is read from the mirror like everything else, and switched, named and
 * deleted through the queue. Saving what it *says* goes straight to the
 * server: it is one thought, checked as one, and never merged with somebody
 * else's half — see `save.ts` over there.
 */
import type { Automation, Filters, RuleDefinition } from '@kolibri/shared';
import { api } from '../../kernel/sync/api';
import { pull } from '../../kernel/sync/sync';

export interface RuleDraft {
  name: string;
  project_id: string | null;
  definition: RuleDefinition;
  enabled?: boolean;
  base?: number | null;
  include_present?: boolean;
}

export interface RunDetail {
  changed?: { field: string; from: unknown; to: unknown }[];
  filed?: string[];
  told?: string[];
  commented?: boolean;
  sent?: string[];
  skipped?: { index: number; why: string }[];
  missed?: Filters[];
  error?: string;
}

export interface Run {
  id: string;
  automation_id: string;
  rule_name: string | null;
  task_id: string;
  task_identifier?: string | null;
  task_title?: string | null;
  page_title?: string | null;
  created_identifier?: string | null;
  actor_id: string | null;
  skipped: string;
  detail: RunDetail | null;
  /** About work this reader may not open: that it ran, and nothing else. */
  hidden: boolean;
  created_at: number;
}

export interface Tried {
  checks: { filter: Filters; ok: boolean }[][];
  outcome: { skipped: string; detail: RunDetail } | null;
  present: { count: number; tasks: { id: string; identifier: string; title: string }[] } | null;
}

export interface Version {
  id: string;
  what: 'saved' | 'on' | 'off' | 'deleted' | 'restored';
  actor_id: string;
  via: string | null;
  snapshot: Partial<Automation>;
  created_at: number;
}

export type DeletedRule = Automation & { version: string | null; deleted_by: string | null };

/** Save it, and have the mirror hold what the server made of it before the screen goes on. */
export async function saveRule(workspaceId: string, id: string | null, draft: RuleDraft): Promise<Automation> {
  const saved = id
    ? await api.put<Automation>(`/api/rules/${id}`, draft)
    : await api.post<Automation>(`/api/workspaces/${workspaceId}/rules`, draft);
  await pull();
  return saved;
}

export const tryRule = (workspaceId: string, draft: RuleDraft, taskId?: string, answers?: Record<string, string>): Promise<Tried> =>
  api.post(`/api/workspaces/${workspaceId}/rules/try`, { ...draft, task_id: taskId, answers });

export const pressRule = (id: string, taskIds: string[], answers: Record<string, string>): Promise<{ results: { task_id: string; outcome: { skipped: string; detail: RunDetail } }[] }> =>
  api.post(`/api/rules/${id}/press`, { task_ids: taskIds, answers });

export const ruleRuns = (id: string): Promise<Run[]> => api.get(`/api/automations/${id}/runs`);
export const workspaceRuns = (workspaceId: string, problems = false): Promise<Run[]> =>
  api.get(`/api/workspaces/${workspaceId}/rule-runs${problems ? '?problems=1' : ''}`);
export const taskRuns = (taskId: string): Promise<Run[]> => api.get(`/api/tasks/${taskId}/rule-runs`);

export const ruleVersions = (id: string): Promise<Version[]> => api.get(`/api/rules/${id}/versions`);
export const deletedRules = (workspaceId: string): Promise<DeletedRule[]> => api.get(`/api/workspaces/${workspaceId}/rules/deleted`);
export async function restoreRule(id: string, version: string): Promise<void> {
  await api.post(`/api/rules/${id}/versions/${version}/restore`);
  await pull();
}

export const unownedRules = (workspaceId: string): Promise<Automation[]> => api.get(`/api/workspaces/${workspaceId}/rules/unowned`);
export async function adoptRules(workspaceId: string): Promise<void> {
  await api.post(`/api/workspaces/${workspaceId}/rules/unowned`);
  await pull();
}

export const letIns = (projectId: string): Promise<{ rule: Automation; let_in: boolean }[]> => api.get(`/api/projects/${projectId}/let-in`);
/** `read` is the version that was on the screen: a rule saved since is refused, not let in unread. */
export async function setLetIn(projectId: string, rule: Automation, allow: boolean): Promise<void> {
  await api.post(`/api/projects/${projectId}/let-in`, { rule_id: rule.id, allow, saved_at: rule.saved_at ?? null });
  await pull();
}
