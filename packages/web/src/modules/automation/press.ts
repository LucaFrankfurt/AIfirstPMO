/**
 * Pressing a button.
 *
 * What it does to the task itself is done here, from the same plan the server
 * would make, so it is on the screen at once and works on a train; the changes
 * go through the queue like any others and say which button they came from.
 * Only a button that does something this device cannot — file a template, tell
 * somebody, send something on — is handed to the server whole.
 */
import { definitionOf, fillText, planSteps, worksOffline, type Automation, type RuleDefinition, type RuleStep, type Task } from '@kolibri/shared';
import { comment, moveTasksToProject, remove, updateTasks, vocabularyOf } from '../../kernel/sync/mutations';
import { byId, list } from '../../kernel/sync/store';
import { asButton, pull } from '../../kernel/sync/sync';
import { serverOrigin } from '../../kernel/sync/server';
import { holds, namesOf, planContext } from './mirror';
import { pressRule } from './requests';

/** The buttons every one of these tasks offers, in the order somebody gave them. */
export function buttonsFor(tasks: Task[]): { rule: Automation; definition: RuleDefinition }[] {
  if (!tasks.length) return [];
  const out: { rule: Automation; definition: RuleDefinition }[] = [];
  for (const rule of list('automation', (row) => !!row.enabled && tasks.every((task) => !row.project_id || row.project_id === task.project_id))) {
    const definition = definitionOf(rule);
    if (definition?.when.on === 'button' && tasks.every((task) => holds(rule, definition, task))) out.push({ rule, definition });
  }
  return out.sort((a, b) => (a.rule.sort_order < b.rule.sort_order ? -1 : 1));
}

export interface Pressed {
  /** How many tasks it did something to. */
  count: number;
  /** The ones somebody is done with here: in another project, or put aside, dropped or finished. */
  left: string[];
  /** Absent for what cannot be taken back: a message is out. */
  undo?: () => void;
  /** What stopped it, in the server's words. */
  error?: string;
}

/**
 * Whether a press was the end of this task for whoever pressed.
 *
 * Accepting, deferring and rejecting are; "Start" is not, and a pane that ran
 * on to the next task then would take the one just started away from under
 * its new owner.
 */
function finishedWith(was: Task, now: Task | undefined): boolean {
  if (!now || now.project_id !== was.project_id) return true;
  return now.state_id !== was.state_id && byId('state', now.state_id)?.group_key !== 'started';
}

/** The fields a move decides, which a later step may have changed its mind about. */
const LANDED = ['state_id', 'labels', 'cycle_id', 'module_id'] as const;

function pressHere(rule: Automation, definition: RuleDefinition, tasks: Task[], me: string, answers: Record<string, string>): Pressed {
  const undos: (() => void)[] = [];
  const touched = new Set<string>();
  const left = new Set<string>();
  asButton(rule.id, () => {
    const plans = tasks.map((task) => ({ task, plan: planSteps(definition.then, task, planContext(definition, task, me, answers, vocabularyOf)) }));
    const byProject = new Map<string, Task[]>();
    for (const { task, plan } of plans) if (plan.project) byProject.set(plan.project.id, [...(byProject.get(plan.project.id) ?? []), task]);
    for (const [project, moving] of byProject) {
      const moved = moveTasksToProject(moving.map((task) => task.id), project);
      for (const id of moved.ids) left.add(id);
      undos.push(moved.undo);
    }
    const final = new Map(plans.map(({ task, plan }) => [task.id, {
      ...(plan.project ? Object.fromEntries(LANDED.map((field) => [field, plan.patch[field] ?? task[field] ?? null])) : {}),
      ...plan.patch,
    }]));
    const changed = updateTasks(tasks.map((task) => byId('task', task.id) ?? task), (task) => final.get(task.id) ?? {});
    undos.push(changed.undo);
    for (const { task, plan } of plans) {
      if (plan.project || Object.keys(plan.patch).length) touched.add(task.id);
      for (const { step } of plan.rest) {
        const said = saying(step, definition, byId('task', task.id) ?? task, me, answers);
        if (!said) continue;
        touched.add(task.id);
        const id = comment({ task_id: task.id }, said, me);
        undos.push(() => remove('comment', id));
      }
    }
  });
  for (const task of tasks) if (finishedWith(task, byId('task', task.id))) left.add(task.id);
  return { count: touched.size, left: [...left], undo: () => { for (const undo of undos.reverse()) undo(); } };
}

/** A comment with its names filled in: the ones the server would fill, from the mirror. */
function saying(step: RuleStep, definition: RuleDefinition, task: Task, me: string, answers: Record<string, string>): string | null {
  if (step.do !== 'comment') return null;
  const names = namesOf(definition);
  const asked = definition.when.on === 'button' ? definition.when.ask ?? [] : [];
  return fillText(step.text, {
    identifier: task.identifier, title: task.title, project: names('project', task.project_id) ?? '', state: names('state', task.state_id ?? '') ?? '',
    actor: names('user', me) ?? '', url: `${serverOrigin() || globalThis.location?.origin || ''}/t/${task.id}`,
    ...Object.fromEntries(asked.map((question) => [question.id, question.kind === 'person' ? names('user', answers[question.id] ?? '') ?? '' : answers[question.id] ?? ''])),
  });
}

export async function press(rule: Automation, definition: RuleDefinition, tasks: Task[], me: string, answers: Record<string, string>): Promise<Pressed> {
  if (worksOffline(definition)) return pressHere(rule, definition, tasks, me, answers);
  const { results } = await pressRule(rule.id, tasks.map((task) => task.id), answers);
  const before = new Map(tasks.map((task) => [task.id, { ...task }]));
  await pull();
  const failed = results.find((result) => result.outcome.skipped === 'failed' || result.outcome.skipped === 'limit');
  return {
    count: results.filter((result) => result.outcome.skipped === '').length,
    left: tasks.filter((task) => finishedWith(before.get(task.id)!, byId('task', task.id))).map((task) => task.id),
    ...(failed ? { error: failed.outcome.detail.error } : {}),
  };
}
