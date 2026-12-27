import type { HookResult } from '@kolibri/shared';
import type { Translate } from '../../kernel/i18n/i18n';

/** What came of one arrival, for the card's one line and for each line of the list. The counts are missing on older rows. */
export function arrivalWords(result: HookResult, t: Translate): string[] {
  const did = [
    result.linked ? t('hooks.arrivedLinked', { count: result.linked }) : '',
    result.closed ? t('hooks.arrivedClosed', { count: result.closed }) : '',
    result.held ? t('hooks.arrivedHeld', { count: result.held }) : '',
    result.kept ? t('hooks.arrivedKept', { count: result.kept }) : '',
    result.rules ? t('hooks.arrivedRules', { count: result.rules }) : '',
  ].filter(Boolean);
  if (did.length) return did;
  if (result.outcome === 'repeat') return [t('hooks.arrivedRepeat')];
  if (result.asked) return [t('hooks.arrivedAsked')];
  return [t(result.outcome === 'no-commits' ? 'hooks.arrivedNoCommits' : result.outcome === 'no-task' ? 'hooks.arrivedNoTask' : 'hooks.arrivedNothingNew')];
}
