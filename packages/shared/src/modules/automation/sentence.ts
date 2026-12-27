/**
 * A rule, said as somebody would say it.
 *
 * The list used to describe a rule by gluing three column values together, and
 * knew two of the six triggers: every other rule read "a task is created · the
 * template is gone". One function says it now, wherever it is said.
 *
 * Three parts rather than one string — when, only if, then — because that is
 * how it is read on a screen, and because the grammar holds in three languages
 * when nothing has to be bent around the join. `oneLine` is for the places
 * that have room for one line.
 */
import type { CallMatch, RuleCondition, RuleDefinition, RuleStep, RuleWhen } from '../../kernel/registry/rules.ts';
import type { FieldKind, Filters, ID, Recipient } from '../../kernel/registry/types.ts';
import { FIELD_ANSWERED, FIELD_EMPTY } from '../work/fields.ts';
import type { RefKind } from './refs.ts';
import { de } from './phrases/de.ts';
import { en, type PhraseKey, type Phrases } from './phrases/en.ts';
import { fr } from './phrases/fr.ts';

const CATALOGUES: Record<string, Phrases> = { en, de, fr };

/** What a thing is called, or undefined when it is gone or not this reader's to see. */
export interface NameOf {
  (kind: RefKind, id: ID): string | undefined;
  /** What kind of answer a custom field takes: an empty box is not ticked, and a person who has left is an id. */
  fieldKind?: (id: ID) => FieldKind | undefined;
}

export interface RuleSentence {
  when: string;
  /** Alternatives, each a list of conditions that must all hold. Empty: always. */
  only: string[][];
  then: string[];
}

/** Clauses that count days, each with a twin for one day. */
type DayPhrase = { [K in PhraseKey]: `${K}One` extends PhraseKey ? K : never }[PhraseKey];

/** What the ids under each condition are ids of. */
const VALUE_KIND: Record<string, RefKind> = {
  state: 'state', label: 'label', cycle: 'cycle', module: 'module', project: 'project', assignee: 'user', created_by: 'user', reviewer: 'user',
};

class Speaker {
  private readonly phrases: Phrases;
  private readonly name: NameOf;

  constructor(locale: string, name: NameOf) {
    this.phrases = CATALOGUES[locale.slice(0, 2).toLowerCase()] ?? en;
    this.name = name;
  }

  say(key: PhraseKey, vars: Record<string, string | number> = {}): string {
    return this.phrases[key].replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match));
  }

  /** The clause for one day and the one for several: "for a day" is not "for 1 days". */
  days(key: DayPhrase, n: number, vars: Record<string, string> = {}): string {
    return this.say(n === 1 ? `${key}One` : key, { ...vars, n });
  }

  /** `a`, `a and b`, `a, b and c`. A part may bring a comma of its own, and then needs no second one. */
  join(parts: string[], word: 'join.and' | 'join.or'): string {
    if (parts.length < 2) return parts[0] ?? '';
    return `${parts.slice(0, -1).join(', ').replace(/,,/g, ',')} ${this.say(word)} ${parts[parts.length - 1]}`;
  }

  one(kind: RefKind, id: ID): string {
    // Not chosen yet is not the same as gone, and this is read while a rule is being written.
    if (!id && (kind === 'template' || kind === 'webhook')) return this.say(`open.${kind}`);
    return this.name(kind, id) ?? this.say(`gone.${kind}`);
  }

  /** Conditions that are two clauses with an "or" between them. Beside another one they need telling apart from it. */
  private readonly either = new Set<string>();

  private clause(parts: string[], word: 'join.and' | 'join.or'): string {
    const said = this.join(parts, word);
    if (word === 'join.or' && parts.length > 1) this.either.add(said);
    return said;
  }

  /**
   * The conditions of one alternative, as they stand beside each other. "It has
   * no priority or its priority is high and nobody is on it" says two things;
   * a comma before the "and" leaves one.
   */
  together(filters: RuleCondition): string[] {
    const lines = this.conditions(filters);
    if (lines.length < 2 || !lines.some((line) => this.either.has(line))) return lines;
    return lines.map((line, index) => (index === lines.length - 2 ? `${line},` : line));
  }

  /** Each name once: two columns that are gone are "a deleted column", and not that twice. */
  all(kind: RefKind, ids: readonly ID[]): string[] {
    return [...new Set(ids.map((id) => this.one(kind, id)))];
  }

  any(kind: RefKind, ids: readonly ID[]): string {
    return this.join(this.all(kind, ids), 'join.or');
  }

  who(people: readonly Recipient[]): string {
    if (!people.length) return this.say('who.open');
    return this.join([...new Set(people.map((entry) => {
      if ((entry.kind === 'user' || entry.kind === 'team') && !entry.ref) return this.say('who.open');
      switch (entry.kind) {
        case 'user': return this.one('user', entry.ref!);
        case 'team': return this.say('who.team', { x: this.one('team', entry.ref!) });
        case 'role': return this.say('who.role', { x: this.say(`role.${(entry.ref || 'member') as 'member'}`) });
        default: return this.say(`who.${entry.kind}`);
      }
    }))], 'join.and');
  }

  when(when: RuleWhen, name: string): string {
    switch (when.on) {
      case 'entered':
        if (when.states?.length) return this.say('when.entered', { column: this.any('state', when.states) });
        return when.groups?.length ? this.say('when.enteredGroup', { group: this.groups(when.groups) }) : this.say('when.enteredOpen');
      case 'waiting':
        if (when.states?.length) return this.days('when.waiting', when.days, { column: this.any('state', when.states) });
        return when.groups?.length ? this.days('when.waitingGroup', when.days, { group: this.groups(when.groups) }) : this.days('when.waitingOpen', when.days);
      case 'quiet': return this.days('when.quiet', when.days);
      case 'due':
        if (when.days === 0) return this.say('when.dueToday');
        return when.days < 0 ? this.days('when.dueIn', -when.days) : this.days('when.overdue', when.days);
      case 'changed': {
        const to = (when.to ?? []).filter(Boolean);
        if (!to.length || when.field === 'due_date' || when.field === 'estimate') return this.say(`when.changed.${when.field}`);
        if (when.field === 'priority') {
          // As in a condition: having none is a clause of its own.
          const named = to.filter((value) => value !== 'none');
          return this.join([
            ...(named.length ? [this.say('when.changed.priorityTo', { to: this.join(named.map((value) => this.say(`priority.${value as 'high'}`)), 'join.or') })] : []),
            ...(to.includes('none') ? [this.say('when.changed.priorityNone')] : []),
          ], 'join.or');
        }
        return this.say(`when.changed.${when.field}To`, { to: this.any(({ labels: 'label', cycle_id: 'cycle', module_id: 'module' } as const)[when.field], to) });
      }
      case 'button': return this.say('when.button', { name });
      case 'pull_request': return this.say(`when.pull_request.${when.what}`);
      case 'call': {
        const hook = this.one('webhook', when.hook);
        const match = this.join((when.match ?? []).map((entry) => this.match(entry)), 'join.and');
        if (when.tasks_in?.length) return this.say(match ? 'when.callTaskWith' : 'when.callTask', { hook, match });
        return this.say(match ? 'when.callWith' : 'when.call', { hook, match });
      }
      case 'moment': return this.say(`when.moment.${when.moment}`);
      default: return this.say(`when.${when.on}`);
    }
  }

  /** What a field of a call has to say. An equals sign, because the field's name is the sender's and in no language of ours. */
  match({ path, is }: CallMatch): string {
    return is.length ? `${path} = ${is.join('/')}` : this.say('match.any', { path });
  }

  /** The step nobody adds: a rule told what "it is over" looks like finishes the task then. */
  ending(when: RuleWhen): string[] {
    return when.on === 'call' && when.done ? [this.say('then.over', { match: this.match(when.done) })] : [];
  }

  groups(groups: readonly string[]): string {
    return this.join(groups.map((group) => this.say(`group.${group as 'started'}`)), 'join.or');
  }

  conditions(filters: RuleCondition): string[] {
    const out: string[] = [];
    // First, because it finishes what the sentence has just said: "when a task is created, only if a person did it".
    if (filters.by?.length) out.push(this.say('if.by', { x: this.join(filters.by.map((maker) => this.say(`by.${maker}`)), 'join.or') }));
    // A list whose only answer is `''` asks for the empty case, which has words of its own.
    // The other way round both have to hold: "is not: nobody, Ada" is somebody, and not Ada.
    const listed = (ids: readonly string[] | undefined, kind: RefKind, key: PhraseKey, none: PhraseKey, word: 'join.or' | 'join.and' = 'join.or') => {
      const named = (ids ?? []).filter(Boolean);
      const parts = [
        ...(ids?.includes('') ? [this.say(none)] : []),
        ...(named.length ? [this.say(key, { x: this.any(kind, named) })] : []),
      ];
      if (parts.length) out.push(this.clause(parts, word));
    };
    const plain = (ids: readonly ID[] | undefined, kind: RefKind, key: PhraseKey) => {
      if (ids?.length) out.push(this.say(key, { x: this.any(kind, ids) }));
    };
    // "Its priority is none" is nothing anybody says: having none is a clause of its own.
    const priorities = (values: readonly string[] | undefined, key: PhraseKey, none: PhraseKey, word: 'join.or' | 'join.and' = 'join.or') => {
      const named = (values ?? []).filter((value) => value !== 'none');
      const parts = [
        ...(values?.includes('none') ? [this.say(none)] : []),
        ...(named.length ? [this.say(key, { x: this.join(named.map((value) => this.say(`priority.${value as 'high'}`)), 'join.or') })] : []),
      ];
      if (parts.length) out.push(this.clause(parts, word));
    };

    plain(filters.state, 'state', 'if.state');
    if (filters.group?.length) out.push(this.say('if.group', { x: this.groups(filters.group) }));
    priorities(filters.priority, 'if.priority', 'if.noPriority');
    listed(filters.assignee, 'user', 'if.assignee', 'if.nobody');
    listed(filters.label, 'label', 'if.label', 'if.noLabel');
    listed(filters.cycle, 'cycle', 'if.cycle', 'if.noCycle');
    listed(filters.module, 'module', 'if.module', 'if.noModule');
    plain(filters.project, 'project', 'if.project');
    plain(filters.created_by, 'user', 'if.created_by');
    listed(filters.reviewer, 'user', 'if.reviewer', 'if.noReviewer');
    if (filters.text) out.push(this.say('if.text', { x: filters.text }));
    if (filters.due) out.push(this.say(`if.due.${filters.due}`));
    if (filters.blocked !== undefined) out.push(this.say(filters.blocked ? 'if.blocked' : 'if.unblocked'));
    if (filters.in_review !== undefined) out.push(this.say(filters.in_review ? 'if.inReview' : 'if.notInReview'));
    if (filters.quiet) out.push(this.days('if.quiet', filters.quiet));
    if (filters.waiting) out.push(this.days('if.waiting', filters.waiting));
    if (filters.subtasks) out.push(this.say(`if.subtasks.${filters.subtasks}`));
    for (const [id, answers] of Object.entries(filters.field ?? {})) {
      const field = this.one('field', id);
      const kind = this.name.fieldKind?.(id);
      const named = answers.filter((answer) => answer !== FIELD_EMPTY && answer !== FIELD_ANSWERED && answer !== 'true');
      const parts = [
        ...(answers.includes(FIELD_EMPTY) ? [this.say(kind === 'checkbox' ? 'if.fieldNotTicked' : 'if.fieldEmpty', { field })] : []),
        ...(answers.includes(FIELD_ANSWERED) ? [this.say('if.fieldAnswered', { field })] : []),
        ...(answers.includes('true') ? [this.say('if.fieldTicked', { field })] : []),
        ...(named.length ? [this.say('if.field', { field, x: this.join(named.map((answer) => this.answer(answer, kind)), 'join.or') })] : []),
      ];
      if (parts.length) out.push(this.clause(parts, 'join.or'));
    }

    const not = filters.not;
    if (not) {
      plain(not.state, 'state', 'if.not.state');
      if (not.group?.length) out.push(this.say('if.not.group', { x: this.groups(not.group) }));
      priorities(not.priority, 'if.not.priority', 'if.not.noPriority', 'join.and');
      listed(not.assignee, 'user', 'if.not.assignee', 'if.not.nobody', 'join.and');
      listed(not.label, 'label', 'if.not.label', 'if.not.noLabel', 'join.and');
      listed(not.cycle, 'cycle', 'if.not.cycle', 'if.not.noCycle', 'join.and');
      listed(not.module, 'module', 'if.not.module', 'if.not.noModule', 'join.and');
      plain(not.project, 'project', 'if.not.project');
      listed(not.reviewer, 'user', 'if.not.reviewer', 'if.not.noReviewer', 'join.and');
    }
    return out;
  }

  /** What somebody answered a custom field with. One that asks for a person holds an id. */
  answer(value: string, kind?: FieldKind): string {
    return kind === 'person' ? this.one('user', value) : this.name('user', value) ?? value;
  }

  /** Only what one condition is about, without the clause around it: "low", "nobody", "In Review". */
  values(filters: Filters): string {
    const [[key, held]] = Object.entries(filters) as [string, unknown][];
    const [field, answers] = key === 'field' ? Object.entries(held as Record<string, string[]>)[0] : [undefined, held as string[]];
    return answers.map((value) => {
      if (field) return value === FIELD_EMPTY ? this.say('value.empty') : this.answer(value, this.name.fieldKind?.(field));
      if (key === 'priority') return this.say(`priority.${value as 'high'}`);
      if (key === 'group') return this.say(`group.${value as 'started'}`);
      const kind = VALUE_KIND[key];
      return value ? this.one(kind, value) : this.say(kind === 'user' ? 'value.nobody' : 'value.none');
    }).join(', ');
  }

  step(step: RuleStep): string[] {
    // A text nobody has written yet is dots: a pair of quotation marks around nothing reads as a mistake.
    const short = (text: string): string => (text.length > 80 ? `${text.slice(0, 79).trimEnd()}…` : text.trim() || '…').replace(/\s+/g, ' ');
    switch (step.do) {
      case 'move': {
        // In a project this reader cannot open there is no column they could be told of either.
        const unseen = !!step.project && !!step.state && !this.name('project', step.project) && !this.name('state', step.state);
        const column = step.state && !unseen ? this.one('state', step.state) : '';
        const project = step.project ? this.one('project', step.project) : '';
        const kind = !step.state && step.group ? this.say(`kind.${step.group}`) : '';
        if (step.project === '') return [this.say(kind ? 'then.moveProjectOpenKind' : 'then.moveProjectOpen', { kind })];
        if (kind) return [this.say(project ? 'then.moveKindIn' : 'then.moveKind', { kind, project })];
        return [this.say(column && project ? 'then.moveBoth' : project ? 'then.moveProject' : column ? 'then.moveState' : 'then.moveOpen', { column, project })];
      }
      case 'assign': return [this.say(`then.assign.${step.how}`, { who: this.who(step.who) })];
      case 'review': return [this.say('then.review', { who: this.who(step.who) })];
      case 'priority': return [step.to === 'none' ? this.say('then.priorityNone') : this.say('then.priority', { to: this.say(`priority.${step.to}`) })];
      case 'due':
        return [step.in_days === null ? this.say('then.dueClear') : step.in_days === 0 ? this.say('then.dueToday') : this.days('then.due', step.in_days)];
      case 'label': return ([['Add', step.add], ['Remove', step.remove]] as const).flatMap(([way, ids]) => {
        const labels = this.all('label', ids ?? []);
        if (!labels.length) return [];
        return [this.say(labels.length > 1 ? `then.labels${way}` : `then.label${way}`, { x: this.join(labels, 'join.and') })];
      });
      case 'comment': return [this.say('then.comment', { text: short(step.text) })];
      case 'tell': return [this.say('then.tell', { who: this.who(step.who), text: short(step.text) })];
      case 'file':
        return [this.say(step.each ? 'then.fileEach' : 'then.file', { template: this.one('template', step.template), who: this.who(step.who) })];
      case 'task': {
        const project = step.project ? this.one('project', step.project) : '';
        const who = step.who?.length ? this.who(step.who) : '';
        const key = project && who ? 'then.taskInFor' : project ? 'then.taskIn' : who ? 'then.taskFor' : 'then.task';
        return [this.say(key, { title: short(step.title), project, who })];
      }
      case 'send': {
        const hook = this.one('webhook', step.hook);
        return [step.text ? this.say('then.sendText', { hook, text: short(step.text) }) : this.say('then.send', { hook })];
      }
      case 'set':
        return [this.say('then.set', { fields: this.join(Object.keys(step.patch).map((field) => (`set.${field}` in en ? this.say(`set.${field as 'labels'}`) : field)), 'join.and') })];
      default: return [this.say(`then.${step.do}`)];
    }
  }
}

/** `name` is what the rule is called, which for a button is what it says. */
export function sayRule(definition: RuleDefinition, name: string, names: NameOf, locale = 'en'): RuleSentence {
  const speaker = new Speaker(locale, names);
  return {
    when: speaker.when(definition.when, name),
    only: definition.if.map((filters) => speaker.together(filters)).filter((lines) => lines.length),
    then: [...definition.then.flatMap((step) => speaker.step(step)), ...speaker.ending(definition.when)],
  };
}

/** The conditions of one filter on their own, for a line of "Try it". */
export const sayFilters = (filters: RuleCondition, names: NameOf, locale = 'en'): string[] => new Speaker(locale, names).conditions(filters);

/** What a task had where a condition asked for something else: the values alone, for "only if … (here: low)". */
export const sayValues = (filters: Filters, names: NameOf, locale = 'en'): string => new Speaker(locale, names).values(filters);

/** One step on its own, for its card and for the log. */
export const sayStep = (step: RuleStep, names: NameOf, locale = 'en'): string => new Speaker(locale, names).step(step).join(', ');

/**
 * Which roles a column is kept for, where a rule could not move work into it.
 * In shared because the log says it on a screen, and the notice about the rule
 * on the server, each in its reader's language.
 */
export function sayClosed({ column, roles }: { column: string; roles: readonly string[] }, locale = 'en'): string {
  const speaker = new Speaker(locale, () => undefined);
  return speaker.say('why.closed', { column, roles: roles.map((role) => (`role.${role}` in en ? speaker.say(`role.${role as 'member'}`) : role)).join(', ') });
}

/**
 * The three parts, each as one piece of text. Between alternatives stands a
 * comma: "its priority is high and it has the label bug or nobody is on it"
 * can be read two ways.
 */
export function sayParts(sentence: RuleSentence, locale = 'en'): { when: string; only: string; then: string } {
  const speaker = new Speaker(locale, () => undefined);
  return {
    when: sentence.when,
    only: sentence.only.map((lines) => speaker.join(lines, 'join.and')).join(`, ${speaker.say('join.or')} `),
    then: speaker.join(sentence.then, 'join.and'),
  };
}

export function oneLine(sentence: RuleSentence, locale = 'en'): string {
  const parts = sayParts(sentence, locale);
  return new Speaker(locale, () => undefined).say(parts.only ? 'line.only' : 'line.full', parts);
}
