/**
 * The questions about rules only the server can answer, and the one change
 * that is not an ordinary edit.
 *
 * A rule is read from the mirror like everything else, and switched, named and
 * deleted through the queue. Saving what it *says* goes straight to the
 * server: it is one thought, checked as one, and never merged with somebody
 * else's half — see `save.ts` over there.
 */
import type { Automation, RuleCondition, RuleDefinition } from '@kolibri/shared';
import { api } from '../../kernel/sync/api';
import { flush, pull } from '../../kernel/sync/sync';

export interface RuleDraft {
  /** For trying it: the rule this is a draft of. */
  id?: string;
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
  skipped?: { index: number; why: string; needs?: string[] }[];
  missed?: RuleCondition[];
  /** What the task had instead, for each of them. Not in a line from before that was kept. */
  had?: (RuleCondition | null)[];
  /** How often it had run in ten minutes, when it was stopped for that. */
  often?: number;
  /** Beside it: what it was about waits, and the rule takes it up later. */
  waits?: boolean;
  /** Which alert or order a call was about, by the value of its key. */
  about?: string;
  error?: string;
  /** Beside the error, which is English: the column, and the roles it is kept for. */
  closed?: { column: string; roles: string[] };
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

/** What a step would write, with its names filled in: a message, a comment, what is sent, or a task's title and its description. */
export interface RunText {
  index: number;
  do: 'tell' | 'comment' | 'task' | 'send';
  text: string;
  more?: string;
}

/** What one rule made of a call: the reasons of a run, and a few of its own. See `automation/calls.ts` on the server. */
export interface CallAnswer {
  skipped: string;
  missed?: { path: string; is: string[]; was: string | null };
  /** For `cut`: entries of the list nobody looked at. */
  left?: number;
  detail?: RunDetail;
  /** Only while a rule is tried. */
  texts?: RunText[];
}

export interface Tried {
  checks: { filter: RuleCondition; ok: boolean }[][];
  outcome: { skipped: string; detail: RunDetail; texts?: RunText[] } | null;
  present: { count: number; tasks: { id: string; identifier: string; title: string }[] } | null;
  /** The task is in a private project that has not let this rule in. */
  asks?: boolean;
  /** What each entry of a call would come to, and the title of the task it is or would be about. */
  calls?: (CallAnswer & { title: string | null })[];
}

export interface Version {
  id: string;
  what: 'saved' | 'on' | 'off' | 'moved' | 'deleted' | 'restored';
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
export const tryOnCall = (workspaceId: string, draft: RuleDraft, body: unknown): Promise<Tried> =>
  api.post(`/api/workspaces/${workspaceId}/rules/try`, { ...draft, body });

/** `press` is this press by name: sent again under it, nothing is done a second time. */
export const pressRule = (id: string, taskIds: string[], answers: Record<string, string>, press: string): Promise<{ results: { task_id: string; outcome: { skipped: string; detail: RunDetail } }[] }> =>
  api.post(`/api/rules/${id}/press`, { task_ids: taskIds, answers, id: press });

export const ruleRuns = (id: string): Promise<Run[]> => api.get(`/api/automations/${id}/runs`);
export const workspaceRuns = (workspaceId: string, problems = false): Promise<Run[]> =>
  api.get(`/api/workspaces/${workspaceId}/rule-runs${problems ? '?problems=1' : ''}`);
export const taskRuns = (taskId: string): Promise<Run[]> => api.get(`/api/tasks/${taskId}/rule-runs`);

export const ruleVersions = (id: string): Promise<Version[]> => api.get(`/api/rules/${id}/versions`);
export const deletedRules = (workspaceId: string): Promise<DeletedRule[]> => api.get(`/api/workspaces/${workspaceId}/rules/deleted`);
/** Answers with the rule, which is back and off where something it needs has gone. */
export async function restoreRule(id: string, version: string): Promise<Automation> {
  const back = await api.post<Automation>(`/api/rules/${id}/versions/${version}/restore`);
  await pull();
  return back;
}

export const unownedRules = (workspaceId: string): Promise<Automation[]> => api.get(`/api/workspaces/${workspaceId}/rules/unowned`);
export async function adoptRules(workspaceId: string): Promise<void> {
  await api.post(`/api/workspaces/${workspaceId}/rules/unowned`);
  await pull();
}

/** Rules several projects have word for word, and the one that would do for all of them. */
export interface SameRules {
  name: string;
  definition: RuleDefinition;
  rules: { id: string; project: { id: string; name: string } }[];
  /** Projects it could run in and does not today: the one rule leaves them out by name. */
  except: { id: string; name: string }[];
}
export const sameRules = (workspaceId: string): Promise<SameRules[]> => api.get(`/api/workspaces/${workspaceId}/rules/same`);
export async function replaceSame(workspaceId: string, rules: string[]): Promise<{ rule: Automation; replaced: string[] }> {
  await flush();
  const done = await api.post<{ rule: Automation; replaced: string[] }>(`/api/workspaces/${workspaceId}/rules/same`, { rules });
  await pull();
  return done;
}
/** `off` names the projects whose rule came back switched off, because something it needs has gone meanwhile. */
export async function undoSame(workspaceId: string, rule: string, replaced: string[]): Promise<{ back: number; off: string[] }> {
  const done = await api.post<{ back: number; off: string[] }>(`/api/workspaces/${workspaceId}/rules/same/undo`, { rule, replaced });
  await pull();
  return done;
}

export const letIns = (projectId: string): Promise<{ rule: Automation; let_in: boolean }[]> => api.get(`/api/projects/${projectId}/let-in`);
/** `read` is the version that was on the screen: a rule saved since is refused, not let in unread. */
export async function setLetIn(projectId: string, rule: Automation, allow: boolean): Promise<void> {
  await api.post(`/api/projects/${projectId}/let-in`, { rule_id: rule.id, allow, saved_at: rule.saved_at ?? null });
  await pull();
}
