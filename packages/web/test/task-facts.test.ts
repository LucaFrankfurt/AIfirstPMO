/**
 * Two things a task says about itself: what it is waiting for, and what has
 * happened to it.
 *
 * The first is read off the links once for every row on screen, so what is
 * pinned is which links count. The second turns a row of ids into a sentence;
 * what is pinned there is the names, the two ends, and that a rule is not Ada.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { Activity, User } from '@kolibri/shared';
import { installBrowser } from './browser.ts';

installBrowser();

const { applyChanges, query, reset } = await import('../src/kernel/sync/store');
const { translate } = await import('../src/kernel/i18n/i18n');
const { openBlockers, shortened } = await import('../src/modules/work/blocked');
const { trailLine } = await import('../src/modules/work/trail');
const { shortDate } = await import('../src/kernel/design-system/format');

const task = (number: number, state: string) =>
  ({ id: `t${number}`, identifier: `WEB-${number}`, title: `Task ${number}`, project_id: 'web', state_id: state });
const link = (id: string, from: number, to: number, kind = 'blocks') =>
  ({ id, task_id: `t${from}`, related_task_id: `t${to}`, kind });

beforeEach(() => {
  reset();
  applyChanges({
    state: [
      { id: 'doing', name: 'In Progress', group_key: 'started' }, { id: 'review', name: 'In Review', group_key: 'started' },
      { id: 'done', name: 'Done', group_key: 'completed' }, { id: 'gone', name: 'QA', group_key: 'started', deleted_at: 1 },
    ],
    label: [{ id: 'bug', name: 'Bug' }, { id: 'docs', name: 'Docs' }],
    cycle: [{ id: 's5', name: 'Sprint 5' }],
  } as never);
});

describe('what a task is waiting for', () => {
  it('is its open blockers, by key and in number order, whichever way the link was stored', () => {
    applyChanges({
      task: [task(1, 'doing'), task(9, 'doing'), task(12, 'review'), task(3, 'done')],
      relation: [link('a', 12, 1), link('b', 1, 9, 'blocked_by'), link('c', 3, 1), link('d', 12, 9, 'relates_to'), link('e', 9, 1)],
    } as never);
    assert.deepEqual(Object.fromEntries(openBlockers()), { t1: ['WEB-9', 'WEB-12'] });
  });

  it('stops the moment the blocker is finished, unlinked or not there to be named', () => {
    applyChanges({ task: [task(1, 'doing'), task(9, 'doing')], relation: [link('a', 9, 1), link('b', 77, 1)] } as never);
    assert.deepEqual(openBlockers().get('t1'), ['WEB-9'], 'one in a project this person is not on stays unnamed');
    applyChanges({ task: [task(9, 'done')] } as never);
    assert.equal(openBlockers().get('t1'), undefined);
    applyChanges({ task: [task(9, 'doing')], relation: [{ ...link('a', 9, 1), deleted_at: 1 }] } as never);
    assert.equal(openBlockers().get('t1'), undefined);
  });

  it('is worked out once however many rows ask', () => {
    applyChanges({ task: [task(1, 'doing'), task(9, 'doing')], relation: [link('a', 9, 1)] } as never);
    const first = query(openBlockers);
    assert.equal(query(openBlockers), first, 'the second row gets the first row’s answer');
    applyChanges({ label: [{ id: 'new', name: 'New' }] } as never);
    assert.equal(query(openBlockers), first, 'and a label is none of its business');
    applyChanges({ task: [task(9, 'done')] } as never);
    assert.notEqual(query(openBlockers), first);
  });

  it('names one and counts the rest', () => {
    assert.equal(shortened(['WEB-1']), 'WEB-1');
    assert.equal(shortened(['WEB-1', 'WEB-2', 'WEB-3']), 'WEB-1 +2');
  });
});

describe('a line of the trail', () => {
  const people = new Map([['ada', { id: 'ada', name: 'Ada' }], ['lin', { id: 'lin', name: 'Lin' }]] as [string, User][]);
  const t = (key: any, vars?: any) => translate('en', key, vars);
  const line = (entry: Partial<Activity>) => {
    const { who, said, person } = trailLine({ verb: 'updated', actor_id: 'ada', field: null, old_value: null, new_value: null, ...entry } as Activity, people, t);
    return { said: `${who} ${said}`, face: person?.id ?? null };
  };
  const says = (field: string, old_value: string | null, new_value: string | null) => line({ field, old_value, new_value }).said;

  it('says from what to what, in the words the screen uses', () => {
    assert.equal(says('state_id', 'review', 'doing'), 'Ada changed the state: In Review → In Progress');
    assert.equal(says('priority', 'none', 'high'), 'Ada changed the priority: No priority → High');
    assert.equal(says('cycle_id', null, 's5'), 'Ada changed the cycle: No cycle → Sprint 5');
    assert.equal(says('due_date', '2026-12-28', null), `Ada changed the due date: ${shortDate('2026-12-28')} → No date`);
    assert.equal(says('estimate', null, '3'), 'Ada changed the estimate: – → 3');
    assert.equal(says('reviewer_id', null, 'lin'), 'Ada changed the reviewer: Nobody → Lin');
    assert.equal(says('reviewer_id', 'left-long-ago', null), 'Ada changed the reviewer: Someone → Nobody');
  });

  it('says who came and who went, rather than two lists to compare', () => {
    assert.equal(says('assignees', '["ada"]', '["ada","lin"]'), 'Ada changed the assignees: Lin added');
    assert.equal(says('labels', '["bug"]', '["docs"]'), 'Ada changed the labels: Docs added, Bug removed');
    assert.equal(says('assignees', '["left-long-ago"]', '[]'), 'Ada changed the assignees: Someone removed');
  });

  it('still knows what a deleted column was called, and says when nobody does', () => {
    assert.equal(says('state_id', 'gone', 'done'), 'Ada changed the state: QA → Done');
    assert.equal(says('state_id', 'purged', 'done'), 'Ada changed the state: (deleted) → Done');
  });

  it('says how it came about, and shows a face only where somebody was behind it', () => {
    const moved = { field: 'state_id', old_value: 'doing', new_value: 'done' };
    const done = 'changed the state: In Progress → Done';
    assert.deepEqual(line({ ...moved, via: 'assistant' }), { said: `Ada, through an assistant, ${done}`, face: 'ada' });
    const rule = { ...moved, via: 'rule' as const, cause_name: 'Review waiting' };
    assert.deepEqual(line(rule), { said: `Rule “Review waiting”, set off by Ada, ${done}`, face: null });
    // The clock set it off, or somebody this device has never heard of.
    for (const actor_id of ['system', 'left-long-ago']) assert.deepEqual(line({ ...rule, actor_id }), { said: `Rule “Review waiting” ${done}`, face: null });
    assert.deepEqual(line({ ...moved, via: 'hook' }), { said: `Commit hook ${done}`, face: null });
    assert.deepEqual(
      line({ field: 'due_date', old_value: '2026-12-28', new_value: '2027-01-08', via: 'cascade', cause_name: 'WEB-9' }),
      { said: `The schedule changed the due date: ${shortDate('2026-12-28')} → ${shortDate('2027-01-08')}, because WEB-9 blocks it`, face: null },
    );
  });

  it('reads a line from before writes said how, and one through a door it has no word for, as the person', () => {
    assert.deepEqual(line({ verb: 'created' }), { said: 'Ada created this task', face: 'ada' });
    assert.deepEqual(line({ verb: 'created', via: 'telepathy' }), { said: 'Ada created this task', face: 'ada' });
  });
});
