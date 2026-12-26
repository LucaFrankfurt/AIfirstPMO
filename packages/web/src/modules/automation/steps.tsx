/** *Then*: the steps, in the order they happen, each with only its own questions. */
import {
  actionsFor, ASSIGN_HOW, MAX_STEPS, PRIORITIES, RELATION_KINDS,
  type ActionGroup, type RuleAction, type RuleProblem, type RuleStep, type RuleWhen, type RelationKind,
} from '@kolibri/shared';
import { list, useQuery } from '../../kernel/sync/store';
import { useRunsWorkspace } from '../../kernel/identity/session';
import { priorityKey, relationKey, useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { Icon } from '../../kernel/design-system/ui/icon';
import { Button } from '../../kernel/design-system/ui/button';
import { MenuButton } from '../../kernel/design-system/ui/menu-button';
import { Input, Select, checkRow } from '../../kernel/design-system/ui/field';
import { columnsFor, columnsOf } from './mirror';
import { Labels, People, Problems, TextWithNames } from './parts';
import { namesIn, useSample } from './samples';

const GROUPS: ActionGroup[] = ['change', 'people', 'write', 'outside'];

export function freshStep(action: RuleAction, when: RuleWhen): RuleStep {
  switch (action) {
    case 'move': return { do: 'move' };
    case 'assign': return { do: 'assign', how: 'add', who: when.on === 'due' || when.on === 'waiting' || when.on === 'quiet' ? [{ kind: 'lead' }] : [{ kind: 'actor' }] };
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

export function Steps({ steps, when, projectId, problems, onChange }: {
  steps: RuleStep[];
  when: RuleWhen;
  projectId: string | null;
  problems: RuleProblem[];
  onChange: (steps: RuleStep[]) => void;
}) {
  const t = useT();
  const admin = useRunsWorkspace();
  const connections = useQuery(() => list('webhook', (row) => row.direction !== 'in').length, []);
  const offered = actionsFor(when).filter((spec) => !spec.admin || (admin && connections > 0));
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
          <li className="rule-box" key={index} aria-label={t('rule.stepNumber', { number: index + 1 })}>
            <div className="flex items-center gap-1.5">
              <span className="rule-number" aria-hidden="true">{index + 1}</span>
              <span className="min-w-0 flex-1 font-medium">{t(`rule.do.${step.do}` as TranslationKey)}</span>
              {index > 0 && <Button variant="ghost" size="iconSm" aria-label={t('rule.moveUp')} onClick={() => move(index, -1)}><Icon name="chevronUp" size={14} /></Button>}
              {index < steps.length - 1 && <Button variant="ghost" size="iconSm" aria-label={t('rule.moveDown')} onClick={() => move(index, 1)}><Icon name="chevronDown" size={14} /></Button>}
              <Button variant="ghost" size="iconSm" aria-label={t('rule.removeStep')} onClick={() => onChange(steps.filter((_, i) => i !== index))}><Icon name="close" size={13} /></Button>
            </div>
            <StepDetails
              id={`rule-step-${index}`} step={step} when={when} projectId={projectId}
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

function StepDetails({ id, step, when, projectId, onChange }: {
  id: string; step: RuleStep; when: RuleWhen; projectId: string | null; onChange: (step: RuleStep) => void;
}) {
  const t = useT();
  const clock = when.on === 'due' || when.on === 'waiting' || when.on === 'quiet';
  const sample = useSample(when.on === 'call' ? when.hook : '');
  const extra = when.on === 'call' ? namesIn(sample) : [];
  switch (step.do) {
    case 'move': return <Move step={step} projectId={projectId} onChange={onChange} />;
    case 'assign':
      return (
        <div className="rule-line">
          <Select className="w-auto" aria-label={t('rule.assignHow')} value={step.how} onChange={(event) => onChange({ ...step, how: event.target.value as typeof step.how })}>
            {ASSIGN_HOW.map((how) => <option key={how} value={how}>{t(`rule.how.${how}` as TranslationKey)}</option>)}
          </Select>
          <People who={step.who} when={when} clock={clock} label={t('rule.pickPeople')} onChange={(who) => onChange({ ...step, who })} />
        </div>
      );
    case 'review':
      return (
        <>
          <div className="rule-line"><People who={step.who} when={when} clock={clock} label={t('rule.pickPeople')} onChange={(who) => onChange({ ...step, who })} /></div>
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
              <Input type="number" className="w-20" min={0} max={365} value={step.in_days} onChange={(event) => onChange({ do: 'due', in_days: Math.max(0, Math.min(365, Math.round(Number(event.target.value)) || 0)) })} />
              {t('rule.days')}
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
      return <TextWithNames id={id} label={t('rule.commentText')} value={step.text} when={when} extra={extra} onChange={(text) => onChange({ do: 'comment', text })} />;
    case 'tell':
      return (
        <>
          <div className="rule-line"><People who={step.who} when={when} clock={clock} label={t('rule.pickPeople')} onChange={(who) => onChange({ ...step, who })} /></div>
          <TextWithNames id={id} label={t('rule.message')} value={step.text} when={when} extra={extra} onChange={(text) => onChange({ ...step, text })} />
        </>
      );
    case 'file': return <File step={step} when={when} clock={clock} projectId={projectId} onChange={onChange} />;
    case 'task': return <NewTask id={id} step={step} when={when} clock={clock} projectId={projectId} extra={extra} onChange={onChange} />;
    case 'send': return <Send id={id} step={step} when={when} extra={extra} onChange={onChange} />;
    case 'label_prefix': return <p className="mb-0 mt-1 text-label text-muted">{t('rule.prefixHint')}</p>;
    case 'set': return <p className="mb-0 mt-1 text-label text-muted">{t('rule.setHint', { fields: Object.keys(step.patch).join(', ') })}</p>;
    default: return null;
  }
}

/** Projects work can be filed in: not the folders, not the closed ones. */
const useTargets = () => useQuery(() => list('project', (row) => !row.archived && !row.is_container).sort((a, b) => a.name.localeCompare(b.name)), []);

function Move({ step, projectId, onChange }: { step: Extract<RuleStep, { do: 'move' }>; projectId: string | null; onChange: (step: RuleStep) => void }) {
  const t = useT();
  const projects = useTargets();
  const target = step.project ?? projectId;
  const columns = useQuery(() => (target ? columnsOf(target) : columnsFor(null)), [target]);
  return (
    <div className="rule-line">
      <Select className="w-auto" aria-label={t('rule.moveProject')} value={step.project ?? ''} onChange={(event) => onChange({ do: 'move', project: event.target.value || undefined })}>
        <option value="">{t('rule.sameProject')}</option>
        {projects.filter((project) => project.id !== projectId).map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
      </Select>
      <Select className="w-auto" aria-label={t('rule.moveColumn')} value={step.state ?? ''} onChange={(event) => onChange({ ...step, state: event.target.value || undefined })}>
        <option value="">{t(step.project ? 'rule.arrivalColumn' : 'rule.pickColumn')}</option>
        {columns.map((state) => <option key={state.id} value={state.id}>{state.name}</option>)}
      </Select>
    </div>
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
        <People who={step.who} when={when} clock={clock} label={t('rule.pickPeople')} onChange={(who) => onChange({ ...step, who })} />
      </div>
      <div className="rule-line">
        <label className={checkRow}>
          <input type="checkbox" checked={!!step.each} onChange={(event) => onChange({ ...step, each: event.target.checked || undefined })} />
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

function NewTask({ id, step, when, clock, projectId, extra, onChange }: {
  id: string; step: Extract<RuleStep, { do: 'task' }>; when: RuleWhen; clock: boolean; projectId: string | null; extra: string[]; onChange: (step: RuleStep) => void;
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
        <People who={step.who ?? []} when={when} clock={clock} label={t('rule.nobodyYet')} onChange={(who) => onChange({ ...step, who: who.length ? who : undefined })} />
      </div>
      <TextWithNames id={`${id}-title`} label={t('rule.taskTitle')} rows={1} value={step.title} when={when} extra={extra} onChange={(title) => onChange({ ...step, title })} />
      <TextWithNames id={`${id}-body`} label={t('rule.taskBody')} value={step.body ?? ''} when={when} extra={extra} onChange={(body) => onChange({ ...step, body: body || undefined })} />
    </>
  );
}

function Send({ id, step, when, extra, onChange }: {
  id: string; step: Extract<RuleStep, { do: 'send' }>; when: RuleWhen; extra: string[]; onChange: (step: RuleStep) => void;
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
      </div>
      <TextWithNames id={id} label={t('rule.sendText')} value={step.text ?? ''} when={when} extra={extra} onChange={(text) => onChange({ ...step, text: text || undefined })} />
    </>
  );
}
