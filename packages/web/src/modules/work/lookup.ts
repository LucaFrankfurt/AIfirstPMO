/**
 * What a filter asks about that the task itself does not carry, answered from
 * the mirror.
 *
 * One place, because three ask it: the list on a screen, a rule deciding
 * whether its button belongs on a task, and the counts on the tiles. The
 * server has its own reading of the same questions in `automation/facts.ts`;
 * the answers have to be the same, and `viewFilter` is what both hand them to.
 */
import { addDays, fieldValueId, isReviewColumn, type ViewLookup } from '@kolibri/shared';
import { HORIZON_DAYS, today } from '../../kernel/design-system/format';
import { now } from '../../kernel/sync/clock';
import { byId } from '../../kernel/sync/store';
import { needLookup } from '../planning/needs';

export function viewLookup(): ViewLookup {
  const day = today();
  return {
    day,
    horizon: addDays(day, HORIZON_DAYS),
    now: now(),
    groupOf: (stateId) => byId('state', stateId)?.group_key,
    inReview: (stateId) => isReviewColumn(byId('state', stateId)),
    kindOf: (fieldId) => byId('field', fieldId)?.kind,
    answerTo: (taskId, fieldId) => byId('fieldValue', fieldValueId(taskId, fieldId))?.value,
    ...needLookup(),
  };
}
