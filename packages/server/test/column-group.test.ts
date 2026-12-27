/**
 * What a new column is taken to hold, from its name alone.
 *
 * Every column added on a board used to be filed as "not started", whatever it
 * was called, and "Rejected" went on being open work: due reminders, My work,
 * the open count. The guess is only ever a filled-in answer, so what is pinned
 * here is the words people actually give columns in the three languages, and the
 * direction a doubtful name falls.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { COLUMN_GROUPS, STATE_GROUPS, guessColumnGroup, isReviewColumn, type ColumnGroup } from '@kolibri/shared';

const each = (names: string[], group: ColumnGroup) => {
  for (const name of names) assert.equal(guessColumnGroup(name), group, `"${name}"`);
};

describe('the group a column’s name suggests', () => {
  it('knows work that was dropped', () => {
    each([
      'Rejected', 'Cancelled', 'Canceled', 'Won’t do', "Won't fix", 'Declined', 'Not planned', 'Duplicates',
      'Abgelehnt', 'Verworfen', 'Abgebrochen', 'Storniert', 'Nicht geplant',
      'Refusé', 'Refusée', 'Annulé', 'Rejeté', 'Sans suite',
    ], 'cancelled');
  });

  it('knows work that is finished', () => {
    each([
      'Done', 'Finished', 'Completed', 'Closed', 'Shipped', 'Live',
      'Erledigt', 'Erledigte Aufgaben', 'Fertig', 'Abgeschlossen', 'Veröffentlicht',
      'Terminé', 'Terminées', 'Fini', 'Livré', 'Clôturé',
    ], 'completed');
  });

  it('knows work that is under way', () => {
    each([
      'In Progress', 'Doing', 'In Review', 'Code review', 'QA', 'Testing', 'Blocked', 'Waiting for customer',
      'In Arbeit', 'In Bearbeitung', 'Im Review', 'Prüfung', 'Zur Abnahme', 'Wartet auf Kunde',
      'En cours', 'En relecture', 'À relire', 'En attente', 'Vérification',
    ], 'started');
  });

  it('files what was put off as not started, like a name that says nothing', () => {
    each([
      'Deferred', 'Postponed', 'On hold', 'Later',
      'Zurückgestellt', 'Verschoben', 'Später',
      'Reporté', 'En pause', 'Plus tard',
      'To do', 'Todo', 'Zu erledigen', 'À faire', 'New', 'Ideas', 'Marketing', '', '   ', '🚀',
    ], 'unstarted');
  });
});

describe('a name that says two things', () => {
  it('is not finished because it mentions the word', () => {
    each(['Not done', 'Noch nicht erledigt', 'Pas terminé', 'Not started', 'Nicht begonnen', 'Non commencé'], 'unstarted');
    each(['To be released', 'Selected for Development', 'Ready for development'], 'unstarted');
  });

  it('is taken for work that is still going on', () => {
    each(['Testing done', 'Live test', 'Done, waiting for release'], 'started');
  });

  it('is dropped when it says so, whatever else it says', () => {
    each(['Closed: won’t do', 'Rejected in review', 'Closed (duplicate)'], 'cancelled');
  });
});

describe('reading the name', () => {
  it('does not care about case, punctuation or how an accent was typed', () => {
    each(['DONE', 'done!', '✅ Done', 'TERMINÉ', 'Termine\u0301'], 'completed');
    each(['in-progress', 'IN ARBEIT', '🔍 Review'], 'started');
  });

  it('matches words, not letters inside them', () => {
    // Appointments, production, and an abandoned substring: none of them finished.
    each(['Termine', 'Fertigung', 'Condone', 'Outlived', 'Notes', 'Passwords'], 'unstarted');
  });

  it('offers every group but the backlog, in the workflow’s order', () => {
    assert.deepEqual([...COLUMN_GROUPS], STATE_GROUPS.filter((group) => group !== 'backlog'));
  });
});

describe('a column that waits for somebody to look', () => {
  const is = (name: string, group: 'started' | 'completed' = 'started') => isReviewColumn({ name, group_key: group });

  it('is known by its name, in three languages', () => {
    for (const name of [
      'In Review', 'Review', 'Ready for review', 'Code Review', 'Peer review', 'Codereview', 'Sign-off', 'Approval',
      'In Prüfung', 'Zur Prüfung', 'Rechnungsprüfung', 'Abnahme', 'Endabnahme', 'Freigabe',
      'En relecture', 'À relire', 'Revue', 'À valider',
    ]) assert.ok(is(name), name);
  });

  it('is not one where they have looked, or where nobody has to', () => {
    for (const name of ['Reviewed', 'Geprüft', 'Freigegeben', 'Doing', 'In Arbeit', 'Testing', 'Preview', 'En cours']) {
      assert.ok(!is(name), name);
    }
  });

  it('is not one that counts as finished, whatever it is called', () => {
    assert.ok(!is('Review', 'completed'));
  });
});
