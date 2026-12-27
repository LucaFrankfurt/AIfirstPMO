/**
 * Rules and buttons over MCP: read them, draft one, try it on a task.
 *
 * What is missing here is missing on purpose. An assistant can write a rule
 * and cannot switch one on: a rule goes on acting under its author's name long
 * after the conversation it came out of, and the one thing a person has to
 * have done is read the sentence it makes. So everything saved from here is
 * off, the answer says the sentence and where the switch is, and the list in
 * the app says who is waiting for whom. The same holds for a rule that was
 * running: once an assistant has changed what it says, it waits again.
 *
 * Everything else is the app's own: `saveRule` with its guards, `tryRule`,
 * which runs the engine and takes it back, and `pressButton`. A second
 * implementation of "may this person" would be the one that disagrees.
 */
import {
  bare, oneLine, problemsOf, pushesBack, refsOf, sayFilters, sayRule, triggerSpec, wording,
  type NameOf, type RuleDefinition, type RuleProblem,
} from '@kolibri/shared';
import { all, get, type Row } from '../../../kernel/platform/db/index.ts';
import { env } from '../../../kernel/platform/env.ts';
import { HttpError } from '../../../kernel/platform/http.ts';
import { localeOf, translatorFor } from '../../../kernel/i18n/i18n.ts';
import { canSeeProject, displayName, writeEntity } from '../../../kernel/write-path/repo.ts';
import { definitionFor, reaches, type Outcome } from '../../../modules/automation/engine.ts';
import { lookFor, namesFor } from '../../../modules/automation/facts.ts';
import type { Idle } from '../../../modules/automation/idle.ts';
import { runsFor } from '../../../modules/automation/log.ts';
import { mayEditRule, roleOf } from '../../../modules/automation/rules/automation.ts';
import { pressButton, saveRule, tryRule, type RuleInput } from '../../../modules/automation/save.ts';
import { findMember, findProject, findTask, isoDay, McpError, requireWrite, str, type McpCtx, type ToolDef, workspaceOf, writeOpts } from '../kit.ts';
import { readRule, type Given } from '../rule-read.ts';
import { outcomeView, problemsIn, vocabulary, whyNot } from '../rule-words.ts';

const CAUSE = { door: 'assistant' as const };

/* ----------------------------------------------------------------- reading */

/** The rules this token's owner has on their screen: the workspace's, and those of projects they may open. */
const rulesFor = (workspaceId: string, ctx: McpCtx): Row[] => all<Row>(
  `SELECT * FROM automations WHERE workspace_id = ? AND deleted_at IS NULL ORDER BY sort_order, created_at`, workspaceId,
).filter((row) => canSeeProject(ctx.auth.userId, row.project_id as string | null));

function findRule(ref: string, workspaceId: string, ctx: McpCtx): Row {
  const rules = rulesFor(workspaceId, ctx);
  const own = rules.find((row) => row.id === ref);
  if (own) return own;
  const named = rules.filter((row) => String(row.name).toLowerCase() === ref.trim().toLowerCase());
  if (named.length > 1) throw new McpError(`More than one rule is called “${ref}”: ${named.map((row) => `${row.id} (${projectOf(row) ?? 'every project'})`).join(', ')}. Name it by id`);
  if (!named.length) throw new McpError(`Rule ${ref} not found`);
  return named[0];
}

const projectOf = (row: Row): string | null =>
  (row.project_id ? String(get<Row>(`SELECT key FROM projects WHERE id = ?`, row.project_id)?.key ?? '') : null);

/** The line the app shows, in the language it shows it to the token's owner. */
function sentence(definition: RuleDefinition, name: string, names: NameOf, ctx: McpCtx): string {
  const locale = localeOf(ctx.auth.userId);
  return oneLine(sayRule(definition, name, names, locale), locale);
}

/** Everything an answer says about a rule, as the app would say it to the token's owner. */
const telling = (workspaceId: string, ctx: McpCtx, definition?: RuleDefinition | null) => ({
  names: namesFor(workspaceId, ctx.auth.userId, definition?.names), locale: localeOf(ctx.auth.userId), reader: ctx.auth.userId,
});

/** The four parts of a rule, as every tool here takes them. */
const shown = ({ when, if: only, then, options }: RuleDefinition) => ({ when, if: only, then, options: options ?? {} });

/** Why it is off, when nobody switched it off. */
function pausedView(reason: unknown): string | null {
  const [what, kind, ...name] = String(reason ?? '').split(':');
  switch (what) {
    case '': return null;
    case 'failed': return 'It failed five times in a row; last_problem says why';
    case 'gone': return `The ${kind} “${name.join(':')}” it needs was deleted`;
    case 'same': return `The project was opened, and “${[kind, ...name].join(':')}”, which is for every project, does the same there`;
    case 'drafted': return 'An assistant drafted it, and nobody has switched it on yet';
    case 'redrafted': return 'An assistant changed what it says, and nobody has switched it on since';
    default: return what;
  }
}

const when = (at: unknown): string | null => (at ? new Date(Number(at)).toISOString() : null);

function ruleView(row: Row, ctx: McpCtx) {
  const definition = definitionFor(row);
  const workspaceId = String(row.workspace_id);
  const [problem] = runsFor(ctx.auth.userId, { workspaceId, ruleId: String(row.id), problems: true, limit: 1 });
  const reason = String(row.paused_reason ?? '');
  const paused = Number(row.enabled) ? null : pausedView(reason);
  const cannot = Number(row.enabled) && reason.startsWith('idle:') ? translatorFor(ctx.auth.userId)(`rule.idle.${reason.slice(5) as Idle}`) : null;
  return {
    id: row.id,
    name: row.name,
    kind: definition?.when.on === 'button' ? 'button' : 'rule',
    // Null is every project the workspace has open to everybody.
    project: projectOf(row),
    on: !!Number(row.enabled),
    says: definition ? sentence(definition, String(row.name), namesFor(workspaceId, ctx.auth.userId, definition.names), ctx) : null,
    ...(paused ? { paused } : {}),
    // It is on, and not all of it can be done until somebody changes this.
    ...(cannot ? { cannot_do_it_all: cannot } : {}),
    ...(problem ? { last_problem: { at: when(problem.created_at), why: whyNot(String(problem.skipped), problem.detail), ...(problem.detail?.error ? { error: problem.detail.error } : {}) } } : {}),
    may_change: ctx.auth.scopes.has('write') && mayEditRule(row, ctx.auth.userId),
  };
}

/* ----------------------------------------------------------------- writing */

/** The same refusals the app gets, with what is wrong said in words instead of codes. */
function saying<T>(definition: RuleDefinition, name: string, names: NameOf, ctx: McpCtx, fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    const problems = error instanceof HttpError ? error.details?.problems as RuleProblem[] | undefined : undefined;
    if (!problems) throw error;
    throw new McpError(
      `${(error as Error).message}. Nothing was saved.\n${problemsIn(problems, definition).map((line) => `- ${line}`).join('\n')}\n`
      + `As it stands it says: ${sentence(definition, name, names, ctx)}`,
    );
  }
}

/** The parts a call names, whether each on its own or together as get_rule shows them. */
function givenIn(args: Record<string, any>): Given {
  const whole = (args.definition ?? {}) as Record<string, unknown>;
  const { v: _version, names: _names, ...parts } = whole;
  const extra = Object.keys(parts).filter((key) => !['when', 'if', 'then', 'options'].includes(key));
  if (extra.length) throw new McpError(`\`definition\` is { when, if, then, options }, and has no ${extra.map((key) => `\`${key}\``).join(', ')}`);
  return { ...parts, ...Object.fromEntries((['when', 'if', 'then', 'options'] as const).filter((key) => args[key] !== undefined).map((key) => [key, args[key]])) };
}

const SWITCH = `${env.publicUrl}/settings?tab=automation`;
/** What that place is called on the owner's own screen. */
const where = (ctx: McpCtx): string => translatorFor(ctx.auth.userId)('rules.where');

/** What a person has to do next, because the assistant cannot. */
const handOver = (row: Row, ctx: McpCtx): Record<string, unknown> => ({
  on: false,
  next: `It is off, and only a person can switch it on. Say what it does, try it with test_rule if you have not, and ask them to switch it on: in Kolibri under “${where(ctx)}”, with the switch beside “${row.name}”.`,
  url: SWITCH,
});

/** What somebody would want to know before they switch it on. */
function worthSaying(row: Row, definition: RuleDefinition, ctx: McpCtx): Record<string, unknown> {
  const workspaceId = String(row.workspace_id);
  const back = rulesFor(workspaceId, ctx).find((other) => {
    const theirs = other.id !== row.id && Number(other.enabled) ? definitionFor(other) : null;
    return theirs && pushesBack(definition, theirs);
  });
  const spec = triggerSpec(definition.when.on);
  const already = spec?.clock && spec.subject === 'task' ? tryRule(workspaceId, ctx.auth.userId, asInput(row, definition), null).present : null;
  return {
    ...(back ? { note: `“${back.name}” sends tasks back to where this one takes them from. A task moves once and then stays, so only one of the two will show.` } : {}),
    ...(already?.count ? { fits_already: { tasks: already.count, first: already.tasks.map((task) => task.identifier), note: 'Switched on in the list, it starts from now on and leaves these alone.' } } : {}),
  };
}

const asInput = (row: Row, definition: RuleDefinition): RuleInput => ({ name: String(row.name), project_id: (row.project_id as string | null) ?? null, definition });

const DEFINITION = {
  definition: { type: 'object', description: 'The whole rule as get_rule shows it: { when, if, then, options }. Or name the parts one by one instead' },
  when: { type: ['object', 'string'], description: 'What sets it off, e.g. { "on": "entered", "states": ["In Review"] }. See rule_vocabulary' },
  if: { type: ['array', 'object'], description: 'Only if: a list of alternatives, each an object of conditions, e.g. [{ "assignee": [""] }]. Left out: always' },
  then: { type: ['array', 'object'], description: 'The steps in order, e.g. [{ "do": "tell", "who": ["reviewer"], "text": "{identifier} waits for you" }]' },
  options: { type: 'object', description: 'once, skip_actor, filed: each true or left out' },
} as const;

/* ------------------------------------------------------------------- tools */

export const ruleTools: ToolDef[] = [
  {
    name: 'list_rules',
    title: 'List rules and buttons',
    description:
      'What Kolibri does by itself here, and the buttons this workspace built: each with what it says as a sentence, whether it is on, '
      + 'why it is paused if nobody switched it off, why a rule that is on can no longer do everything it says, and the last thing that went wrong. Start here when somebody wants something automated, '
      + 'because the rule may exist already: then read rule_vocabulary, draft_rule, test_rule, and ask the person to switch it on. '
      + 'In the order they run; when two would move the same task, the first one does.',
    readOnly: true,
    schema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Only what runs in this project: its own, and the ones for every project. Key, name or id' },
        kind: { type: 'string', enum: ['rule', 'button'] },
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      const project = str(args.project) ? findProject(String(args.project), workspaceId, ctx) : null;
      return rulesFor(workspaceId, ctx)
        // A private project has a rule or a button for every project only once somebody in it let it in.
        .filter((row) => !project || (row.project_id ? row.project_id === project.id : reaches(row, String(project.id))))
        .map((row) => ruleView(row, ctx))
        .filter((rule) => !args.kind || rule.kind === args.kind);
    },
  },
  {
    name: 'get_rule',
    title: 'Read a rule',
    description:
      'One rule or button in full: its definition, the names of what the definition points at, its sentence, what it has done lately, and '
      + '`saved_at`, which update_rule asks for. The first place to look when a rule seems quiet: every run says why it did nothing.',
    readOnly: true,
    schema: {
      type: 'object',
      required: ['rule'],
      properties: { rule: { type: 'string', description: 'Rule id or exact name' }, workspace_id: { type: 'string' } },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      const row = findRule(String(args.rule), workspaceId, ctx);
      const definition = definitionFor(row);
      const told = telling(workspaceId, ctx, definition);
      const role = roleOf(workspaceId, ctx.auth.userId);
      const problems = definition ? problemsOf(definition, {
        project: (row.project_id as string | null) ?? null, admin: role === 'owner' || role === 'admin', look: lookFor(workspaceId, ctx.auth.userId),
      }) : [];
      return {
        ...ruleView(row, ctx),
        // Without what the server keeps beside it, so that it can be handed back as it is shown.
        definition: definition && shown(bare(definition)),
        names: Object.fromEntries((definition ? refsOf(definition) : []).map(({ kind, id }) => [id, told.names(kind, id) ?? null])),
        ...(definition && problems.length ? { problems: problemsIn(problems, definition) } : {}),
        saved_at: row.saved_at ?? null,
        saved_by: row.saved_by ? displayName(String(row.saved_by)) : null,
        // As at the app's own door: what ran on whose work is not a guest's to read.
        runs: role === 'guest' ? [] : runsFor(ctx.auth.userId, { workspaceId, ruleId: String(row.id), limit: 10 }).map((run) => ({
          at: when(run.created_at),
          // About work this reader may not open: that it ran, and nothing else.
          on: run.hidden ? 'something you cannot open' : run.task_identifier ?? run.page_title ?? null,
          ...outcomeView(String(run.skipped), run.detail, definition, told),
        })),
        url: SWITCH,
      };
    },
  },
  {
    name: 'rule_vocabulary',
    title: 'What a rule can say',
    description:
      'Every trigger, condition and step a rule can have in this workspace, with an example and what it means, which steps may follow which '
      + 'trigger, who can be named, and the {names} a text may use. Read it once before draft_rule or update_rule.',
    readOnly: true,
    schema: { type: 'object', properties: { workspace_id: { type: 'string' } } },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      const role = roleOf(workspaceId, ctx.auth.userId);
      return vocabulary(workspaceId, role === 'owner' || role === 'admin');
    },
  },
  {
    name: 'draft_rule',
    title: 'Draft a rule or button',
    description:
      'Write a new rule. It is saved switched OFF and stays off until a person switches it on in the app; you cannot, and the answer says where '
      + 'they can. Look at list_rules first, in case it is there already, and at rule_vocabulary for what can be said. Columns, people, labels, projects and templates '
      + 'go by name. The answer is the rule as a sentence: check it against what was asked for, run test_rule on a real task, then show the person the sentence. '
      + 'What cannot work is refused with everything that is wrong with it, and nothing is saved.',
    schema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string', description: 'What it is called in the list; for a button, what the button says' },
        project: { type: 'string', description: 'The project it is for: key, name or id. Left out: every project open to the whole workspace' },
        ...DEFINITION,
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      const name = str(args.name);
      if (!name) throw new McpError('Give it a name');
      const { userId } = ctx.auth;
      const projectId = str(args.project) ? String(findProject(String(args.project), workspaceId, ctx).id) : null;
      const definition = readRule(givenIn(args), { workspaceId, projectId, userId });
      const names = namesFor(workspaceId, userId);
      const row = saying(definition, name, names, ctx, () => saveRule(workspaceId, userId, null, { name, project_id: projectId, definition, enabled: false }, CAUSE));
      return {
        id: row.id, name: row.name, project: projectOf(row), says: sentence(definition, name, names, ctx), saved_at: row.saved_at,
        ...worthSaying(row, definition, ctx), ...handOver(row, ctx),
      };
    },
  },
  {
    name: 'test_rule',
    title: 'Try a rule on a task',
    description:
      'What a rule or button would do to one task if it were set off now: which conditions hold, and every change, message and new task. It runs for '
      + 'real and is taken back, so nothing changes and nobody is told. For a saved rule, on or off, or for one you describe without saving it. For a rule about '
      + 'a date or a wait, also how many tasks fit already; the task can be left out then.',
    readOnly: true,
    schema: {
      type: 'object',
      properties: {
        rule: { type: 'string', description: 'A saved rule, by id or exact name. Or describe one with the arguments below' },
        task: { type: 'string', description: 'Identifier (WEB-12) or id' },
        answers: { type: 'object', description: 'For a button that asks: the answer to each question by its id. A person by name, a day as YYYY-MM-DD' },
        project: { type: 'string', description: 'For a rule that is not saved: the project it is for' },
        ...DEFINITION,
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      const { userId } = ctx.auth;
      const saved = str(args.rule) ? findRule(String(args.rule), workspaceId, ctx) : null;
      const projectId = saved ? (saved.project_id as string | null) ?? null
        : str(args.project) ? String(findProject(String(args.project), workspaceId, ctx).id) : null;
      const definition = saved ? definitionFor(saved) : readRule(givenIn(args), { workspaceId, projectId, userId });
      if (!definition) throw new McpError('That rule was made in a newer version of Kolibri and cannot be read here');
      const name = String(saved?.name ?? 'Rule');
      const told = { ...telling(workspaceId, ctx, definition), reader: null };
      const { names, locale } = told;
      const spec = triggerSpec(definition.when.on);
      const task = str(args.task) ? findTask(String(args.task), workspaceId, ctx) : null;
      if (!task && !(spec?.clock && spec.subject === 'task')) throw new McpError('Name the task to try it on');
      if (task && spec?.subject !== 'task') throw new McpError(`This rule is not about a task, so it cannot be tried on one. It says: ${sentence(definition, name, names, ctx)}`);
      const rule: Row = saved ?? { id: '', project_id: projectId, saved_at: null } as Row;
      // Whether it would ever hear of this task comes before what it would do to it.
      if (task && !reaches(rule, String(task.project_id))) {
        return {
          task: task.identifier, did: 'nothing', nothing_was_changed: true,
          why: rule.project_id ? `this rule is for ${projectOf(rule)} only`
            : 'that project is private: a rule or button for every project does something there only once somebody in it lets it in, in the project’s settings',
        };
      }
      const tried = saying(definition, name, names, ctx, () => tryRule(
        workspaceId, userId, { id: saved ? String(saved.id) : null, name, project_id: projectId, definition }, task ? String(task.id) : null, answersFor(definition, args.answers, workspaceId, false),
      ));
      return {
        says: sentence(definition, name, names, ctx),
        ...(task ? { task: task.identifier, supposing: sayRule(definition, name, names, locale).when } : {}),
        ...(tried.checks.length ? { conditions: tried.checks.map((group) => group.map(({ filter, ok }) => ({ says: sayFilters(filter, names, locale).join(', '), holds: ok }))) } : {}),
        ...(tried.outcome ? { would: outcomeView(tried.outcome.skipped, tried.outcome.detail, definition, told) } : {}),
        ...(tried.outcome?.texts ? { would_write: tried.outcome.texts.map(({ index, text, more }) => ({ step: index + 1, text, ...(more ? { description: more } : {}) })) } : {}),
        ...(tried.present ? { fits_already: { tasks: tried.present.count, first: tried.present.tasks.map((entry) => `${entry.identifier} ${entry.title}`) } } : {}),
        nothing_was_changed: true,
      };
    },
  },
  {
    name: 'update_rule',
    title: 'Change a rule or button',
    description:
      'Change what a rule says. Parts you leave out stay as they are; `if`, `then` and `options` are replaced whole when given. A rule whose content changes is switched OFF '
      + 'by this, even if it was running, and stays off until a person has read it and switched it on: say so before you change one that people rely on. A new name alone leaves it running. '
      + 'Needs `saved_at` from get_rule, so a change somebody made in the meantime is not written over.',
    schema: {
      type: 'object',
      required: ['rule'],
      properties: {
        rule: { type: 'string', description: 'Rule id or exact name' },
        saved_at: { type: ['number', 'null'], description: 'As get_rule showed it' },
        name: { type: 'string', description: 'A new name' },
        project: { type: 'string', description: 'Give it to another project: key, name or id' },
        every_project: { type: 'boolean', description: 'true: from one project to every project open to the whole workspace' },
        ...DEFINITION,
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      const { userId } = ctx.auth;
      const row = findRule(String(args.rule), workspaceId, ctx);
      const before = definitionFor(row);
      if (!before) throw new McpError('That rule was made in a newer version of Kolibri and cannot be changed here');
      const base = (row.saved_at as number | null) ?? null;
      if ((args.saved_at ?? null) !== base) {
        throw new McpError(args.saved_at === undefined || args.saved_at === null
          ? 'Pass `saved_at` as get_rule shows it, so a change somebody made in the meantime is not written over'
          : `Somebody changed this rule in the meantime. It says now: ${sentence(before, String(row.name), namesFor(workspaceId, userId, before.names), ctx)} Read it with get_rule and decide again.`);
      }
      const name = str(args.name) ?? String(row.name);
      const projectId = args.every_project === true ? null
        : str(args.project) ? String(findProject(String(args.project), workspaceId, ctx).id) : (row.project_id as string | null) ?? null;
      const definition = readRule(givenIn(args), { workspaceId, projectId, userId }, before);
      const says = wording(before) !== wording(definition) || projectId !== ((row.project_id as string | null) ?? null);
      if (!says) {
        if (name === row.name) return { id: row.id, changed: false, on: !!Number(row.enabled), saved_at: base, note: 'It says that already.' };
        // A name is an ordinary field, and written like one: saving the rule would also start its clock again.
        const renamed = writeEntity('automation', String(row.id), { name: name.slice(0, 120) }, writeOpts(workspaceId, ctx)).row;
        return { id: renamed.id, name: renamed.name, changed: 'the name only', on: !!Number(renamed.enabled), saved_at: renamed.saved_at ?? null };
      }
      const names = namesFor(workspaceId, userId, before.names);
      const saved = saying(definition, name, names, ctx, () => saveRule(workspaceId, userId, String(row.id), { name, project_id: projectId, definition, enabled: false, base }, CAUSE));
      return {
        id: saved.id, name: saved.name, project: projectOf(saved), said: sentence(before, String(row.name), names, ctx), says: sentence(definition, name, names, ctx), saved_at: saved.saved_at,
        ...(Number(row.enabled) ? { was_running: true } : {}), ...worthSaying(saved, definition, ctx), ...handOver(saved, ctx),
      };
    },
  },
  {
    name: 'press_button',
    title: 'Press a button on tasks',
    description:
      'Press one of the workspace’s own buttons on tasks, as the token’s owner and with their rights. It happens at once and for real, and a message it sends cannot be taken back: '
      + 'press only what the person asked for, and use test_rule to see what it would do. list_rules with kind=button shows which there are; one that is switched off cannot be pressed.',
    schema: {
      type: 'object',
      required: ['button', 'tasks'],
      properties: {
        button: { type: 'string', description: 'The button, by id or by what it says' },
        tasks: { type: 'array', items: { type: 'string' }, description: 'Identifiers (WEB-12) or ids, at most 100' },
        answers: { type: 'object', description: 'What the button asks, by the id of each question. A person by name, a day as YYYY-MM-DD' },
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      const { userId } = ctx.auth;
      const rule = findRule(String(args.button), workspaceId, ctx);
      const definition = definitionFor(rule);
      if (definition?.when.on !== 'button') throw new McpError(`“${rule.name}” is a rule, not a button: it runs by itself`);
      if (Number(rule.enabled) !== 1) throw new McpError(`“${rule.name}” is switched off. A person can switch it on under “${where(ctx)}” (${SWITCH})`);
      const refs = [...new Set((args.tasks as string[]).map((ref) => ref.trim()).filter(Boolean))];
      if (!refs.length || refs.length > 100) throw new McpError('Name between 1 and 100 tasks');
      // Every one of them first: a list with a wrong number in it presses nothing, rather than half.
      const tasks = refs.map((ref) => findTask(ref, workspaceId, ctx));
      const stranger = rule.project_id && tasks.find((task) => task.project_id !== rule.project_id);
      if (stranger) throw new McpError(`“${rule.name}” belongs to ${projectOf(rule)}, and ${stranger.identifier} is somewhere else`);
      const told = telling(workspaceId, ctx, definition);
      const said = answersFor(definition, args.answers, workspaceId, true);
      return {
        button: rule.name,
        results: pressButton(rule, userId, tasks.map((task) => String(task.id)), said, 'assistant').map(({ outcome }: { outcome: Outcome }, index) => ({
          task: get<Row>(`SELECT identifier FROM tasks WHERE id = ?`, tasks[index].id)?.identifier ?? tasks[index].identifier,
          ...outcomeView(outcome.skipped, outcome.detail, definition, told),
        })),
      };
    },
  },
];

/** A button's answers as it stores them: a person's id, a real day. Missing ones are named with their question. */
function answersFor(definition: RuleDefinition, given: unknown, workspaceId: string, needed: boolean): Record<string, string> {
  const ask = definition.when.on === 'button' ? definition.when.ask ?? [] : [];
  const answers = (given ?? {}) as Record<string, unknown>;
  const extra = Object.keys(answers).filter((id) => !ask.some((question) => question.id === id));
  if (extra.length) throw new McpError(`The button does not ask for ${extra.join(', ')}. ${ask.length ? `It asks: ${ask.map((question) => `${question.id} (${question.label})`).join(', ')}` : 'It asks nothing'}`);
  const missing = ask.filter((question) => question.required && !str(answers[question.id]));
  if (needed && missing.length) throw new McpError(`The button needs an answer first: ${missing.map((question) => `${question.id}, “${question.label}” (${question.kind})`).join('; ')}. Pass it in \`answers\``);
  return Object.fromEntries(ask.flatMap((question) => {
    const answer = str(answers[question.id]);
    if (!answer) return [];
    return [[question.id, question.kind === 'person' ? String(findMember(answer, workspaceId).id) : question.kind === 'date' ? isoDay(answer, question.id)! : answer]];
  }));
}
