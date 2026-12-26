/**
 * What happens in the other areas, as an outgoing call.
 *
 * `effects.ts` reads events off the rows that are written. These are not rows: a
 * chat begins with its first line, a KPI falls behind because a day went by, a
 * mail arrives in a table nobody writes to by hand. The area says it once, for
 * the rules, and this hears it over the same port, so there is no moment a rule
 * can wait for that a receiver cannot. What each is called out there stands
 * beside it in the vocabulary.
 */
import { momentSpec, type RuleMoment } from '@kolibri/shared';
import { env } from '../../kernel/platform/env.ts';
import { hasFeature } from '../../kernel/platform/features.ts';
import type { Moment } from '../../kernel/write-path/moments.ts';
import { displayName, withCause } from '../../kernel/write-path/repo.ts';
import { dispatch } from './webhooks.ts';

/** As much of a text as a rule's own step can carry. */
const DETAILS = 4000;

export function sendMoment(moment: RuleMoment, what: Moment): void {
  const spec = momentSpec(moment);
  if (!spec || (spec.feature && !hasFeature(what.workspaceId, spec.feature))) return;
  const { actorId, cause, projectId } = what;
  // A report is the one that says less than its rule may: the reporter is named
  // as somebody from outside, and what they wrote stays with the report.
  const report = moment === 'report_arrived';
  const send = () => dispatch(what.workspaceId, spec.event, {
    id: what.subject.id,
    title: what.title,
    project_id: projectId,
    project_ids: projectId ? [projectId] : what.projects ?? [],
    url: env.publicUrl ? `${env.publicUrl}${what.url}` : null,
    ...(report ? { share_id: what.subject.share_id, reporter: what.actorName || null } : { details: String(what.details ?? '').slice(0, DETAILS) || null }),
    actor_id: actorId || null,
    actor: actorId ? displayName(actorId) : report ? null : what.actorName || null,
    // Nobody and nothing did it: a day went by, or a deadline.
    cause: { door: cause?.door ?? (actorId ? 'person' : 'clock'), name: cause?.name ?? null },
  }, what.seenBy);
  if (cause) withCause(cause, send);
  else send();
}
