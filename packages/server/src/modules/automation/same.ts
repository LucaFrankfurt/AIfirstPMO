/**
 * Ten rules that say one thing, offered as one.
 *
 * Every project used to start with a rule of its own asking for feedback, and
 * a template of its own for it to file. Nobody wrote ten rules; they are one
 * rule, ten times, and a change to it is ten changes.
 *
 * What "the same" means is strict, because the person who agrees reads one
 * sentence and gives up ten rules for it: the definitions are compared with
 * every column and label read as its name and every template as what it says,
 * and then the one rule is spelt out again for each project, by the function
 * the engine uses, and has to come to exactly the rule that was there. A rule
 * that is off is not offered, and a project where nothing like it runs today
 * is named as an exception in the new one: agreeing switches nothing on.
 *
 * The old rules go to the list of deleted ones and can be brought back.
 */
import {
  bare, definitionOf, nameKey, remapRule, subjectOf, type Filters, type RefKind, type Remap, type RuleDefinition,
} from '@kolibri/shared';
import { all, get, run, savepoint, tx, type Row } from '../../kernel/platform/db/index.ts';
import { conflict, HttpError, notFound } from '../../kernel/platform/http.ts';
import { uid } from '../../kernel/platform/ids.ts';
import { serverClock } from '../../kernel/write-path/bootstrap.ts';
import { canSeeProject, deleteEntity, onEntity, parseIds, writeEntity, type EntityRule, type WriteOpts } from '../../kernel/write-path/repo.ts';
import { definitionFor, reaches, rulesOf } from './engine.ts';
import { columnIn, isOpen, labelIn, TABLES } from './facts.ts';
import { mark, marked, unmark } from './log.ts';
import { mayEditRule, versionsOf } from './rules/automation.ts';
import { namesRef, replaceRefs, restoreVersion, saveRule, wakeRules } from './save.ts';

export interface SameRules {
  /** What the one rule would be called and say. */
  name: string;
  definition: RuleDefinition;
  /** The rules it replaces, and where each one runs. */
  rules: { id: string; project: { id: string; name: string } }[];
  /** Projects it could run in and does not today. They are left out by name. */
  except: { id: string; name: string }[];
}

/** One text for one meaning: keys in order, and an answer that was left out the same as its default. A "no" is an answer. */
function flat(value: unknown): string {
  const tidy = (part: unknown): unknown => {
    if (Array.isArray(part)) return part.map(tidy);
    if (!part || typeof part !== 'object') return part;
    return Object.fromEntries(Object.entries(part)
      .filter(([, one]) => one !== undefined && one !== null && one !== '' && !(Array.isArray(one) && !one.length))
      .sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, one]) => [key, tidy(one)]));
  };
  return JSON.stringify(tidy(value));
}

/** Whether a rule from before says "not to its own work" matters to one that files nothing, and goes without saying for one that does. */
function says(definition: RuleDefinition): string {
  const { options, ...said } = bare(definition);
  const files = said.then.some((step) => step.do === 'file' || step.do === 'task');
  return flat({ ...said, options: Object.fromEntries(Object.entries(options ?? {}).filter(([, on]) => on || !files)) });
}

const TEXT = ['kind', 'icon', 'title', 'description', 'priority', 'estimate', 'due_in_days'] as const;

/** What a template files, whichever project's it is; null where it names something of that project alone. */
function templateSays(row: Row, projectId: string): string | null {
  if (row.deleted_at || Number(row.archived ?? 0)) return null;
  const labels = parseIds(row.labels).map((id) => get<Row>(`SELECT name FROM labels WHERE id = ? AND deleted_at IS NULL`, id)?.name);
  if (labels.some((name) => !name)) return null;
  return flat({
    ...Object.fromEntries(TEXT.map((field) => [field, row[field] ?? null])),
    name: nameKey(String(row.name)),
    labels: labels.map((name) => nameKey(String(name))).sort(),
    assignees: parseIds(row.assignees), subtasks: parseIds(row.subtasks), as_subtasks: Number(row.as_subtasks ?? 1),
    // Filing into its own project is what it does anyway.
    target: row.target_project_id === projectId ? null : row.target_project_id ?? null,
  });
}

/** Ids read as what they mean. Null when one means nothing outside this project. */
function meaning(definition: RuleDefinition, projectId: string): string | null {
  let private_ = false;
  const { value } = remapRule(definition, (kind, id) => {
    if (kind === 'user' || kind === 'team') return id;
    const row = get<Row>(`SELECT * FROM ${TABLES[kind]} WHERE id = ?`, id);
    if (!row || row.deleted_at) { private_ = true; return id; }
    if (kind === 'state' && row.project_id === projectId) return `state:${nameKey(String(row.name))}`;
    if (kind === 'label') return `label:${nameKey(String(row.name))}`;
    if (kind === 'template') {
      const text = templateSays(row, projectId);
      if (text === null) private_ = true;
      return `template:${text}`;
    }
    if ((kind === 'project' ? row.id : row.project_id) === projectId) private_ = true;
    return id;
  });
  return private_ ? null : says(value);
}

/** The id each name stands for in this project, as the engine will look it up. */
const spelt = (projectId: string): Remap => (kind: RefKind, id) => (
  kind === 'state' ? columnIn(projectId, id) : kind === 'label' ? labelIn(projectId, id)
    : kind === 'template' ? templateSays(get<Row>(`SELECT * FROM templates WHERE id = ?`, id) ?? {}, projectId) : id
);
const itself = (projectId: string): Remap => (kind, id) => (kind === 'template' ? spelt(projectId)(kind, id) : id);

/** The columns it waits for all exist here, so it could run here. */
const couldRun = (definition: RuleDefinition, projectId: string): boolean => {
  const { when } = definition;
  return (when.on === 'entered' || when.on === 'waiting') && when.states?.length ? when.states.some((id) => columnIn(projectId, id)) : true;
};

/** Whether a rule there and one of this project come to exactly the same in it. */
const alikeIn = (projectId: string, one: RuleDefinition, own: RuleDefinition): boolean =>
  says(remapRule(one, spelt(projectId)).value) === says(remapRule(own, itself(projectId)).value);

/** What the marks of a project's own rule remember: that it rests, or did, because one for every project does the same. */
const RESTS = 'same';

/** The rule for every project that does exactly in this one what the project's own does. */
function standIn(own: Row, definition: RuleDefinition | null): Row | undefined {
  const projectId = String(own.project_id);
  return definition ? rulesOf(String(own.workspace_id))
    .find((one) => !one.row.project_id && reaches(one.row, projectId) && alikeIn(projectId, one.definition, definition))?.row : undefined;
}

/**
 * A private project that is opened to everybody is reached by the rules for all
 * projects from then on, and it has brought its own: a private one is given a
 * review of its own because the one for everybody does not come in. Every task
 * that went into review was then asked about twice.
 *
 * So its own rule rests where one for every project does exactly the same
 * there, and says which one that is. Whoever wants both switches it on again.
 *
 * And only for as long as one does. Once the project is closed, or that one is
 * deleted, switched off or made to say something else, nobody would do it any
 * more, and nobody would have decided that: its own rule goes on where it left
 * off. It rests again when the other is back, because it is the same two rules.
 * A rule in the trash hears nothing of either, so one that comes back with its
 * project is asked then.
 *
 * Asked after every write and not only somebody's: a rule is saved, and one
 * that fails is switched off, by the server itself.
 */
export const sameRule: EntityRule = {
  entities: ['project', 'automation'],
  effects(entity, row, before, changed, opts) {
    const [workspaceId, actorId] = [String(row.workspace_id), opts.actorId];
    if (entity === 'project') {
      if (!before || before.visibility === row.visibility || row.deleted_at) return;
      if (row.visibility === 'public') rest(ownRules(workspaceId, String(row.id), 1), actorId);
      else wake(ownRules(workspaceId, String(row.id), 0), actorId);
      return;
    }
    if (row.project_id && before?.deleted_at && !row.deleted_at) {
      if (Number(row.enabled)) rest([row].filter((own) => marked(String(own.id), RESTS)), actorId);
      else if (String(row.paused_reason ?? '').startsWith('same:')) wake([row], actorId);
      return;
    }
    if (row.project_id && (!before || before.project_id)) {
      // Somebody has said about this one what they want of it, and it is theirs to say again.
      if (changed.saved_at !== undefined || (!opts.system && changed.enabled !== undefined)) unmark(String(row.id), RESTS);
      return;
    }
    if (!['enabled', 'definition', 'deleted_at', 'project_id'].some((field) => (before?.[field] ?? null) !== (row[field] ?? null))) return;
    wake(ownRules(workspaceId, null, 0), actorId, row);
    rest(ownRules(workspaceId, null, 1).filter((own) => marked(String(own.id), RESTS)), actorId);
  },
};

/** The rules projects have of their own, on or resting. */
const ownRules = (workspaceId: string, projectId: string | null, enabled: 0 | 1): Row[] => all<Row>(
  `SELECT * FROM automations WHERE workspace_id = ? AND project_id IS NOT NULL AND (?2 IS NULL OR project_id = ?2) AND enabled = ?3 AND deleted_at IS NULL
      AND (?3 = 1 OR paused_reason LIKE 'same:%')`, workspaceId, projectId, enabled,
);

function rest(rules: Row[], actorId: string): void {
  for (const own of rules) {
    const same = isOpen(own.project_id) && standIn(own, definitionFor(own));
    if (!same) continue;
    writeEntity('automation', String(own.id), { enabled: 0, paused_reason: `same:${same.name}` }, {
      workspaceId: String(own.workspace_id), actorId, hlc: serverClock.now(), system: true,
    });
    mark(String(own.id), RESTS, String(same.id));
  }
}

function wake(rules: Row[], actorId: string, gone?: Row): void {
  for (const own of rules) {
    const same = standIn(own, definitionFor(own));
    if (same) {
      if (own.paused_reason !== `same:${same.name}`) rest([own], actorId);
      continue;
    }
    // What the other did meanwhile, this one need not do again.
    const by = marked(String(own.id), RESTS)?.ref ?? gone?.id;
    if (by) takeMarks(String(by), String(own.id));
    wakeRules(String(own.workspace_id), actorId, [String(own.id)], 'same:%');
  }
}

/** What one rule has dealt with is dealt with for the one that takes over from it: "at most once" is a promise about the task. */
const takeMarks = (from: string, to: string): void => {
  run(`INSERT OR IGNORE INTO rule_marks (rule_id, mark, ref, created_at) SELECT ?, mark, ref, created_at FROM rule_marks WHERE rule_id = ? AND mark <> ?`, to, from, RESTS);
};

export const installSame = (): void => onEntity(sameRule);

export function sameRules(workspaceId: string, userId: string): SameRules[] {
  // Open to the whole workspace, because that is where a rule for it runs. A
  // private project keeps its own: the one rule would stop at its door.
  const projects = new Map(all<Row>(
    `SELECT id, name, is_container FROM projects WHERE workspace_id = ? AND visibility = 'public' AND deleted_at IS NULL ORDER BY created_at`, workspaceId,
  ).filter((project) => canSeeProject(userId, String(project.id))).map((project) => [String(project.id), project]));

  const groups = new Map<string, { row: Row; definition: RuleDefinition }[]>();
  for (const row of all<Row>(
    `SELECT * FROM automations WHERE workspace_id = ? AND enabled = 1 AND project_id IS NOT NULL AND deleted_at IS NULL ORDER BY sort_order, created_at`, workspaceId,
  )) {
    const projectId = String(row.project_id);
    const definition = projects.has(projectId) ? definitionOf(row) : null;
    if (!definition || definition.when.on === 'button') continue;
    const means = meaning(definition, projectId);
    if (means) groups.set(means, [...groups.get(means) ?? [], { row, definition }]);
  }

  return [...groups.values()].flatMap((alike) => {
    const base = alike[0];
    const members = alike.filter(({ row, definition }) => alikeIn(String(row.project_id), base.definition, definition));
    // Two in one project are not one rule in two places.
    const where = new Set(members.map(({ row }) => String(row.project_id)));
    if (where.size < 2 || where.size !== members.length) return [];
    const except = [...projects.values()].filter((project) => (
      !where.has(String(project.id)) && !Number(project.is_container ?? 0) && couldRun(base.definition, String(project.id))
    ));
    // A project can only be left out by a condition on a task.
    if (except.length && subjectOf(base.definition.when) !== 'task') return [];
    const named = (project: Row) => ({ id: String(project.id), name: String(project.name) });
    return [{
      name: commonest(members.map(({ row }) => String(row.name))),
      definition: leavingOut(base.definition, except.map((project) => String(project.id))),
      rules: members.map(({ row }) => ({ id: String(row.id), project: named(projects.get(String(row.project_id))!) })),
      except: except.map(named),
    }];
  });
}

const commonest = (names: string[]): string => {
  const votes = new Map<string, number>();
  for (const name of names) votes.set(name, (votes.get(name) ?? 0) + 1);
  return [...votes].reduce((best, entry) => (entry[1] > best[1] ? entry : best))[0];
};

/** The same rule, except in these projects. Each alternative says so, because any one of them is enough. */
function leavingOut(definition: RuleDefinition, projects: string[]): RuleDefinition {
  if (!projects.length) return definition;
  const without = (filters: Filters): Filters => ({ ...filters, not: { ...filters.not, project: [...new Set([...filters.not?.project ?? [], ...projects])] } });
  return { ...definition, if: definition.if.length ? definition.if.map(without) : [without({})] };
}

/**
 * Put one rule in the place of these.
 *
 * `rules` is the list somebody was shown. It is worked out again here, and a
 * list that is no longer the answer is refused: a rule changed since the
 * preview is one nobody has agreed to give up.
 */
export function replaceSame(workspaceId: string, userId: string, rules: readonly string[]): { rule: Row; replaced: string[]; templates: number } {
  return tx(() => {
    const wanted = new Set(rules);
    const group = sameRules(workspaceId, userId).find((one) => one.rules.length === wanted.size && one.rules.every(({ id }) => wanted.has(id)));
    if (!group) throw conflict('These rules have changed since you looked. Look again before you replace them.');
    const opts = (): WriteOpts => ({ workspaceId, actorId: userId, hlc: serverClock.now(), system: true });

    // One template for all of them first, so that the old rules leave naming
    // the one that stays, and one brought back later still has it.
    const old = [...new Set(group.rules.flatMap(({ id }) => {
      const definition = definitionOf(get<Row>(`SELECT * FROM automations WHERE id = ?`, id)!);
      return definition ? definition.then.flatMap((step) => (step.do === 'file' ? [step.template] : [])) : [];
    }))].map((id) => get<Row>(`SELECT * FROM templates WHERE id = ?`, id)!);
    const kept = new Map<string, string>();
    const into = new Map<string, string>();
    for (const row of [...old].sort((a, b) => Number(!!a.project_id) - Number(!!b.project_id))) {
      const text = templateSays(row, String(row.project_id ?? ''))!;
      if (!kept.has(text)) {
        if (!row.project_id) kept.set(text, String(row.id));
        else {
          const { id: _id, created_at: _c, updated_at: _u, seq: _s, clocks: _k, deleted_at: _d, ...rest } = row;
          const id = uid();
          writeEntity('template', id, {
            ...rest, project_id: null, target_project_id: row.target_project_id === row.project_id ? null : row.target_project_id, created_by: userId,
          }, opts());
          kept.set(text, id);
        }
      }
      if (kept.get(text) !== row.id) into.set(String(row.id), kept.get(text)!);
    }
    const quiet = { actorId: userId, system: true };
    if (into.size) replaceRefs(workspaceId, (kind, id) => (kind === 'template' ? into.get(id) ?? id : id), quiet, { same: true });

    const definition = remapRule(group.definition, (kind, id) => (kind === 'template' ? into.get(id) ?? id : id)).value;
    // In the place of the first of them: the order decides which of two rules moves a task.
    const place = String(get<Row>(`SELECT sort_order FROM automations WHERE id = ?`, group.rules[0].id)!.sort_order);
    // They go, and are not to rest first: taken back, they are to be on as they were.
    for (const { id } of group.rules) unmark(id, RESTS);
    const rule = saveRule(workspaceId, userId, null, { name: group.name, project_id: null, definition, enabled: true }, undefined, { place });
    for (const { id } of group.rules) {
      takeMarks(id, String(rule.id));
      deleteEntity('automation', id, opts());
    }
    let templates = 0;
    for (const id of into.keys()) {
      if (namesRef(workspaceId, 'template', id)) continue;
      deleteEntity('template', id, opts());
      templates++;
    }
    return { rule, replaced: group.rules.map(({ id }) => id), templates };
  });
}

/**
 * Back to one each, in one press: the new rule goes and the old ones return as
 * they were.
 *
 * Each on its own. A project may have lost its column meanwhile, and then its
 * rule is back and off, and `off` names the project; or it is not there or not
 * open to whoever asks any more. Neither keeps the others from returning.
 */
export function undoSame(workspaceId: string, userId: string, ruleId: string, replaced: readonly string[]): { back: number; off: string[] } {
  return tx(() => {
    const rule = get<Row>(`SELECT * FROM automations WHERE id = ? AND workspace_id = ? AND project_id IS NULL AND deleted_at IS NULL`, ruleId, workspaceId);
    if (!rule || !mayEditRule(rule, userId)) throw notFound('Rule not found');
    let back = 0;
    const off: string[] = [];
    for (const id of replaced) {
      const old = get<Row>(`SELECT * FROM automations WHERE id = ? AND workspace_id = ? AND deleted_at IS NOT NULL`, id, workspaceId);
      const [version] = old ? versionsOf(id, userId) : [];
      if (!old || !version) continue;
      const returned = part(() => restoreVersion(old, { ...version, snapshot: JSON.stringify(version.snapshot) }, userId));
      if (!returned) continue;
      if (returned.paused_reason) off.push(String(get<Row>(`SELECT name FROM projects WHERE id = ?`, returned.project_id)?.name ?? returned.name));
      takeMarks(ruleId, id);
      back++;
    }
    if (back) deleteEntity('automation', ruleId, { workspaceId, actorId: userId, hlc: serverClock.now(), system: true });
    return { back, off };
  });
}

/** What `fn` answers, or null where it was refused, with what it had done until then taken back. */
function part<T>(fn: () => T): T | null {
  try {
    return savepoint(fn);
  } catch (error) {
    if (error instanceof HttpError) return null;
    throw error;
  }
}
