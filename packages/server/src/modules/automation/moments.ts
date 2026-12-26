/**
 * The rules that wait for something in another area.
 *
 * The area says it happened — see `raise` in the kernel — and this finds the
 * rules waiting for it. Two questions are asked here that a task answers by
 * itself: whether the area is switched on, and whether the rule reaches into
 * the projects the thing belongs to.
 */
import { momentSpec, type RuleMoment } from '@kolibri/shared';
import type { Row } from '../../kernel/platform/db/index.ts';
import { env } from '../../kernel/platform/env.ts';
import { hasFeature } from '../../kernel/platform/features.ts';
import { localeOf } from '../../kernel/i18n/i18n.ts';
import { recall, type Moment } from '../../kernel/write-path/moments.ts';
import { displayName } from '../../kernel/write-path/repo.ts';
import { newChain, reaches, rulesOf, runRule, settling, type Chain, type Outcome, type Rule } from './engine.ts';
import { makerOf } from './events.ts';

/**
 * Whether this rule may hear of it.
 *
 * What belongs to the whole workspace — an incident, a shared mailbox — is
 * open to every member, so a rule living in one project may wait for it too:
 * "when an incident is opened, file the review here" is a rule of that
 * project. What covers several projects is heard by a rule of any of them, and
 * by one for the whole workspace only when every one of them lets it in: a
 * KPI's name is no less private for having a second, open project.
 */
export function mayHear(rule: Row, what: Pick<Moment, 'projectId' | 'projects'>): boolean {
  const covers = what.projects?.length ? what.projects : what.projectId ? [what.projectId] : [];
  if (!covers.length) return true;
  return rule.project_id ? covers.includes(String(rule.project_id)) : covers.every((id) => reaches(rule, id));
}

export function hearMoment(moment: RuleMoment, what: Moment): void {
  const spec = momentSpec(moment);
  if (!spec || (spec.feature && !hasFeature(what.workspaceId, spec.feature))) return;
  const waiting = rulesOf(what.workspaceId).filter(({ row, definition }) =>
    definition.when.on === 'moment' && definition.when.moment === moment && mayHear(row, what));
  if (!waiting.length) return;

  // A form, a chat window and a mailbox take whatever anybody sends them, as
  // often as they send it. So a rule waiting for one is counted like a rule
  // waiting for a call; see `tooOften`.
  const chain = (what.cause?.chain as Chain | undefined) ?? { ...newChain(), ...(spec.trust === 'stranger' ? { outside: true } : {}) };
  settling(chain, () => {
    for (const rule of waiting) hear(rule, spec.event, what, chain);
  });
}

function hear(rule: Rule, event: string, what: Moment, chain: Chain): Outcome {
  return runRule(rule, {
    on: 'moment', seenBy: what.seenBy, link: what.url, covers: what.projects, thing: { event, id: String(what.subject.id) },
    // One that belongs to no project is worked on in the rule's own.
    subject: { ...what.subject, project_id: what.projectId ?? (what.projects?.includes(String(rule.row.project_id)) ? rule.row.project_id : null) },
  }, {
    actorId: what.actorId, chain, by: makerOf(what.cause?.door),
    vars: {
      title: what.title,
      url: `${env.publicUrl || ''}${what.url}`,
      actor: what.actorId ? displayName(what.actorId) : what.actorName ?? '',
      // In the language the rule's own words around it are in.
      details: String((typeof what.details === 'function' ? what.details(localeOf(rule.row.saved_by ?? rule.row.created_by)) : what.details) ?? '').slice(0, 4000),
    },
  });
}

/** What a rule that was held back had not got to, now. Undefined where there is nothing left of it, or nothing for this rule any more. */
export function hearLater(rule: Rule, moment: RuleMoment, id: string): Outcome | undefined {
  const [spec, what] = [momentSpec(moment), recall(moment, id)];
  if (!spec || !what || (spec.feature && !hasFeature(what.workspaceId, spec.feature)) || !mayHear(rule.row, what)) return undefined;
  return hear(rule, spec.event, what, { ...newChain(), outside: true });
}
