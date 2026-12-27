/**
 * Whether something is a rule at all.
 *
 * A definition arrives as JSON: from the builder, from a script, out of an
 * assistant, out of an imported file, out of a database. Its type is a promise
 * nobody on the other side made. A text where a list belongs was once enough
 * to answer every change of a priority in the workspace with an error, because
 * the engine asked it for `.some` — so a definition is taken apart here and put
 * together again from what is understood, and everything behind this door may
 * believe the type.
 *
 * Two strengths. **Saving** also asks whether each word is one the rules know:
 * a priority called "banana" is refused while somebody is looking. **Reading**
 * what is stored asks only for the shape, so a word a later version added
 * makes one step fail with a reason in the log instead of the rule vanish.
 */
import {
  ASSIGN_HOW, RULE_FIELDS, RULE_MAKERS, RULE_MOMENTS, RULE_VERSION,
  type CallMatch, type RuleCondition, type RuleDefinition, type RuleQuestion, type RuleStep, type RuleWhen,
} from '../../kernel/registry/rules.ts';
import {
  PRIORITIES, RECIPIENT_KINDS, RELATION_KINDS, STATE_GROUPS, WORKSPACE_ROLES, type Recipient,
} from '../../kernel/registry/basics.ts';

/** Thrown inside, never past `readShape`: the path of the first thing that is not what it should be. */
class Wrong extends Error {}

type Bag = Record<string, unknown>;
const isBag = (value: unknown): value is Bag => !!value && typeof value === 'object' && !Array.isArray(value);

class Reader {
  private readonly strict: boolean;
  constructor(strict: boolean) { this.strict = strict; }

  bag(value: unknown, at: string): Bag {
    if (!isBag(value)) throw new Wrong(at);
    return value;
  }
  text(value: unknown, at: string): string {
    if (typeof value !== 'string') throw new Wrong(at);
    return value;
  }
  maybeText(value: unknown, at: string): string | undefined {
    return value === undefined || value === null ? undefined : this.text(value, at);
  }
  /** One of the words there are; any word at all when only reading. */
  word<T extends string>(value: unknown, words: readonly T[], at: string): T {
    const word = this.text(value, at);
    if (this.strict && !(words as readonly string[]).includes(word)) throw new Wrong(at);
    return word as T;
  }
  whole(value: unknown, at: string): number {
    if (typeof value !== 'number' || !Number.isInteger(value)) throw new Wrong(at);
    return value;
  }
  list<T>(value: unknown, at: string, each: (entry: unknown, at: string) => T): T[] {
    if (!Array.isArray(value)) throw new Wrong(at);
    return value.map((entry, index) => each(entry, `${at}.${index}`));
  }
  maybeList<T>(value: unknown, at: string, each: (entry: unknown, at: string) => T): T[] | undefined {
    return value === undefined || value === null ? undefined : this.list(value, at, each);
  }
  ids = (value: unknown, at: string): string[] | undefined => this.maybeList(value, at, (entry, where) => this.text(entry, where));

  /* ------------------------------------------------------------------ when */

  match = (value: unknown, at: string): CallMatch => {
    const bag = this.bag(value, at);
    return { path: this.text(bag.path, `${at}.path`), is: this.list(bag.is, `${at}.is`, (entry, where) => this.text(entry, where)) };
  };

  question = (value: unknown, at: string): RuleQuestion => {
    const bag = this.bag(value, at);
    return {
      id: this.text(bag.id, `${at}.id`), kind: this.word(bag.kind, ['person', 'date', 'text'], `${at}.kind`),
      label: this.text(bag.label ?? '', `${at}.label`), ...(bag.required ? { required: true } : {}),
    };
  };

  columns(bag: Bag, at: string): { states?: string[]; groups?: RuleGroup[] } {
    return clean({
      states: this.ids(bag.states, `${at}.states`),
      groups: this.maybeList(bag.groups, `${at}.groups`, (entry, where) => this.word(entry, STATE_GROUPS, where)),
    });
  }

  when(value: unknown): RuleWhen {
    const bag = this.bag(value, 'when');
    const on = this.text(bag.on, 'when.on');
    switch (on) {
      case 'created': case 'sent_back': case 'arrived': case 'assigned': case 'unassigned': case 'commented':
      case 'unblocked': case 'subtasks_done': case 'page_edited': return { on };
      case 'entered': return { on, ...this.columns(bag, 'when') };
      case 'waiting': return { on, ...this.columns(bag, 'when'), days: this.whole(bag.days, 'when.days') };
      case 'quiet': case 'due': return { on, days: this.whole(bag.days, 'when.days') };
      case 'changed': return clean({ on, field: this.word(bag.field, RULE_FIELDS, 'when.field'), to: this.ids(bag.to, 'when.to') });
      case 'button': return clean({ on, icon: this.maybeText(bag.icon, 'when.icon'), ask: this.maybeList(bag.ask, 'when.ask', this.question) });
      case 'pull_request': return { on, hook: this.text(bag.hook ?? '', 'when.hook'), what: this.word(bag.what, ['opened', 'merged', 'closed'], 'when.what') };
      case 'call': return clean({
        on, hook: this.text(bag.hook ?? '', 'when.hook'), match: this.maybeList(bag.match, 'when.match', this.match), tasks_in: this.ids(bag.tasks_in, 'when.tasks_in'),
        key: this.maybeText(bag.key, 'when.key'), done: bag.done == null ? undefined : this.match(bag.done, 'when.done'),
      });
      case 'moment': return { on, moment: this.word(bag.moment, RULE_MOMENTS, 'when.moment') };
      default: throw new Wrong('when.on');
    }
  }

  /* --------------------------------------------------------------- only if */

  /**
   * An unknown question is refused in both strengths. Left out it would widen
   * the rule: "only if its colour is blue", read by a version that knows no
   * colour, is a rule for every task there is.
   */
  condition = (value: unknown, at: string): RuleCondition => {
    const bag = this.bag(value, at);
    const out: Bag = {};
    for (const [key, entry] of Object.entries(bag)) {
      if (entry === undefined) continue;
      const where = `${at}.${key}`;
      if (LISTS.has(key)) out[key] = this.idList(key, entry, where);
      else if (key === 'field') out[key] = this.record(entry, where, (one, there) => this.list(one, there, (id, place) => this.text(id, place)));
      else if (key === 'not') {
        out[key] = Object.fromEntries(Object.entries(this.bag(entry, where)).filter(([, ids]) => ids !== undefined).map(([name, ids]) => {
          if (!LISTS.has(name) || name === 'created_by') throw new Wrong(`${where}.${name}`);
          return [name, this.idList(name, ids, `${where}.${name}`)];
        }));
      } else if (key === 'by') out[key] = this.list(entry, where, (one, there) => this.word(one, RULE_MAKERS, there));
      else if (key === 'text') out[key] = this.text(entry, where);
      else if (key === 'due') out[key] = this.word(entry, ['overdue', 'today', 'week', 'none'], where);
      else if (key === 'subtasks') out[key] = this.word(entry, ['open', 'none'], where);
      else if (key === 'quiet' || key === 'waiting') out[key] = this.whole(entry, where);
      else if ((key === 'blocked' || key === 'in_review') && typeof entry === 'boolean') out[key] = entry;
      else throw new Wrong(where);
    }
    return out as RuleCondition;
  };
  private idList(key: string, value: unknown, at: string): string[] {
    return this.list(value, at, (entry, where) => (key === 'priority' ? this.word(entry, PRIORITIES, where)
      : key === 'group' ? this.word(entry, STATE_GROUPS, where) : this.text(entry, where)));
  }
  private record<T>(value: unknown, at: string, each: (entry: unknown, at: string) => T): Record<string, T> {
    return Object.fromEntries(Object.entries(this.bag(value, at)).map(([key, entry]) => [key, each(entry, `${at}.${key}`)]));
  }

  /* ------------------------------------------------------------------ then */

  who = (value: unknown, at: string): Recipient[] => this.list(value, at, (entry, where) => {
    const bag = this.bag(entry, where);
    const kind = this.word(bag.kind, RECIPIENT_KINDS, `${where}.kind`);
    const ref = this.maybeText(bag.ref, `${where}.ref`);
    if (kind === 'role' && ref) this.word(ref, WORKSPACE_ROLES, `${where}.ref`);
    return ref === undefined ? { kind } : { kind, ref };
  });

  step = (value: unknown, at: string): RuleStep => {
    const bag = this.bag(value, at);
    const action = this.text(bag.do, `${at}.do`);
    const text = (field: string) => this.text(bag[field] ?? '', `${at}.${field}`);
    switch (action) {
      case 'label_prefix': case 'archive': case 'finish_subtasks': return { do: action };
      case 'move': {
        const state = this.maybeText(bag.state, `${at}.state`);
        // One or the other: a column that is named is the one that is meant.
        return clean({
          do: action, project: this.maybeText(bag.project, `${at}.project`), state,
          group: state || bag.group == null ? undefined : this.word(bag.group, STATE_GROUPS, `${at}.group`),
        });
      }
      case 'assign': return { do: action, how: this.word(bag.how ?? 'add', ASSIGN_HOW, `${at}.how`), who: this.who(bag.who ?? [], `${at}.who`) };
      case 'review': return { do: action, who: this.who(bag.who ?? [], `${at}.who`) };
      case 'priority': return { do: action, to: this.word(bag.to, PRIORITIES, `${at}.to`) };
      case 'due': return { do: action, in_days: bag.in_days == null ? null : this.whole(bag.in_days, `${at}.in_days`) };
      case 'label': return clean({ do: action, add: this.ids(bag.add, `${at}.add`), remove: this.ids(bag.remove, `${at}.remove`) });
      case 'comment': return { do: action, text: text('text') };
      case 'tell': return { do: action, who: this.who(bag.who ?? [], `${at}.who`), text: text('text') };
      case 'file': return clean({
        do: action, template: text('template'), who: this.who(bag.who ?? [], `${at}.who`), each: bag.each ? true : undefined,
        link: bag.link == null ? undefined : bag.link === '' ? '' as const : this.word(bag.link, RELATION_KINDS, `${at}.link`),
        target: bag.target === null ? null : this.maybeText(bag.target, `${at}.target`), says: bag.says === null ? null : this.maybeText(bag.says, `${at}.says`),
      });
      case 'task': return clean({
        do: action, project: this.maybeText(bag.project, `${at}.project`), title: text('title'), body: this.maybeText(bag.body, `${at}.body`),
        who: bag.who == null ? undefined : this.who(bag.who, `${at}.who`),
      });
      case 'send': return clean({ do: action, hook: text('hook'), text: this.maybeText(bag.text, `${at}.text`), leads: bag.leads === null ? null : this.maybeText(bag.leads, `${at}.leads`) });
      case 'set': return { do: action, patch: { ...this.bag(bag.patch, `${at}.patch`) } };
      default: throw new Wrong(`${at}.do`);
    }
  };

  definition(value: unknown): RuleDefinition {
    const bag = this.bag(value, 'definition');
    if (bag.v !== undefined && bag.v !== RULE_VERSION) throw new Wrong('v');
    const options = bag.options == null ? null : this.bag(bag.options, 'options');
    return clean({
      v: RULE_VERSION,
      when: this.when(bag.when),
      if: bag.if == null ? [] : this.list(bag.if, 'if', this.condition),
      then: this.list(bag.then, 'then', this.step),
      options: options ? clean({ once: options.once ? true : undefined, skip_actor: options.skip_actor ? true : undefined, filed: options.filed ? true : options.filed === false ? false : undefined }) : undefined,
      names: bag.names == null ? undefined : this.record(bag.names, 'names', (entry, at) => this.text(entry, at)),
    });
  }
}

type RuleGroup = (typeof STATE_GROUPS)[number];
const LISTS = new Set(['state', 'group', 'priority', 'assignee', 'label', 'cycle', 'module', 'project', 'created_by', 'reviewer']);

/** Without the keys that hold nothing, so a definition reads the same however it was written. */
function clean<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
}

/**
 * Only what somebody said: without the names, the templates' targets and words
 * and the connections' addresses the server writes beside it. For telling
 * whether two rules say the same.
 */
export function bare(definition: RuleDefinition): RuleDefinition {
  const { names: _names, options, ...said } = definition;
  return {
    ...said,
    // An option that is off and one nobody mentioned are the same option, but for `filed`.
    options: Object.fromEntries(Object.entries(options ?? {}).filter(([name, on]) => on || (name === 'filed' && on === false))),
    then: said.then.map((step) => {
      if (step.do === 'file') { const { target: _target, says: _says, ...rest } = step; return rest; }
      if (step.do === 'send') { const { leads: _leads, ...rest } = step; return rest; }
      return step;
    }),
  };
}

/**
 * The same as one text, whoever typed it and in whatever order. Two rules say
 * the same when these are equal: a "no" that somebody asked for counts, and an
 * option that is off does not.
 */
export function wording(definition: RuleDefinition): string {
  const sorted = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sorted);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, entry]) => [key, sorted(entry)]));
  };
  return JSON.stringify(sorted(bare(readShape(definition, false).definition ?? definition)));
}

/** Whether two rules wait for the same thing under the same conditions, whatever each does about it. */
export const asksTheSame = (a: RuleDefinition, b: RuleDefinition): boolean => {
  const [one, other] = [a, b].map(({ v, when, if: only }) => wording({ v, when, if: only, then: [], options: {} }));
  return one === other;
};

/**
 * The definition in this JSON, made of nothing but what is understood.
 *
 * `wrong` is the path of the first thing that is not what it should be, for
 * whoever sent it: `when.to`, `then.2.who.0.kind`.
 */
export function readShape(raw: unknown, strict: boolean): { definition: RuleDefinition; wrong?: undefined } | { definition?: undefined; wrong: string } {
  try {
    return { definition: new Reader(strict).definition(raw) };
  } catch (error) {
    if (error instanceof Wrong) return { wrong: error.message };
    throw error;
  }
}
