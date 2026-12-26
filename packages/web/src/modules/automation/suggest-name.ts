/** A name for a rule nobody has given one: what its first step does, as the sentence says it. */
import { sayStep, type RuleDefinition } from '@kolibri/shared';
import { namesOf } from './mirror';

const LONGEST = 60;

export function suggestName(definition: RuleDefinition, locale: string): string {
  const [step] = definition.then;
  if (!step) return '';
  // Without the text it sends: that is what the message says and not what the rule is.
  const [said] = sayStep(step, namesOf(definition), locale).split(/\s?:\s/);
  const short = said.length > LONGEST ? `${said.slice(0, LONGEST - 1).trimEnd()}…` : said;
  return short.charAt(0).toLocaleUpperCase(locale) + short.slice(1);
}
