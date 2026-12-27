/**
 * The rules of a project, or of the whole workspace, with what each one says.
 *
 * In the order they run, because the order decides one thing: when two rules
 * would move the same task, the first one does.
 */
import { useRef, useState } from 'react';
import { needsAdmin, orderKey, type Automation, type RuleDefinition } from '@kolibri/shared';
import { remove, update } from '../../kernel/sync/mutations';
import { byId, useQuery } from '../../kernel/sync/store';
import { useCanWrite, usePeople, useRunsWorkspace, useSession } from '../../kernel/identity/session';
import { useT } from '../../kernel/i18n/i18n';
import { cn } from '../../kernel/design-system/cn';
import { Icon } from '../../kernel/design-system/ui/icon';
import { MenuButton } from '../../kernel/design-system/ui/menu-button';
import { Button } from '../../kernel/design-system/ui/button';
import { Sheet, useConfirm } from '../../kernel/design-system/ui/sheet';
import { useAction, useToast } from '../../kernel/design-system/ui/toast';
import { openRule } from './host-events';
import { HistorySheet, LogSheet } from './log';
import { useMayEdit } from './use-may-edit';
import { byTheClock, lackingHere, readRule, rulesIn } from './mirror';
import { pausedText, reasonShown } from './paused';
import { ruleRuns, saveRule, tryRule } from './requests';
import { Sentence } from './sentence';

function Paused({ reason }: { reason: string }) {
  const { text, waits } = pausedText(reason, useT());
  return (
    <span className={cn('rule-paused text-label', waits ? 'flex items-start gap-1 text-accent' : 'block text-danger')}>
      {waits && <Icon name="sparkle" size={12} className="mt-1 flex-none" />} {text}
    </span>
  );
}

/** A rule for every project, in the settings of one that has no such column: it is on, and still not at work here. */
function Lacking({ definition, projectId }: { definition: RuleDefinition; projectId: string }) {
  const t = useT();
  const lacks = useQuery(() => lackingHere(definition, projectId), [definition, projectId]);
  if (!lacks) return null;
  return (
    <span className="flex items-start gap-1.5 text-label text-soft">
      <Icon name="alert" size={13} className="mt-0.5 flex-none text-warn" />
      <span className="min-w-0">{t(lacks.waits ? 'rule.here.waits' : 'rule.here.moves', { names: lacks.names.join(', ') })}</span>
    </span>
  );
}

interface Starting { rule: Automation; definition: RuleDefinition; count: number }

/**
 * A rule about time is switched on, and tasks fit it already: the builder's
 * question, asked by the switch as well. An assistant's draft is always
 * switched on here, and what was overdue by then was left out without a word.
 */
function Start({ start: { rule, definition, count }, onClose }: { start: Starting; onClose: () => void }) {
  const t = useT();
  const toast = useToast();
  const { workspaceId } = useSession();
  const { run, busy } = useAction();
  return (
    <Sheet
      title={rule.name} onClose={onClose}
      footer={(
        <>
          <Button disabled={busy} onClick={() => void run(async () => {
            await saveRule(workspaceId, rule.id, {
              name: rule.name, project_id: rule.project_id ?? null, definition, base: rule.saved_at ?? null, enabled: true, include_present: true,
            });
            toast(t('rule.savedOn'));
            onClose();
          })}>{t('rule.presentToo', { count })}</Button>
          <Button variant="primary" disabled={busy} onClick={() => { update('automation', rule.id, { enabled: 1 }); onClose(); }}>{t('rule.presentLater')}</Button>
        </>
      )}
    >
      <p className="m-0">{t('rule.present', { count })}</p>
    </Sheet>
  );
}

export function RuleRows({ rules, scoped, here }: {
  rules: Automation[];
  /** Say which project each belongs to. */
  scoped?: boolean;
  /** The one project they are looked at in, though they are for every project. */
  here?: string;
}) {
  const t = useT();
  const toast = useToast();
  const mayEdit = useMayEdit();
  const admin = useRunsWorkspace();
  const canWrite = useCanWrite();
  const people = usePeople();
  const { confirm, dialog } = useConfirm();
  const [log, setLog] = useState<Automation | null>(null);
  const [history, setHistory] = useState<Automation | null>(null);

  const { workspaceId } = useSession();
  const [start, setStart] = useState<Starting | null>(null);
  const asking = useRef(false);

  const turn = async (rule: Automation, definition: RuleDefinition | null) => {
    if (rule.enabled) return update('automation', rule.id, { enabled: 0 });
    // Something it needs is gone: switching it on would be refused, so its builder opens and says what. Saved there, it is on.
    if (rule.paused_reason?.startsWith('gone:')) return openRule({ ruleId: rule.id, switchOn: true });
    if (definition && byTheClock(definition.when)) {
      if (asking.current) return undefined;
      asking.current = true;
      // Without an answer it starts from now on, which is what the switch says by itself.
      const { present } = await tryRule(workspaceId, { id: rule.id, name: rule.name, project_id: rule.project_id ?? null, definition, base: rule.saved_at ?? null })
        .catch(() => ({ present: null })).finally(() => { asking.current = false; });
      if (present?.count) return setStart({ rule, definition, count: present.count });
    }
    return update('automation', rule.id, { enabled: 1 });
  };

  /** Why a switch does not answer, for whoever presses it: pale and dead, it only looked broken. */
  const whoMay = (rule: Automation): string => {
    const author = canWrite && rule.created_by ? people.get(rule.created_by)?.name : undefined;
    return !canWrite ? t('rule.switchGuest') : author ? t('rule.switchTheirs', { name: author }) : t('rule.switchAdmins');
  };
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
          // The server would refuse the switch; said here before somebody presses it.
          const held = !rule.enabled && !admin && !!definition && needsAdmin(definition);
          const reason = held ? 'rights' : reasonShown(rule);
          const locked = !editable ? whoMay(rule) : held ? t('rule.paused.rights') : undefined;
          return (
            <li className={`rule-row${rule.enabled ? '' : ' off'}`} key={rule.id}>
              <button
                className={`auto-switch${rule.enabled ? ' on' : ''}`} type="button" role="switch" aria-checked={!!rule.enabled}
                aria-label={t('rule.switch', { name: rule.name })} aria-disabled={!!locked || undefined} title={locked}
                onClick={() => (locked ? toast(locked) : void turn(rule, definition))}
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
                {reason && <Paused reason={reason} />}
                {here && !!rule.enabled && definition && <Lacking definition={definition} projectId={here} />}
              </button>
              {/* A guest reads what a rule says: its log, and a copy of it, the server would refuse. */}
              {canWrite && (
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
              )}
            </li>
          );
        })}
      </ul>
      {log && <LogSheet title={log.name} ask={() => ruleRuns(log.id)} empty={t('rule.log.empty')} onClose={() => setLog(null)} />}
      {history && <HistorySheet rule={history} onClose={() => setHistory(null)} />}
      {start && <Start start={start} onClose={() => setStart(null)} />}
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
