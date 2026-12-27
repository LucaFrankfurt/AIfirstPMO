/** Why a rule is off without anybody having switched it off, in one sentence. Its own file because the lists that show it are JSX, which the test runner does not load. */
import type { Translate, TranslationKey } from '../i18n/i18n';

/** The kinds that are about the rule itself rather than about something it names. */
const ITSELF: Record<string, TranslationKey> = {
  rights: 'rule.paused.rights', incomplete: 'rule.paused.incomplete', unreadable: 'rule.paused.unreadable', failed: 'rule.paused.failed',
};

export function whyOff(kind: string, name: string, t: Translate): string {
  if (ITSELF[kind]) return t(ITSELF[kind]);
  return name ? t('rule.paused.gone', { kind: t(`rule.thing.${kind}` as TranslationKey), name }) : t('rule.paused.hidden');
}
