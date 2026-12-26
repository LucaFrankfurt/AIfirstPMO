/**
 * Why a rule is off, when nobody switched it off: `paused_reason` in words.
 *
 * Two kinds of news in one field. Something broke, or an assistant wrote it
 * and it waits for somebody to read it, which is no trouble at all.
 */
import type { Automation } from '@kolibri/shared';
import type { Translate } from '../../kernel/i18n/i18n';
import { whyOff } from '../../kernel/design-system/why-off';

/** That a rule is back, and why it is off where something it needs has gone meanwhile. */
export const backText = (rule: Pick<Automation, 'name' | 'enabled' | 'paused_reason'>, t: Translate): string => (rule.enabled || !rule.paused_reason
  ? t('rule.history.restored', { name: rule.name }) : t('rule.history.restoredOff', { name: rule.name, why: pausedText(rule.paused_reason, t).text }));

export function pausedText(reason: string, t: Translate): { text: string; waits: boolean } {
  const [what, kind, ...name] = reason.split(':');
  if (what === 'drafted') return { text: t('rule.paused.drafted'), waits: true };
  if (what === 'redrafted') return { text: t('rule.paused.redrafted'), waits: true };
  if (what === 'same') return { text: t('rule.paused.same', { name: [kind, ...name].join(':') }), waits: false };
  return { text: what === 'gone' ? whyOff(kind, name.join(':'), t) : whyOff(what, '', t), waits: false };
}
