/**
 * Custom fields — the questions a project asks of its tasks.
 *
 * Two screens: the editor in project settings, and the answers on a task. A
 * field is one project's own, or shared with several projects, or asked in all
 * of them — the same three answers a cycle gives (KOL-15). A shared field is
 * one row: renaming it in one project renames it everywhere it is asked, and a
 * task moving between two projects that ask it keeps its answer as it is.
 */
import { useState } from 'react';
import {
  FIELD_KINDS, coversProject, emptyValue, fieldValueId, fieldsForTask, helpLines, orderKey, projectScope, readFieldValue,
  writeFieldValue, type Field, type FieldKind, type Task,
} from '@kolibri/shared';
import { ProjectScopeField, useScopeChoice, type ScopeChoice } from '../planning/scope-field';
import { useScopeTargets } from '../planning/parts';
import { useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { byId, list, useQuery } from '../../kernel/sync/store';
import { create, remove, update } from '../../kernel/sync/mutations';
import { useCanWrite, useMemberMap } from '../../kernel/identity/session';
import { Icon } from '../../kernel/design-system/ui/icon';
import { useConfirm } from '../../kernel/design-system/ui/sheet';
import { Button } from '../../kernel/design-system/ui/button';
import { buttonVariants } from '../../kernel/design-system/ui/button';
import { chipVariants } from '../../kernel/design-system/ui/chip';
import { Input, Select, Textarea, formField } from '../../kernel/design-system/ui/field';
import { InfoTip } from '../../kernel/design-system/ui/info-tip';
import { DateField } from '../../kernel/design-system/ui/date-field';

export const kindKey = (kind: string): TranslationKey => `field.kind.${kind}` as TranslationKey;

/**
 * The fields a project asks, in order, ignoring the archived ones.
 *
 * Its own and the ones it shares — `coversProject`, not `project_id`, since a
 * field may be asked in several projects or in all of them (KOL-15).
 */
export const useFields = (projectId: string | undefined) =>
  useQuery(
    () => list('field', (f) => coversProject(f, projectId) && !f.archived)
      .sort((a, b) => (a.sort_order < b.sort_order ? -1 : 1)),
    [projectId],
  );

/* ------------------------------------------------------------- the answers */

/** One task's answers, keyed by field. */
export const useValues = (taskId: string) =>
  useQuery(() => {
    const map = new Map<string, string | null>();
    for (const row of list('fieldValue', (v) => v.task_id === taskId)) map.set(row.field_id, row.value);
    return map;
  }, [taskId]);

/**
 * Write one answer.
 *
 * The row id is derived from the task and the field, so two devices answering
 * the same field while offline write the same row and merge, rather than
 * leaving two rows and a question.
 */
export function setFieldValue(task: Task, field: Field, value: unknown): void {
  const id = fieldValueId(task.id, field.id);
  const text = writeFieldValue(field.kind, value);
  const existing = byId('fieldValue', id);
  if (existing) update('fieldValue', id, { value: text });
  else if (text !== null) {
    create('fieldValue', {
      project_id: task.project_id, task_id: task.id, field_id: field.id, value: text,
    }, id);
  }
}

function FieldInput({ field, value, onChange }: { field: Field; value: unknown; onChange: (next: unknown) => void }) {
  const t = useT();
  const members = useMemberMap();
  const id = `cf-${field.id}`;

  switch (field.kind) {
    case 'long_text':
      return (
        <Textarea id={id} rows={3} value={String(value ?? '')}
          onChange={(event) => onChange(event.target.value)} />
      );
    case 'number':
      return (
        <Input id={id} type="number" style={{ width: 120 }} value={value === null ? '' : String(value)}
          onChange={(event) => onChange(event.target.value === '' ? null : Number(event.target.value))} />
      );
    case 'date':
      return <DateField label={field.name} value={(value as string) || null} onChange={(next) => onChange(next ?? '')} />;
    case 'checkbox':
      return (
        <input id={id} type="checkbox" checked={!!value} onChange={(event) => onChange(event.target.checked)} />
      );
    case 'url':
      return (
        <div className="flex items-center gap-1.5">
          <Input className="flex-1 min-w-0" id={id} type="url" placeholder="https://" value={String(value ?? '')}
            onChange={(event) => onChange(event.target.value)} />
          {!!value && (
            <a className={buttonVariants({ variant: 'ghost', size: 'iconSm' })} href={String(value)} target="_blank" rel="noreferrer noopener"
              aria-label={t('field.open')} title={t('field.open')}>
              <Icon name="link" size={13} />
            </a>
          )}
        </div>
      );
    case 'select':
      return (
        <Select id={id} value={String(value ?? '')} onChange={(event) => onChange(event.target.value)}>
          <option value="">{t('field.noValue')}</option>
          {field.options.map((option) => <option key={option} value={option}>{option}</option>)}
        </Select>
      );
    case 'multi_select': {
      const chosen = (value as string[]) ?? [];
      return (
        <div className="flex items-center flex-wrap gap-[5px]">
          {field.options.map((option) => (
            <button
              key={option} type="button"
              className={chipVariants({ tone: chosen.includes(option) ? 'on' : 'default', interactive: true })}
              aria-pressed={chosen.includes(option)}
              onClick={() => onChange(chosen.includes(option) ? chosen.filter((o) => o !== option) : [...chosen, option])}
            >
              {option}
            </button>
          ))}
          {!field.options.length && <span className="text-muted text-label">{t('field.noOptions')}</span>}
        </div>
      );
    }
    case 'person':
      return (
        <Select id={id} value={String(value ?? '')} onChange={(event) => onChange(event.target.value)}>
          <option value="">{t('common.nobody')}</option>
          {[...members.values()].map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
        </Select>
      );
    default:
      return (
        <Input id={id} value={String(value ?? '')} onChange={(event) => onChange(event.target.value)} />
      );
  }
}

/**
 * A field's help, inside its "i": one line per step when it is a list.
 *
 * A list rather than lines of text, so a screen reader says how many steps
 * there are before reading them.
 */
function HelpText({ help }: { help: string }) {
  const lines = helpLines(help);
  if (lines.length < 2) return <>{help}</>;
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {lines.map((line, at) => <li key={at}>{line}</li>)}
    </ul>
  );
}

/** The custom fields on a task — only the ones its type asks for. */
export function TaskFields({ task }: { task: Task }) {
  const t = useT();
  const canWrite = useCanWrite();
  const all = useFields(task.project_id);
  const values = useValues(task.id);
  const fields = fieldsForTask(all);
  if (!fields.length) return null;

  return (
    <section className="mb-[18px]">
      <strong className="text-body" style={{ display: 'block', marginBottom: 8 }}>{t('field.sectionTitle')}</strong>
      <div className="field-grid">
        {fields.map((field) => {
          const value = readFieldValue(field.kind, values.get(field.id));
          const empty = field.kind === 'multi_select'
            ? !(value as string[]).length
            : value === '' || value === null || value === false;
          return (
            <div className={formField} key={field.id} style={{ marginBottom: 0 }}>
              {/* The help sits behind an "i" beside the name, not under the
                  control: written once per field and long enough to define a
                  whole scale, it was pushing the rest of the task off screen.
                  Beside the label rather than inside it — a button inside a
                  <label> would be read as part of the control's name. */}
              <div className="flex min-w-0 items-center gap-1">
                <label htmlFor={`cf-${field.id}`}>
                  {field.name}
                  {/* A prompt, not a gate: the task saves either way. */}
                  {!!field.required && empty && <span className="text-muted ms-[5px]">{t('field.wanted')}</span>}
                </label>
                {field.help && <InfoTip label={t('field.helpFor', { name: field.name })}><HelpText help={field.help} /></InfoTip>}
              </div>
              {canWrite
                ? <FieldInput field={field} value={value} onChange={(next) => setFieldValue(task, field, next)} />
                : <span>{field.kind === 'checkbox' ? (value ? '✓' : '—') : String(value || '—')}</span>}
            </div>
          );
        })}
      </div>
    </section>
  );
}

/* -------------------------------------------------------------- the editor */

/**
 * Which projects ask a field.
 *
 * Written as it is chosen, like everything else in this editor, rather than
 * behind a Save — except "chosen projects" with none ticked, which is the one
 * choice that is not an answer and is left unsaved until it is one.
 *
 * What a narrower choice leaves behind is said before it is made: tasks in
 * the projects dropped keep their answers, but no screen there asks the field
 * any more, so nobody would see them.
 */
function FieldScope({ field, projectId }: { field: Field; projectId: string }) {
  const t = useT();
  const projects = useScopeTargets();
  const choice = useScopeChoice(field, projectId);
  const listed = (choice.settled.projects ?? []).join(',');
  const stranded = useQuery(
    () => list('fieldValue', (row) => row.field_id === field.id && !!row.value && !coversProject(choice.settled, row.project_id))
      .map((row) => byId('task', row.task_id))
      .filter((task): task is Task => !!task),
    [field.id, choice.settled.project_id, listed],
  );

  const save = (scope: ScopeChoice, picked: string[]) => {
    choice.setScope(scope);
    choice.setPicked(picked);
    if (scope === 'some' && !picked.length) return;
    update('field', field.id, projectScope(
      scope === 'this' ? { project: projectId } : scope === 'all' ? {} : { projects: picked },
    ));
  };

  return (
    <ProjectScopeField
      id={`scope-${field.id}`}
      scope={choice.scope} onScope={(next) => save(next, choice.picked)}
      picked={choice.picked} onPicked={(next) => save(choice.scope, next)}
      projects={projects}
      stranded={stranded}
      labels={{
        legend: t('field.scope'),
        this: t('field.scopeThis'), some: t('field.scopeSome'), all: t('field.scopeAll'),
        thisHint: t('field.scopeThisHint'), someHint: t('field.scopeSomeHint'), allHint: t('field.scopeAllHint'),
        pickOne: t('field.scopePickOne'),
        strandTitle: t('field.scopeStrandTitle', { count: stranded.length }),
        strandMore: t('field.scopeStrandMore', { count: stranded.length - 12 }),
        strandHint: t('field.scopeStrandHint'),
      }}
    />
  );
}

/** How many projects a field is asked in — none means every one. */
const sharedWith = (field: Field): number => (field.projects ?? []).length || (field.project_id ? 1 : 0);

export function ProjectFields({ projectId }: { projectId: string }) {
  const t = useT();
  const fields = useFields(projectId);
  const [open, setOpen] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();

  return (
    <>
      <p className="text-label text-muted mb-2">{t('field.settingsHint')}</p>

      {fields.map((field) => (
        <div key={field.id} className="stack-card">
          {/* The name first, on a line of its own once the row is too narrow
              for all of it: at 340px the kind, the chevron and the bin took
              everything and left the name 14px to be typed into
              (`check:responsive`). The three wrap as one group, so a field's
              controls never end up split across two lines. */}
          <div className="flex flex-wrap items-center gap-2">
            <Input
              className="min-w-[10rem] flex-1" value={field.name} aria-label={t('field.name')}
              onChange={(event) => update('field', field.id, { name: event.target.value })}
            />
            <div className="flex items-center gap-2">
              <Select style={{ width: 150 }} value={field.kind} aria-label={t('field.kind')}
                onChange={(event) => update('field', field.id, { kind: event.target.value as FieldKind })}
              >
                {FIELD_KINDS.map((kind) => <option key={kind} value={kind}>{t(kindKey(kind))}</option>)}
              </Select>
              <Button variant="ghost" size="iconSm" aria-expanded={open === field.id} aria-label={t('field.options')}
                onClick={() => setOpen(open === field.id ? null : field.id)}
              >
                <Icon name={open === field.id ? 'chevronDown' : 'chevronRight'} size={14} />
              </Button>
              <Button variant="ghost" size="iconSm" aria-label={t('field.remove')} title={t('field.remove')}
                onClick={async () => {
                  // A shared field is one row, so removing it removes it from
                  // every project that asks it — said before, not discovered
                  // after. Taking it out of this project alone is the scope's job.
                  const shared = sharedWith(field);
                  const message = shared === 1
                    ? t('field.removeConfirm', { name: field.name })
                    : shared === 0
                      ? t('field.removeConfirmAll', { name: field.name })
                      : t('field.removeConfirmShared', { name: field.name, count: shared });
                  if (await confirm(message, t('action.remove'))) remove('field', field.id);
                }}
              >
                <Icon name="trash" size={13} />
              </Button>
            </div>
          </div>

          {/* Said on the row, closed or open, because a rename here renames
              it in every project that asks it. */}
          {sharedWith(field) !== 1 && open !== field.id && (
            <span className="text-label text-muted mt-1.5" style={{ display: 'block' }}>
              {sharedWith(field) === 0 ? t('field.sharedAll') : t('field.sharedSome', { count: sharedWith(field) })}
            </span>
          )}

          {open === field.id && (
            <div className="mt-2.5">
              <FieldScope field={field} projectId={projectId} />

              {(field.kind === 'select' || field.kind === 'multi_select') && (
                <div className={formField}>
                  <label htmlFor={`opt-${field.id}`}>{t('field.choices')}</label>
                  <Input
                    id={`opt-${field.id}`} value={field.options.join(', ')}
                    placeholder={t('field.choicesPlaceholder')}
                    onChange={(event) => update('field', field.id, {
                      options: event.target.value.split(',').map((o) => o.trim()).filter(Boolean),
                    })}
                  />
                </div>
              )}

              {/* A box that takes line breaks: help is often a scale, one
                  step per line, and a one-line input made people write it
                  with ` | ` between the steps instead (`helpLines`). */}
              <div className={formField}>
                <label htmlFor={`help-${field.id}`}>{t('field.help')}</label>
                <Textarea
                  id={`help-${field.id}`} rows={3} value={field.help ?? ''}
                  onChange={(event) => update('field', field.id, { help: event.target.value || null })}
                />
              </div>

              <label className="flex items-center gap-2 text-body" style={{ gap: 7 }}>
                <input
                  type="checkbox" checked={!!field.required}
                  onChange={(event) => update('field', field.id, { required: event.target.checked ? 1 : 0 })}
                />
                {t('field.required')}
              </label>
              <span className="text-label text-muted mb-2" style={{ display: 'block' }}>{t('field.requiredHint')}</span>

              <label className="flex items-center gap-2 text-body" style={{ gap: 7 }}>
                <input
                  type="checkbox" checked={!!field.show_in_table}
                  onChange={(event) => update('field', field.id, { show_in_table: event.target.checked ? 1 : 0 })}
                />
                {t('field.showInTable')}
              </label>
            </div>
          )}
        </div>
      ))}

      <Button size="sm" className="mt-2"
        onClick={() => {
          const id = create('field', {
            project_id: projectId,
            name: t('field.newName'),
            kind: 'text' as FieldKind,
            options: [],
            help: null,
            required: 0,
            show_in_table: 0,
            archived: 0,
            sort_order: orderKey(fields[fields.length - 1]?.sort_order ?? null, null),
          });
          setOpen(id);
        }}
      >
        <Icon name="plus" size={14} /> {t('field.add')}
      </Button>
      {dialog}
    </>
  );
}

/** What a field's answer looks like in one line — used by the table view. */
export function fieldCell(kind: FieldKind, raw: string | null | undefined, people: Map<string, string>): string {
  const value = readFieldValue(kind, raw);
  if (kind === 'checkbox') return value ? '✓' : '';
  if (kind === 'multi_select') return (value as string[]).join(', ');
  if (kind === 'person') return people.get(String(value)) ?? '';
  if (value === null || value === undefined) return '';
  return String(value);
}

export { emptyValue };
