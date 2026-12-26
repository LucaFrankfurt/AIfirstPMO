/**
 * Opening the builder, a template, or a button's question, from anywhere.
 *
 * A column's menu, the search palette and a task's pane all open the same
 * dialogs, and none of them can hold one: a menu is gone the moment something
 * in it is chosen. So they ask, and `RuleHost` — mounted once, beside the
 * toasts — answers.
 */
import type { Automation, Task } from '@kolibri/shared';
import type { RuleSeed } from './editor';

export type RuleRequest =
  /** `switchOn`: opened by its switch, which could not turn it on as it was. Saving it does, then. */
  | { open: 'editor'; ruleId?: string; seed?: RuleSeed; switchOn?: boolean }
  | { open: 'template'; templateId: string }
  | { open: 'press'; rule: Automation; tasks: Task[] }
  | { open: 'runs'; task: Task };

type Listener = (request: RuleRequest) => void;
let listener: Listener | null = null;

export function onRuleRequest(next: Listener): () => void {
  listener = next;
  return () => { if (listener === next) listener = null; };
}

export const openRule = (request: { ruleId?: string; seed?: RuleSeed; switchOn?: boolean }): void => listener?.({ open: 'editor', ...request });
export const showRuns = (task: Task): void => listener?.({ open: 'runs', task });
export const openTemplate = (templateId: string): void => listener?.({ open: 'template', templateId });
export const askToPress = (rule: Automation, tasks: Task[]): void => listener?.({ open: 'press', rule, tasks });
