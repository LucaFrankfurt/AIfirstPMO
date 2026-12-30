/**
 * What of a text that is still being written can be shown.
 *
 * An answer is Markdown, and half of one is not half an answer: it is a row of
 * asterisks, a table with no rows, an address in brackets. So whatever is
 * unfinished is either shown as what it is going to be — a bold name is bold
 * from its first letter — or held back until it is whole, as a chart is.
 *
 * Pure, and here rather than in the renderer: the renderer is told the truth
 * about a finished text, and this is only ever about one that is not.
 */

const isRow = (line: string | undefined): boolean => /^\s*\|/.test(line ?? '');
/** A line with its marker and no word yet: a bullet, a number, a heading, the start of a fence or a rule. */
const ONLY_MARKER = /^\s*(?:[-*+]|\d{1,3}[.)]?|#{1,6}|>|`{1,3}|-{2,}|\*{2,3})?\s*$/;

/** The line being written, with what it has opened closed. */
function closed(line: string): string {
  let text = line
    // A link is its words until its address is there, and until then only that.
    .replace(/\[([^\]\n]*)\]\([^)\n]*$/, '$1')
    .replace(/\[([^\]\n]*)\]?$/, '$1')
    // One star of two.
    .replace(/(^|[^*])\*$/, '$1');
  for (const mark of ['**', '`']) {
    if (text.split(mark).length % 2) continue;
    const at = text.lastIndexOf(mark);
    const inside = text.slice(at + mark.length).trimEnd();
    text = inside ? `${text.slice(0, at)}${mark}${inside}${mark}` : text.slice(0, at);
  }
  return text;
}

export function soFar(text: string): string {
  const lines = text.split('\n');
  const end = lines.length - 1;

  // A fence that is open: a chart is drawn when it is all there.
  let fence = -1;
  lines.forEach((line, at) => { if (/^\s*```/.test(line)) fence = fence < 0 ? at : -1; });
  // A draft is words, and read as they come.
  if (fence >= 0 && /```draft\s*$/.test(lines[fence])) return `${lines.join('\n').replace(/`+$/, '')}\n\`\`\``;
  if (fence >= 0) return lines.slice(0, fence).join('\n').trimEnd();

  // A table: by whole rows, from its first one under the rule on.
  if (isRow(lines[end]) || (!lines[end] && isRow(lines[end - 1]))) {
    let start = end;
    while (isRow(lines[start - 1])) start -= 1;
    return lines.slice(0, end - start < 3 ? start : end).join('\n').trimEnd();
  }

  const before = lines.slice(0, end);
  const last = ONLY_MARKER.test(lines[end]) ? '' : closed(lines[end]);
  return [...before, last].join('\n').trimEnd();
}

/**
 * Where to stop so that no word is shown in two halves: a word that grows
 * jumps to the next line under the reader's eye. A script that writes without
 * spaces has no such place, and stops wherever it is.
 */
export function wordEnd(text: string, upTo: number): number {
  if (upTo >= text.length || /\s/.test(text[upTo])) return Math.min(upTo, text.length);
  for (let at = upTo; at > Math.max(0, upTo - 32); at -= 1) if (/\s/.test(text[at - 1])) return at;
  return upTo < 32 ? 0 : upTo;
}
