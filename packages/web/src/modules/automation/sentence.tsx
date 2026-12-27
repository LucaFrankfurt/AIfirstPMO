/** A rule as somebody would say it, on a screen: the three parts told apart by weight rather than by colour. */
import { sayParts, sayRule, type RuleDefinition } from '@kolibri/shared';
import { useI18n } from '../../kernel/i18n/i18n';
import { namesOf } from './mirror';

export function Sentence({ definition, name, className }: { definition: RuleDefinition; name: string; className?: string }) {
  const { t, locale } = useI18n();
  // Joined as the one line for everybody else is, so an assistant reads out the words that stand here.
  const said = sayParts(sayRule(definition, name, namesOf(definition), locale), locale);
  return (
    <span className={className}>
      <span className="text-soft">{t('rule.say.when')}</span> {said.when}
      {said.only && <>{', '}<span className="text-soft">{t('rule.say.onlyIf')}</span> {said.only}</>}
      {/* French puts a space before it, and one that does not break. */}
      {locale.startsWith('fr') ? '\u00a0: ' : ': '}{said.then || '…'}
    </span>
  );
}
