/**
 * A widget's test questions: real ones, each with what its answer has to be,
 * so that whoever changes a page, the style or the model can ask them all
 * again and see which answers no longer hold.
 *
 * One a line, and kept as the line it was typed as. The form is a text box and
 * the tool takes strings, so a stored shape of its own would be a second way
 * to write the same thing.
 */
import type { HandoverReason } from '../../kernel/registry/types.ts';

export const TEST_QUESTIONS_MAX = 60;
/** A question as a visitor writes it and the words expected, not a letter. */
export const TEST_QUESTION_CHARS = 500;

/**
 * A line taken apart: `How much is the Team plan? = 49`. What is wanted is
 * words the answer has to say, `?` for a question that has to go to the team,
 * or nothing, for one the pages have to answer.
 *
 * The last `=` that stands after a space or a question mark, because an
 * address in a question or in what is wanted (`…?tab=plans`) holds one too.
 */
export function testOf(line: string): { question: string; wanted: string } {
  const match = /^(.*[\s?]|)=\s*(.*)$/.exec(line);
  return match ? { question: match[1].trim(), wanted: match[2].trim() } : { question: line.trim(), wanted: '' };
}

/**
 * The lines as they are kept, from the form's text or a tool's list. One that
 * is too long is dropped rather than cut: what is wanted stands at its end,
 * and without it the line would test something else and still pass. The same
 * question may stand twice, wanting two different things.
 */
export function cleanTestQuestions(value: unknown): string[] {
  const rows: unknown[] = typeof value === 'string' ? value.split('\n') : Array.isArray(value) ? value : [];
  const lines = rows.map((row) => (typeof row === 'string' ? row.replace(/\s+/g, ' ').trim() : ''))
    .filter((line) => line.length <= TEST_QUESTION_CHARS && testOf(line).question);
  return [...new Set(lines)].slice(0, TEST_QUESTIONS_MAX);
}

/** What came instead of what was wanted. `failed`: the model's reply could not be read, which proves nothing either way. */
export type TestMiss = 'missing' | 'handover' | 'answered' | 'unsourced' | 'failed';

/** One test question asked and judged. */
export interface TestResult {
  ok: boolean;
  why: TestMiss | null;
  answer: string;
  /** The titles of the pages the answer rests on. */
  sources: string[];
  handover: boolean;
}

/** An answer as it is read: no bold, a link by its words, and one kind of space — "49 €" is written with several. */
const asRead = (text: string): string =>
  text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|`/g, '').replace(/\s+/g, ' ').toLowerCase();

/** Whether the words are in it, and a number only as one of its own: a price gone from 49 to 149 still holds "49". */
const holds = (text: string, wanted: string): boolean => {
  const words = wanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`${/^\d/.test(wanted) ? '(?:^|\\D)' : ''}${words}${/\d$/.test(wanted) ? '(?!\\d)' : ''}`).test(text);
};

/** Why an answer is not what the line wants, or null where it is. */
export function missOf(wanted: string, said: { answer: string; sources: string[]; handover: boolean; why?: HandoverReason }): TestMiss | null {
  // Before the rest: an unreadable reply is passed to the team as well, and
  // would tick every question that is meant to go there.
  if (said.why === 'failed') return 'failed';
  if (wanted === '?') return said.handover ? null : 'answered';
  if (said.handover) return 'handover';
  if (wanted) return holds(asRead(said.answer), asRead(wanted)) ? null : 'missing';
  return said.sources.length ? null : 'unsourced';
}
