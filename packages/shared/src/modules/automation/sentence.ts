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
import type { CallMatch, RuleDefinition, RuleStep, RuleWhen } from '../../kernel/registry/rules.ts';
import type { Filters, ID, Recipient } from '../../kernel/registry/types.ts';
import { FIELD_ANSWERED, FIELD_EMPTY } from '../work/fields.ts';
import type { RefKind } from './refs.ts';
import { de } from './phrases/de.ts';
import { en, type PhraseKey, type Phrases } from './phrases/en.ts';
import { fr } from './phrases/fr.ts';

const CATALOGUES: Record<string, Phrases> = { en, de, fr };

/** What a thing is called, or undefined when it is gone or not this reader's to see. */
export type NameOf = (kind: RefKind, id: ID) => string | undefined;

export interface RuleSentence {
  when: string;
  /** Alternatives, each a list of conditions that must all hold. Empty: always. */
  only: string[][];
  then: string[];
}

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

  /** `a`, `a and b`, `a, b and c`. */
  join(parts: string[], word: 'join.and' | 'join.or'): string {
    if (parts.length < 2) return parts[0] ?? '';
    return `${parts.slice(0, -1).join(', ')} ${this.say(word)} ${parts[parts.length - 1]}`;
  }

  one(kind: RefKind, id: ID): string {
    return this.name(kind, id) ?? this.say(`gone.${kind}`);
  }

  any(kind: RefKind, ids: readonly ID[]): string {
    return this.join(ids.map((id) => this.one(kind, id)), 'join.or');
  }

  who(people: readonly Recipient[]): string {
    return this.join(people.map((entry) => {
      switch (entry.kind) {
        case 'user': return this.one('user', entry.ref ?? '');
        case 'team': return this.say('who.team', { x: this.one('team', entry.ref ?? '') });
        case 'role': return this.say('who.role', { x: this.say(`role.${(entry.ref || 'member') as 'member'}`) });
        default: return this.say(`who.${entry.kind}`);
      }
    }), 'join.and');
  }

  when(when: RuleWhen, name: string): string {
    switch (when.on) {
      case 'entered':
        return when.states?.length
          ? this.say('when.entered', { column: this.any('state', when.states) })
          : this.say('when.enteredGroup', { group: this.groups(when.groups ?? []) });
      case 'waiting':
        if (!when.states?.length) return this.say('when.waitingGroup', { group: this.groups(when.groups ?? []), n: when.days });
        return this.say(when.days === 1 ? 'when.waitingOne' : 'when.waiting', { column: this.any('state', when.states), n: when.days });
      case 'quiet': return this.say(when.days === 1 ? 'when.quietOne' : 'when.quiet', { n: when.days });
      case 'due':
        if (when.days === 0) return this.say('when.dueToday');
        if (when.days < 0) return this.say(when.days === -1 ? 'when.dueInOne' : 'when.dueIn', { n: -when.days });
        return this.say(when.days === 1 ? 'when.overdueOne' : 'when.overdue', { n: when.days });
      case 'changed': {
        const to = (when.to ?? []).filter(Boolean);
        if (!to.length || when.field === 'due_date' || when.field === 'estimate') return this.say(`when.changed.${when.field}`);
        const named = when.field === 'priority'
          ? this.join(to.map((value) => this.say(`priority.${value as 'high'}`)), 'join.or')
          : this.any(({ labels: 'label', cycle_id: 'cycle', module_id: 'module' } as const)[when.field], to);
        return this.say(`when.changed.${when.field}To`, { to: named });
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

  conditions(filters: Filters): string[] {
    const out: string[] = [];
    // A list whose only answer is `''` asks for the empty case, which has words of its own.
    const listed = (ids: readonly string[] | undefined, kind: RefKind, key: PhraseKey, none: PhraseKey) => {
      const named = (ids ?? []).filter(Boolean);
      const parts = [
        ...(ids?.includes('') ? [this.say(none)] : []),
        ...(named.length ? [this.say(key, { x: this.any(kind, named) })] : []),
      ];
      if (parts.length) out.push(this.join(parts, 'join.or'));
    };
    const plain = (ids: readonly ID[] | undefined, kind: RefKind, key: PhraseKey) => {
      if (ids?.length) out.push(this.say(key, { x: this.any(kind, ids) }));
    };
    const priorities = (values: readonly string[] | undefined, key: PhraseKey) => {
      if (values?.length) out.push(this.say(key, { x: this.join(values.map((value) => this.say(`priority.${value as 'high'}`)), 'join.or') }));
    };

    plain(filters.state, 'state', 'if.state');
    if (filters.group?.length) out.push(this.say('if.group', { x: this.groups(filters.group) }));
    priorities(filters.priority, 'if.priority');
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
    if (filters.quiet) out.push(this.say('if.quiet', { x: filters.quiet }));
    if (filters.waiting) out.push(this.say('if.waiting', { x: filters.waiting }));
    if (filters.subtasks) out.push(this.say(`if.subtasks.${filters.subtasks}`));
    for (const [id, answers] of Object.entries(filters.field ?? {})) {
      const field = this.one('field', id);
      const named = answers.filter((answer) => answer !== FIELD_EMPTY && answer !== FIELD_ANSWERED);
      const parts = [
        ...(answers.includes(FIELD_EMPTY) ? [this.say('if.fieldEmpty', { field })] : []),
        ...(answers.includes(FIELD_ANSWERED) ? [this.say('if.fieldAnswered', { field })] : []),
        ...(named.length ? [this.say('if.field', { field, x: this.join(named, 'join.or') })] : []),
      ];
      if (parts.length) out.push(this.join(parts, 'join.or'));
    }

    const not = filters.not;
    if (not) {
      plain(not.state, 'state', 'if.not.state');
      if (not.group?.length) out.push(this.say('if.not.group', { x: this.groups(not.group) }));
      priorities(not.priority, 'if.not.priority');
      listed(not.assignee, 'user', 'if.not.assignee', 'if.not.nobody');
      listed(not.label, 'label', 'if.not.label', 'if.not.noLabel');
      listed(not.cycle, 'cycle', 'if.not.cycle', 'if.not.noCycle');
      listed(not.module, 'module', 'if.not.module', 'if.not.noModule');
      plain(not.project, 'project', 'if.not.project');
      listed(not.reviewer, 'user', 'if.not.reviewer', 'if.not.noReviewer');
    }
    return out;
  }

  step(step: RuleStep): string[] {
    const short = (text: string): string => (text.length > 80 ? `${text.slice(0, 79).trimEnd()}…` : text).replace(/\s+/g, ' ');
    switch (step.do) {
      case 'move': {
        const column = step.state ? this.one('state', step.state) : '';
        const project = step.project ? this.one('project', step.project) : '';
        return [this.say(column && project ? 'then.moveBoth' : project ? 'then.moveProject' : 'then.moveState', { column, project })];
      }
      case 'assign': return [this.say(`then.assign.${step.how}`, { who: this.who(step.who) })];
      case 'review': return [this.say('then.review', { who: this.who(step.who) })];
      case 'priority': return [this.say('then.priority', { to: this.say(`priority.${step.to}`) })];
      case 'due':
        return [step.in_days === null ? this.say('then.dueClear') : step.in_days === 0 ? this.say('then.dueToday') : this.say('then.due', { n: step.in_days })];
      case 'label': return [
        ...(step.add?.length ? [this.say('then.labelAdd', { x: this.join(step.add.map((id) => this.one('label', id)), 'join.and') })] : []),
        ...(step.remove?.length ? [this.say('then.labelRemove', { x: this.join(step.remove.map((id) => this.one('label', id)), 'join.and') })] : []),
      ];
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
      case 'set': return [this.say('then.set', { fields: Object.keys(step.patch).join(', ') })];
      default: return [this.say(`then.${step.do}`)];
    }
  }
}

/** `name` is what the rule is called, which for a button is what it says. */
export function sayRule(definition: RuleDefinition, name: string, names: NameOf, locale = 'en'): RuleSentence {
  const speaker = new Speaker(locale, names);
  return {
    when: speaker.when(definition.when, name),
    only: definition.if.map((filters) => speaker.conditions(filters)).filter((lines) => lines.length),
    then: [...definition.then.flatMap((step) => speaker.step(step)), ...speaker.ending(definition.when)],
  };
}

/** The conditions of one filter on their own, for a line of "Try it". */
export const sayFilters = (filters: Filters, names: NameOf, locale = 'en'): string[] => new Speaker(locale, names).conditions(filters);

/** One step on its own, for its card and for the log. */
export const sayStep = (step: RuleStep, names: NameOf, locale = 'en'): string => new Speaker(locale, names).step(step).join(', ');

export function oneLine(sentence: RuleSentence, locale = 'en'): string {
  const speaker = new Speaker(locale, () => undefined);
  const then = speaker.join(sentence.then, 'join.and');
  if (!sentence.only.length) return speaker.say('line.full', { when: sentence.when, then });
  const only = speaker.join(sentence.only.map((lines) => speaker.join(lines, 'join.and')), 'join.or');
  return speaker.say('line.only', { when: sentence.when, only, then });
}
