/**
 * Reading a page for the lines that belong to somebody, and giving lines away.
 *
 * Both work on **source lines**, counted from 0, and that is the whole contract
 * with the screen. The renderer writes the same number onto every block of a
 * page as `data-line` (see `MarkdownOptions.lines`), so a selection in the
 * rendered page becomes a set of line numbers without any searching — which is
 * what lets a finding like ``**F-03** SQL injection in `users.ts` `` be picked
 * whole. The passage a comment anchors to is found by quoting it, and a quote
 * that crosses markup is not in the source to be found; a line number is.
 *
 * A line here is a line of the source. A paragraph written over three lines
 * is three of them, and the renderer numbers it by its last — which is where
 * a marker written for the whole paragraph goes.
 */
import { ASSIGNEE, resolveHandle, type Assignable } from './assignee.ts';
import { fencedLines, withoutCode } from './links.ts';
import { markdownAsText } from './markdown.ts';

export interface AssignedLine {
  /** Which source line, from 0 — the `data-line` the renderer drew it with. */
  line: number;
  /** The line as it reads: no markers, no list mark, no emphasis. */
  text: string;
  /** The handles written on it, in order. */
  handles: string[];
  /** Whom they name — only the handles that name exactly one person. */
  people: string[];
  /** Ticked or not, for a checklist item; null for any other line. */
  done: boolean | null;
}

/** A checklist item's box, after whatever quote it sits in. */
const BOX = /^\s*(?:>\s?)*\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s/;

/** The rows of dashes that make a table one, which belong to nobody. */
const DELIMITER_ROW = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

/** `---` and `===` under a paragraph, and a rule on its own. */
const UNDERLINE_OR_RULE = /^\s*(?:=+|-+|(?:[-*_]\s*){3,})\s*$/;

/**
 * Whether a marker may go on this line at all.
 *
 * Code, empty lines and the lines that only shape something else — a table's
 * delimiter row, a heading's underline, a rule — are nobody's. The renderer
 * never numbers them, so the screen cannot offer them; this is for a caller
 * that names lines by hand, over MCP.
 */
function ownable(line: string, fenced: boolean): boolean {
  if (fenced || !line.trim()) return false;
  if (UNDERLINE_OR_RULE.test(line)) return false;
  return !(line.includes('-') && line.includes('|') && DELIMITER_ROW.test(line));
}

/**
 * Which of these lines can carry an owner, in order, each once.
 *
 * The question `assignLines` asks before it writes, offered on its own for a
 * caller that wants to say which of the lines it was given were refused.
 */
export function ownableLines(source: string, lines: readonly number[]): number[] {
  const all = String(source ?? '').split('\n');
  const fenced = fencedLines(all);
  return [...new Set(lines)]
    .filter((at) => Number.isInteger(at) && at >= 0 && at < all.length && ownable(all[at], fenced[at]))
    .sort((a, b) => a - b);
}

/** One line as plain words, for a list of what somebody has to do. */
export function lineText(line: string): string {
  let text = line.replace(ASSIGNEE, '')
    .replace(/^\s*(?:>\s?)*/, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, '')
    .replace(/^\s{0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/, '$1');
  // A table row reads as its cells, without the pipes between them.
  if (/^\s*\|.*\|\s*$/.test(text)) {
    text = text.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((cell) => cell.trim()).filter(Boolean).join(' · ');
  }
  return markdownAsText(text).replace(/\s+/g, ' ').trim();
}

/**
 * Every line of the page that carries a marker, top to bottom.
 *
 * A marker inside code is an example of the syntax, not an assignment, and is
 * not read — the same rule the renderer follows, through the same masking
 * (`withoutCode`), so a line is somebody's here exactly when it is drawn as
 * theirs.
 */
export function assignedLines(source: string, people: readonly Assignable[]): AssignedLine[] {
  const text = String(source ?? '').replace(/\r\n?/g, '\n');
  if (!text.includes('{@')) return [];
  const lines = text.split('\n');
  const masked = withoutCode(text).split('\n');
  const found: AssignedLine[] = [];
  for (let at = 0; at < lines.length; at++) {
    const handles = [...masked[at].matchAll(ASSIGNEE)].map((match) => match[1]);
    if (!handles.length) continue;
    const named = handles
      .map((handle) => resolveHandle(people, handle)?.id)
      .filter((id): id is string => !!id);
    const box = BOX.exec(lines[at]);
    found.push({
      line: at,
      text: lineText(lines[at]),
      handles,
      people: [...new Set(named)],
      done: box ? box[1].toLowerCase() === 'x' : null,
    });
  }
  return found;
}

/**
 * How many lines each person holds on this page.
 *
 * What the server compares before and after a write to decide whether to tell
 * somebody. A count rather than the lines themselves, because a page autosaves
 * while it is typed in: fixing a typo in Richard's finding changes the line,
 * and a notification for every keystroke of it would be a notification for
 * nothing. Richard holding one more line than before is the event.
 */
export function assignmentCounts(source: string, people: readonly Assignable[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const entry of assignedLines(source, people)) {
    for (const id of entry.people) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/**
 * Where on a line its marker belongs.
 *
 * At the end of what the line says, which is not always the end of the line:
 *
 * - a table row keeps its closing pipe, so the marker goes into the last cell
 *   rather than after the table;
 * - a heading keeps its closing hashes (`## Title ##`), which the renderer only
 *   recognises as decoration while they are last;
 * - a line asking for a break — two spaces, or a backslash — keeps asking.
 */
function place(line: string, marker: string): string {
  const cr = line.endsWith('\r') ? '\r' : '';
  const body = cr ? line.slice(0, -1) : line;
  const tail = /^\s*\|.*\|\s*$/.test(body) ? /\s*\|\s*$/.exec(body)
    : /^\s{0,3}#{1,6}\s/.test(body) ? /\s+#+\s*$/.exec(body)
      : /(?:\s*\\|\s{2,})$/.exec(body);
  const cut = tail ? tail.index : body.replace(/\s+$/, '').length;
  const head = body.slice(0, cut).replace(/\s+$/, '');
  return `${head} ${marker}${body.slice(cut)}${cr}`;
}

/**
 * The lines' markers taken off, and — given a handle — one put back.
 *
 * One owner per line when it is done from here: giving a finding to Ada takes
 * it from Richard, which is what "assign this to" means everywhere else in the
 * app. Somebody who wants two names on a line can still write two markers by
 * hand, and both are read.
 *
 * Only the markers outside code come off, so `` `{@richard}` `` written as an
 * example on the line stays an example. Line numbers past the end, and lines
 * nobody can own (`ownable`), are left as they are.
 */
export function assignLines(source: string, lines: readonly number[], handle: string | null): string {
  const text = String(source ?? '');
  const all = text.split('\n');
  const masked = withoutCode(text.replace(/\r/g, ' ')).split('\n');
  const marker = handle ? `{@${handle}}` : null;
  for (const at of ownableLines(text, lines)) {
    // Cut from the end backwards, so an earlier marker's offsets still hold.
    let line = all[at];
    const spans = [...masked[at].matchAll(ASSIGNEE)].reverse();
    for (const match of spans) {
      const start = match.index!;
      const end = start + match[0].length;
      // The space in front goes with it, or every reassignment leaves one more.
      const from = start > 0 && /[ \t]/.test(line[start - 1]) ? start - 1 : start;
      line = line.slice(0, from) + line.slice(end);
    }
    all[at] = marker ? place(line, marker) : line;
  }
  return all.join('\n');
}
