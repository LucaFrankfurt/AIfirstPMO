/**
 * Pressing a button.
 *
 * What it does to the task itself is done here, from the same plan the server
 * would make, so it is on the screen at once and works on a train; the changes
 * go through the queue like any others and say which button they came from.
 * A button that also does something this device cannot — file a template, tell
 * somebody, send something on — is handed to the server whole. Without a
 * connection it is parted: the task changes here and now, and the rest stands
 * in the queue behind it, to be carried out once when the server is back.
 */
import {
  actionSpec, definitionOf, fellShort, fillText, isDoneGroup, mayEnter, planSteps, quoting, sayClosed, sayDay, worksOffline,
  type Automation, type Plan, type RuleDefinition, type RuleStep, type StepShort, type Task,
} from '@kolibri/shared';
import { currentLocale, translate } from '../../kernel/i18n/i18n';
import { isOffline } from '../../kernel/sync/api';
import { comment, moveTasksToProject, unsay, updateTasks, vocabularyOf } from '../../kernel/sync/mutations';
import { byId, list } from '../../kernel/sync/store';
import { asButton, connected, enqueuePress, flush, pull, withdraw } from '../../kernel/sync/sync';
import { publicOrigin } from '../../kernel/sync/server';
import { holds, namesOf, planContext, reaches } from './mirror';
import { pressRule, type RunDetail } from './requests';

/** The buttons every one of these tasks offers, in the order somebody gave them. */
export function buttonsFor(tasks: Task[]): { rule: Automation; definition: RuleDefinition }[] {
  if (!tasks.length) return [];
  const out: { rule: Automation; definition: RuleDefinition }[] = [];
  for (const rule of list('automation', (row) => !!row.enabled && tasks.every((task) => reaches(row, task.project_id)))) {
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
  /** Steps that came to nothing although the button is there for them, each reason once. */
  short: StepShort[];
  /** On how many of the tasks. */
  shortOn: number;
  /** Something is still to be done by the server, once there is a connection. */
  later?: boolean;
  /** Absent for what cannot be taken back: a message is out. False when a part of it has left, or may have. */
  undo?: () => boolean;
  /** What stopped it, in the server's words. */
  error?: string;
  /** The column this person may not move work into, which stopped all of it. */
  shut?: string;
  /** The project it goes to is one this person cannot put work into, which stopped all of it. */
  closed?: boolean;
}

const NOTHING = { count: 0, left: [], short: [], shortOn: 0 } satisfies Pressed;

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

function shortfall(skipped: readonly StepShort[][]): Pick<Pressed, 'short' | 'shortOn'> {
  const real = skipped.map((entries) => entries.filter((entry) => fellShort(entry.why)));
  const once = new Map(real.flat().map((entry) => [`${entry.index}:${entry.why}:${entry.needs ?? ''}`, entry]));
  return { short: [...once.values()].sort((a, b) => a.index - b.index), shortOn: real.filter((entries) => entries.length).length };
}

/* ---------------------------------------------------------------- planning */

/** The fields a move decides, which a later step may have changed its mind about. */
const LANDED = ['state_id', 'labels', 'cycle_id', 'module_id'] as const;

interface Planned { task: Task; plan: Plan; /** What the task ends on. */ final: Partial<Task> }

/**
 * What the button comes to for each of these, as one press.
 *
 * In rounds, because the tasks may stand in each other's way: a column that
 * wants every part finished lets the parent in once its last part is among what
 * this press finishes. The ones that go first come first, which is also the
 * order the server hears of them in.
 */
function planAll(definition: RuleDefinition, tasks: Task[], me: string, answers: Record<string, string>): Planned[] {
  const finishing = new Set<string>();
  const out: Planned[] = [];
  let open = tasks;
  while (open.length) {
    const kept: Planned[] = [];
    const before = finishing.size;
    for (const task of open) {
      const plan = planSteps(definition.then, task, planContext(definition, task, me, answers, vocabularyOf, finishing));
      // What it ends on. A move decides four fields, and a step after it may have
      // put one of them back to what it was — which a difference does not show.
      const final: Partial<Task> = {
        ...(plan.project ? Object.fromEntries(LANDED.map((field) => [field, plan.patch[field] ?? task[field] ?? null])) : {}), ...plan.patch,
      };
      const waits = plan.skipped.some((skip) => skip.needs?.length);
      (waits ? kept : out).push({ task, plan, final });
      if (!waits && isDoneGroup(byId('state', final.state_id ?? task.state_id)?.group_key)) finishing.add(task.id);
    }
    if (finishing.size === before) return [...out, ...kept];
    open = kept.map(({ task }) => task);
  }
  return out;
}

/* ------------------------------------------------------------- on this side */

/** The part this device leaves to the server, when there is no connection to hand all of it over. */
interface Parted {
  /** One press, whichever way it reaches the server. */
  id: string;
  /**
   * Nothing of it has reached the server. When that is not known, because the
   * answer got lost and not the question, whatever the server could have done
   * already is left to it: it knows this press by its id, and does it once.
   */
  sure: boolean;
}

function pressHere(rule: Automation, definition: RuleDefinition, tasks: Task[], me: string, answers: Record<string, string>, parted?: Parted): Pressed {
  const plans = planAll(definition, tasks, me, answers);

  // Asked before anything is done, because the server does all of a button or
  // nothing: a comment that says "Finished" must not go out beside a move that
  // is refused.
  const role = list('member', (row) => row.user_id === me)[0]?.role;
  for (const { task, plan, final } of plans) {
    if (plan.skipped.some((skip) => skip.why === 'no_access')) return { ...NOTHING, closed: true };
    const column = final.state_id && final.state_id !== task.state_id ? byId('state', final.state_id) : undefined;
    if (column && !mayEnter(column.allowed_roles, role)) return { ...NOTHING, shut: column.name };
  }

  const theirs = (step: RuleStep): boolean => !!parted && (!actionSpec(step.do)?.offline || (step.do === 'comment' && !parted.sure));
  // A column that waits for the parts lets the task in once the server has finished them, so that step is still to come.
  const finishesParts = !!parted && definition.then.some((step) => step.do === 'finish_subtasks');
  const toCome = (skip: StepShort): boolean => finishesParts && !!skip.needs?.includes('subtasks');
  const short = new Map(plans.map(({ task, plan }) => [task.id, plan.skipped.filter((skip) => !toCome(skip))]));
  const undos: (() => void)[] = [];
  const touched = new Set<string>();
  const left = new Set<string>();
  const made = asButton(rule.id, () => {
    const ends = new Map(plans.map(({ task, final }) => [task.id, final]));
    const byProject = new Map<string, string[]>();
    for (const { task, plan } of plans) if (plan.project) byProject.set(plan.project.id, [...(byProject.get(plan.project.id) ?? []), task.id]);
    for (const [project, moving] of byProject) {
      // One change of the task, move and all: see `moveTasksToProject`.
      const moved = moveTasksToProject(moving, project, (task) => ends.get(task.id));
      for (const id of moved.ids) left.add(id);
      undos.push(moved.undo);
    }
    const staying = plans.filter(({ plan }) => !plan.project).map(({ task }) => byId('task', task.id) ?? task);
    undos.push(updateTasks(staying, (task) => (ends.get(task.id) ?? {}) as Record<string, unknown>).undo);
    for (const { task, plan } of plans) {
      if (plan.project || Object.keys(plan.patch).length) touched.add(task.id);
      for (const { step } of plan.rest) {
        const said = theirs(step) ? null : saying(step, definition, byId('task', task.id) ?? task, me, answers);
        if (!said) continue;
        touched.add(task.id);
        const id = comment({ task_id: task.id }, said, me);
        undos.push(() => unsay(id));
      }
    }
  }, short);

  // Behind the edits, so the server reads the task as this press left it.
  const queued: string[] = [];
  for (const { task, plan } of parted ? plans : []) {
    const steps = [...plan.rest.filter(({ step }) => theirs(step)), ...plan.skipped.filter(toCome)].map(({ index }) => index).sort((a, b) => a - b);
    if (!steps.length) continue;
    const id = `${parted!.id}:${task.id}`;
    enqueuePress(id, rule.id, {
      task_id: task.id, steps, answers, saved_at: rule.saved_at ?? null, after: made.filter((edit) => edit.entityId === task.id).map((edit) => edit.id),
    });
    queued.push(id);
    touched.add(task.id);
  }

  for (const task of tasks) if (finishedWith(task, byId('task', task.id))) left.add(task.id);
  return {
    count: touched.size, left: [...left], ...shortfall([...short.values()]),
    ...(queued.length ? { later: true } : {}),
    undo: () => {
      // What waits for the edits goes first. The queue keeps an edit something
      // waits for, so the server would hear of a move that was taken back, and
      // every rule about it would run.
      const back = withdraw(queued);
      for (const undo of undos.reverse()) undo();
      return back && (!parted || parted.sure);
    },
  };
}

/** A comment with its names filled in: the ones the server would fill, from the mirror. */
function saying(step: RuleStep, definition: RuleDefinition, task: Task, me: string, answers: Record<string, string>): string | null {
  if (step.do !== 'comment') return null;
  const names = namesOf(definition);
  const asked = definition.when.on === 'button' ? definition.when.ask ?? [] : [];
  // A question nobody had to answer is said to be open, so the sentence around it stays one.
  const open = translate(currentLocale(), 'rule.press.unanswered');
  const told = (kind: string, answer: string): string => (kind === 'person' ? names('user', answer) ?? ''
    : kind === 'date' ? sayDay(answer.trim(), currentLocale()) : answer.trim());
  const own = {
    actor: names('user', me) ?? '',
    ...Object.fromEntries(asked.map((question) => [question.id, told(question.kind, answers[question.id] ?? '') || open])),
  };
  const said = fillText(step.text, {
    identifier: task.identifier, title: task.title, project: names('project', task.project_id) ?? '', state: names('state', task.state_id ?? '') ?? '',
    url: `${publicOrigin()}/t/${task.id}`, ...own,
  });
  // As the server writes it: a handle in the task's title names nobody.
  return quoting(said, list('user'), fillText(step.text, own));
}

/* ------------------------------------------------------------------ pressing */

/** Tasks one press may name on the server; the rest go with the next. */
const AT_ONCE = 100;

/** Parts before what they are a part of: the server takes them one after the other. */
function partsFirst(tasks: Task[]): Task[] {
  const chosen = new Map(tasks.map((task) => [task.id, task]));
  const depth = (task: Task): number => {
    let count = 0;
    for (let at = chosen.get(task.parent_id ?? ''); at && count < tasks.length; at = chosen.get(at.parent_id ?? '')) count++;
    return count;
  };
  return [...tasks].sort((a, b) => depth(b) - depth(a));
}

/** What stopped it, in the reader's words where they are known. Not "nothing was changed": of several tasks some may have gone. */
const whyFailed = (skipped: string, { closed, error }: RunDetail): string | undefined =>
  (closed ? sayClosed(closed, currentLocale()) : skipped === 'limit' ? translate(currentLocale(), 'rule.why.limit') : error);

async function pressThere(rule: Automation, tasks: Task[], answers: Record<string, string>, id: string): Promise<Pressed> {
  const before = new Map(tasks.map((task) => [task.id, { ...task }]));
  const results: Awaited<ReturnType<typeof pressRule>>['results'] = [];
  for (let at = 0; at < tasks.length; at += AT_ONCE) {
    results.push(...(await pressRule(rule.id, tasks.slice(at, at + AT_ONCE).map((task) => task.id), answers, id)).results);
  }
  await pull();
  const failed = results.find((result) => result.outcome.skipped === 'failed' || result.outcome.skipped === 'limit');
  return {
    count: results.filter((result) => result.outcome.skipped === '').length,
    left: tasks.filter((task) => finishedWith(before.get(task.id)!, byId('task', task.id))).map((task) => task.id),
    ...shortfall(results.map((result) => result.outcome.detail.skipped ?? [])),
    ...(failed ? { error: whyFailed(failed.outcome.skipped, failed.outcome.detail) } : {}),
  };
}

export async function press(rule: Automation, definition: RuleDefinition, asked: Task[], me: string, answers: Record<string, string>): Promise<Pressed> {
  // As they are now. A question may have stood open for minutes, and what a
  // colleague changed in the meantime is not this button's to take back.
  const now = () => partsFirst(asked.map((task) => byId('task', task.id)).filter((task): task is Task => !!task && reaches(rule, task.project_id)));
  if (worksOffline(definition)) return pressHere(rule, definition, now(), me, answers);
  const id = crypto.randomUUID();
  // What is still on its way first: the task may have been made a moment ago.
  if (connected()) await flush();
  if (!connected()) return pressHere(rule, definition, now(), me, answers, { id, sure: true });
  try {
    return await pressThere(rule, now(), answers, id);
  } catch (error) {
    // Refused is an answer. No answer at all may still mean that it was heard.
    if (!isOffline(error)) throw error;
    return pressHere(rule, definition, now(), me, answers, { id, sure: false });
  }
}
