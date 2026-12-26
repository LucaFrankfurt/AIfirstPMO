/** *When*: what sets a rule off, and only the questions that one thing has. */
import {
  momentSpec, RULE_FIELDS, TRIGGERS, MOMENTS, PRIORITIES, pathsOf,
  type CallMatch, type RuleField, type RuleMoment, type RuleQuestion, type RuleTrigger, type RuleWhen, type TriggerGroup,
} from '@kolibri/shared';
import { list, useQuery } from '../../kernel/sync/store';
import { useFeatures, useRunsWorkspace } from '../../kernel/identity/session';
import { priorityKey, useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { Icon } from '../../kernel/design-system/ui/icon';
import { Button } from '../../kernel/design-system/ui/button';
import { EmojiPicker } from '../../kernel/design-system/ui/emoji-picker';
import { Input, Select, checkRow } from '../../kernel/design-system/ui/field';
import { Columns, Labels, Things } from './parts';
import { useSample } from './samples';

const GROUPS: TriggerGroup[] = ['status', 'people', 'time', 'arrival', 'neighbours', 'hand', 'pages', 'areas', 'outside'];

/** A trigger with nothing chosen yet, keeping what the last one had where it means the same. */
export function freshWhen(on: RuleTrigger, last?: RuleWhen): RuleWhen {
  const columns = last && (last.on === 'entered' || last.on === 'waiting') ? { states: last.states, groups: last.groups } : {};
  switch (on) {
    case 'entered': return { on, ...columns };
    case 'waiting': return { on, ...columns, days: 3 };
    case 'quiet': return { on, days: 14 };
    case 'due': return { on, days: -2 };
    case 'changed': return { on, field: 'priority' };
    case 'pull_request': return { on, hook: '', what: 'merged' };
    case 'call': return { on, hook: '' };
    case 'moment': return { on, moment: 'report_arrived' };
    default: return { on } as RuleWhen;
  }
}

export function When({ when, projectId, onChange }: { when: RuleWhen; projectId: string | null; onChange: (when: RuleWhen) => void }) {
  const t = useT();
  const isAdmin = useRunsWorkspace();
  const hooks = useQuery(() => list('webhook', (row) => row.direction === 'in'), []);
  const offered = TRIGGERS.filter((spec) => spec.on === when.on || !spec.admin || (isAdmin && hooks.length > 0));
  return (
    <>
      <Select
        aria-label={t('rule.when')} value={when.on}
        onChange={(event) => onChange(freshWhen(event.target.value as RuleTrigger, when))}
      >
        {GROUPS.map((group) => {
          const inside = offered.filter((spec) => spec.group === group);
          return inside.length > 0 && (
            <optgroup key={group} label={t(`rule.group.${group}` as TranslationKey)}>
              {inside.map((spec) => <option key={spec.on} value={spec.on}>{t(`rule.on.${spec.on}` as TranslationKey)}</option>)}
            </optgroup>
          );
        })}
      </Select>
      <Details when={when} projectId={projectId} onChange={onChange} />
    </>
  );
}

const row = 'rule-line';

function Details({ when, projectId, onChange }: { when: RuleWhen; projectId: string | null; onChange: (when: RuleWhen) => void }) {
  const t = useT();
  const has = useFeatures();
  switch (when.on) {
    case 'entered':
      return (
        <div className={row}>
          <Columns projectId={projectId} states={when.states} groups={when.groups} onChange={(next) => onChange({ on: 'entered', ...next })} />
        </div>
      );
    case 'waiting':
      return (
        <>
          <div className={row}>
            <Columns projectId={projectId} states={when.states} groups={when.groups} onChange={(next) => onChange({ on: 'waiting', days: when.days, ...next })} />
          </div>
          <div className={row}><Days value={when.days} min={1} onChange={(days) => onChange({ ...when, days })} label={t('rule.daysOrMore')} /></div>
        </>
      );
    case 'quiet':
      return <div className={row}><Days value={when.days} min={1} onChange={(days) => onChange({ ...when, days })} label={t('rule.daysOrMore')} /></div>;
    case 'due': {
      const before = when.days < 0;
      return (
        <div className={row}>
          <Days value={Math.abs(when.days)} min={0} onChange={(days) => onChange({ ...when, days: before ? -days : days })} label={t('rule.days')} />
          <Select
            className="w-auto" aria-label={t('rule.beforeOrAfter')} value={before ? 'before' : 'after'}
            onChange={(event) => onChange({ ...when, days: event.target.value === 'before' ? -Math.abs(when.days || 1) : Math.abs(when.days) })}
          >
            <option value="before">{t('rule.beforeDue')}</option>
            <option value="after">{t('rule.afterDue')}</option>
          </Select>
        </div>
      );
    }
    case 'changed':
      return <Changed when={when} projectId={projectId} onChange={onChange} />;
    case 'button':
      return <ButtonDetails when={when} onChange={onChange} />;
    case 'moment':
      return (
        <div className={row}>
          <Select aria-label={t('rule.moment')} value={when.moment} onChange={(event) => onChange({ on: 'moment', moment: event.target.value as RuleMoment })}>
            {MOMENTS.filter((spec) => spec.moment === when.moment || !spec.feature || has(spec.feature)).map((spec) => (
              <option key={spec.moment} value={spec.moment}>{t(`rule.moment.${spec.moment}` as TranslationKey)}</option>
            ))}
          </Select>
          {momentSpec(when.moment)?.trust === 'stranger' && <p className="m-0 text-label text-muted">{t('rule.fromOutside')}</p>}
        </div>
      );
    case 'pull_request':
      return (
        <div className={row}>
          <Select
            className="w-auto" aria-label={t('rule.pullRequest')} value={when.what}
            onChange={(event) => onChange({ ...when, what: event.target.value as typeof when.what })}
          >
            {(['merged', 'closed', 'opened'] as const).map((what) => <option key={what} value={what}>{t(`rule.pull.${what}` as TranslationKey)}</option>)}
          </Select>
          <Hook value={when.hook} onChange={(hook) => onChange({ ...when, hook })} />
        </div>
      );
    case 'call':
      return <Call when={when} onChange={onChange} />;
    default:
      return null;
  }
}

function Days({ value, min, onChange, label }: { value: number; min: number; onChange: (days: number) => void; label: string }) {
  return (
    <label className="inline-flex items-center gap-2 text-body">
      <Input
        type="number" className="w-20" min={min} max={365} value={value}
        onChange={(event) => onChange(Math.max(min, Math.min(365, Math.round(Number(event.target.value)) || min)))}
      />
      {label}
    </label>
  );
}

function Changed({ when, projectId, onChange }: { when: Extract<RuleWhen, { on: 'changed' }>; projectId: string | null; onChange: (when: RuleWhen) => void }) {
  const t = useT();
  const cycles = useQuery(() => list('cycle', (cycle) => !projectId || !cycle.project_id || cycle.project_id === projectId), [projectId]);
  const modules = useQuery(() => list('module', (module) => !projectId || module.project_id === projectId), [projectId]);
  const to = when.to ?? [];
  const set = (next: string[]) => onChange({ on: 'changed', field: when.field, ...(next.length ? { to: next } : {}) });
  return (
    <div className={row}>
      <Select
        className="w-auto" aria-label={t('rule.whichField')} value={when.field}
        onChange={(event) => onChange({ on: 'changed', field: event.target.value as RuleField })}
      >
        {RULE_FIELDS.map((field) => <option key={field} value={field}>{t(`rule.field.${field}` as TranslationKey)}</option>)}
      </Select>
      {when.field === 'priority' && (
        <Things ids={to} onChange={set} label={t('rule.toAnything')} missing=""
          options={PRIORITIES.map((priority) => ({ id: priority, label: t(priorityKey(priority)) }))} />
      )}
      {when.field === 'labels' && <Labels projectId={projectId} ids={to} onChange={set} label={t('rule.anyLabel')} />}
      {when.field === 'cycle_id' && (
        <Things ids={to} onChange={set} label={t('rule.toAnything')} missing={t('rule.kind.cycle')} options={cycles.map((cycle) => ({ id: cycle.id, label: cycle.name }))} />
      )}
      {when.field === 'module_id' && (
        <Things ids={to} onChange={set} label={t('rule.toAnything')} missing={t('rule.kind.module')} options={modules.map((module) => ({ id: module.id, label: module.name }))} />
      )}
    </div>
  );
}

/* ----------------------------------------------------------------- buttons */

function ButtonDetails({ when, onChange }: { when: Extract<RuleWhen, { on: 'button' }>; onChange: (when: RuleWhen) => void }) {
  const t = useT();
  const ask = when.ask ?? [];
  const set = (next: RuleQuestion[]) => onChange({ ...when, ask: next.length ? next : undefined });
  const change = (index: number, patch: Partial<RuleQuestion>) => set(ask.map((question, i) => (i === index ? { ...question, ...patch } : question)));
  const add = () => {
    const taken = new Set(ask.map((question) => question.id));
    const id = ['answer', 'answer_2', 'answer_3'].find((one) => !taken.has(one)) ?? 'answer';
    set([...ask, { id, kind: 'person', label: '' }]);
  };
  return (
    <>
      <div className={row}>
        <span className="text-label text-soft">{t('rule.buttonIcon')}</span>
        <EmojiPicker value={when.icon ?? ''} fallback="▶️" onChange={(icon) => onChange({ ...when, icon: icon ?? undefined })} />
        <span className="text-label text-muted">{t('rule.buttonHint')}</span>
      </div>
      {ask.map((question, index) => (
        <div className={row} key={question.id}>
          <Input
            className="min-w-40 flex-1" aria-label={t('rule.question')} placeholder={t('rule.questionPlaceholder')}
            value={question.label} onChange={(event) => change(index, { label: event.target.value })}
          />
          <Select className="w-auto" aria-label={t('rule.answerKind')} value={question.kind} onChange={(event) => change(index, { kind: event.target.value as RuleQuestion['kind'] })}>
            {(['person', 'text', 'date'] as const).map((kind) => <option key={kind} value={kind}>{t(`rule.answer.${kind}` as TranslationKey)}</option>)}
          </Select>
          <label className={checkRow}>
            <input type="checkbox" checked={!!question.required} onChange={(event) => change(index, { required: event.target.checked || undefined })} />
            <span>{t('rule.required')}</span>
          </label>
          <Button variant="ghost" size="iconSm" aria-label={t('rule.remove', { name: question.label || t('rule.question') })} onClick={() => set(ask.filter((_, i) => i !== index))}>
            <Icon name="close" size={13} />
          </Button>
        </div>
      ))}
      {ask.length < 3 && (
        <Button variant="ghost" size="sm" onClick={add}><Icon name="plus" size={13} /> {t('rule.addQuestion')}</Button>
      )}
    </>
  );
}

/* ------------------------------------------------------------------- calls */

function Hook({ value, onChange }: { value: string; onChange: (hook: string) => void }) {
  const t = useT();
  const hooks = useQuery(() => list('webhook', (entry) => entry.direction === 'in'), []);
  return (
    <Select className="w-auto" aria-label={t('rule.connection')} value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">{t('rule.pickConnection')}</option>
      {hooks.map((hook) => <option key={hook.id} value={hook.id}>{hook.name}</option>)}
    </Select>
  );
}

/**
 * A call from another system, described by pointing at one that came.
 *
 * Nobody types `alerts.0.labels.severity`. The last call this address received
 * is shown as a list of what it held, and a press on a value makes it a
 * condition, the field that names the task, or the one that says which alert
 * this is about.
 */
function Call({ when, onChange }: { when: Extract<RuleWhen, { on: 'call' }>; onChange: (when: RuleWhen) => void }) {
  const t = useT();
  const sample = useSample(when.hook);
  const fields = sample ? pathsOf(sample.body, 60) : [];
  const match = when.match ?? [];
  const setMatch = (next: CallMatch[]) => onChange({ ...when, match: next.length ? next : undefined });
  const chosen = (path: string): string | null => {
    if (match.some((entry) => entry.path === path)) return t('rule.call.mustBe');
    if (when.key === path) return t('rule.call.isKey');
    if (when.done?.path === path) return t('rule.call.isDone');
    if (when.tasks_in?.includes(path)) return t('rule.call.hasTask');
    return null;
  };
  const use = (as: string, path: string, value: string) => {
    if (as === 'match') setMatch([...match.filter((entry) => entry.path !== path), { path, is: [value] }]);
    if (as === 'key') onChange({ ...when, key: path });
    if (as === 'done') onChange({ ...when, done: { path, is: [value] } });
    if (as === 'task') onChange({ ...when, tasks_in: [...new Set([...(when.tasks_in ?? []), path])] });
    if (as === 'none') {
      onChange({
        ...when, match: match.filter((entry) => entry.path !== path), key: when.key === path ? undefined : when.key,
        done: when.done?.path === path ? undefined : when.done, tasks_in: when.tasks_in?.filter((one) => one !== path),
      });
    }
  };
  return (
    <>
      <div className={row}><Hook value={when.hook} onChange={(hook) => onChange({ on: 'call', hook })} /></div>
      {match.map((entry, index) => (
        <div className={row} key={entry.path}>
          <code className="truncate text-label">{entry.path}</code>
          <span className="text-label text-soft">{t('rule.is')}</span>
          <Input
            className="w-48" aria-label={entry.path} value={entry.is.join(', ')}
            onChange={(event) => setMatch(match.map((one, i) => (i === index ? { ...one, is: event.target.value.split(',').map((part) => part.trim()) } : one)))}
          />
          <Button variant="ghost" size="iconSm" aria-label={t('rule.remove', { name: entry.path })} onClick={() => use('none', entry.path, '')}><Icon name="close" size={13} /></Button>
        </div>
      ))}
      {when.hook && (fields.length
        ? (
          <div className="rule-sample">
            <p className="m-0 mb-1.5 text-label text-soft">{t('rule.call.lead')}</p>
            {fields.map((field) => (
              <div className="rule-sample-row" key={field.path}>
                <code className="min-w-0 flex-1 truncate" title={field.path}>{field.path}</code>
                <span className="min-w-0 flex-1 truncate text-muted" title={field.value}>{field.value}</span>
                <Select
                  className="h-7 w-auto text-label" aria-label={t('rule.call.useFor', { name: field.path })} value={chosen(field.path) ? 'on' : ''}
                  onChange={(event) => use(event.target.value, field.path, field.value)}
                >
                  <option value="">—</option>
                  {chosen(field.path) && <option value="on">{chosen(field.path)}</option>}
                  <option value="match">{t('rule.call.mustBe')}</option>
                  <option value="task">{t('rule.call.hasTask')}</option>
                  <option value="key">{t('rule.call.isKey')}</option>
                  <option value="done">{t('rule.call.isDone')}</option>
                  {chosen(field.path) && <option value="none">{t('rule.call.nothing')}</option>}
                </Select>
              </div>
            ))}
          </div>
        )
        : <p className="m-0 mt-2 text-label text-muted">{t('rule.call.noSample')}</p>)}
    </>
  );
}
