/**
 * Copying a project, from the interface.
 *
 * The one place in the app that deliberately calls the server instead of
 * writing locally: a copy is a hundred rows that only make sense together, and
 * half of one arriving on another device would be worse than waiting.
 */
import { useState } from 'react';
import { api } from '../../kernel/sync/api';
import { useT } from '../../kernel/i18n/i18n';
import { byId, list, useQuery } from '../../kernel/sync/store';
import { pull } from '../../kernel/sync/sync';
import { useSession } from '../../kernel/identity/session';
import { Button } from '../../kernel/design-system/ui/button';
import { Input, Select, formField } from '../../kernel/design-system/ui/field';
import { Icon } from '../../kernel/design-system/ui/icon';
import { LeftOffSheet, type LeftOff } from '../../kernel/design-system/ui/left-off';
import { Sheet } from '../../kernel/design-system/ui/sheet';
import { useToast } from '../../kernel/design-system/ui/toast';

export function CopyProjectSheet({ projectId, onClose, onCopied }: {
  projectId: string;
  onClose: () => void;
  onCopied?: (id: string) => void;
}) {
  const t = useT();
  const toast = useToast();
  const { workspaceId } = useSession();
  const source = byId('project', projectId);
  const projects = useQuery(
    () => list('project', (p) => p.workspace_id === workspaceId && !p.archived && p.id !== projectId),
    [workspaceId, projectId],
  );

  const [name, setName] = useState(source ? `${source.name} (copy)` : '');
  const [key, setKey] = useState('');
  const [parentId, setParentId] = useState(source?.parent_id ?? '');
  const [include, setInclude] = useState({
    members: true, automations: true, views: true, pages: false, tasks: false, doneTasks: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /** The copy is made; some of its rules need a look. */
  const [made, setMade] = useState<{ id: string; off: LeftOff[] } | null>(null);

  const toggle = (field: keyof typeof include) => setInclude((current) => ({ ...current, [field]: !current[field] }));

  const leave = (id: string) => {
    onCopied?.(id);
    onClose();
  };

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const result = await api.post<{ project: { id: string }; counts: Record<string, number>; off?: LeftOff[] }>(
        `/api/workspaces/${workspaceId}/projects/${projectId}/copy`,
        { name, key: key.trim() || undefined, parentId: parentId || null, include },
      );
      // The copy was made on the server, so the local mirror has to catch up
      // before anything can navigate to it.
      await pull();
      const rows = Object.values(result.counts).reduce((sum, count) => sum + count, 0);
      toast(t('copy.done', { count: rows }));
      if (result.off?.length) setMade({ id: result.project.id, off: result.off });
      else leave(result.project.id);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : t('copy.failed'));
    } finally {
      setBusy(false);
    }
  }

  if (made) return <LeftOffSheet off={made.off} onClose={() => leave(made.id)} />;
  return (
    <Sheet title={t('copy.title')} onClose={onClose}>
      <form onSubmit={submit}>
        <p className="text-label text-muted mb-3">{t('copy.hint')}</p>
        {error && <div className="error mb-2.5">{error}</div>}

        <div className={formField}>
          <label htmlFor="copy-name">{t('copy.name')}</label>
          <Input id="copy-name" required value={name} autoFocus
            onChange={(event) => setName(event.target.value)} />
        </div>

        <div className={formField}>
          <label htmlFor="copy-key">{t('copy.key')}</label>
          <Input id="copy-key" value={key} maxLength={8} style={{ width: 140, textTransform: 'uppercase' }}
            onChange={(event) => setKey(event.target.value.toUpperCase())} />
          <span className="text-label text-muted">{t('copy.keyAuto')}</span>
        </div>

        <div className={formField}>
          <label htmlFor="copy-parent">{t('copy.parent')}</label>
          <Select id="copy-parent" value={parentId} onChange={(event) => setParentId(event.target.value)}>
            <option value="">{t('project.parentNone')}</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>{project.icon} {project.name}</option>
            ))}
          </Select>
        </div>

        <strong className="text-body" style={{ display: 'block', margin: '14px 0 6px' }}>{t('copy.include')}</strong>
        {([
          ['members', t('copy.members')],
          ['automations', t('copy.automations')],
          ['views', t('copy.views')],
          ['pages', t('copy.pages')],
          ['tasks', t('copy.tasks')],
        ] as const).map(([field, label]) => (
          <label className="flex items-center gap-2 text-body" key={field} style={{ gap: 8, padding: '4px 0' }}>
            <input type="checkbox" checked={include[field]} onChange={() => toggle(field)} />
            {label}
          </label>
        ))}
        {include.tasks && (
          <>
            <label className="flex items-center gap-2 text-body" style={{ padding: '4px 0 4px 24px' }}>
              <input type="checkbox" checked={include.doneTasks} onChange={() => toggle('doneTasks')} />
              {t('copy.doneTasks')}
            </label>
            <span className="text-label text-muted mt-1" style={{ display: 'block' }}>{t('copy.tasksHint')}</span>
          </>
        )}

        <Button variant="primary" size="lg" block type="submit" disabled={busy || !name.trim()} className="mt-4">
          {busy ? t('copy.working') : <><Icon name="copy" size={14} /> {t('copy.submit')}</>}
        </Button>
      </form>
    </Sheet>
  );
}
