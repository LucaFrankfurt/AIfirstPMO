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
 * Read over the network — it is a setting of the workspace, not a row the
 * mirror keeps — and remembered on the device as the server last said it, so
 * the roadmap still says what the rule is on a train. The first version said
 * nothing offline, which read as "there is no rule" to exactly the person
 * wondering where a product went. A remembered rule can be out of date; it is
 * never acted on here — the server is what applies it — and the next answer
 * replaces it. A change made offline waits in `rule-queue.ts` and goes with
 * the next good sync; the line says it is waiting until then.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { AUTO_HIDE_DAYS } from '@kolibri/shared';
import { api, isOffline } from '../../kernel/sync/api';
import { now } from '../../kernel/sync/clock';
import { useMemberMap, useRunsWorkspace, useSession } from '../../kernel/identity/session';
import { useT } from '../../kernel/i18n/i18n';
import { Button } from '../../kernel/design-system/ui/button';
import { Select, formField } from '../../kernel/design-system/ui/field';
import { Sheet } from '../../kernel/design-system/ui/sheet';
import { useToast } from '../../kernel/design-system/ui/toast';
import { noticeWarn } from '../../kernel/design-system/ui/notice';
import { shortDate } from '../../kernel/design-system/format';
import {
  forgetOutcome, lastOutcome, onRuleChange, pendingRule, queueRule, rememberedRule, rememberRule, sendRule,
  type Rule,
} from './rule-queue';

/** A number that moves whenever the queue does, so the line re-reads it. */
let version = 0;
const bump = () => { version += 1; };
onRuleChange(bump);
const useQueueVersion = (): number => useSyncExternalStore(
  (listener) => onRuleChange(() => listener()),
  () => version,
);

/** The rule as the server last said it — remembered, then asked again — or undefined while nobody knows. */
function useRule(): Rule | undefined {
  const { workspaceId } = useSession();
  useQueueVersion();
  useEffect(() => {
    if (!workspaceId) return undefined;
    let live = true;
    api.get<Rule>(`/api/workspaces/${workspaceId}/roadmap-rule`)
      .then((found) => { if (live) rememberRule(workspaceId, found); bump(); })
      // Unreachable is not "no rule": what was remembered stays on screen.
      .catch(() => undefined);
    return () => { live = false; };
  }, [workspaceId]);
  return workspaceId ? rememberedRule(workspaceId) : undefined;
}

/**
 * The line under the board: what the rule is, and — for whoever runs the
 * workspace — the way to change it. Nothing at all for a member while the rule
 * is off or unknown: a line saying "off" is only worth reading to somebody who
 * could turn it on.
 *
 * A change still waiting for the connection is shown as the rule, marked as
 * waiting, because it is what this person decided; and a change the server did
 * not take is said once, beside what stands instead, until they dismiss it.
 */
export function RoadmapRule() {
  const t = useT();
  const runs = useRunsWorkspace();
  const { workspaceId } = useSession();
  const rule = useRule();
  const [open, setOpen] = useState(false);
  const pending = workspaceId ? pendingRule(workspaceId) : undefined;
  const outcome = workspaceId ? lastOutcome(workspaceId) : undefined;
  if (!rule && !pending) return null;
  const days = pending ? pending.hide_available_after_days : rule!.hide_available_after_days;
  const said = days ? t('roadmap.ruleOn', { days: String(days) }) : t('roadmap.ruleOff');
  const notice = outcome && (
    <p className={noticeWarn}>
      {outcome.kind === 'overruled' ? t('roadmap.ruleOverruled') : t('roadmap.ruleRefused', { reason: outcome.reason })}
      {' '}
      <Button size="sm" variant="ghost" onClick={() => workspaceId && forgetOutcome(workspaceId)}>{t('action.close')}</Button>
    </p>
  );
  if (!runs) return days ? <p className="text-label text-muted">{said}</p> : null;
  // The rule as text that wraps, and a short button beside it. The sentence
  // was the button at first, and a button does not wrap: on a phone it pushed
  // the whole roadmap 47 pixels sideways.
  return (
    <div className="grid gap-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-label text-muted">
          {said}
          {pending && <> · {t('roadmap.rulePending')}</>}
        </span>
        <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>{t(days ? 'roadmap.ruleChange' : 'roadmap.ruleSetUp')}</Button>
      </div>
      {notice}
      {open && (
        <RuleSheet
          rule={pending ? { ...rule, hide_available_after_days: pending.hide_available_after_days } : rule ?? { hide_available_after_days: null }}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

function RuleSheet({ rule, onClose }: { rule: Rule; onClose: () => void }) {
  const t = useT();
  const toast = useToast();
  const members = useMemberMap();
  const { workspaceId } = useSession();
  const [days, setDays] = useState<number | null>(rule.hide_available_after_days);
  const [saving, setSaving] = useState(false);
  // A value somebody set over the API that the list does not offer is still
  // shown as itself, rather than as the nearest choice it is not.
  const choices = [...new Set([...AUTO_HIDE_DAYS, ...(days ? [days] : [])])].sort((a, b) => a - b);
  const decidedBy = rule.decided_by ? members.get(rule.decided_by)?.name : undefined;

  const save = () => {
    setSaving(true);
    sendRule(workspaceId, { hide_available_after_days: days, decided_at: now() })
      .then((sent) => {
        if ('overruled' in sent) toast(t('roadmap.ruleOverruled'));
        else toast(sent.hidden ? t('roadmap.ruleSavedHidden', { count: sent.hidden }) : t('roadmap.ruleSaved'));
        onClose();
      })
      .catch((error: unknown) => {
        // No connection is not a refusal: the decision is kept with the
        // moment it was made and goes when the sync layer next gets through.
        if (isOffline(error)) {
          queueRule(workspaceId, days);
          toast(t('roadmap.ruleQueued'));
          onClose();
          return;
        }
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
      {rule.decided_at && (
        <p className="text-label text-muted">
          {decidedBy
            ? t('roadmap.ruleDecided', { name: decidedBy, date: shortDate(rule.decided_at) })
            : t('roadmap.ruleDecidedAt', { date: shortDate(rule.decided_at) })}
        </p>
      )}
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
