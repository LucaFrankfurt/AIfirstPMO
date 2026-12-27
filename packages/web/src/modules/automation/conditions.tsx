/**
 * *Only if*: a view's filters, asked of one task.
 *
 * The same `Filters` a saved view stores, so whatever somebody can filter a
 * list by they can make a rule depend on, and nothing had to be invented
 * twice. Within a box every line has to hold; any one of the boxes is enough.
 */
import {
  FIELD_ANSWERED, FIELD_EMPTY, fieldChoices, PRIORITIES, RULE_MAKERS, STATE_GROUPS, MAX_CONDITIONS,
  type Field, type ID, type RuleCondition,
} from '@kolibri/shared';
import { list, useQuery } from '../../kernel/sync/store';
import { useProjectPeople } from '../../kernel/identity/project-people';
import { useMembers } from '../../kernel/identity/session';
import { groupKey, priorityKey, useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { Icon } from '../../kernel/design-system/ui/icon';
import { Button } from '../../kernel/design-system/ui/button';
import { MenuButton, type MenuEntry } from '../../kernel/design-system/ui/menu-button';
import { Input, Select } from '../../kernel/design-system/ui/field';
import { useCycles, useModules } from '../work/task-parts';
import { useFields } from '../work/fields';
import { columnsFor, labelsFor, namesOf } from './mirror';
import { DaysInput, Things } from './parts';

/** What a view stores, and who made the change: the one thing only a rule can ask. */
type Filters = RuleCondition;

const LISTS = ['state', 'group', 'priority', 'assignee', 'label', 'cycle', 'module', 'created_by', 'reviewer', 'project', 'by'] as const;
type ListKey = (typeof LISTS)[number];
/** The ones that can be asked the other way round. */
const NEGATED = new Set<ListKey>(['state', 'group', 'priority', 'assignee', 'label', 'cycle', 'module', 'reviewer', 'project']);
const SINGLES = ['due', 'blocked', 'in_review', 'subtasks', 'waiting', 'quiet', 'text'] as const;
type SingleKey = (typeof SINGLES)[number];

const FRESH: Record<SingleKey, Filters> = {
  due: { due: 'overdue' }, blocked: { blocked: true }, in_review: { in_review: true }, subtasks: { subtasks: 'none' }, waiting: { waiting: 3 }, quiet: { quiet: 14 }, text: { text: '' },
};

export function Conditions({ value, projectId, made, onChange }: {
  value: Filters[];
  projectId: string | null;
  /** Whether what sets the rule off is somebody's change, so there is a "who did it" to ask. */
  made: boolean;
  onChange: (value: Filters[]) => void;
}) {
  const t = useT();
  const change = (index: number, filters: Filters) => {
    const empty = !lines(filters).length;
    onChange(empty ? value.filter((_, i) => i !== index) : value.map((one, i) => (i === index ? filters : one)));
  };
  return (
    <>
      {value.map((filters, index) => (
        <div key={index}>
          {index > 0 && <p className="rule-or">{t('rule.or')}</p>}
          <Box filters={filters} projectId={projectId} made={made} onChange={(next) => change(index, next)} />
        </div>
      ))}
      {!value.length && <Add filters={{}} projectId={projectId} made={made} label={t('rule.addCondition')} onAdd={(next) => onChange([next])} />}
      {value.length > 0 && value.length < MAX_CONDITIONS && (
        <Add filters={{}} projectId={projectId} made={made} label={t('rule.addAlternative')} onAdd={(next) => onChange([...value, next])} />
      )}
    </>
  );
}

type Line = { kind: 'list'; key: ListKey; not: boolean } | { kind: 'one'; key: SingleKey } | { kind: 'field'; id: ID };

/** The filters as the lines somebody reads, in the order they were added: a new one belongs at the end. */
function lines(filters: Filters): Line[] {
  const listed = (key: string): key is ListKey => (LISTS as readonly string[]).includes(key);
  return Object.entries(filters).flatMap(([key, value]): Line[] => {
    if (value === undefined) return [];
    if (key === 'not') return Object.keys(filters.not ?? {}).filter(listed).map((one) => ({ kind: 'list', key: one, not: true }));
    if (key === 'field') return Object.keys(filters.field ?? {}).map((id) => ({ kind: 'field', id }));
    if (listed(key)) return [{ kind: 'list', key, not: false }];
    return (SINGLES as readonly string[]).includes(key) ? [{ kind: 'one', key: key as SingleKey }] : [];
  });
}

function Box({ filters, projectId, made, onChange }: { filters: Filters; projectId: string | null; made: boolean; onChange: (filters: Filters) => void }) {
  const t = useT();
  return (
    <div className="rule-box">
      {lines(filters).map((line) => (
        <div className="rule-line flex-nowrap" key={line.kind === 'field' ? line.id : `${line.key}-${line.kind === 'list' && line.not}`}>
          {/* The words wrap among themselves, so the way out stays beside the line it takes out. */}
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <LineEditor line={line} filters={filters} projectId={projectId} onChange={onChange} />
          </span>
          <Button variant="ghost" size="iconSm" className="flex-none self-start" aria-label={t('rule.removeCondition')} onClick={() => onChange(without(filters, line))}>
            <Icon name="close" size={13} />
          </Button>
        </div>
      ))}
      <Add filters={filters} projectId={projectId} made={made} label={t('rule.andCondition')} onAdd={(next) => onChange({ ...filters, ...next, ...(next.field ? { field: { ...filters.field, ...next.field } } : {}) })} />
    </div>
  );
}

function without(filters: Filters, line: Line): Filters {
  const next: Filters = { ...filters };
  if (line.kind === 'field') {
    next.field = { ...filters.field };
    delete next.field[line.id];
    if (!Object.keys(next.field).length) delete next.field;
  } else if (line.kind === 'list' && line.not) {
    next.not = { ...filters.not };
    delete next.not[line.key as 'state'];
    if (!Object.keys(next.not).length) delete next.not;
  } else delete next[line.key];
  return next;
}

/** The menu of what can still be asked. */
function Add({ filters, projectId, made, label, onAdd }: { filters: Filters; projectId: string | null; made: boolean; label: string; onAdd: (filters: Filters) => void }) {
  const t = useT();
  const fields = useFields(projectId ?? undefined);
  const items: MenuEntry[] = [
    ...LISTS.filter((key) => !filters[key] && !filters.not?.[key as 'state'] && !(key === 'project' && projectId) && !(key === 'module' && !projectId) && !(key === 'by' && !made))
      .map((key) => ({ id: key, label: t(`rule.if.${key}` as TranslationKey), onSelect: () => onAdd({ [key]: [] }) })),
    ...SINGLES.filter((key) => filters[key] === undefined)
      .map((key) => ({ id: key, label: t(`rule.if.${key}` as TranslationKey), onSelect: () => onAdd(FRESH[key]) })),
    ...fields.filter((field) => !filters.field?.[field.id])
      .map((field) => ({ id: field.id, label: field.name, section: t('rule.fields'), onSelect: () => onAdd({ field: { [field.id]: [] } }) })),
  ];
  return (
    <MenuButton size="sm" label={label} items={items}><Icon name="plus" size={13} /> <span>{label}</span></MenuButton>
  );
}

function LineEditor({ line, filters, projectId, onChange }: { line: Line; filters: Filters; projectId: string | null; onChange: (filters: Filters) => void }) {
  if (line.kind === 'list') return <ListLine line={line} filters={filters} projectId={projectId} onChange={onChange} />;
  if (line.kind === 'field') return <FieldLine id={line.id} filters={filters} projectId={projectId} onChange={onChange} />;
  return <SingleLine name={line.key} filters={filters} onChange={onChange} />;
}

function ListLine({ line, filters, projectId, onChange }: {
  line: Extract<Line, { kind: 'list' }>; filters: Filters; projectId: string | null; onChange: (filters: Filters) => void;
}) {
  const t = useT();
  const { key, not } = line;
  const options = useOptions(key, projectId);
  const ids = ((not ? filters.not?.[key as 'state'] : filters[key]) ?? []) as string[];
  const put = (next: string[], as: boolean): Filters => {
    // Changed in place where it stays what it is, so the line does not jump.
    if (as === not) return as ? { ...filters, not: { ...filters.not, [key]: next } } : { ...filters, [key]: next };
    const cleared = without(filters, line);
    return as ? { ...cleared, not: { ...cleared.not, [key]: next } } : { ...cleared, [key]: next };
  };
  return (
    <>
      <span className="text-body">{t(`rule.if.${key}` as TranslationKey)}</span>
      {NEGATED.has(key)
        ? (
          <Select className="w-auto" aria-label={t('rule.isOrNot')} value={not ? 'not' : 'is'} onChange={(event) => onChange(put(ids, event.target.value === 'not'))}>
            <option value="is">{t('rule.is')}</option>
            <option value="not">{t('rule.isNot')}</option>
          </Select>
        )
        : <span className="text-soft">{t('rule.is')}</span>}
      <Things
        ids={ids} options={options} onChange={(next) => onChange(put(next, not))} label={t('rule.choose')}
        missing={(id) => ((key === 'state' || key === 'label') && namesOf()(key, id)) || (key === 'assignee' || key === 'reviewer') && namesOf()('user', id) || t('rule.goneThing')}
      />
    </>
  );
}

function useOptions(key: ListKey, projectId: string | null): { id: string; label: string }[] {
  const t = useT();
  const members = useMembers();
  // Who may have work here. Whoever wrote it down may have left since, so that question is asked about everybody.
  const { people } = useProjectPeople(projectId);
  const cycles = useCycles(projectId ?? undefined);
  const modules = useModules(projectId ?? undefined);
  const columns = useQuery(() => columnsFor(projectId), [projectId]);
  const labels = useQuery(() => labelsFor(projectId), [projectId]);
  const projects = useQuery(() => list('project', (row) => !row.archived && !row.is_container), []);
  const named = (rows: { id: string; name: string }[]) => rows.map((row) => ({ id: row.id, label: row.name }));
  const none = { id: '', label: t('rule.none') };
  switch (key) {
    case 'state': return named(columns);
    case 'group': return STATE_GROUPS.map((group) => ({ id: group, label: t(groupKey(group)) }));
    case 'priority': return PRIORITIES.map((priority) => ({ id: priority, label: t(priorityKey(priority)) }));
    case 'assignee': return [{ id: '', label: t('task.unassigned') }, ...named(people)];
    case 'created_by': return named(members);
    case 'reviewer': return [{ id: '', label: t('common.nobody') }, ...named(people)];
    case 'label': return [none, ...named(labels)];
    case 'cycle': return [none, ...named(cycles)];
    case 'module': return [none, ...named(modules)];
    case 'project': return named(projects);
    case 'by': return RULE_MAKERS.map((maker) => ({ id: maker, label: t(`rule.by.${maker}`) }));
    default: return [];
  }
}

function FieldLine({ id, filters, projectId, onChange }: { id: ID; filters: Filters; projectId: string | null; onChange: (filters: Filters) => void }) {
  const t = useT();
  const { people } = useProjectPeople(projectId);
  const field = useFields(projectId ?? undefined).find((row) => row.id === id);
  const set = (next: string[]) => onChange({ ...filters, field: { ...filters.field, [id]: next } });
  return (
    <>
      <span className="text-body">{field?.name ?? t('rule.kind.field')}</span>
      <span className="text-soft">{t('rule.is')}</span>
      <Things ids={filters.field?.[id] ?? []} onChange={set} label={t('rule.choose')} options={field ? answers(field, people, t) : []}
        missing={(one) => (field?.kind === 'person' && namesOf()('user', one)) || t('rule.goneThing')} />
    </>
  );
}

function answers(field: Field, members: { id: string; name: string }[], t: ReturnType<typeof useT>): { id: string; label: string }[] {
  if (field.kind === 'checkbox') return [{ id: 'true', label: t('field.yes') }, { id: FIELD_EMPTY, label: t('field.no') }];
  const choices = field.kind === 'person' ? members.map((member) => ({ id: member.id, label: member.name })) : fieldChoices(field).map((option) => ({ id: option, label: option }));
  return [...choices, ...(choices.length ? [] : [{ id: FIELD_ANSWERED, label: t('field.answered') }]), { id: FIELD_EMPTY, label: t('field.noAnswer') }];
}

function SingleLine({ name, filters, onChange }: { name: SingleKey; filters: Filters; onChange: (filters: Filters) => void }) {
  const t = useT();
  const label = t(`rule.if.${name}` as TranslationKey);
  switch (name) {
    case 'due':
      return (
        <>
          <span>{label}</span>
          <Select className="w-auto" aria-label={label} value={filters.due} onChange={(event) => onChange({ ...filters, due: event.target.value as Filters['due'] })}>
            {(['overdue', 'today', 'week', 'none'] as const).map((due) => <option key={due} value={due}>{t(`rule.due.${due}` as TranslationKey)}</option>)}
          </Select>
        </>
      );
    case 'blocked':
      return (
        <Select className="w-auto" aria-label={label} value={filters.blocked ? 'yes' : 'no'} onChange={(event) => onChange({ ...filters, blocked: event.target.value === 'yes' })}>
          <option value="yes">{t('rule.blockedYes')}</option>
          <option value="no">{t('rule.blockedNo')}</option>
        </Select>
      );
    case 'in_review':
      return (
        <Select className="w-auto" aria-label={label} value={filters.in_review ? 'yes' : 'no'} onChange={(event) => onChange({ ...filters, in_review: event.target.value === 'yes' })}>
          <option value="yes">{t('rule.inReviewYes')}</option>
          <option value="no">{t('rule.inReviewNo')}</option>
        </Select>
      );
    case 'subtasks':
      return (
        <Select className="w-auto" aria-label={label} value={filters.subtasks} onChange={(event) => onChange({ ...filters, subtasks: event.target.value as 'open' | 'none' })}>
          <option value="none">{t('rule.subtasksNone')}</option>
          <option value="open">{t('rule.subtasksOpen')}</option>
        </Select>
      );
    case 'waiting':
    case 'quiet':
      return (
        <label className="inline-flex flex-wrap items-center gap-2">
          <span>{label}</span>
          <DaysInput value={filters[name] ?? 1} min={1} onChange={(days) => onChange({ ...filters, [name]: days })} />
          <span>{t('rule.daysOrMoreSince', { count: filters[name] ?? 1 })}</span>
        </label>
      );
    default:
      return (
        <label className="inline-flex min-w-0 flex-1 items-center gap-2">
          <span className="flex-none">{label}</span>
          <Input className="min-w-32 flex-1" value={filters.text ?? ''} onChange={(event) => onChange({ ...filters, text: event.target.value })} />
        </label>
      );
  }
}
