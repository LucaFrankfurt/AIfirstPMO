/** What a run came to, in one line: for the log, for "Try it", and for the toast after a button. */
import { MAX_ENTRIES, PRIORITIES, sayFilters, type Filters, type NameOf } from '@kolibri/shared';
import { priorityKey, type Locale, type Translate, type TranslationKey } from '../../kernel/i18n/i18n';
import { sayNeeds } from '../planning/needs';
import { shortDate } from '../../kernel/design-system/format';
import type { CallAnswer, RunDetail } from './requests';

const PLAIN = ['title', 'description', 'state_id', 'priority', 'assignees', 'labels', 'cycle_id', 'module_id', 'due_date', 'archived', 'reviewer_id', 'project_id', 'estimate'];
const KIND = { state_id: 'state', cycle_id: 'cycle', module_id: 'module', project_id: 'project', reviewer_id: 'user', labels: 'label', assignees: 'user' } as const;

function value(field: string, raw: unknown, names: NameOf, t: Translate): string {
  if (raw === null || raw === undefined || raw === '' || (Array.isArray(raw) && !raw.length)) return t('rule.none');
  if (field in KIND) {
    const kind = KIND[field as keyof typeof KIND];
    let ids: unknown[] = Array.isArray(raw) ? raw : [raw];
    // A log line written before lists were read as lists holds the text.
    if (typeof raw === 'string' && raw.startsWith('[')) { try { ids = JSON.parse(raw) as unknown[]; } catch { /* one id, then */ } }
    return ids.length ? ids.map((id) => names(kind, String(id)) ?? t(`rule.kind.${kind}` as TranslationKey)).join(', ') : t('rule.none');
  }
  if (field === 'priority' && (PRIORITIES as readonly string[]).includes(String(raw))) return t(priorityKey(String(raw)));
  if (field === 'due_date') return shortDate(String(raw));
  return String(raw);
}

/** Everything a run did, one phrase each. Empty when it did nothing. */
export function deeds(detail: RunDetail | null | undefined, names: NameOf, t: Translate): string[] {
  if (!detail) return [];
  const out: string[] = [];
  const parts = (detail.changed ?? []).filter((change) => change.field.startsWith('subtask:')).length;
  for (const change of detail.changed ?? []) {
    if (!PLAIN.includes(change.field)) continue;
    // A move between projects says so once: the column and the labels only follow it.
    if (change.field === 'description') { out.push(t('rule.did.description')); continue; }
    if (change.field === 'archived') { out.push(t('rule.did.archived')); continue; }
    out.push(t('rule.did.changed', { field: t(`rule.field.${change.field}` as TranslationKey), to: value(change.field, change.to, names, t) }));
  }
  if (parts) out.push(t('rule.did.subtasks', { count: parts }));
  if (detail.filed?.length) out.push(t('rule.did.filed', { count: detail.filed.length }));
  if (detail.commented) out.push(t('rule.did.commented'));
  if (detail.told?.length) out.push(t('rule.did.told', { names: detail.told.map((id) => names('user', id) ?? t('rule.kind.user')).join(', ') }));
  if (detail.sent?.length) out.push(t('rule.did.sent', { names: detail.sent.map((id) => names('webhook', id) ?? t('rule.kind.webhook')).join(', ') }));
  return out;
}

/** Why a run did nothing, or less than it says. */
export function reasons(skipped: string, detail: RunDetail | null | undefined, names: NameOf, locale: string, t: Translate): string[] {
  const out: string[] = [];
  if (skipped === 'conditions') {
    const missed = (detail?.missed ?? []).map((filters) => sayFilters(filters as Filters, names, locale).join(', ')).filter(Boolean);
    out.push(missed.length ? t('rule.why.conditions', { missed: missed.join('; ') }) : t('rule.why.conditionsPlain'));
  } else if (skipped === 'limit' && detail?.often) {
    out.push(t('rule.why.often', { count: detail.often }));
  } else if (skipped && skipped !== 'nothing' && skipped !== 'no-recipients' && skipped !== 'no-template') {
    out.push(t(`rule.why.${skipped}` as TranslationKey));
  }
  if (detail?.error) out.push(detail.error);
  for (const step of detail?.skipped ?? []) {
    const why = step.needs?.length
      ? t('rule.skip.needsWhat', { what: sayNeeds(step.needs, t, locale as Locale) }) : t(`rule.skip.${step.why}` as TranslationKey);
    // A call that repeats itself is about the rule's task as a whole, not about one step.
    out.push(step.why === 'known' ? why : t('rule.why.step', { number: step.index + 1, why }));
  }
  if (!out.length && skipped) out.push(t('rule.why.nothing'));
  return out;
}

/** What a rule made of a call, in words: what it did, or what of the call did not suit it. */
export function answered(answer: CallAnswer, names: NameOf, locale: string, t: Translate): string {
  const { skipped, missed, detail } = answer;
  if (skipped === 'other') return t(`rule.why.other.${missed?.is[0] ?? 'merged'}` as TranslationKey);
  if (skipped === 'branch') return t('rule.why.branch', { branch: missed?.was ?? '' });
  if (skipped === 'cut') return t('rule.why.cut', { count: answer.left ?? 0, most: MAX_ENTRIES });
  if (skipped === 'match' && missed) {
    return missed.was === null ? t('rule.why.lacks', { path: missed.path }) : t('rule.why.match', { path: missed.path, was: missed.was });
  }
  return [...deeds(detail, names, t), ...reasons(skipped, detail, names, locale, t)].join(' · ') || t('rule.did.ran');
}

/** Red for what broke, grey for what was decided, green for what was done. */
export const tone = (skipped: string): 'ok' | 'off' | 'bad' =>
  (skipped === '' ? 'ok' : ['failed', 'broken', 'limit', 'cut'].includes(skipped) ? 'bad' : 'off');
