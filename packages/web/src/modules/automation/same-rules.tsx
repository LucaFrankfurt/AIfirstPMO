/**
 * "10 projects have the same rule. Replace them with one?"
 *
 * Each project used to start with a review rule of its own, and nobody wrote
 * ten rules. The sentence is for administrators, stands above the list, and
 * what it leads to is shown whole before anything happens: what the one rule
 * says, which projects it takes over from, and which it leaves out. The server
 * works all of that out, see `same.ts` there; it is asked again on the press.
 */
import { useState } from 'react';
import { useRunsWorkspace, useSession } from '../../kernel/identity/session';
import { useI18n } from '../../kernel/i18n/i18n';
import { Button } from '../../kernel/design-system/ui/button';
import { Sheet } from '../../kernel/design-system/ui/sheet';
import { useAction, useToast } from '../../kernel/design-system/ui/toast';
import { useAnswer } from './log';
import { replaceSame, sameRules, undoSame, type SameRules as Group } from './requests';
import { useRules } from './rule-list';
import { Sentence } from './sentence';

export function SameRules({ onChange }: { /** The list of deleted rules has other ones in it now. */ onChange: () => void }) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const admin = useRunsWorkspace();
  const { workspaceId } = useSession();
  const { rules } = useRules();
  const { run, busy } = useAction();
  const [open, setOpen] = useState<Group | null>(null);
  // Asked again when a rule comes, goes or says something else.
  const said = rules.map((rule) => `${rule.id}:${rule.saved_at ?? 0}:${rule.enabled}`).join();
  const { value: groups } = useAnswer(() => (admin ? sameRules(workspaceId) : Promise.resolve([])), [workspaceId, admin, said]);
  if (!groups?.length) return null;

  const replace = (group: Group) => run(async () => {
    const { rule, replaced } = await replaceSame(workspaceId, group.rules.map(({ id }) => id));
    setOpen(null);
    onChange();
    toast(t('rule.sameDone', { count: replaced.length }), {
      label: t('action.undo'),
      run: () => void run(async () => {
        const { back, off } = await undoSame(workspaceId, rule.id, replaced);
        onChange();
        toast(off.length ? t('rule.sameBackOff', { count: back, projects: new Intl.ListFormat(locale, { type: 'conjunction' }).format(off) }) : t('rule.sameBack', { count: back }));
      }),
    });
  });
  return (
    <>
      {groups.map((group) => (
        <div className="rule-note" role="status" key={group.rules[0].id}>
          <span className="min-w-0 flex-1 basis-56">{t('rule.same', { count: group.rules.length, name: group.name })}</span>
          <Button size="sm" onClick={() => setOpen(group)}>{t('rule.sameOpen')}</Button>
        </div>
      ))}
      {open && <Preview group={open} busy={busy} onClose={() => setOpen(null)} onReplace={() => void replace(open)} />}
    </>
  );
}

function Preview({ group, busy, onClose, onReplace }: { group: Group; busy: boolean; onClose: () => void; onReplace: () => void }) {
  const { t, locale } = useI18n();
  const names = (rows: { name: string }[]) => new Intl.ListFormat(locale, { type: 'conjunction' }).format(rows.map((row) => row.name));
  const count = group.rules.length;
  // The exceptions have a line of their own below, so the sentence is read without them.
  const { not: _not, ...first } = group.definition.if[0] ?? {};
  const said = group.except.length && group.definition.if.length === 1 && !Object.keys(first).length ? { ...group.definition, if: [] } : group.definition;
  return (
    <Sheet
      title={t('rule.sameTitle', { count })} onClose={onClose}
      footer={(
        <>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary" disabled={busy} onClick={onReplace}>{t('rule.sameRun', { count })}</Button>
        </>
      )}
    >
      <p className="mt-0 text-body">{t('rule.sameBecomes')}</p>
      <div className="rule-box">
        <span className="block break-words text-body font-medium">{group.name}</span>
        <Sentence className="block text-label text-soft" definition={said} name={group.name} />
      </div>
      <p className="mb-0 mt-4 text-label text-soft">{t('rule.sameProjects')}</p>
      <p className="m-0 break-words text-body">{names(group.rules.map(({ project }) => project))}</p>
      {group.except.length > 0 && (
        <>
          <p className="mb-0 mt-3 text-label text-soft">{t('rule.sameExcept')}</p>
          <p className="m-0 break-words text-body">{names(group.except)}</p>
        </>
      )}
      <p className="mb-0 mt-4 text-label text-muted">{t('rule.sameKeeps')}</p>
    </Sheet>
  );
}
