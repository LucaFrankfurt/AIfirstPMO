/**
 * A saved view's filters mean on the server what they mean on the screen.
 *
 * `tasksMatching` narrows in SQL and lets the shared rule decide. The first
 * half of this file is the check on the narrowing: several hundred filters,
 * generated from a fixed seed over a set of deliberately awkward tasks, each
 * answered twice — by `tasksMatching`, and by hand from `passesFilters`,
 * `fieldMatches` and `matchesTerms` over every row there is. A clause the SQL
 * gets wrong, or one the rule learns and nobody passes on, shows up as the
 * filter that found it.
 *
 * The second half is what no filter says: who is reading, on which day, and
 * what the limit counts.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-viewquery-${process.pid}`;

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import {
  addDays, fieldMatches, HORIZON_DAYS, isReviewColumn, matchesTerms, parseTerms, passesFilters, todayIn,
  type FieldKind, type Filters, type StateGroup, type Task,
} from '@kolibri/shared';

const { all, close, run, tx } = await import('../src/kernel/platform/db/index.ts');
const { serialize } = await import('../src/kernel/write-path/repo.ts');
const { readFilters, tasksMatching } = await import('../src/modules/work/viewquery.ts');

/** Any reader's zone will do for the comparison, as long as both sides use one. */
const ZONE = 'Europe/Berlin';

/** The same numbers on every machine and every run (mulberry32). */
function seeded(seed: number) {
  let state = seed;
  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
  const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)];
  return {
    chance: (odds: number) => next() < odds,
    pick,
    some: <T>(from: readonly T[], most: number): T[] =>
      [...new Set(Array.from({ length: 1 + Math.floor(next() * most) }, () => pick(from)))],
  };
}

const GROUPS: StateGroup[] = ['backlog', 'unstarted', 'started', 'completed', 'cancelled'];
const PRIORITIES = ['urgent', 'high', 'medium', 'low', 'none'] as const;
const OPEN = ['p-site', 'p-shop'];
const KINDS: Record<string, FieldKind> = {
  'f-select': 'select', 'f-many': 'multi_select', 'f-check': 'checkbox',
  'f-number': 'number', 'f-note': 'long_text', 'f-gone': 'select',
};
/*
 * Stored answers, the awkward ones on purpose: a choice with a quote in it, an
 * answer from before the field took several, a number written two ways, and the
 * two spellings of a tick.
 */
const ANSWERS: Record<string, (string | null)[]> = {
  'f-select': ['High', 'Low', 'high', '', null],
  'f-many': ['["High","Low"]', '["say \\"when\\""]', '["Highest"]', 'High', '[]', null],
  'f-check': ['true', '1', 'false', null],
  'f-number': ['5', '5.0', '50', null],
  'f-note': ['Open it, then close it.', '*', '', null],
  'f-gone': ['High'],
};
const WANTED: Record<string, string[]> = {
  'f-select': ['High', 'Low', '', '*'],
  'f-many': ['High', 'Low', 'say "when"', '', '*'],
  'f-check': ['true', ''],
  'f-number': ['5', '50', '', '*'],
  'f-note': ['', '*'],
  'f-gone': ['Low', ''],
  'f-unknown': ['High'],
};

const now = Date.now();
const today = () => todayIn(ZONE);

function insert(table: string, row: Record<string, unknown>): void {
  const values: Record<string, unknown> = { created_at: now, updated_at: now, ...row };
  const columns = Object.keys(values);
  run(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`, ...Object.values(values));
}

let tasks = 0;
function task(over: Record<string, unknown>): string {
  const number = ++tasks;
  const id = `t-${String(number).padStart(4, '0')}`;
  insert('tasks', {
    id, workspace_id: 'w', project_id: 'p-site', number, identifier: `T-${number}`, title: `Task ${number}`,
    sort_order: String(number).padStart(6, '0'), ...over,
  });
  return id;
}

before(() => tx(() => {
  for (const id of ['u-ada', 'u-lin', 'u-far', 'u-near']) {
    insert('users', {
      id, email: `${id}@example.com`, name: id, password_hash: 'x',
      timezone: id === 'u-far' ? 'Pacific/Kiritimati' : id === 'u-near' ? 'Pacific/Pago_Pago' : ZONE,
    });
  }
  for (const id of ['w', 'w-other']) insert('workspaces', { id, name: id, slug: id, owner_id: 'u-lin' });
  for (const who of ['u-ada', 'u-lin', 'u-far', 'u-near']) {
    insert('workspace_members', { id: `m-${who}`, workspace_id: 'w', user_id: who, role: 'member' });
  }
  insert('workspace_members', { id: 'm-other', workspace_id: 'w-other', user_id: 'u-lin', role: 'owner' });

  // Ada may open the first two. The third is Lin's, private, in the same workspace.
  for (const [id, workspace, visibility] of [
    ['p-site', 'w', 'public'], ['p-shop', 'w', 'public'], ['p-closed', 'w', 'private'], ['p-days', 'w', 'public'],
    ['p-long', 'w', 'public'], ['p-other', 'w-other', 'public'],
  ]) insert('projects', { id, workspace_id: workspace, name: id, key: id.slice(2).toUpperCase(), visibility });
  insert('project_members', { id: 'pm', workspace_id: 'w', project_id: 'p-closed', user_id: 'u-lin' });

  for (const project of [...OPEN, 'p-closed']) {
    for (const group of GROUPS) {
      // Two of the three projects have a column for reviews, and call it something of their own.
      const name = group === 'started' && project !== 'p-site' ? { 'p-shop': 'In Review', 'p-closed': 'Abnahme' }[project]! : group;
      insert('states', { id: `s-${group}-${project}`, workspace_id: 'w', project_id: project, name, group_key: group });
    }
    // A column somebody deleted with tasks still in it.
    insert('states', {
      id: `s-dead-${project}`, workspace_id: 'w', project_id: project, name: 'Done, once', group_key: 'completed', deleted_at: now,
    });
  }
  for (const [id, kind] of Object.entries(KINDS)) {
    insert('custom_fields', {
      id, workspace_id: 'w', project_id: 'p-site', name: id, kind, deleted_at: id === 'f-gone' ? now : null,
    });
  }

  const { chance, pick, some } = seeded(20_261_226);
  const day = today();
  for (let i = 0; i < 160; i++) {
    const project = pick([...OPEN, ...OPEN, 'p-closed']);
    const id = task({
      project_id: project,
      title: pick(['Prüfen der Rechnung', 'Design review', 'late payment', 'Entwurf', 'Task']),
      description: pick([null, 'Review the design of the invoice', 'nothing late here']),
      state_id: chance(0.05) ? null : `s-${pick([...GROUPS, 'dead'])}-${project}`,
      priority: pick(PRIORITIES),
      assignees: chance(0.3) ? [] : some(['u-ada', 'u-lin', 'u-far'], 2),
      labels: chance(0.4) ? [] : some(['l-bug', 'l-idea', 'l-ops'], 2),
      cycle_id: pick([null, 'c-1', 'c-2']),
      module_id: pick([null, null, 'm-1']),
      due_date: pick([null, '', ...[-30, -1, 0, 1, HORIZON_DAYS, HORIZON_DAYS + 1, 40].map((days) => addDays(day, days))]),
      created_by: pick([null, 'u-ada', 'u-lin']),
      reviewer_id: pick([null, null, 'u-ada', 'u-lin']),
      touched_at: pick([null, now - 20 * 86_400_000, now - 5 * 86_400_000, now]),
      state_since: pick([null, now - 9 * 86_400_000, now]),
      archived: chance(0.05) ? 1 : 0,
      deleted_at: chance(0.05) ? now : null,
    });
    for (const [field, stored] of Object.entries(ANSWERS)) {
      if (chance(0.3)) continue;
      insert('field_values', {
        id: `${id}.${field}`, workspace_id: 'w', project_id: project, task_id: id, field_id: field, value: pick(stored),
        deleted_at: chance(0.1) ? now : null,
      });
    }
  }
}));

after(() => {
  close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});

const ids = (rows: { id?: unknown }[]): string[] => rows.map((row) => String(row.id));

/** The rows a device would show: everything it holds, asked one task at a time. */
function onTheScreen(filters: Filters, includeDone: boolean, projectId: string | null): string[] {
  const live = <T extends Record<string, any>>(table: string): T[] => all<T>(`SELECT * FROM ${table} WHERE deleted_at IS NULL`);
  const columns = new Map(live('states').map((row) => [String(row.id), row as { name: string; group_key: StateGroup }]));
  const groups = new Map([...columns].map(([id, row]) => [id, row.group_key]));
  const kinds = new Map(live('custom_fields').map((row) => [String(row.id), row.kind as FieldKind]));
  const answers = new Map(live('field_values').map((row) => [`${row.task_id}.${row.field_id}`, row.value as string | null]));
  const day = today();
  const at = {
    groupOf: (id: string) => groups.get(id), inReview: (id: string) => isReviewColumn(columns.get(id)), day, horizon: addDays(day, HORIZON_DAYS),
  };
  const terms = parseTerms(filters.text ?? '');
  return ids(live('tasks')
    .map((row) => serialize('task', row) as unknown as Task)
    .filter((one) => !one.archived && (projectId ? one.project_id === projectId : [...OPEN, 'p-days', 'p-long'].includes(one.project_id))
      && (includeDone || !['completed', 'cancelled'].includes(groups.get(one.state_id) ?? ''))
      && passesFilters(one, filters, at)
      && (!terms.length || matchesTerms(`${one.identifier} ${one.title} ${one.description ?? ''}`, terms))
      && Object.entries(filters.field ?? {}).every(([field, wanted]) => {
        const kind = kinds.get(field);
        return !kind || fieldMatches(kind, answers.get(`${one.id}.${field}`), wanted);
      }))
    .sort((a, b) => (a.sort_order < b.sort_order ? -1 : 1)));
}

/** One filter somebody could have saved: a few clauses, each with an answer or two. */
function somebodysFilter({ chance, pick, some }: ReturnType<typeof seeded>): Filters {
  const answers: Record<string, readonly string[]> = {
    state: [...OPEN.flatMap((project) => [...GROUPS, 'dead'].map((group) => `s-${group}-${project}`)), 's-nowhere'],
    group: GROUPS,
    priority: PRIORITIES,
    assignee: ['u-ada', 'u-lin', 'u-far', ''],
    reviewer: ['u-ada', 'u-lin', 'u-far', ''],
    label: ['l-bug', 'l-idea', 'l-ops', ''],
    cycle: ['c-1', 'c-2', ''],
    module: ['m-1', ''],
    project: [...OPEN, 'p-closed', 'p-other'],
  };
  const filters: Record<string, unknown> = {};
  const not: Record<string, string[]> = {};
  for (const [key, from] of Object.entries(answers)) {
    if (chance(0.13)) filters[key] = some(from, 4);
    if (chance(0.09)) not[key] = some(from, 2);
  }
  if (chance(0.15)) filters.created_by = some(['u-ada', 'u-lin', 'u-far', ''], 2);
  if (chance(0.1)) filters.quiet = pick([3, 14]);
  if (chance(0.1)) filters.waiting = pick([3, 14]);
  if (chance(0.1)) filters.in_review = chance(0.5);
  if (Object.keys(not).length) filters.not = not;
  if (chance(0.2)) filters.due = pick(['overdue', 'today', 'week', 'none']);
  if (chance(0.15)) filters.text = pick(['prufen', '-entwurf', '"design review"', 'des rev', 'late', 'T-1', 'late -invoice']);
  if (chance(0.3)) {
    filters.field = Object.fromEntries(some(Object.keys(WANTED), 2).map((field) => [field, some(WANTED[field], 2)]));
  }
  return filters as Filters;
}

describe('a view on the server and on the screen', () => {
  it('holds the same tasks in the same order, whatever the filter', () => {
    const random = seeded(7);
    let narrowed = 0;
    for (let round = 0; round < 700; round++) {
      const filters = somebodysFilter(random);
      const includeDone = random.chance(0.5);
      const projectId = random.chance(0.4) ? random.pick(OPEN) : null;
      const expected = onTheScreen(filters, includeDone, projectId);
      const found = ids(tasksMatching({
        // Through the column, as both callers read it.
        workspaceId: 'w', reader: 'u-ada', filters: readFilters(JSON.stringify(filters)), includeDone, projectId, limit: 2000,
      }));
      assert.deepEqual(found, expected, `round ${round}: ${JSON.stringify({ filters, includeDone, projectId })}`);
      if (expected.length && expected.length < 60) narrowed++;
    }
    // A generator whose filters all let everything or nothing through would
    // agree with anybody.
    assert.ok(narrowed > 200, `only ${narrowed} of the filters told two tasks apart`);
  });

  it('answers each kind of clause on its own', () => {
    // One at a time, so that a clause nobody acts on is named rather than
    // hidden behind another one that emptied the list.
    const everything = onTheScreen({}, true, null).length;
    const clauses: Filters[] = [
      { state: ['s-started-p-site'] }, { group: ['started'] }, { priority: ['urgent'] }, { assignee: ['u-ada'] },
      { label: ['l-bug'] }, { cycle: ['c-1'] }, { cycle: [''] }, { module: ['m-1'] }, { project: ['p-shop'] },
      { created_by: ['u-ada'] }, { created_by: [''] }, { reviewer: ['u-ada'] }, { reviewer: [''] }, { not: { reviewer: [''] } },
      { in_review: true }, { in_review: false }, { quiet: 14 }, { waiting: 3 }, { due: 'overdue' }, { due: 'today' }, { due: 'week' }, { due: 'none' }, { text: 'late' }, { text: '-late' },
      ...Object.keys(KINDS).filter((field) => field !== 'f-gone').map((field) => ({ field: { [field]: ['*'] } })),
      { not: { group: ['started'] } }, { not: { cycle: [''] } }, { not: { assignee: ['u-ada'] } },
    ];
    for (const filters of clauses) {
      const found = tasksMatching({ workspaceId: 'w', reader: 'u-ada', filters, includeDone: true, limit: 2000 });
      assert.ok(found.length > 0 && found.length < everything, `${JSON.stringify(filters)} left ${found.length} of ${everything}`);
      assert.deepEqual(ids(found), onTheScreen(filters, true, null), JSON.stringify(filters));
    }
  });

  it('reads a column that holds something else as what it can, and never throws', () => {
    for (const raw of [null, '', 'null', '[]', '"overdue"', '{', '{"not":{"state":5},"state":7,"field":[],"text":9,"due":{}}']) {
      assert.deepEqual(
        ids(tasksMatching({ workspaceId: 'w', reader: 'u-ada', filters: readFilters(raw), includeDone: true, limit: 2000 })),
        onTheScreen({}, true, null), String(raw),
      );
    }
    const one = readFilters('{"assignee":"u-ada","not":{"label":"l-bug"}}');
    assert.deepEqual(one.assignee, ['u-ada'], 'one answer written without its brackets is still that answer');
    assert.deepEqual(one.not?.label, ['l-bug']);
    // Dropped, each of these made a shared link show more than the view does.
    const asked = { blocked: false, in_review: true, quiet: 14, waiting: 3, subtasks: 'open' };
    const { not: _not, field: _field, ...kept } = readFilters(JSON.stringify(asked));
    assert.deepEqual(kept, asked);
    assert.deepEqual(readFilters('{"blocked":"yes","in_review":1,"quiet":"soon","waiting":-1,"subtasks":7}'), { not: {}, field: {} });
  });
});

describe('who is reading', () => {
  const read = (reader: string, over: Record<string, unknown> = {}) =>
    tasksMatching({ workspaceId: 'w', reader, includeDone: true, limit: 2000, ...over });
  const projects = (rows: { project_id?: unknown }[]) => [...new Set(rows.map((row) => String(row.project_id)))].sort();

  it('looks only into the projects they may open', () => {
    assert.ok(!projects(read('u-ada')).includes('p-closed'));
    assert.ok(projects(read('u-lin')).includes('p-closed'));
    assert.deepEqual(read('u-ada', { projectId: 'p-closed' }), [], 'naming the project is not a way in');
    assert.deepEqual(read('u-ada', { filters: { project: ['p-closed'] } }), [], 'nor is a filter that does');
    assert.ok(projects(read('u-lin', { assignedTo: 'u-far' })).includes('p-closed'), 'there is a task there with their name on it');
    assert.ok(!projects(read('u-far', { assignedTo: 'u-far' })).includes('p-closed'), 'nor is being on a task there');
  });

  it('looks into an archived project only when it is named', () => {
    const id = task({ project_id: 'p-days', title: 'Put away with its project' });
    run(`UPDATE projects SET archived = 1 WHERE id = 'p-days'`);
    try {
      assert.ok(!ids(read('u-ada')).includes(id));
      assert.ok(ids(read('u-ada', { projectId: 'p-days' })).includes(id));
      assert.ok(ids(read('u-ada', { filters: { project: ['p-days'] } })).includes(id), 'a filter names it too');
    } finally {
      run(`UPDATE projects SET archived = 0 WHERE id = 'p-days'`);
    }
  });

  it('calls nothing blocked by a task the reader cannot open', () => {
    const [waits, open, hidden] = [task({ title: 'waits' }), task({ title: 'open' }), task({ project_id: 'p-closed', title: 'hidden' })];
    const link = (from: string, to: string) =>
      insert('task_relations', { id: `${from}-${to}`, workspace_id: 'w', task_id: from, related_task_id: to, kind: 'blocks' });
    link(hidden, waits);
    const blocked = (reader: string) => ids(read(reader, { filters: { blocked: true } }));
    assert.deepEqual(blocked('u-ada'), []);
    assert.deepEqual(blocked('u-lin'), [waits], 'who can, and is told');
    link(open, waits);
    assert.deepEqual(blocked('u-ada'), [waits]);
  });

  it('finds nothing for somebody who is not in the workspace', () => {
    assert.deepEqual(tasksMatching({ workspaceId: 'w-other', reader: 'u-ada', includeDone: true }), []);
    assert.deepEqual(read('u-nobody'), []);
    assert.deepEqual(read(''), []);
  });

  it('counts overdue from their own day', () => {
    // Twenty-five hours apart, so at every moment these two are on different days.
    const near = todayIn('Pacific/Pago_Pago');
    const id = task({ project_id: 'p-days', title: 'Due where it is still yesterday', due_date: near });
    const holds = (reader: string, due: Filters['due']) =>
      ids(read(reader, { projectId: 'p-days', filters: { due } })).includes(id);
    assert.deepEqual([holds('u-near', 'today'), holds('u-near', 'overdue')], [true, false]);
    assert.deepEqual([holds('u-far', 'today'), holds('u-far', 'overdue')], [false, true]);
  });
});

describe('what the limit counts', () => {
  it('counts the tasks in the view, not the ones on the way to them', () => {
    for (let i = 0; i < 40; i++) task({ project_id: 'p-long', title: i % 10 === 9 ? 'wanted' : 'in the way' });
    const found = (limit: number) => tasksMatching({
      workspaceId: 'w', reader: 'u-ada', projectId: 'p-long', filters: { text: 'wanted' }, limit,
    });
    assert.equal(found(3).length, 3);
    assert.equal(found(30).length, 4);
    assert.deepEqual(ids(found(3)), ids(found(30)).slice(0, 3), 'the first of them, in order');
  });

  it('does not spend it on projects the reader may not open', () => {
    // First in the order, and none of them Ada's to see.
    for (let i = 0; i < 10; i++) task({ project_id: 'p-closed', title: 'wanted', sort_order: `!${i}` });
    const found = tasksMatching({ workspaceId: 'w', reader: 'u-ada', filters: { text: 'wanted' }, limit: 2 });
    assert.equal(found.length, 2);
    assert.ok(found.every((row) => row.project_id !== 'p-closed'));
  });
});
