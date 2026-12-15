/**
 * The roadmap's one setting, on the roadmap: how long "available" lasts before
 * a product counts as done and leaves it on its own.
 *
 * On the screen it acts on rather than in the workspace settings, because the
 * question it answers — "where did that product go?" — is asked here. Everybody
 * reads the rule as a line under the board; whoever runs the workspace gets a
 * button that opens it. The server applies a change at once and says how many
 * it took off, so the person who set it sees the board change rather than
 * waiting for the next hourly pass.
 *
 * Read over the network, not from the device's copy: it is a setting of the
 * workspace, not a row, and a device that is offline simply does not say what
 * the rule is. That is honest — it does not know — and it never acts on it;
 * the server does.
 */
import { useEffect, useState } from 'react';
import { AUTO_HIDE_DAYS } from '@kolibri/shared';
import { api } from '../../kernel/sync/api';
import { useRunsWorkspace, useSession } from '../../kernel/identity/session';
import { useT } from '../../kernel/i18n/i18n';
import { Button } from '../../kernel/design-system/ui/button';
import { Select, formField } from '../../kernel/design-system/ui/field';
import { Sheet } from '../../kernel/design-system/ui/sheet';
import { useToast } from '../../kernel/design-system/ui/toast';

interface Rule { hide_available_after_days: number | null }

/** The rule as the server last said it, or undefined while nobody knows. */
function useRule(): [Rule | undefined, (rule: Rule) => void] {
  const { workspaceId } = useSession();
  const [rule, setRule] = useState<Rule | undefined>(undefined);
  useEffect(() => {
    let live = true;
    if (!workspaceId) return undefined;
    api.get<Rule>(`/api/workspaces/${workspaceId}/roadmap-rule`)
      .then((found) => { if (live) setRule(found); })
      .catch(() => { if (live) setRule(undefined); });
    return () => { live = false; };
  }, [workspaceId]);
  return [rule, setRule];
}

/**
 * The line under the board: what the rule is, and — for whoever runs the
 * workspace — the way to change it. Nothing at all for a member while the rule
 * is off or unknown: a line saying "off" is only worth reading to somebody who
 * could turn it on.
 */
export function RoadmapRule() {
  const t = useT();
  const runs = useRunsWorkspace();
  const [rule, setRule] = useRule();
  const [open, setOpen] = useState(false);
  if (!rule) return null;
  const days = rule.hide_available_after_days;
  const said = days ? t('roadmap.ruleOn', { days: String(days) }) : t('roadmap.ruleOff');
  if (!runs) return days ? <p className="text-label text-muted">{said}</p> : null;
  // The rule as text that wraps, and a short button beside it. The sentence
  // was the button at first, and a button does not wrap: on a phone it pushed
  // the whole roadmap 47 pixels sideways.
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="text-label text-muted">{said}</span>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>{t(days ? 'roadmap.ruleChange' : 'roadmap.ruleSetUp')}</Button>
      {open && <RuleSheet rule={rule} onSaved={setRule} onClose={() => setOpen(false)} />}
    </div>
  );
}

function RuleSheet({ rule, onSaved, onClose }: { rule: Rule; onSaved: (rule: Rule) => void; onClose: () => void }) {
  const t = useT();
  const toast = useToast();
  const { workspaceId } = useSession();
  const [days, setDays] = useState<number | null>(rule.hide_available_after_days);
  const [saving, setSaving] = useState(false);
  // A value somebody set over the API that the list does not offer is still
  // shown as itself, rather than as the nearest choice it is not.
  const choices = [...new Set([...AUTO_HIDE_DAYS, ...(days ? [days] : [])])].sort((a, b) => a - b);

  const save = () => {
    setSaving(true);
    api.patch<Rule & { hidden_now: number }>(`/api/workspaces/${workspaceId}/roadmap-rule`, { hide_available_after_days: days })
      .then((saved) => {
        onSaved({ hide_available_after_days: saved.hide_available_after_days });
        toast(saved.hidden_now ? t('roadmap.ruleSavedHidden', { count: saved.hidden_now }) : t('roadmap.ruleSaved'));
        onClose();
      })
      .catch((error: unknown) => {
        setSaving(false);
        toast(error instanceof Error ? error.message : t('common.somethingWentWrong'));
      });
  };

  return (
    <Sheet
      title={t('roadmap.ruleTitle')}
      onClose={onClose}
      footer={<Button variant="primary" disabled={saving} onClick={save}>{t('action.save')}</Button>}
    >
      <p className="text-label text-muted">{t('roadmap.ruleHint')}</p>
      <div className={formField}>
        <label htmlFor="rm-rule-days">{t('roadmap.ruleAfter')}</label>
        <Select
          id="rm-rule-days"
          value={days ? String(days) : ''}
          onChange={(event) => setDays(event.target.value ? Number(event.target.value) : null)}
        >
          <option value="">{t('roadmap.ruleNever')}</option>
          {choices.map((each) => <option key={each} value={String(each)}>{t('roadmap.ruleDays', { days: String(each) })}</option>)}
        </Select>
      </div>
    </Sheet>
  );
}
