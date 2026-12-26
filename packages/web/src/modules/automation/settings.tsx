/**
 * Rules, buttons and templates, in one screen.
 *
 * Together because they are three answers to one wish — "it should be the same
 * every time" — and open to every member, because the people who know what a
 * project needs are the people in it. What a rule says is said in words, what
 * it did is a log anybody can read, and what it said before is one press away.
 */
import { useState } from 'react';
import { definitionOf } from '@kolibri/shared';
import { useCanWrite, useRunsWorkspace, useSession } from '../../kernel/identity/session';
import { useT } from '../../kernel/i18n/i18n';
import { relativeTime } from '../../kernel/design-system/format';
import { useMinute } from '../../kernel/design-system/minute';
import { Button } from '../../kernel/design-system/ui/button';
import { Empty } from '../../kernel/design-system/ui/empty';
import { Icon } from '../../kernel/design-system/ui/icon';
import { MenuButton } from '../../kernel/design-system/ui/menu-button';
import { SectionHeading } from '../../kernel/design-system/ui/section';
import { useAction, useToast } from '../../kernel/design-system/ui/toast';
import { byId } from '../../kernel/sync/store';
import { usePeople } from '../../kernel/identity/session';
import { GuideHint } from '../guide/hint';
import { flush } from '../../kernel/sync/sync';
import { useQuery } from '../../kernel/sync/store';
import { openRule } from './host-events';
import { rulesIn } from './mirror';
import { LogSheet, useAnswer } from './log';
import { backText } from './paused';
import { adoptRules, deletedRules, restoreRule, unownedRules, workspaceRuns } from './requests';
import { RuleRows, useRules } from './rule-list';
import { SameRules } from './same-rules';
import { alreadyThere, startFrom, STARTERS, type Starter } from './starters';
import { Templates } from './templates';

const EMPTY = { v: 1 as const, if: [], then: [], options: {} };

/** "New", with the ones somebody can start from under it. */
export function NewRule({ projectId, names, button }: { projectId: string | null; /** What is there already. */ names: string[]; button?: boolean }) {
  const t = useT();
  const admin = useRunsWorkspace();
  const offered = STARTERS.filter((starter) => !!starter.button === !!button && (!starter.admin || admin) && !alreadyThere(starter, names, t));
  const blank = () => openRule({ seed: { project_id: projectId, definition: { ...EMPTY, when: button ? { on: 'button' } : { on: 'entered' } } } });
  const label = t(button ? 'rule.newButton' : 'rule.new');
  if (!offered.length) return <Button size="sm" onClick={blank}><Icon name="plus" size={13} /> {label}</Button>;
  const starters = offered.map((starter) => ({
    id: starter.id, label: t(starter.name), about: t(starter.hint), onSelect: () => openRule({ seed: startFrom(starter, projectId, t) }),
  }));
  return (
    <MenuButton
      size="sm" variant="secondary" align="end"
      items={[
        { id: 'blank', label: t('rule.blank'), onSelect: blank },
        // Each says in a line what it is for, and seven of those are taller than
        // what is left of the window under a button halfway down the settings.
        ...(starters.length > 4 ? [{ id: 'starters', label: t('rule.startFrom'), items: starters }]
          : starters.map((starter) => ({ ...starter, section: t('rule.startFrom') }))),
      ]}
    >
      <Icon name="plus" size={13} /> <span>{label}</span>
    </MenuButton>
  );
}

/** The starters laid out, for a list with nothing in it yet. */
export function Starters({ projectId, button }: { projectId: string | null; button?: boolean }) {
  const t = useT();
  const admin = useRunsWorkspace();
  const shown: Starter[] = STARTERS.filter((starter) => !!starter.button === !!button && (!starter.admin || admin));
  return (
    <div className="rule-starters">
      {shown.map((starter) => (
        <button type="button" className="rule-starter" key={starter.id} onClick={() => openRule({ seed: startFrom(starter, projectId, t) })}>
          <span className="block font-medium">{t(starter.name)}</span>
          <span className="block text-label text-soft">{t(starter.hint)}</span>
        </button>
      ))}
    </div>
  );
}

export function AutomationSettings() {
  const t = useT();
  const { workspaceId } = useSession();
  const canWrite = useCanWrite();
  const { rules, buttons } = useRules();
  const [log, setLog] = useState<'all' | 'problems' | null>(null);
  const [dropped, setDropped] = useState(0);
  // Of the ones for every project only: that one project has a rule of this name is no reason not to offer it to all.
  const names = [...rules, ...buttons].filter((rule) => !rule.project_id).map((rule) => rule.name);
  return (
    <>
      <p className="text-body text-muted">{t('rule.intro')}</p>
      <GuideHint to="automation" />
      <Unowned />
      <SameRules onChange={() => setDropped((now) => now + 1)} />
      <Trouble onOpen={() => setLog('problems')} />

      <div className="mb-2 mt-5 flex items-center gap-2">
        <SectionHeading tight className="mb-0">{t('rule.title')}</SectionHeading>
        <span className="min-w-0 flex-1" />
        <Button variant="ghost" size="sm" onClick={() => setLog('all')}>{t('rule.log.title')}</Button>
        {canWrite && <NewRule projectId={null} names={names} />}
      </div>
      <p className="mt-0 text-label text-muted">{t('rule.orderHint')}</p>
      {rules.length ? <RuleRows rules={rules} scoped /> : canWrite ? <Starters projectId={null} /> : <Empty icon="bolt" title={t('rule.empty')} />}

      <div className="mb-2 mt-6 flex items-center gap-2">
        <SectionHeading tight className="mb-0">{t('rule.buttons')}</SectionHeading>
        <span className="min-w-0 flex-1" />
        {canWrite && <NewRule projectId={null} names={names} button />}
      </div>
      <p className="mt-0 text-label text-muted">{t('rule.buttonsHint')}</p>
      {buttons.length > 0 && <RuleRows rules={buttons} scoped />}

      <Templates />
      <Deleted changed={dropped} />
      {log && (
        <LogSheet
          title={t(log === 'problems' ? 'rule.log.problems' : 'rule.log.title')} named
          ask={() => workspaceRuns(workspaceId, log === 'problems')} empty={t('rule.log.empty')} onClose={() => setLog(null)}
        />
      )}
    </>
  );
}

/** Something broke in the last week: said here, because the rule itself is silent about it. */
function Trouble({ onOpen }: { onOpen: () => void }) {
  const t = useT();
  const { workspaceId } = useSession();
  const { value: runs } = useAnswer(() => workspaceRuns(workspaceId, true), [workspaceId]);
  const lately = (runs ?? []).filter((run) => run.created_at > Date.now() - 7 * 86_400_000);
  if (!lately.length) return null;
  return (
    <div className="rule-note" role="status">
      <span className="min-w-0 flex-1">{t('rule.trouble', { count: new Set(lately.map((run) => run.automation_id)).size })}</span>
      <Button size="sm" onClick={onOpen}>{t('rule.troubleOpen')}</Button>
    </div>
  );
}

/** Rules from before anybody was recorded as their author, for an administrator to look over once. */
function Unowned() {
  const t = useT();
  const toast = useToast();
  const admin = useRunsWorkspace();
  const { workspaceId } = useSession();
  const { run, busy } = useAction();
  const { value: rows, again } = useAnswer(() => (admin ? unownedRules(workspaceId) : Promise.resolve([])), [workspaceId, admin]);
  if (!rows?.length) return null;
  return (
    <div className="rule-note" role="status">
      <span className="min-w-0 flex-1">{t('rule.unowned', { count: rows.length })}</span>
      <Button size="sm" disabled={busy} onClick={() => void run(async () => {
        await adoptRules(workspaceId);
        toast(t('rule.unownedDone', { count: rows.length }));
        again();
      })}>{t('rule.unownedKeep', { count: rows.length })}</Button>
    </div>
  );
}

function Deleted({ changed }: { /** Goes up when rules were deleted or brought back elsewhere on this screen. */ changed: number }) {
  useMinute(); // re-reads the ages below once a minute — `design-system/minute.ts`
  const t = useT();
  const toast = useToast();
  const people = usePeople();
  const { workspaceId } = useSession();
  const canWrite = useCanWrite();
  const { run, busy } = useAction();
  const [open, setOpen] = useState(false);
  // The deletion goes through the queue like any edit, so the queue goes first:
  // asked straight away, the server did not know yet and the list was empty.
  const left = useQuery(() => rulesIn({ workspace: workspaceId }).length, [workspaceId]);
  const { value: rows, again } = useAnswer(async () => {
    if (!open) return [];
    await flush().catch(() => undefined);
    return deletedRules(workspaceId);
  }, [workspaceId, open, left, changed]);
  if (!canWrite) return null;
  return (
    <div className="mt-6">
      <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={13} /> {t('rule.deletedTitle')}
      </Button>
      {open && rows && !rows.length && <p className="text-label text-muted">{t('rule.deletedNone')}</p>}
      {open && rows?.map((row) => (
        <div className="rule-run" key={row.id}>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-body">{row.name}</span>
            {/* Ten of one name are told apart by where they ran. */}
            <span className="block text-label text-soft">
              {[
                row.project_id ? byId('project', row.project_id)?.name : t('rule.everyProject'),
                t('rule.deletedBy', { name: (row.deleted_by && people.get(row.deleted_by)?.name) || t('rule.history.somebody'), when: relativeTime(row.deleted_at) }),
              ].filter(Boolean).join(' · ')}
            </span>
          </span>
          {row.version && definitionOf(row) && (
            <Button size="sm" disabled={busy} onClick={() => void run(async () => {
              toast(backText(await restoreRule(row.id, row.version!), t));
              again();
            })}>{t('rule.history.restore')}</Button>
          )}
        </div>
      ))}
    </div>
  );
}
