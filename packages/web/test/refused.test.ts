/** The list of changes that were not saved: each line has to say what it is about. */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import type { RejectedChange } from '../src/kernel/sync/sync';
import { installBrowser } from './browser.ts';

installBrowser();

const { applyChanges } = await import('../src/kernel/sync/store');
const { loadLocale, translate } = await import('../src/kernel/i18n/i18n');
const { refusedLines } = await import('../src/kernel/design-system/refused');

const lines = (...refused: Partial<RejectedChange>[]) =>
  refusedLines(refused.map((one, at) => ({ id: `m${at}`, op: 'upsert', patch: {}, hlc: '', reason: 'No', ...one }) as RejectedChange), (key, vars) => translate('de', key, vars));
const pressed = (task_id: string, reason = 'Somebody changed the button') =>
  ({ id: `press:${task_id}`, entity: 'automation', entityId: 'r', reason, press: { task_id, steps: [1], answers: {}, saved_at: 1, after: [] } }) as Partial<RejectedChange>;

before(async () => {
  await loadLocale('de');
  applyChanges({
    automation: [{ id: 'r', name: 'Drop it' }],
    task: ['Till', 'Door', 'Lamp', 'Desk'].map((title, at) => ({ id: `t${at}`, identifier: `WEB-${at + 1}`, title })),
  } as never);
});

describe('a button whose rest was refused', () => {
  it('names the button and every task, in one line for one press', () => {
    assert.deepEqual(lines(pressed('t0'), pressed('t1')), [
      { id: 'press Somebody changed the button', what: 'Drop it · WEB-1 Till, WEB-2 Door', reason: 'Somebody changed the button', whole: true },
    ]);
  });

  it('is by number alone where there are many, and apart where the reasons are', () => {
    assert.deepEqual(lines(...['t0', 't1', 't2', 't3'].map((id) => pressed(id))).map((line) => line.what), ['Drop it · WEB-1, WEB-2, WEB-3, WEB-4']);
    assert.deepEqual(lines(pressed('t0'), pressed('t1', 'It is full')).map((line) => [line.what, line.reason]),
      [['Drop it · WEB-1 Till', 'Somebody changed the button'], ['Drop it · WEB-2 Door', 'It is full']]);
  });
});

describe('any other change', () => {
  it('is said in the reader’s language, with the task it was made on', () => {
    assert.deepEqual(lines(
      { entity: 'task', entityId: 't0', patch: { priority: 'high' } },
      { entity: 'task', entityId: 'new', patch: { title: 'Two hours of notes' } },
      { entity: 'task', entityId: 'closed', patch: { priority: 'high' }, called: { identifier: 'MRG-1', title: 'Prices' } },
      { entity: 'comment', entityId: 'gone', patch: { task_id: 'closed', body: 'Too high' }, called: { on: 'MRG-1' } },
      { entity: 'comment', entityId: 'c', patch: { task_id: 't1', body: 'Finished' } },
      { entity: 'page', entityId: 'p', patch: { title: 'Handbook' } },
      { entity: 'view', entityId: 'v', patch: { name: 'Mine' } },
      { entity: 'timeEntry', entityId: 'h', patch: { task_id: 't2', minutes: 240, note: 'New bulb' } },
    ).map((line) => line.what), ['WEB-1 Till', 'Two hours of notes', 'MRG-1 Prices', 'Kommentar · MRG-1 · Too high', 'Kommentar · WEB-2 · Finished', 'Seite · Handbook', 'Mine', 'Zeiteintrag · WEB-3 · 4h · New bulb']);
  });
});
