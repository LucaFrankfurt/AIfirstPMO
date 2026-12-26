/**
 * The rules of a project, or of the whole workspace, with what each one says.
 *
 * In the order they run, because the order decides one thing: when two rules
 * would move the same task, the first one does.
 */
import { useState } from 'react';
import { orderKey, type Automation } from '@kolibri/shared';
import { remove, update } from '../../kernel/sync/mutations';
import { byId, useQuery } from '../../kernel/sync/store';
import { useCanWrite, useMe, useRunsWorkspace, useSession } from '../../kernel/identity/session';
import { useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { Icon } from '../../kernel/design-system/ui/icon';
import { MenuButton } from '../../kernel/design-system/ui/menu-button';
import { useConfirm } from '../../kernel/design-system/ui/sheet';
import { useToast } from '../../kernel/design-system/ui/toast';
import { openRule } from './host-events';
import { HistorySheet, LogSheet } from './log';
import { readRule, rulesIn } from './mirror';
import { ruleRuns } from './requests';
import { Sentence } from './sentence';

/** Mirrors `mayEditRule` on the server, which is the half that refuses. */
export function useMayEdit(): (rule: Automation) => boolean {
  const me = useMe();
  const admin = useRunsWorkspace();
  const canWrite = useCanWrite();
  return (rule) => canWrite && (admin || !!rule.project_id || (!!rule.created_by && rule.created_by === me));
}

/** Why a rule is off, when it was not a person who switched it off. */
function Paused({ reason }: { reason: string }) {
  const t = useT();
  const [what, kind, ...name] = reason.split(':');
  return (
    <span className="block text-label text-danger">
      {what === 'gone' ? t('rule.paused.gone', { kind: t(`rule.thing.${kind}` as TranslationKey), name: name.join(':') }) : t('rule.paused.failed')}
    </span>
  );
}

export function RuleRows({ rules, scoped }: { rules: Automation[]; /** Say which project each belongs to. */ scoped?: boolean }) {
  const t = useT();
  const toast = useToast();
  const mayEdit = useMayEdit();
  const { confirm, dialog } = useConfirm();
  const [log, setLog] = useState<Automation | null>(null);
  const [history, setHistory] = useState<Automation | null>(null);

  const drop = async (rule: Automation) => {
    if (!(await confirm(t('rule.deleteConfirm', { name: rule.name })))) return;
    remove('automation', rule.id);
    toast(t('rule.deleted', { name: rule.name }));
  };
  const shift = (index: number, by: number) => {
    const others = rules.filter((_, i) => i !== index);
    const at = index + by;
    update('automation', rules[index].id, { sort_order: orderKey(others[at - 1]?.sort_order ?? null, others[at]?.sort_order ?? null) });
  };
  return (
    <>
      <ul className="m-0 list-none p-0">
        {rules.map((rule, index) => {
          const definition = readRule(rule);
          const editable = mayEdit(rule);
          return (
            <li className={`rule-row${rule.enabled ? '' : ' off'}`} key={rule.id}>
              <button
                className={`auto-switch${rule.enabled ? ' on' : ''}`} type="button" role="switch" aria-checked={!!rule.enabled}
                aria-label={t('rule.switch', { name: rule.name })} disabled={!editable}
                // Something it needs is gone: switching it on would be refused, so its builder opens and says what.
                onClick={() => (!rule.enabled && rule.paused_reason?.startsWith('gone:') ? openRule({ ruleId: rule.id })
                  : update('automation', rule.id, { enabled: rule.enabled ? 0 : 1 }))}
              >
                <i />
              </button>
              <button type="button" className="rule-open" disabled={!editable || !definition} onClick={() => openRule({ ruleId: rule.id })}>
                <span className="block truncate text-body font-medium">
                  {definition?.when.on === 'button' && definition.when.icon ? `${definition.when.icon} ` : ''}{rule.name}
                </span>
                {definition
                  ? <Sentence className="block text-label text-soft" definition={definition} name={rule.name} />
                  : <span className="block text-label text-danger">{t('rule.unreadable')}</span>}
                {scoped && <span className="block text-caption text-muted">{rule.project_id ? byId('project', rule.project_id)?.name : t('rule.everyProject')}</span>}
                {!rule.enabled && rule.paused_reason && <Paused reason={rule.paused_reason} />}
              </button>
              <MenuButton
                size="iconSm" align="end" label={t('rule.more', { name: rule.name })}
                items={[
                  ...(editable && definition ? [{ id: 'edit', label: t('action.edit'), onSelect: () => openRule({ ruleId: rule.id }) }] : []),
                  { id: 'log', label: t('rule.log.title'), onSelect: () => setLog(rule) },
                  ...(editable ? [{ id: 'history', label: t('rule.history.menu'), onSelect: () => setHistory(rule) }] : []),
                  ...(definition ? [{
                    id: 'copy', label: t('rule.copy'),
                    onSelect: () => openRule({ seed: { name: t('rule.copyName', { name: rule.name }), project_id: rule.project_id, definition } }),
                  }] : []),
                  ...(editable && index > 0 ? [{ id: 'up', label: t('rule.moveUp'), onSelect: () => shift(index, -1) }] : []),
                  ...(editable && index < rules.length - 1 ? [{ id: 'down', label: t('rule.moveDown'), onSelect: () => shift(index, 1) }] : []),
                  ...(editable ? [{ id: 'delete', label: t('action.delete'), danger: true, onSelect: () => void drop(rule) }] : []),
                ]}
              >
                <Icon name="more" size={16} />
              </MenuButton>
            </li>
          );
        })}
      </ul>
      {log && <LogSheet title={log.name} ask={() => ruleRuns(log.id)} empty={t('rule.log.empty')} onClose={() => setLog(null)} />}
      {history && <HistorySheet rule={history} onClose={() => setHistory(null)} />}
      {dialog}
    </>
  );
}

/** Rules in this scope, buttons and automatic ones apart: they are looked for at different moments. */
export function useRules(project?: string | null): { rules: Automation[]; buttons: Automation[] } {
  const { workspaceId } = useSession();
  return useQuery(() => {
    const all = rulesIn({ workspace: workspaceId, project });
    const pressed = (row: Automation) => readRule(row)?.when.on === 'button';
    return { rules: all.filter((row) => !pressed(row)), buttons: all.filter(pressed) };
  }, [workspaceId, project]);
}
