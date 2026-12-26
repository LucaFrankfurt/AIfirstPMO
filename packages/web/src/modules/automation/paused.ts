/**
 * Why a rule is off, when nobody switched it off: `paused_reason` in words.
 *
 * Two kinds of news in one field. Something broke, or an assistant wrote it
 * and it waits for somebody to read it, which is no trouble at all.
 */
import type { Translate, TranslationKey } from '../../kernel/i18n/i18n';

export function pausedText(reason: string, t: Translate): { text: string; waits: boolean } {
  const [what, kind, ...name] = reason.split(':');
  if (what === 'drafted') return { text: t('rule.paused.drafted'), waits: true };
  if (what === 'redrafted') return { text: t('rule.paused.redrafted'), waits: true };
  if (what === 'gone') return { text: t('rule.paused.gone', { kind: t(`rule.thing.${kind}` as TranslationKey), name: name.join(':') }), waits: false };
  return { text: t('rule.paused.failed'), waits: false };
}
