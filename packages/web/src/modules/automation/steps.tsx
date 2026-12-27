/** *Then*: the steps, in the order they happen, each with only its own questions. */
import {
  actionsFor, ASSIGN_HOW, MAX_STEPS, PRIORITIES, RELATION_KINDS, STATE_GROUPS,
  type ActionGroup, type Filters, type RuleAction, type RuleProblem, type RuleStep, type RuleWhen, type RelationKind, type StateGroup,
} from '@kolibri/shared';
import { useRef } from 'react';
import { create } from '../../kernel/sync/mutations';
import { byId, list, useQuery } from '../../kernel/sync/store';
import { useCanWrite, useRunsWorkspace, useSession } from '../../kernel/identity/session';
import { groupKey, priorityKey, relationKey, useI18n, useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { Icon } from '../../kernel/design-system/ui/icon';
import { Button } from '../../kernel/design-system/ui/button';
import { Chip } from '../../kernel/design-system/ui/chip';
import { MenuButton } from '../../kernel/design-system/ui/menu-button';
import { Select, checkRow } from '../../kernel/design-system/ui/field';
import { useToast } from '../../kernel/design-system/ui/toast';
import { columnsFor, columnsOf, namesOf, projectsWithout } from './mirror';
import { DaysInput, Labels, NoConnection, nobodyDid, People, Problems, TextWithNames } from './parts';
import { prefixesWithout } from './prefixes';

const GROUPS: ActionGroup[] = ['change', 'people', 'write', 'outside'];

export function freshStep(action: RuleAction, when: RuleWhen): RuleStep {
  switch (action) {
    case 'move': return { do: 'move' };
    case 'assign': return { do: 'assign', how: 'add', who: nobodyDid(when) ? [{ kind: 'lead' }] : [{ kind: 'actor' }] };
    case 'review': return { do: 'review', who: [{ kind: 'lead' }] };
    case 'priority': return { do: 'priority', to: 'high' };
    case 'due': return { do: 'due', in_days: 3 };
    case 'label': return { do: 'label', add: [] };
    case 'comment': return { do: 'comment', text: '' };
    case 'tell': return { do: 'tell', who: [{ kind: 'responsible' }], text: '' };
    case 'file': return { do: 'file', template: '', who: [{ kind: 'lead' }], link: 'relates_to' };
    case 'task': return { do: 'task', title: '' };
    case 'send': return { do: 'send', hook: '' };
    case 'set': return { do: 'set', patch: {} };
    default: return { do: action } as RuleStep;
  }
}

export function Steps({ steps, when, conditions, projectId, problems, onChange }: {
  steps: RuleStep[];
  when: RuleWhen;
  conditions: Filters[];
  projectId: string | null;
  problems: RuleProblem[];
  onChange: (steps: RuleStep[]) => void;
}) {
  const t = useT();
  const admin = useRunsWorkspace();
  const offered = actionsFor(when).filter((spec) => !spec.admin || admin);
  const move = (index: number, by: number) => {
    const next = [...steps];
    const [step] = next.splice(index, 1);
    next.splice(index + by, 0, step);
    onChange(next);
  };
  return (
    <>
      <ol className="m-0 flex list-none flex-col gap-2 p-0">
        {steps.map((step, index) => (
          <li className="rule-box" key={index} data-part={`step-${index}`} aria-label={t('rule.stepNumber', { number: index + 1 })}>
            <div className="flex items-center gap-1.5">
              <span className="rule-number" aria-hidden="true">{index + 1}</span>
              <span className="min-w-0 flex-1 font-medium">{t(`rule.do.${step.do}` as TranslationKey)}</span>
              {index > 0 && <Button variant="ghost" size="iconSm" aria-label={t('rule.moveUp')} onClick={() => move(index, -1)}><Icon name="chevronUp" size={14} /></Button>}
              {index < steps.length - 1 && <Button variant="ghost" size="iconSm" aria-label={t('rule.moveDown')} onClick={() => move(index, 1)}><Icon name="chevronDown" size={14} /></Button>}
              <Button variant="ghost" size="iconSm" aria-label={t('rule.removeStep')} onClick={() => onChange(steps.filter((_, i) => i !== index))}><Icon name="close" size={13} /></Button>
            </div>
            <StepDetails
              id={`rule-step-${index}`} step={step} when={when} conditions={conditions} projectId={projectId} to={movedTo(steps, index)}
              onChange={(next) => onChange(steps.map((one, i) => (i === index ? next : one)))}
            />
            <Problems problems={problems.filter((problem) => problem.at === index)} />
          </li>
        ))}
      </ol>
      {steps.length < MAX_STEPS && (
        <div className="mt-2">
          <MenuButton
            size="sm" variant="secondary" label={t('rule.addStep')}
            items={GROUPS.flatMap((group) => offered.filter((spec) => spec.group === group).map((spec) => ({
              id: spec.do, section: t(`rule.actions.${group}` as TranslationKey), label: t(`rule.do.${spec.do}` as TranslationKey),
              onSelect: () => onChange([...steps, freshStep(spec.do, when)]),
            })))}
          >
            <Icon name="plus" size={13} /> <span>{t('rule.addStep')}</span>
          </MenuButton>
        </div>
      )}
    </>
  );
}

/** Where the task is by the time of this step, when one before it has moved it on. `''` while somebody has still to choose. */
const movedTo = (steps: RuleStep[], index: number): string | null =>
  steps.slice(0, index).reduce<string | null>((at, step) => (step.do === 'move' && step.project !== undefined && step.project !== null ? step.project : at), null);

function StepDetails({ id, step, when, conditions, projectId, to, onChange }: {
  id: string; step: RuleStep; when: RuleWhen; conditions: Filters[]; projectId: string | null; to: string | null; onChange: (step: RuleStep) => void;
}) {
  const t = useT();
  const clock = nobodyDid(when);
  switch (step.do) {
    case 'move': return <Move step={step} when={when} conditions={conditions} projectId={projectId} onChange={onChange} />;
    case 'assign':
      return (
        <div className="rule-line">
          <Select className="w-auto" aria-label={t('rule.assignHow')} value={step.how} onChange={(event) => onChange({ ...step, how: event.target.value as typeof step.how })}>
            {ASSIGN_HOW.map((how) => <option key={how} value={how}>{t(`rule.how.${how}` as TranslationKey)}</option>)}
          </Select>
          <People who={step.who} projectId={projectId} when={when} clock={clock} label={t('rule.pickPeople')} onChange={(who) => onChange({ ...step, who })} />
        </div>
      );
    case 'review':
      return (
        <>
          <div className="rule-line"><People who={step.who} projectId={projectId} when={when} clock={clock} label={t('rule.pickPeople')} onChange={(who) => onChange({ ...step, who })} /></div>
          <p className="mb-0 mt-1 text-label text-muted">{t('rule.reviewHint')}</p>
        </>
      );
    case 'priority':
      return (
        <div className="rule-line">
          <Select className="w-auto" aria-label={t('task.priority')} value={step.to} onChange={(event) => onChange({ do: 'priority', to: event.target.value as typeof step.to })}>
            {PRIORITIES.map((priority) => <option key={priority} value={priority}>{t(priorityKey(priority))}</option>)}
          </Select>
        </div>
      );
    case 'due':
      return (
        <div className="rule-line">
          <Select
            className="w-auto" aria-label={t('rule.dueHow')} value={step.in_days === null ? 'clear' : 'set'}
            onChange={(event) => onChange({ do: 'due', in_days: event.target.value === 'clear' ? null : 3 })}
          >
            <option value="set">{t('rule.dueIn')}</option>
            <option value="clear">{t('rule.dueClear')}</option>
          </Select>
          {step.in_days !== null && (
            <label className="inline-flex items-center gap-2">
              <DaysInput value={step.in_days} min={0} onChange={(days) => onChange({ do: 'due', in_days: days })} />
              {t('rule.daysIn', { count: step.in_days })}
            </label>
          )}
        </div>
      );
    case 'label':
      return (
        <>
          <div className="rule-line">
            <span className="text-label text-soft">{t('rule.labelAdd')}</span>
            <Labels projectId={projectId} ids={step.add ?? []} label={t('rule.pickLabel')} onChange={(add) => onChange({ ...step, add })} />
          </div>
          <div className="rule-line">
            <span className="text-label text-soft">{t('rule.labelRemove')}</span>
            <Labels projectId={projectId} ids={step.remove ?? []} label={t('rule.pickLabel')} onChange={(remove) => onChange({ ...step, remove: remove.length ? remove : undefined })} />
          </div>
        </>
      );
    case 'comment':
      return <TextWithNames id={id} label={t('rule.commentText')} value={step.text} when={when} onChange={(text) => onChange({ do: 'comment', text })} />;
    case 'tell':
      return (
        <>
          <div className="rule-line"><People who={step.who} projectId={projectId} when={when} clock={clock} label={t('rule.pickPeople')} onChange={(who) => onChange({ ...step, who })} /></div>
          <TextWithNames id={id} label={t('rule.message')} value={step.text} when={when} onChange={(text) => onChange({ ...step, text })} />
        </>
      );
    case 'file': return <File step={step} when={when} clock={clock} projectId={projectId} onChange={onChange} />;
    case 'task': return <NewTask id={id} step={step} when={when} clock={clock} projectId={projectId} onChange={onChange} />;
    case 'send': return <Send id={id} step={step} when={when} onChange={onChange} />;
    case 'label_prefix':
      return (
        <>
          <p className="mb-0 mt-1 text-label text-muted">{t('rule.prefixHint')}</p>
          {to !== '' && <Prefixes projectId={projectId} to={to} />}
        </>
      );
    case 'set': return <p className="mb-0 mt-1 text-label text-muted">{t('rule.setHint', { fields: Object.keys(step.patch).map((field) => (SET.includes(field) ? t(`rule.field.${field}` as TranslationKey) : field)).join(', ') })}</p>;
    default: return null;
  }
}

/** How many words are offered at once: the ones most titles have. */
const OFFERED = 6;

/** The words open titles begin with and that have no label where the step works, each with the button that makes it one. */
function Prefixes({ projectId, to }: { projectId: string | null; to: string | null }) {
  const t = useT();
  const toast = useToast();
  const canWrite = useCanWrite();
  const admin = useRunsWorkspace();
  const { workspaceId } = useSession();
  const group = useRef<HTMLDivElement>(null);
  const words = useQuery(() => prefixesWithout(projectId, to), [projectId, to]);
  if (!words.length) return null;
  const home = to ?? projectId;
  // One for every project stands in everybody's menus, and is the administrators' to add.
  const mayMake = home ? canWrite : admin;
  const make = (name: string) => {
    create('label', { workspace_id: workspaceId, project_id: home, name, color: '#6366f1', applies_to: home ? 'all' : 'tasks' });
    toast(t('rule.prefix.made', { name }));
    // The button is gone with the word it was for, and the keyboard would be on the page.
    group.current?.focus();
  };
  return (
    <div ref={group} role="group" tabIndex={-1} aria-label={t('rule.prefix.without')} className="mt-2 outline-none">
      <p className="m-0 text-label text-soft">{t('rule.prefix.without')}</p>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        {mayMake && <span className="text-label text-soft">{t('rule.prefix.offer')}</span>}
        {words.slice(0, OFFERED).map(({ word, count }) => (mayMake ? (
          <Button key={word} size="sm" variant="secondary" aria-label={t('rule.prefix.make', { name: word })} title={t('rule.prefix.make', { name: word })} onClick={() => make(word)}>
            <Icon name="plus" size={13} /> <span>{word}</span> <span className="text-muted">{count}</span>
          </Button>
        ) : <Chip key={word}>[{word}] {count}</Chip>))}
        {words.length > OFFERED && <span className="text-label text-muted">+{words.length - OFFERED}</span>}
      </div>
    </div>
  );
}

/** What a rule from before the steps may say it changes: `rest` in the shared `legacy.ts`. */
const SET = ['assignees', 'labels', 'due_date', 'estimate', 'archived'];

/** Projects work can be filed in: not the folders, not the closed ones. */
const useTargets = () => useQuery(() => list('project', (row) => !row.archived && !row.is_container).sort((a, b) => a.name.localeCompare(b.name)), []);

/** In the project's own list there is no id that could be this one, nor a kind that could be a column. */
const SAME = 'same';
const KIND = 'kind:';

function Move({ step, when, conditions, projectId, onChange }: {
  step: Extract<RuleStep, { do: 'move' }>; when: RuleWhen; conditions: Filters[]; projectId: string | null; onChange: (step: RuleStep) => void;
}) {
  const t = useT();
  const projects = useTargets();
  // `''` is a project somebody has still to choose: a starter knows that there is one and not which.
  const open = step.project === '';
  const target = step.project ?? projectId;
  const columns = useQuery(() => (open ? [] : target ? columnsOf(target) : columnsFor(null)), [target, open]);
  // Without a column: where this project wants its arrivals, or the one that matches the column the task left.
  const without = step.project ? (byId('project', step.project)?.arrival_state_id ? 'rule.arrivalColumn' : 'rule.matchingColumn') : 'rule.pickColumn';
  const known = !step.state || columns.some((state) => state.id === step.state);
  return (
    <>
      <div className="rule-line">
        <Select
          className="w-auto" aria-label={t('rule.moveProject')} value={open ? '' : step.project ?? SAME}
          onChange={(event) => {
            const project = event.target.value === SAME ? undefined : event.target.value;
            // A kind of column is in every project; a column is in one.
            onChange({ do: 'move', project, ...(step.group ? { group: step.group } : {}) });
          }}
        >
          {open && <option value="">{t('rule.pickProject')}</option>}
          <option value={SAME}>{t('rule.sameProject')}</option>
          {projects.filter((project) => project.id !== projectId).map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        </Select>
        <Select
          className="w-auto" aria-label={t('rule.moveColumn')} value={step.state ?? (step.group ? `${KIND}${step.group}` : '')}
          onChange={(event) => {
            const { state: _state, group: _group, ...rest } = step;
            const { value } = event.target;
            onChange(value.startsWith(KIND) ? { ...rest, group: value.slice(KIND.length) as StateGroup } : { ...rest, state: value || undefined });
          }}
        >
          <option value="">{t(without)}</option>
          {!known && <option value={step.state!}>{namesOf()('state', step.state!) ?? t('rule.kind.state')}</option>}
          {columns.length > 0 && (
            <optgroup label={t('rule.columns')}>
              {columns.map((state) => <option key={state.id} value={state.id}>{state.name}</option>)}
            </optgroup>
          )}
          <optgroup label={t('rule.firstOfKind')}>
            {STATE_GROUPS.map((group) => <option key={group} value={`${KIND}${group}`}>{t(groupKey(group))}</option>)}
          </optgroup>
        </Select>
      </div>
      {!target && !open && <Lacking step={step} when={when} conditions={conditions} />}
    </>
  );
}

/** How many are named before the rest is a number. */
const NAMED = 3;

/** In a rule for every project: where the step will come to nothing. Said while somebody can still choose otherwise. */
function Lacking({ step, when, conditions }: { step: Extract<RuleStep, { do: 'move' }>; when: RuleWhen; conditions: Filters[] }) {
  const { t, locale } = useI18n();
  const without = useQuery(() => projectsWithout({ when, if: conditions }, step), [step, when, conditions]);
  if (!without.length) return null;
  const names = without.slice(0, NAMED).map((project) => project.name);
  const projects = without.length > NAMED
    ? t('rule.lacksMore', { names: names.join(', '), count: without.length - NAMED })
    : new Intl.ListFormat(locale, { type: 'conjunction' }).format(names);
  return (
    <p role="status" className="mb-0 mt-1.5 flex items-start gap-1.5 text-label text-soft">
      <Icon name="alert" size={13} className="mt-0.5 flex-none text-warn" />
      <span className="min-w-0">{t('rule.lacksColumn', { projects })}{step.state ? ` ${t('rule.byKind')}` : ''}</span>
    </p>
  );
}

function File({ step, when, clock, projectId, onChange }: {
  step: Extract<RuleStep, { do: 'file' }>; when: RuleWhen; clock: boolean; projectId: string | null; onChange: (step: RuleStep) => void;
}) {
  const t = useT();
  const templates = useQuery(() => list('template', (row) => !row.archived && (!row.project_id || row.project_id === projectId)), [projectId]);
  return (
    <>
      <div className="rule-line">
        <Select className="w-auto" aria-label={t('tpl.one')} value={step.template} onChange={(event) => onChange({ ...step, template: event.target.value })}>
          <option value="">{t('rule.pickTemplate')}</option>
          {templates.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
        </Select>
        <span className="text-label text-soft">{t('rule.forWhom')}</span>
        <People who={step.who} projectId={projectId} when={when} clock={clock} label={t('rule.pickPeople')} onChange={(who) => onChange({ ...step, who })} />
      </div>
      <div className="rule-line">
        <label className={checkRow}>
          <span className="select-box"><input type="checkbox" checked={!!step.each} onChange={(event) => onChange({ ...step, each: event.target.checked || undefined })} /></span>
          <span>{t('rule.oneEach')}</span>
        </label>
        <Select className="w-auto" aria-label={t('rule.link')} value={step.link ?? ''} onChange={(event) => onChange({ ...step, link: event.target.value as RelationKind | '' })}>
          <option value="">{t('rule.noLink')}</option>
          {RELATION_KINDS.map((kind) => <option key={kind} value={kind}>{t('rule.linkAs', { kind: t(relationKey(kind)) })}</option>)}
        </Select>
      </div>
      {!templates.length && <p className="mb-0 mt-1 text-label text-muted">{t('rule.noTemplates')}</p>}
    </>
  );
}

function NewTask({ id, step, when, clock, projectId, onChange }: {
  id: string; step: Extract<RuleStep, { do: 'task' }>; when: RuleWhen; clock: boolean; projectId: string | null; onChange: (step: RuleStep) => void;
}) {
  const t = useT();
  const projects = useTargets();
  return (
    <>
      <div className="rule-line">
        <Select className="w-auto" aria-label={t('rule.moveProject')} value={step.project ?? ''} onChange={(event) => onChange({ ...step, project: event.target.value || undefined })}>
          <option value="">{t(projectId ? 'rule.sameProject' : 'rule.pickProject')}</option>
          {projects.filter((project) => project.id !== projectId).map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        </Select>
        <span className="text-label text-soft">{t('rule.forWhom')}</span>
        <People who={step.who ?? []} projectId={step.project ?? projectId} when={when} clock={clock} label={t('rule.nobodyYet')} onChange={(who) => onChange({ ...step, who: who.length ? who : undefined })} />
      </div>
      <TextWithNames id={`${id}-title`} label={t('rule.taskTitle')} rows={1} value={step.title} when={when} onChange={(title) => onChange({ ...step, title })} />
      <TextWithNames id={`${id}-body`} label={t('rule.taskBody')} value={step.body ?? ''} when={when} onChange={(body) => onChange({ ...step, body: body || undefined })} />
    </>
  );
}

function Send({ id, step, when, onChange }: {
  id: string; step: Extract<RuleStep, { do: 'send' }>; when: RuleWhen; onChange: (step: RuleStep) => void;
}) {
  const t = useT();
  const hooks = useQuery(() => list('webhook', (row) => row.direction !== 'in'), []);
  return (
    <>
      <div className="rule-line">
        <Select className="w-auto" aria-label={t('rule.connection')} value={step.hook} onChange={(event) => onChange({ ...step, hook: event.target.value })}>
          <option value="">{t('rule.pickConnection')}</option>
          {hooks.map((hook) => <option key={hook.id} value={hook.id}>{hook.name}</option>)}
        </Select>
        {!hooks.length && <NoConnection />}
      </div>
      <TextWithNames id={id} label={t('rule.sendText')} value={step.text ?? ''} when={when} onChange={(text) => onChange({ ...step, text: text || undefined })} />
    </>
  );
}
