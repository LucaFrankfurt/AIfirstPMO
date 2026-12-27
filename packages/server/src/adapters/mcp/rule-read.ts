/**
 * A rule as an assistant writes it, read into one the server can save.
 *
 * An assistant has been told "when it goes to In Review, tell Lin", and what a
 * definition holds is ids. So a name is taken wherever an id goes, and looked
 * up among what the token's owner may open: a private project somebody else
 * works in is answered like one that does not exist, in the same words.
 *
 * And nothing is dropped. A misspelt field stored quietly is a rule that says
 * less than whoever asked for it believes, so every key and every word is
 * either one the definition has or a refusal that names it. All of them at
 * once, because a model corrects a list in one go and one mistake at a time in
 * ten.
 */
import {
  ASSIGN_HOW, PRIORITIES, RECIPIENT_KINDS, RELATION_KINDS, remapFilters, remapRule, RULE_MAKERS, RULE_VERSION, sameName, STATE_GROUPS, subjectOf, WORKSPACE_ROLES,
  type Filters, type ID, type Recipient, type RefKind, type RuleDefinition, type RuleStep, type RuleWhen,
} from '@kolibri/shared';
import { all, type Row } from '../../kernel/platform/db/index.ts';
import { canSeeProject } from '../../kernel/write-path/repo.ts';
import { findMember, McpError } from './kit.ts';
import { IF, KIND, OPTIONS, placeOf, STEP, WHEN } from './rule-words.ts';

export interface Given {
  when?: unknown;
  if?: unknown;
  then?: unknown;
  options?: unknown;
}

export interface Place {
  workspaceId: string;
  /** The rule's own project, or null for every project. */
  projectId: string | null;
  userId: string;
}

type Loose = Record<string, any>;
const isObject = (value: unknown): value is Loose => !!value && typeof value === 'object' && !Array.isArray(value);
const many = (value: unknown): unknown => (value === undefined || value === null || Array.isArray(value) ? value ?? undefined : [value]);

/* ------------------------------------------------------------------- names */

const FROM: Record<Exclude<RefKind, 'user' | 'project'>, string> = {
  state: `states WHERE deleted_at IS NULL`, label: `labels WHERE deleted_at IS NULL AND COALESCE(applies_to, 'all') <> 'pages'`,
  cycle: `cycles WHERE deleted_at IS NULL`, module: `modules WHERE deleted_at IS NULL`, team: `teams WHERE deleted_at IS NULL`,
  template: `templates WHERE deleted_at IS NULL AND archived = 0`, webhook: `webhooks WHERE deleted_at IS NULL`,
  field: `custom_fields WHERE deleted_at IS NULL AND archived = 0`,
};

const near = (row: Row, projectId: string | null): number => (projectId && row.project_id === projectId ? 0 : row.project_id ? 2 : 1);

class Reader {
  readonly wrong: string[] = [];
  private readonly at: Place;

  constructor(at: Place) {
    this.at = at;
  }

  no(where: string, what: string): void {
    this.wrong.push(`${where}: ${what}`);
  }

  /** Rows of a kind this person may name here, nearest first: a project's own before the workspace's. */
  private rows(kind: Exclude<RefKind, 'user'>, projectId: string | null): Row[] {
    if (kind === 'project') {
      return all<Row>(`SELECT id, key, name, id AS project_id FROM projects WHERE workspace_id = ? AND deleted_at IS NULL AND archived = 0`, this.at.workspaceId)
        .filter((row) => canSeeProject(this.at.userId, String(row.id)));
    }
    return all<Row>(`SELECT * FROM ${FROM[kind]} AND workspace_id = ? ORDER BY name`, this.at.workspaceId)
      .filter((row) => canSeeProject(this.at.userId, row.project_id as string | null))
      // A column or a label of another project means nothing in this one.
      .filter((row) => !projectId || (kind !== 'state' && kind !== 'label') || near(row, projectId) < 2)
      .sort((a, b) => near(a, projectId) - near(b, projectId));
  }

  /** An id or a name, as an id. Null, and a line about it, for what is not there. */
  find(where: string, kind: RefKind, ref: ID, projectId: string | null, only?: (row: Row) => boolean): ID | null {
    if (kind === 'user') {
      if (ref === 'me') return this.at.userId;
      try { return String(findMember(ref, this.at.workspaceId).id); } catch { this.no(where, `there is no person “${ref}” in this workspace`); return null; }
    }
    const rows = this.rows(kind, projectId).filter((row) => !only || only(row));
    const own = rows.find((row) => row.id === ref);
    if (own) return ref;
    const named = rows.filter((row) => sameName(String(row.name), ref) || (kind === 'project' && sameName(String(row.key), ref)));
    // For every project an id stands for its name, so any column called that will do. Elsewhere the nearest one counts.
    const [first, second] = named;
    if (first && (kind === 'state' || kind === 'label' || !second || near(first, projectId) < near(second, projectId))) return String(first.id);
    if (first) this.no(where, `more than one ${KIND[kind]} is called “${ref}”: ${named.map((row) => row.id).join(', ')}. Name it by id`);
    else {
      const known = [...new Set(rows.map((row) => String(row.name)))];
      this.no(where, `there is no ${KIND[kind]} “${ref}”${known.length ? `. There are: ${known.slice(0, 12).join(', ')}${known.length > 12 ? ', …' : ''}` : ''}`);
    }
    return null;
  }

  /** Every name in one part of a rule, as ids. */
  spell(where: string, part: Partial<RuleDefinition>, projectId: string | null, direction?: 'in' | 'out'): RuleDefinition {
    return remapRule({ v: RULE_VERSION, when: { on: 'created' }, if: [], then: [], ...part }, (kind, id) => this.find(
      where, kind, id, projectId, kind === 'webhook' ? (row) => (row.direction === 'in') === (direction === 'in') : undefined,
    )).value;
  }

  /* ----------------------------------------------------------------- shapes */

  strangers(where: string, given: Loose, known: Record<string, string>, tag?: string): void {
    const taken = [...(tag ? [tag] : []), ...Object.keys(known)];
    const extra = Object.keys(given).filter((key) => !taken.includes(key));
    if (extra.length) this.no(where, `there is no ${extra.map((key) => `\`${key}\``).join(', ')} here. It takes: ${taken.join(', ')}`);
  }

  /** Text where text belongs, and nothing where nothing was meant. */
  words(where: string, part: Loose, keys: readonly string[]): void {
    for (const key of keys) {
      if (part[key] === null || part[key] === undefined) delete part[key];
      else if (typeof part[key] !== 'string') this.no(where, `\`${key}\` has to be text`);
    }
  }

  oneOf(where: string, what: string, value: unknown, among: readonly string[]): void {
    for (const entry of Array.isArray(value) ? value : value === undefined ? [] : [value]) {
      if (!among.includes(String(entry))) this.no(where, `${what} “${String(entry)}” is not one of ${among.filter(Boolean).join(', ')}`);
    }
  }

  /** `lead`, `team:Design`, `answer:who`, or a name: each a person or a way of finding one. */
  who(where: string, value: unknown): Recipient[] {
    return ((many(value) as unknown[] | undefined) ?? []).flatMap((entry): Recipient[] => {
      if (isObject(entry)) {
        this.oneOf(where, 'the kind of person', entry.kind, RECIPIENT_KINDS);
        if (entry.kind === 'role') this.oneOf(where, 'the role', entry.ref, WORKSPACE_ROLES);
        return [{ kind: entry.kind, ...(entry.ref ? { ref: String(entry.ref) } : {}) }];
      }
      const word = String(entry ?? '').trim();
      const [, kind, ref] = /^(team|role|answer|user):(.+)$/.exec(word) ?? [];
      if (kind === 'role') this.oneOf(where, 'the role', ref, WORKSPACE_ROLES);
      if (kind) return [{ kind: kind as Recipient['kind'], ref: ref.trim() }];
      if (!word || ['team', 'role', 'answer', 'user'].includes(word)) { this.no(where, `say who exactly instead of “${word}”`); return []; }
      return [(RECIPIENT_KINDS as readonly string[]).includes(word) ? { kind: word as Recipient['kind'] } : { kind: 'user', ref: word }];
    });
  }
}

/** The obvious way to type it, and one nothing here matches. See `stateGroup` in `kit.ts`. */
const american = (groups: unknown[]): unknown[] => groups.map((entry) => (entry === 'canceled' ? 'cancelled' : entry));

function readWhen(read: Reader, given: unknown, at: Place): RuleWhen {
  const raw = typeof given === 'string' ? { on: given } : given;
  if (!isObject(raw)) { read.no('when', 'say what sets it off, as { on: … }'); return { on: 'created' }; }
  const spec = WHEN[raw.on as keyof typeof WHEN];
  if (!spec) { read.no('when', `“${String(raw.on)}” is not one of ${Object.keys(WHEN).join(', ')}`); return { on: 'created' }; }
  read.strangers('when', raw, spec.fields as Record<string, string>, 'on');
  const when: Loose = { ...raw };
  read.words('when', when, ['hook', 'what', 'field', 'moment', 'icon', 'key']);
  for (const list of ['states', 'groups', 'to', 'tasks_in']) if (when[list] !== undefined) when[list] = many(when[list]);
  if (when.groups) when.groups = american(when.groups);
  // Left out rather than misspelt: what is missing is said by the same check the editor asks.
  if (raw.on === 'call' || raw.on === 'pull_request') when.hook ??= '';
  if (raw.on === 'entered' || raw.on === 'waiting') read.oneOf('when', 'the kind of column', when.groups, STATE_GROUPS);
  if (raw.on === 'changed' && raw.field === 'priority') read.oneOf('when', 'the priority', when.to, PRIORITIES);
  return read.spell('when', { when: when as RuleWhen }, at.projectId, 'in').when;
}

function readIf(read: Reader, given: unknown, at: Place): Filters[] {
  if (given === undefined || given === null) return [];
  return (Array.isArray(given) ? given : [given]).flatMap((raw): Filters[] => {
    if (!isObject(raw)) { read.no('if', 'every alternative is an object of conditions'); return []; }
    read.strangers('if', raw, IF);
    const half = (from: Loose): Loose => {
      const out: Loose = { ...from };
      for (const key of ['by', 'state', 'group', 'priority', 'assignee', 'label', 'cycle', 'module', 'reviewer', 'project', 'created_by']) if (out[key] !== undefined) out[key] = many(out[key]);
      if (out.group) out.group = american(out.group);
      read.oneOf('if', 'the kind of column', out.group, STATE_GROUPS);
      read.oneOf('if', 'the priority', out.priority, PRIORITIES);
      read.oneOf('if', 'who made the change', out.by, RULE_MAKERS);
      return out;
    };
    const filters = half(raw);
    if (isObject(raw.not)) {
      read.strangers('if not', raw.not, Object.fromEntries(['state', 'group', 'priority', 'assignee', 'label', 'cycle', 'module', 'reviewer', 'project'].map((key) => [key, ''])));
      filters.not = half(raw.not);
    }
    if (isObject(raw.field)) filters.field = Object.fromEntries(Object.entries(raw.field).map(([id, answers]) => [id, (many(answers) as unknown[]).map(String)]));
    read.oneOf('if', 'due', filters.due, ['overdue', 'today', 'week', 'none']);
    read.oneOf('if', 'subtasks', filters.subtasks, ['open', 'none']);
    for (const key of ['quiet', 'waiting']) {
      if (filters[key] !== undefined && !(Number.isInteger(filters[key]) && filters[key] > 0)) read.no('if', `\`${key}\` has to be a whole number of days`);
    }
    for (const key of ['blocked', 'in_review']) {
      if (filters[key] !== undefined && typeof filters[key] !== 'boolean') read.no('if', `\`${key}\` is true or false`);
    }
    return [remapFilters(filters as Filters, (kind, id) => read.find('if', kind, id, at.projectId)).value];
  });
}

function readStep(read: Reader, given: unknown, index: number, at: Place): RuleStep[] {
  const where = placeOf(index);
  const raw = typeof given === 'string' ? { do: given } : given;
  if (!isObject(raw)) { read.no(where, 'a step is { do: … }'); return []; }
  const spec = STEP[raw.do as keyof typeof STEP];
  if (!spec || raw.do === 'set') { read.no(where, `“${String(raw.do)}” is not one of ${Object.keys(STEP).filter((key) => key !== 'set').join(', ')}`); return []; }
  read.strangers(where, raw, spec.fields as Record<string, string>, 'do');
  const step: Loose = { ...raw };
  if ('who' in spec.fields && step.who !== undefined) step.who = read.who(where, step.who);
  read.words(where, step, ['project', 'state', 'group', 'template', 'hook', 'text', 'title', 'body', 'link']);
  if (raw.do === 'move' && step.group !== undefined) {
    [step.group] = american([step.group]);
    read.oneOf(where, 'the kind of column', step.group, STATE_GROUPS);
    if (step.state) read.no(where, 'say `state` or `group`, not both');
  }
  if (raw.do === 'file') step.template ??= '';
  if (raw.do === 'send') step.hook ??= '';
  for (const list of ['add', 'remove']) if (step[list] !== undefined) step[list] = many(step[list]);
  if (raw.do === 'assign') { step.how ??= 'add'; read.oneOf(where, 'how', step.how, ASSIGN_HOW); }
  if (raw.do === 'priority') read.oneOf(where, 'the priority', step.to ?? '', PRIORITIES);
  if (raw.do === 'file' && step.link) read.oneOf(where, 'the link', step.link, RELATION_KINDS);
  if (raw.do === 'due' && step.in_days === undefined) read.no(where, 'say `in_days`: a whole number of days, or null to take the date away');
  // The column is one of the project the task goes to, so that comes first.
  const target = raw.do === 'move' && step.project ? read.find(where, 'project', String(step.project), null) : null;
  if (target) step.project = target;
  else if (raw.do === 'move' && step.project) return [];
  return read.spell(where, { then: [step as RuleStep] }, target ?? at.projectId, 'out').then;
}

/**
 * The definition somebody described, or a refusal that says everything that is
 * wrong with it. `base` is what a rule says already: a part that is not given
 * stays as it is.
 */
export function readRule(given: Given, at: Place, base?: RuleDefinition): RuleDefinition {
  const read = new Reader(at);
  const when = given.when === undefined && base ? base.when : readWhen(read, given.when, at);
  const conditions = given.if === undefined && base ? base.if : readIf(read, given.if, at);
  // Conditions are the task list's filters, and there is no task to hold them
  // against here. Stored, they would stand in the sentence and never be asked.
  if (conditions.length && subjectOf(when) !== 'task') {
    read.no('if', `“${when.on}” is not about a task, so it has no conditions${when.on === 'call' ? '. What a call has to say goes into `match`' : ''}. Leave \`if\` out${base ? ', or pass []' : ''}`);
  }
  let then = base?.then ?? [];
  if (given.then !== undefined || !base) {
    const steps = many(given.then) as unknown[] | undefined;
    if (!steps?.length) read.no('then', 'say what it does: at least one step');
    then = (steps ?? []).flatMap((step, index) => readStep(read, step, index, at));
  }
  let options = base?.options ?? {};
  if (given.options !== undefined && given.options !== null) {
    if (!isObject(given.options)) read.no('options', 'is an object');
    else {
      read.strangers('options', given.options, OPTIONS);
      // Said outright, "not to its own work" is what a rule from before says and no other option is.
      options = Object.fromEntries(Object.entries(given.options).filter(([name, on]) => on === true || (name === 'filed' && on === false)));
    }
  }
  if (read.wrong.length) throw new McpError(`Nothing was saved. This cannot be read as a rule:\n${read.wrong.map((line) => `- ${line}`).join('\n')}\nrule_vocabulary lists what a rule can say.`);
  return { v: RULE_VERSION, when, if: conditions, then, options };
}
