/**
 * What work in a new column is, guessed from the column's name.
 *
 * A column is a state, and a state belongs to a group; the group is what every
 * question of the form "is this still open" reads — due reminders, My work, the
 * open counts, what still blocks what. The board asked only for a name and filed
 * every new column under "not started", so work somebody had put under
 * "Rejected" went on being overdue for whoever it was assigned to. So the board
 * asks, and this is the answer it has already filled in.
 *
 * A guess and not a rule. It is shown beside the name before anything is
 * written, and one choice overrides it, so a word missing from these lists costs
 * a click. What must not happen quietly is the other direction: a column taken
 * for finished hides the work in it. Hence the order the lists are asked in — a
 * name that says both, "Testing done" or "Live test", is taken for the one that
 * keeps work on somebody's plate.
 *
 * Accents count. Folding them away, as the search box does, turns the German
 * "Termine" — appointments — into the French "Terminé".
 *
 * The importers do not ask this. Jira, Linear and OpenProject say what a status
 * means, and the Trello one keeps a list of its own, narrower on purpose, since
 * nobody is looking at a board of forty lists one name at a time.
 */
import type { StateGroup } from '../../kernel/registry/types.ts';

/**
 * The four answers a new column can be given. `backlog` is the fifth group and
 * not among them: a project starts with one, and "backlog or not started" is a
 * question to ask somebody arranging a workflow, not somebody adding a column.
 * The project's settings still offer it.
 */
export const COLUMN_GROUPS = ['unstarted', 'started', 'completed', 'cancelled'] as const satisfies readonly StateGroup[];
export type ColumnGroup = (typeof COLUMN_GROUPS)[number];

/** Letters and digits in lower case, one space between words: "Won’t do!" → `won t do`. */
const plain = (text: string): string =>
  text.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Whole words or phrases; a `*` at the end stands for whatever ending the word takes. */
const says = (phrases: readonly string[]): RegExp => {
  const one = (phrase: string) => `${plain(phrase)}${phrase.endsWith('*') ? '\\p{L}*' : ''}`;
  return new RegExp(`(?:^| )(?:${phrases.map(one).join('|')})(?: |$)`, 'u');
};

const DROPPED = says([
  'reject*', 'declin*', 'refuse*', 'cancel*', 'dropped', 'discard*', 'abandon*', 'won’t do', 'won’t fix', 'wont do',
  'wont fix', 'not planned', 'not doing', 'out of scope', 'duplicate*', 'invalid', 'obsolete',
  'abgelehnt*', 'ablehnung', 'abgebrochen*', 'verworfen*', 'storniert*', 'abgesagt*', 'gestrichen*', 'hinfällig*',
  'duplikat*', 'dublette*', 'ungültig*', 'obsolet', 'nicht geplant', 'nicht umsetzen', 'wird nicht umgesetzt',
  'refusé*', 'rejeté*', 'annulé*', 'écarté*', 'doublon*', 'sans suite', 'ne pas faire', 'hors périmètre',
]);

/** Put off, or said not to have happened: "Deferred", "Not done", "Selected for development". */
const NOT_YET = says([
  'defer*', 'postpone*', 'on hold', 'parked', 'paused', 'later', 'someday', 'icebox', 'backlog',
  'not', 'to be', 'selected for', 'ready for dev*', 'ready for implementation',
  'zurückgestellt*', 'verschoben*', 'aufgeschoben*', 'vertagt*', 'pausiert*', 'geparkt*', 'später',
  'nicht', 'bereit für entwicklung', 'bereit für die entwicklung', 'bereit zur entwicklung',
  'reporté*', 'différé*', 'en pause', 'en suspens', 'plus tard', 'pas', 'non', 'prêt pour le développement',
]);

const UNDER_WAY = says([
  'progress', 'doing', 'wip', 'ongoing', 'underway', 'started', 'active', 'review*', 'qa', 'test', 'tests', 'testing',
  'verif*', 'validation', 'staging', 'blocked', 'waiting', 'develop*', 'implement*',
  'in arbeit', 'bearbeitung', 'laufend*', 'läuft', 'begonnen*', 'angefangen*', 'aktiv*', 'umsetzung', 'entwicklung',
  'prüfung', 'prüfen', 'überprüf*', 'testen', 'testphase', 'abnahme', 'freigabe', 'korrektur', 'wartet', 'warten', 'blockiert*',
  'en cours', 'commencé*', 'démarré*', 'relecture', 'à relire', 'revue', 'vérif*', 'à valider', 'développement',
  'en attente', 'bloqué*', 'correction',
]);

const FINISHED = says([
  'done', 'finish*', 'complete', 'completed', 'closed', 'shipped', 'released', 'delivered', 'deployed', 'published',
  'resolved', 'solved', 'fixed', 'live', 'archive', 'archived',
  'erledigt*', 'fertig', 'fertige', 'fertiges', 'fertiggestellt*', 'abgeschlossen*', 'geschlossen*', 'beendet*',
  'ausgeliefert*', 'geliefert*', 'veröffentlicht*', 'umgesetzt*', 'gelöst*', 'behoben*', 'abgenommen*', 'archiv',
  'terminé*', 'fini', 'finie', 'finis', 'finies', 'fait', 'faite', 'faits', 'faites', 'achevé*', 'livré*', 'publié*',
  'résolu*', 'clos', 'clôturé*', 'fermé*',
]);

/** What a column of this name most likely holds. A name that says nothing holds work not started. */
export function guessColumnGroup(name: string): ColumnGroup {
  const text = plain(name);
  if (DROPPED.test(text)) return 'cancelled';
  if (NOT_YET.test(text)) return 'unstarted';
  if (UNDER_WAY.test(text)) return 'started';
  if (FINISHED.test(text)) return 'completed';
  return 'unstarted';
}
