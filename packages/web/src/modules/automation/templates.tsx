/**
 * Templates: a task, written once.
 *
 * A rule files one, *Use* files one by hand, and quick-add offers them — all
 * three through the same code on the server, so what somebody gets from the
 * button is what the rule makes.
 */
import { useState } from 'react';
import {
  labelApplies, PRIORITIES, TEMPLATE_KINDS, type Priority, type Template, type TemplateKind,
} from '@kolibri/shared';
import { MarkdownEditor } from '../pages/Markdown';
import { projectOf, projectsForTasks } from '../work/from-template';
import { api } from '../../kernel/sync/api';
import { byId, list, useQuery } from '../../kernel/sync/store';
import { create, remove, update } from '../../kernel/sync/mutations';
import { pull } from '../../kernel/sync/sync';
import { useProjectPeople } from '../../kernel/identity/project-people';
import { useCanWrite, useMe, useRunsWorkspace, useSession } from '../../kernel/identity/session';
import { priorityKey, useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { cn } from '../../kernel/design-system/cn';
import { Button } from '../../kernel/design-system/ui/button';
import { Empty } from '../../kernel/design-system/ui/empty';
import { EmojiPicker } from '../../kernel/design-system/ui/emoji-picker';
import { Input, Select, Textarea, checkRow, formField, formRow } from '../../kernel/design-system/ui/field';
import { Icon } from '../../kernel/design-system/ui/icon';
import { MenuButton } from '../../kernel/design-system/ui/menu-button';
import { SectionHeading } from '../../kernel/design-system/ui/section';
import { Sheet, useDirty } from '../../kernel/design-system/ui/sheet';
import { useConfirmUsed } from '../../kernel/design-system/ui/used-by';
import { useToast } from '../../kernel/design-system/ui/toast';
import { useMayEdit } from './use-may-edit';
import { Things } from './parts';

const KIND_KEY: Record<TemplateKind, TranslationKey> = {
  feedback: 'tpl.kindFeedback', review: 'tpl.kindReview', task: 'tpl.kindTask',
  bug: 'tpl.kindBug', checklist: 'tpl.kindChecklist',
};
const KIND_ICON: Record<TemplateKind, string> = {
  feedback: '🔍', review: '👀', task: '📋', bug: '🐞', checklist: '☑️',
};

export function Templates({ projectId }: { /** Only this project's and the workspace's; every one of them when left out. */ projectId?: string }) {
  const t = useT();
  const { workspaceId } = useSession();
  const canWrite = useCanWrite();
  const mayEdit = useMayEdit();
  const { ask, dialog } = useConfirmUsed({ me: useMe(), admin: useRunsWorkspace() });
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const templates = useQuery(
    () => list('template', (row) => row.workspace_id === workspaceId && !row.archived && (!projectId || !row.project_id || row.project_id === projectId)),
    [workspaceId, projectId],
  );
  return (
    <>
      <div className="mb-2 mt-5 flex items-center gap-2">
        <SectionHeading tight className="mb-0">{t('tpl.title')}</SectionHeading>
        <span className="min-w-0 flex-1" />
        {canWrite && <Button size="sm" onClick={() => setEditing('new')}><Icon name="plus" size={13} /> {t('tpl.new')}</Button>}
      </div>
      <p className="mt-0 text-label text-muted">{t('tpl.lead')}</p>
      {!templates.length && <Empty icon="agenda" title={t('tpl.empty')} hint={t('tpl.emptyHint')} guide="automation" />}
      {templates.map((template) => (
        <div className="auto-row" key={template.id}>
          <span className="auto-glyph">{template.icon ?? KIND_ICON[template.kind as TemplateKind] ?? '📋'}</span>
          <span className="min-w-0 flex-1">
            <span className="auto-name">{template.name}</span>
            <span className="auto-meta">
              {template.project_id ? byId('project', template.project_id)?.name ?? '—' : t('tpl.scopeWorkspace')} · {t(KIND_KEY[template.kind as TemplateKind] ?? 'tpl.kindTask')}
              {template.subtasks?.length ? ` · ${t('tpl.subtaskCount', { count: template.subtasks.length })}` : ''}
            </span>
          </span>
          {canWrite && <UseTemplateButton template={template} />}
          {mayEdit(template) && <Button variant="ghost" size="sm" onClick={() => setEditing(template.id)}>{t('action.edit')}</Button>}
        </div>
      ))}
      {editing && (
        <TemplateEditor
          templateId={editing === 'new' ? undefined : editing} projectId={projectId}
          onClose={() => setEditing(null)}
          onDelete={async (id, name) => {
            const own = byId('template', id)?.project_id ?? null;
            const others = list('template', (row) => row.workspace_id === workspaceId && row.id !== id && !row.archived && (!row.project_id || row.project_id === own));
            if (!(await ask('template', id, t('tpl.deleteConfirm', { name }), others))) return;
            remove('template', id);
            setEditing(null);
          }}
        />
      )}
      {dialog}
    </>
  );
}

/**
 * Files a real task from a template, the same way a rule would.
 *
 * A template for the whole workspace belongs to no project and a task always
 * does, so there the button asks which one before it files anything.
 */
function UseTemplateButton({ template }: { template: Template }) {
  const t = useT();
  const toast = useToast();
  const { workspaceId } = useSession();
  const [busy, setBusy] = useState(false);
  const home = useQuery(() => projectOf(template), [template]);
  const projects = useQuery(() => projectsForTasks(workspaceId), [workspaceId]);
  const use = async (projectId: string) => {
    setBusy(true);
    try {
      const task = await api.applyTemplate(template.id, { project_id: projectId });
      await pull();
      toast(t('tpl.used', { identifier: task.identifier }));
    } catch (error) {
      toast(error instanceof Error ? error.message : t('common.somethingWentWrong'));
    } finally {
      setBusy(false);
    }
  };
  if (home) return <Button variant="ghost" size="sm" disabled={busy} onClick={() => void use(home)}>{t('tpl.use')}</Button>;
  return (
    <MenuButton
      variant="ghost" size="sm" disabled={busy} search={projects.length > 8} empty={t('quickAdd.needProject')}
      items={projects.map((project) => ({
        id: project.id,
        section: t('tpl.useIn'),
        label: `${project.icon ?? ''} ${project.name}`.trim(),
        hint: project.key,
        onSelect: () => void use(project.id),
      }))}
    >
      {t('tpl.use')}
    </MenuButton>
  );
}

/* -------------------------------------------------------- template editor */

export function TemplateEditor({
  templateId, projectId, onClose, onDelete,
}: { templateId?: string; projectId?: string; onClose: () => void; onDelete: (id: string, name: string) => void }) {
  const t = useT();
  const { workspaceId } = useSession();
  const existing = useQuery(() => (templateId ? byId('template', templateId) : undefined), [templateId]);
  const projects = useQuery(
    () => list('project', (p) => p.workspace_id === workspaceId && !p.archived),
    [workspaceId],
  );

  const [form, setForm] = useState(() => ({
    name: existing?.name ?? '',
    kind: (existing?.kind ?? 'task') as TemplateKind,
    icon: existing?.icon ?? '',
    // Everywhere until somebody says otherwise, as with the rules and buttons beside it.
    project_id: (existing ? existing.project_id : projectId ?? null) as string | null,
    title: existing?.title ?? '',
    description: existing?.description ?? '',
    priority: (existing?.priority ?? 'none') as Priority,
    due_in_days: existing?.due_in_days ?? null,
    subtasks: (existing?.subtasks ?? []).join('\n'),
    as_subtasks: existing ? !!existing.as_subtasks : false,
    labels: existing?.labels ?? [],
    assignees: existing?.assignees ?? [],
    estimate: existing?.estimate ?? null,
    target_project_id: existing?.target_project_id ?? null,
  }));
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((f) => ({ ...f, [key]: value }));

  const dirty = useDirty(form);
  // Where it lands decides which labels it can wear, and who can have it.
  const lands = form.target_project_id ?? form.project_id;
  const { people, invite } = useProjectPeople(lands);
  const labels = useQuery(
    () => list('label', (row) => labelApplies(row, 'task') && (!row.project_id || row.project_id === lands)).sort((a, b) => a.name.localeCompare(b.name)),
    [lands],
  );

  const save = () => {
    const payload = {
      workspace_id: workspaceId,
      project_id: form.project_id,
      name: form.name.trim() || t('tpl.new'),
      kind: form.kind,
      icon: form.icon.trim() || KIND_ICON[form.kind],
      title: form.title.trim() || form.name.trim(),
      description: form.description.trim() || null,
      priority: form.priority,
      due_in_days: form.due_in_days,
      subtasks: form.subtasks.split('\n').map((line) => line.trim()).filter(Boolean),
      as_subtasks: form.as_subtasks ? 1 : 0,
      labels: form.labels,
      assignees: form.assignees,
      estimate: form.estimate,
      target_project_id: form.target_project_id,
    };
    if (templateId) update('template', templateId, payload);
    else create('template', payload);
    onClose();
  };

  return (
    <Sheet
      wide dirty={dirty}
      title={templateId ? t('tpl.edit') : t('tpl.new')}
      onClose={onClose}
      footer={
        <>
          {templateId && existing && (
            <Button variant="danger" onClick={() => onDelete(templateId, existing.name)}>
              {t('action.delete')}
            </Button>
          )}
          <span className="flex-1 min-w-0" />
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary" onClick={save} disabled={!form.name.trim()}>{t('action.save')}</Button>
        </>
      }
    >
      <div className={formField}>
        <label htmlFor="tpl-name">{t('common.name')}</label>
        <Input id="tpl-name" autoFocus value={form.name} onChange={(e) => set('name', e.target.value)} />
      </div>

      <div className="flex items-start gap-2.5">
        <div className={formField} style={{ width: 60 }}>
          <label htmlFor="tpl-icon">{t('project.icon')}</label>
          {/* The fallback is the one `save` will actually store for this kind,
              not a guess: a trigger showing 📋 for a template that becomes 🐞
              the moment it is saved is a small lie the form tells about itself. */}
          <EmojiPicker
            id="tpl-icon" value={form.icon} fallback={KIND_ICON[form.kind]}
            onChange={(next) => set('icon', next ?? '')}
          />
        </div>
        <div className={cn(formField, 'flex-1 min-w-0')}>
          <label htmlFor="tpl-kind">{t('tpl.kind')}</label>
          <Select id="tpl-kind" value={form.kind} onChange={(e) => set('kind', e.target.value as TemplateKind)}>
            {TEMPLATE_KINDS.map((kind) => <option key={kind} value={kind}>{t(KIND_KEY[kind])}</option>)}
          </Select>
        </div>
        <div className={cn(formField, 'flex-1 min-w-0')}>
          <label htmlFor="tpl-scope">{t('tpl.scope')}</label>
          <Select
            id="tpl-scope" value={form.project_id ?? ''}
            onChange={(e) => set('project_id', e.target.value || null)}
          >
            <option value="">{t('tpl.scopeWorkspace')}</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </div>
      </div>

      <div className={formField}>
        <label htmlFor="tpl-title">{t('tpl.taskTitle')}</label>
        <Input id="tpl-title" value={form.title} onChange={(e) => set('title', e.target.value)} />
        <span className="text-label text-muted">{t('tpl.placeholderHelp')}</span>
      </div>

      <div className={formField}>
        <label htmlFor="tpl-body">{t('tpl.body')}</label>
        <MarkdownEditor id="tpl-body" value={form.description} onChange={(value) => set('description', value)} minHeight={130} />
      </div>

      <div className={formRow}>
        <div className={cn(formField, 'flex-1 min-w-0')}>
          <label htmlFor="tpl-priority">{t('task.priority')}</label>
          <Select id="tpl-priority" value={form.priority} onChange={(e) => set('priority', e.target.value as Priority)}>
            {PRIORITIES.map((p) => <option key={p} value={p}>{t(priorityKey(p))}</option>)}
          </Select>
        </div>
        <div className={cn(formField, 'flex-1 min-w-0')}>
          <label htmlFor="tpl-due">{t('tpl.dueInDays')}</label>
          <Input
            id="tpl-due" type="number" min={0}
            value={form.due_in_days ?? ''}
            onChange={(e) => set('due_in_days', e.target.value === '' ? null : Number(e.target.value))}
          />
          <span className="text-label text-muted">{t('tpl.dueInDaysHint')}</span>
        </div>
      </div>

      <div className={formField}>
        <label htmlFor="tpl-subtasks">{t('tpl.subtasks')}</label>
        <Textarea
          id="tpl-subtasks" style={{ minHeight: 90 }}
          value={form.subtasks} onChange={(e) => set('subtasks', e.target.value)}
        />
        <span className="text-label text-muted">{t('tpl.subtasksHint')}</span>
        <label className={checkRow}>
          <span className="select-box"><input type="checkbox" checked={form.as_subtasks} onChange={(e) => set('as_subtasks', e.target.checked)} /></span>
          <span>{t('tpl.asSubtasks')}</span>
        </label>
      </div>

      <div className={formField}>
        <span className="text-label font-[550] text-soft">{t('task.labels')}</span>
        <Things ids={form.labels} onChange={(next) => set('labels', next)} label={t('rule.pickLabel')} missing={t('rule.kind.label')}
          options={labels.map((row) => ({ id: row.id, label: row.name }))} />
      </div>
      <div className={formField}>
        <span className="text-label font-[550] text-soft">{t('tpl.people')}</span>
        <Things ids={form.assignees} onChange={(next) => set('assignees', next)} label={t('rule.pickPeople')} missing={(id) => byId('user', id)?.name ?? t('rule.kind.user')}
          options={people.map((person) => ({ id: person.id, label: person.name }))} more={invite} />
        <span className="text-label text-muted">{t('tpl.peopleHint')}</span>
      </div>
      <div className={formRow}>
        <div className={cn(formField, 'min-w-0 flex-1')}>
          <label htmlFor="tpl-estimate">{t('task.estimate')}</label>
          <Input id="tpl-estimate" type="number" min={0} value={form.estimate ?? ''} onChange={(e) => set('estimate', e.target.value === '' ? null : Number(e.target.value))} />
        </div>
        <div className={cn(formField, 'min-w-0 flex-1')}>
          <label htmlFor="tpl-target">{t('tpl.target')}</label>
          <Select id="tpl-target" value={form.target_project_id ?? ''} onChange={(e) => set('target_project_id', e.target.value || null)}>
            <option value="">{t('tpl.targetSame')}</option>
            {projects.filter((p) => !p.is_container).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </div>
      </div>
    </Sheet>
  );
}
