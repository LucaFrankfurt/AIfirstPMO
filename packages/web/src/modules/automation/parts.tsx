/** The controls every part of a rule is made of: who, which columns, which labels, and a text with names in it. */
import { useRef } from 'react';
import {
  placeholdersFor, STATE_GROUPS, triggerSpec, type ID, type Recipient, type RefKind, type RuleProblem, type RuleWhen, type StateGroup, type WorkspaceRole,
} from '@kolibri/shared';
import { list, useQuery } from '../../kernel/sync/store';
import { useMembers } from '../../kernel/identity/session';
import { groupKey, roleKey, useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { Icon } from '../../kernel/design-system/ui/icon';
import { Chip } from '../../kernel/design-system/ui/chip';
import { MenuButton, type MenuEntry } from '../../kernel/design-system/ui/menu-button';
import { StateDot } from '../../kernel/design-system/ui/marks';
import { Textarea } from '../../kernel/design-system/ui/field';
import { columnsFor, labelsFor, namesOf } from './mirror';
import { fieldsOf, useLastCall } from './samples';

/** Something chosen, with a way to take it out again. */
export function Chosen({ label, onRemove }: { label: string; onRemove: () => void }) {
  const t = useT();
  return (
    <Chip held className="gap-1 pr-0.5">
      <span className="truncate">{label}</span>
      <button type="button" className="pick-remove" aria-label={t('rule.remove', { name: label })} onClick={onRemove}>
        <Icon name="close" size={11} />
      </button>
    </Chip>
  );
}

/** What is wrong with one part of the rule, under that part. */
export function Problems({ problems }: { problems: RuleProblem[] }) {
  const t = useT();
  if (!problems.length) return null;
  const names = namesOf();
  const said = [...new Set(problems.map((problem) => t(`rule.problem.${problem.code}` as TranslationKey, {
    name: (problem.id && names(problem.what as RefKind, problem.id)) || '',
    what: problem.what ? (problem.code === 'gone' || problem.code === 'foreign' ? t(`rule.kind.${problem.what}` as TranslationKey) : `{${problem.what}}`) : '',
  })))];
  return <p role="alert" className="mb-0 mt-1.5 text-label text-danger">{said.join(' ')}</p>;
}

/* ------------------------------------------------------------------- people */

const KINDS = ['responsible', 'assignees', 'reviewer', 'lead', 'actor', 'creator'] as const;
const ROLES: WorkspaceRole[] = ['owner', 'admin', 'member'];

export function People({ who, onChange, when, label, clock }: {
  who: Recipient[];
  onChange: (who: Recipient[]) => void;
  when: RuleWhen;
  /** What the button that adds somebody says. */
  label: string;
  /** A clock has nobody who set it off. */
  clock?: boolean;
}) {
  const t = useT();
  const members = useMembers();
  const teams = useQuery(() => list('team', (row) => !row.archived), []);
  const names = namesOf();
  const asked = when.on === 'button' ? (when.ask ?? []).filter((question) => question.kind === 'person') : [];
  const has = (entry: Recipient) => who.some((one) => one.kind === entry.kind && (one.ref ?? null) === (entry.ref ?? null));
  const add = (entry: Recipient) => { if (!has(entry)) onChange([...who, entry]); };
  const say = (entry: Recipient): string => {
    switch (entry.kind) {
      case 'user': return names('user', entry.ref ?? '') ?? t('rule.kind.user');
      case 'team': return t('rule.who.team', { name: names('team', entry.ref ?? '') ?? t('rule.kind.team') });
      case 'role': return t('rule.who.role', { name: t(roleKey(entry.ref as WorkspaceRole)) });
      case 'answer': return asked.find((question) => question.id === entry.ref)?.label || t('rule.who.answer');
      default: return t(`rule.who.${entry.kind}` as TranslationKey);
    }
  };
  const items: MenuEntry[] = [
    ...asked.map((question) => ({ id: `ask-${question.id}`, label: question.label || t('rule.who.answer'), onSelect: () => add({ kind: 'answer', ref: question.id }) })),
    ...KINDS.filter((kind) => !(clock && kind === 'actor')).map((kind) => ({
      id: kind, label: t(`rule.who.${kind}` as TranslationKey), onSelect: () => add({ kind }),
    })),
    {
      id: 'people', label: t('rule.who.people'), search: members.length > 8,
      items: members.map((member) => ({ id: member.id, label: member.name, onSelect: () => add({ kind: 'user', ref: member.id }) })),
    },
    ...(teams.length ? [{
      id: 'teams', label: t('rule.who.teams'), search: teams.length > 8,
      items: teams.map((team) => ({ id: team.id, label: team.name, onSelect: () => add({ kind: 'team', ref: team.id }) })),
    }] : []),
    {
      id: 'roles', label: t('rule.who.roles'),
      items: ROLES.map((role) => ({ id: role, label: t(roleKey(role)), onSelect: () => add({ kind: 'role', ref: role }) })),
    },
  ];
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {who.map((entry, index) => (
        <Chosen key={`${entry.kind}-${entry.ref ?? ''}`} label={say(entry)} onRemove={() => onChange(who.filter((_, i) => i !== index))} />
      ))}
      <MenuButton size="sm" label={label} items={items} search={members.length > 8}>
        <Icon name="plus" size={13} /> {!who.length && <span>{label}</span>}
      </MenuButton>
    </span>
  );
}

/* ------------------------------------------------------ columns and labels */

/**
 * Columns by name, or "any column that counts as …".
 *
 * One or the other: a rule for *In Review and everything in progress* reads as
 * one thing and does another, because the first is usually among the second.
 */
export function Columns({ projectId, states, groups, onChange, kinds = true }: {
  projectId: string | null;
  states?: ID[];
  groups?: StateGroup[];
  onChange: (next: { states?: ID[]; groups?: StateGroup[] }) => void;
  kinds?: boolean;
}) {
  const t = useT();
  const columns = useQuery(() => columnsFor(projectId), [projectId]);
  const names = namesOf();
  const items: MenuEntry[] = [
    ...columns.map((state) => ({
      id: state.id, label: state.name, icon: <StateDot group={state.group_key} color={state.color} />, selected: states?.includes(state.id), keepOpen: true,
      section: t('rule.columns'),
      onSelect: () => onChange({ states: states?.includes(state.id) ? states.filter((id) => id !== state.id) : [...(states ?? []), state.id] }),
    })),
    ...(kinds ? STATE_GROUPS.map((group) => ({
      id: `group-${group}`, label: t(groupKey(group)), selected: groups?.includes(group), keepOpen: true, section: t('rule.columnKinds'),
      icon: <StateDot group={group} />,
      onSelect: () => onChange({ groups: groups?.includes(group) ? groups.filter((one) => one !== group) : [...(groups ?? []), group] }),
    })) : []),
  ];
  const chosen = !!states?.length || !!groups?.length;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {states?.map((id) => (
        <Chosen key={id} label={names('state', id) ?? t('rule.kind.state')} onRemove={() => onChange({ states: states.filter((one) => one !== id) })} />
      ))}
      {groups?.map((group) => (
        <Chosen key={group} label={t('rule.anyColumn', { name: t(groupKey(group)) })} onRemove={() => onChange({ groups: groups.filter((one) => one !== group) })} />
      ))}
      <MenuButton size="sm" label={t('rule.pickColumn')} items={items} search={items.length > 8}>
        <Icon name="plus" size={13} /> {!chosen && <span>{t('rule.pickColumn')}</span>}
      </MenuButton>
    </span>
  );
}

export function Labels({ projectId, ids, onChange, label, none }: {
  projectId: string | null;
  ids: ID[];
  onChange: (ids: ID[]) => void;
  label: string;
  /** Offer "no label at all" as an answer. */
  none?: boolean;
}) {
  const t = useT();
  const labels = useQuery(() => labelsFor(projectId), [projectId]);
  const names = namesOf();
  return <Things ids={ids} onChange={onChange} label={label} options={[
    ...labels.map((row) => ({ id: row.id, label: row.name })), ...(none ? [{ id: '', label: t('rule.none') }] : []),
  ]} missing={(id) => names('label', id) ?? t('rule.kind.label')} />;
}

/** Any number of things from a list, by name. */
export function Things({ ids, options, onChange, label, missing }: {
  ids: string[];
  options: { id: string; label: string }[];
  onChange: (ids: string[]) => void;
  label: string;
  /** What to call one that is not in the list: deleted, or another project's. */
  missing: string | ((id: string) => string);
}) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {ids.map((id) => (
        <Chosen key={id} label={options.find((option) => option.id === id)?.label ?? (typeof missing === 'string' ? missing : missing(id))} onRemove={() => onChange(ids.filter((one) => one !== id))} />
      ))}
      <MenuButton
        size="sm" label={label} search={options.length > 8}
        items={options.map((option) => ({
          id: option.id || 'none', label: option.label, selected: ids.includes(option.id), keepOpen: true,
          onSelect: () => onChange(ids.includes(option.id) ? ids.filter((one) => one !== option.id) : [...ids, option.id]),
        }))}
      >
        <Icon name="plus" size={13} /> {!ids.length && <span>{label}</span>}
      </MenuButton>
    </span>
  );
}

/* -------------------------------------------------------------------- text */

/**
 * A text with names in it, and the names to put there.
 *
 * Buttons rather than a line of help: `{identifier}` had to be read off a hint
 * and typed with the right braces, and one that was not came out in the
 * message as written.
 */
export function TextWithNames({ id, label, value, onChange, when, rows = 2 }: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  when: RuleWhen;
  rows?: number;
}) {
  const t = useT();
  const field = useRef<HTMLTextAreaElement>(null);
  // Known everywhere, offered where they say something: nobody "did it" when a
  // date arrived, and there are no days to count when a task was just created.
  const clock = !!triggerSpec(when.on)?.clock;
  const names = [...placeholdersFor(when).filter((name) => name !== 'body' && !(clock ? name === 'actor' : name === 'days'))];
  const { sample } = useLastCall();
  const fields = when.on === 'call' && sample ? fieldsOf(sample.body, 1000).shown : [];
  const insert = (name: string) => {
    const at = field.current?.selectionStart ?? value.length;
    const end = field.current?.selectionEnd ?? at;
    onChange(`${value.slice(0, at)}{${name}}${value.slice(end)}`);
    // After React has written the new value, or the caret lands at the end.
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(at + name.length + 2, at + name.length + 2);
    });
  };
  const asked = when.on === 'button' ? when.ask ?? [] : [];
  const say = (name: string): string => asked.find((question) => question.id === name)?.label || t(`rule.name.${name}` as TranslationKey);
  return (
    <div className="mt-2.5 flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-label font-medium text-soft">{label}</label>
      <Textarea ref={field} id={id} rows={rows} className="min-h-0" value={value} onChange={(event) => onChange(event.target.value)} />
      {names.length + fields.length > 0 && (
        <span className="flex flex-wrap items-center gap-1">
          <span className="text-caption text-muted">{t('rule.insert')}</span>
          {names.map((name) => (
            <button key={name} type="button" className="rule-name" onClick={() => insert(name)}>{say(name)}</button>
          ))}
          {fields.length > 0 && (
            <MenuButton
              size="sm" search label={t('rule.call.field')}
              items={fields.map(({ path, value: held }) => ({ id: path, label: path, hint: held.slice(0, 40), onSelect: () => insert(`body.${path}`) }))}
            >
              <span>{t('rule.call.field')}</span> <Icon name="chevronDown" size={12} />
            </MenuButton>
          )}
        </span>
      )}
    </div>
  );
}
