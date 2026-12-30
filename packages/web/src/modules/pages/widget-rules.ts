/**
 * The rules a widget's assistant answers by, read off the widget: Kolibri's
 * own, which every widget has and none can change, and what an admin set.
 *
 * Kolibri's are said here in a few words and kept in `SYSTEM`
 * (`modules/support/assistant.ts`) in many; what is here is only what has
 * never been a matter of wording there. Where the assistant only suggests, a
 * member sends the answer from outside the visitor's app: such a draft is given
 * neither screens nor actions, and hands nothing over (`forTeam` there).
 */
import { cleanAppActions, cleanAppScreens, cleanContextFields, cleanTerms, type Widget } from '@kolibri/shared';
import type { Translate } from '../../kernel/i18n/i18n';
import type { FlowNode } from './knowledge-flow';

/** What the widget's assistant does. A widget synced before the column has none, and answers nobody. */
export const assistantOf = (widget: Widget) => widget.assistant ?? 'off';

export function rulesOf(widget: Widget, t: Translate, locale: string): FlowNode[] {
  const number = (count: number) => count.toLocaleString(locale);
  const rule = (id: string, label: string, kids: Omit<FlowNode, 'id' | 'kids'>[], note?: string): FlowNode => ({
    id: `rule:${id}`, label, note: kids.length ? note : t('page.ruleNone'), faint: !kids.length,
    kids: kids.map((kid, at) => ({ ...kid, id: `rule:${id}:${at}`, kids: [] })),
  });
  const many = (id: string, label: string, kids: Omit<FlowNode, 'id' | 'kids'>[]) => rule(id, label, kids, number(kids.length));
  const language = new Intl.DisplayNames([locale], { type: 'language' });
  const terms = Object.entries(cleanTerms(widget.terms)).map(([code, names]) => ({ label: language.of(code) ?? code, count: Object.keys(names).length }));
  const drafts = assistantOf(widget) === 'suggest';
  const style = (widget.assistant_style ?? '').trim();
  return [
    rule('kolibri', t('page.ruleKolibri'), (['page.ruleOnlyPages', 'page.ruleInvents', drafts ? 'page.ruleDrafts' : 'page.ruleHands', 'page.ruleLanguage', 'page.ruleLinks'] as const)
      .map((key) => ({ label: '', text: t(key) }))),
    rule('style', t('page.ruleStyle'), style ? [{ label: '', text: style }] : []),
    rule('terms', t('page.ruleTerms'), terms.map(({ label, count }) => ({ label, note: number(count) })), number(terms.reduce((sum, { count }) => sum + count, 0))),
    ...(drafts ? [] : [
      many('screens', t('page.ruleScreens'), cleanAppScreens(widget.app_screens).map((screen) => ({ label: screen.name, note: screen.path }))),
      many('actions', t('page.ruleActions'), cleanAppActions(widget.app_actions).map((action) => ({ label: action.label, note: action.name }))),
    ]),
    // An anonymous widget has nobody to know anything about.
    ...(widget.identity === 'signed'
      ? [many('fields', t('page.ruleFields'), cleanContextFields(widget.context_fields).map((field) => ({ label: field.label, note: field.key })))]
      : []),
    // Only an assistant that answers by itself can run out.
    ...(assistantOf(widget) === 'answer'
      ? [{ id: 'rule:budget', label: t('widgets.budget'), note: number(Number(widget.assistant_budget ?? 0)), kids: [] }]
      : []),
  ];
}
