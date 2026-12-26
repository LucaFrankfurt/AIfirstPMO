/** A rule as somebody would say it, on a screen: the three parts told apart by weight rather than by colour. */
import { sayRule, type RuleDefinition } from '@kolibri/shared';
import { useI18n } from '../../kernel/i18n/i18n';
import { namesOf } from './mirror';

export function Sentence({ definition, name, className }: { definition: RuleDefinition; name: string; className?: string }) {
  const { t, locale } = useI18n();
  const said = sayRule(definition, name, namesOf(definition), locale);
  return (
    <span className={className}>
      <span className="text-soft">{t('rule.say.when')}</span> {said.when}
      {said.only.length > 0 && (
        <>
          {', '}<span className="text-soft">{t('rule.say.onlyIf')}</span>{' '}
          {said.only.map((group) => group.join(` ${t('rule.say.and')} `)).join(` ${t('rule.say.or')} `)}
        </>
      )}
      {/* French puts a space before it, and one that does not break. */}
      {locale.startsWith('fr') ? '\u00a0: ' : ': '}{said.then.join(', ') || '…'}
    </span>
  );
}
