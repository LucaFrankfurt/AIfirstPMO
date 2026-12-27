/**
 * *When another system calls*: a rule built by pointing at a call that came.
 *
 * Nobody types `alerts.0.labels.severity`. The last call the address received
 * is a list of what it held, and each field can be given one of four jobs. What
 * has been chosen stands above the list as sentences, because that is the rule;
 * the list is only where it came from, and is gone a month after the last call.
 */
import { useState } from 'react';
import { entriesOf, keysNamed, namedIn, readEntry, valueAt, type CallMatch, type RuleWhen } from '@kolibri/shared';
import { list, useQuery } from '../../kernel/sync/store';
import { useT } from '../../kernel/i18n/i18n';
import { relativeTime } from '../../kernel/design-system/format';
import { useMinute } from '../../kernel/design-system/minute';
import { Icon } from '../../kernel/design-system/ui/icon';
import { Button } from '../../kernel/design-system/ui/button';
import { Input, Select } from '../../kernel/design-system/ui/field';
import { MenuButton } from '../../kernel/design-system/ui/menu-button';
import { Chosen, NoConnection } from './parts';
import { fieldsOf, useLastCall, type Field } from './samples';

type CallWhen = Extract<RuleWhen, { on: 'call' }>;

/** `alerts.0.status`: a field of the first entry, which stands for the same field of each. */
const inList = (path: string): boolean => /(^|\.)\d+(\.|$)/.test(path);

/** Fields shown before somebody searches. */
const SHOWN = 24;

export function Hook({ value, onChange }: { value: string; onChange: (hook: string) => void }) {
  const t = useT();
  const hooks = useQuery(() => list('webhook', (entry) => entry.direction === 'in'), []);
  return (
    <>
      <Select className="w-auto" aria-label={t('rule.connection')} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">{t('rule.pickConnection')}</option>
        {hooks.map((hook) => <option key={hook.id} value={hook.id}>{hook.name || t('hooks.inUrl')}</option>)}
      </Select>
      {!hooks.length && <NoConnection />}
    </>
  );
}

export function Call({ when, onChange }: { when: CallWhen; onChange: (when: RuleWhen) => void }) {
  const t = useT();
  const match = when.match ?? [];
  const setMatch = (next: CallMatch[]) => onChange({ ...when, match: next.length ? next : undefined });
  const setTasks = (next: string[]) => onChange({ ...when, tasks_in: next.length ? next : undefined });
  return (
    <>
      <div className="rule-line"><Hook value={when.hook} onChange={(hook) => onChange({ ...when, hook })} /></div>
      {match.map((entry) => (
        <Line key={entry.path} label={t('rule.call.onlyWhen')} path={entry.path} onRemove={() => setMatch(match.filter((one) => one.path !== entry.path))}>
          <span className="text-label text-soft">{t('rule.is')}</span>
          <Values path={entry.path} values={entry.is} onChange={(is) => setMatch(match.map((one) => (one.path === entry.path ? { ...one, is } : one)))} />
        </Line>
      ))}
      {(when.tasks_in ?? []).map((path) => (
        <Line key={path} label={t('rule.call.taskIn')} path={path} onRemove={() => setTasks((when.tasks_in ?? []).filter((one) => one !== path))} />
      ))}
      {when.key && (
        <Line
          label={t('rule.call.keyIn')} path={when.key} onRemove={() => onChange({ ...when, key: undefined })}
          hint={t(inList(when.key) ? 'rule.call.keyHintList' : 'rule.call.keyHint')}
        />
      )}
      {when.done && (
        <Line label={t('rule.call.overWhen')} path={when.done.path} onRemove={() => onChange({ ...when, done: undefined })}>
          <span className="text-label text-soft">{t('rule.is')}</span>
          <Values path={when.done.path} values={when.done.is} onChange={(is) => onChange({ ...when, done: { path: when.done!.path, is } })} />
        </Line>
      )}
      {!when.key && [...match.map((entry) => entry.path), ...(when.tasks_in ?? []), ...(when.done ? [when.done.path] : [])].some(inList) && (
        <p className="m-0 text-label text-muted">{t('rule.call.listHint')}</p>
      )}
      {when.hook && <Fields when={when} onChange={onChange} />}
    </>
  );
}

/** One thing said about the call: what for, which field, and what it has to say. */
function Line({ label, path, hint, onRemove, children }: { label: string; path: string; hint?: string; onRemove: () => void; children?: React.ReactNode }) {
  const t = useT();
  const out = <Button variant="ghost" size="iconSm" aria-label={t('rule.remove', { name: path })} onClick={onRemove}><Icon name="close" size={13} /></Button>;
  return (
    <div className="rule-line">
      <span className="text-label text-soft">{label}</span>
      {/* With nothing after it the field keeps its way out beside it, on a phone too. */}
      <span className="inline-flex min-w-0 items-center gap-1"><code className="min-w-0 break-all text-label">{path}</code>{!children && out}</span>
      {children}
      {children && out}
      {hint && <span className="basis-full text-label text-muted">{hint}</span>}
    </div>
  );
}

/** Any one of these is enough. One at a time, because a value may hold a comma. */
function Values({ path, values, onChange }: { path: string; values: string[]; onChange: (values: string[]) => void }) {
  const t = useT();
  const [draft, setDraft] = useState('');
  const add = () => {
    const next = draft.trim();
    if (next && !values.includes(next)) onChange([...values, next]);
    setDraft('');
  };
  return (
    <span className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
      {values.map((value) => <Chosen key={value} label={value.length > 60 ? `${value.slice(0, 60)}…` : value} onRemove={() => onChange(values.filter((one) => one !== value))} />)}
      <Input
        className="h-8 w-28 text-label" aria-label={t('rule.call.anotherValue', { name: path })} placeholder={t(values.length ? 'rule.call.orValue' : 'rule.call.anyValue')}
        value={draft} onChange={(event) => setDraft(event.target.value)} onBlur={add}
        onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); add(); } }}
      />
    </span>
  );
}

function Fields({ when, onChange }: { when: CallWhen; onChange: (when: RuleWhen) => void }) {
  useMinute(); // re-reads the age below once a minute — `design-system/minute.ts`
  const t = useT();
  const { sample, again } = useLastCall();
  const [search, setSearch] = useState('');
  const refresh = <Button variant="ghost" size="sm" onClick={again}><Icon name="refresh" size={13} /> {t('rule.call.again')}</Button>;
  if (!sample) {
    return (
      <div className="rule-line">
        <span className="min-w-0 flex-1 text-label text-muted">{t('rule.call.noSample')}</span>
        {refresh}
      </div>
    );
  }

  const { shown, rest } = fieldsOf(sample.body, 1000);
  const words = search.trim().toLowerCase();
  // A search finds what the list leaves out as well, after what it does not.
  const holds = ({ path, value }: Field) => `${path} ${value}`.toLowerCase().includes(words);
  const found = words ? [...shown, ...rest].filter(holds) : shown;
  const fields = found.slice(0, words ? 100 : SHOWN);
  const more = shown.length + rest.length - fields.length;
  // The whole value, not the part a list has room for.
  const whole = (path: string): string[] => [valueAt(sample.body, path) ?? ''];
  const match = when.match ?? [];
  const jobs = (path: string) => [
    {
      id: 'match', label: t('rule.call.mustBe'), on: match.some((entry) => entry.path === path),
      set: (on: boolean) => ({ match: on ? [...match, { path, is: whole(path) }] : match.filter((entry) => entry.path !== path) }),
    },
    {
      id: 'task', label: t('rule.call.hasTask'), on: !!when.tasks_in?.includes(path),
      set: (on: boolean) => ({ tasks_in: on ? [...(when.tasks_in ?? []), path] : when.tasks_in?.filter((one) => one !== path) }),
    },
    { id: 'key', label: t('rule.call.isKey'), on: when.key === path, set: (on: boolean) => ({ key: on ? path : undefined }) },
    { id: 'done', label: t('rule.call.isDone'), on: when.done?.path === path, set: (on: boolean) => ({ done: on ? { path, is: whole(path) } : undefined }) },
  ];
  const put = (patch: Partial<CallWhen>) => {
    const next = { ...when, ...patch };
    onChange({ ...next, match: next.match?.length ? next.match : undefined, tasks_in: next.tasks_in?.length ? next.tasks_in : undefined });
  };

  return (
    <div className="rule-sample">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 text-label text-soft">{t('rule.call.lead', { when: relativeTime(sample.received_at) })}</span>
        {refresh}
      </div>
      <Verdict when={when} body={sample.body} />
      <Input
        type="search" className="my-2 h-8 text-label" aria-label={t('rule.call.search')} placeholder={t('rule.call.search')}
        value={search} onChange={(event) => setSearch(event.target.value)}
      />
      {fields.length > 0 && <ul className="rule-sample-list">
        {fields.map(({ path, value }) => {
          const all = jobs(path);
          const chosen = all.filter((job) => job.on).map((job) => job.label);
          return (
            <li className="rule-sample-row" key={path}>
              <span className="min-w-0 flex-1">
                <code className="block break-all">{path}</code>
                <span className="block truncate text-muted" title={value}>{value || '–'}</span>
              </span>
              <MenuButton
                size="sm" align="end" variant={chosen.length ? 'soft' : 'ghost'} label={t('rule.call.useFor', { name: path })}
                items={all.map((job) => ({ id: job.id, label: job.label, selected: job.on, onSelect: () => put(job.set(!job.on)) }))}
              >
                <span className="max-w-40 truncate">{chosen.join(', ') || t('rule.call.use')}</span> <Icon name="chevronDown" size={12} />
              </MenuButton>
            </li>
          );
        })}
      </ul>}
      {!fields.length && <p className="m-0 text-label text-muted">{t('rule.call.nothingFound')}</p>}
      {more > 0 && !words && <p className="m-0 mt-1 text-label text-muted">{t('rule.call.more', { count: more })}</p>}
    </div>
  );
}

/**
 * Whether the call on the screen would have set the rule off, said while it is
 * being written.
 *
 * Read by the function the server reads a call with. This used to be a reading
 * of its own that never asked for the key, and said yes to a call the server
 * then left alone.
 */
function Verdict({ when, body }: { when: CallWhen; body: unknown }) {
  const t = useT();
  const known = useQuery(() => new Set(list('task').map((task) => task.identifier)), []);
  if (!when.match?.length && !when.done && !when.key && !when.tasks_in?.length) return null;
  // Of a list the entry that fits, where one does: the rule runs for that one.
  const [read] = entriesOf(body, when).entries.map((entry) => {
    const { over, missed } = readEntry(entry, when);
    return { over, missed, named: !when.tasks_in?.length || keysNamed(namedIn(entry, when)).some((key) => known.has(key)) };
  }).sort((a, b) => Number(!!a.missed) - Number(!!b.missed) || Number(b.named) - Number(a.named));
  if (!read) return null;
  const { over, missed, named } = read;
  const no = missed
    ? missed.was === null ? t('rule.call.lacks', { path: missed.path }) : t('rule.call.differs', { path: missed.path, was: missed.was.slice(0, 80), is: missed.is.join(' / ') })
    : named ? '' : t('rule.call.noTask');
  return (
    <p role="status" className="m-0 mt-1 flex items-start gap-1.5 text-label">
      <Icon className={no ? 'mt-0.5 flex-none text-muted' : 'mt-0.5 flex-none text-ok'} name={no ? 'close' : 'check'} size={13} />
      <span className="min-w-0 break-words">{no || t(over ? 'rule.call.saysOver' : 'rule.call.fits')}</span>
    </p>
  );
}
