/**
 * What a widget's assistant works from, as a tree to be drawn: its pages by the
 * way they are reached, and its rules.
 *
 * Apart from the drawing for the reason `page-tree.ts` is: which branch stands
 * open and what a closed one hides is arithmetic, and arithmetic is worth
 * proving without a browser.
 */

/** Why a page is not read. The server's words (`KnowledgeSkip` in `modules/support/knowledge.ts`). */
export type Skip = 'deleted' | 'private' | 'not_public_knowledge' | 'superseded';

export interface ReachedPage {
  id: string;
  /** Null where this person may not open it. */
  title: string | null;
  /** The page it was reached through; null for one the widget names. */
  under: string | null;
  skipped: Skip | null;
  chars: number;
  chars_read: number;
  used: number;
}

export interface FlowNode {
  id: string;
  label: string;
  /** A short fact beside the label: how many, which path. */
  note?: string;
  /** A rule in its own words, which may be a paragraph. */
  text?: string;
  /** Where it can be opened. */
  to?: string;
  /** Answers that rested on it; only a page has any. */
  used?: number;
  /** Why it is not read, or not all of it. */
  warn?: string;
  /** Nothing here reaches an answer: a page that is not read, a rule nobody set. */
  faint?: boolean;
  kids: FlowNode[];
}

/** The pages as they hang under each other. A page whose way is unknown stands with the named ones rather than nowhere. */
export function pageFlow(pages: ReachedPage[], describe: (page: ReachedPage) => Omit<FlowNode, 'id' | 'used' | 'kids'>): FlowNode[] {
  const nodes = new Map<string, FlowNode>();
  const top: FlowNode[] = [];
  for (const page of pages) {
    const node: FlowNode = { ...describe(page), id: page.id, used: page.used, kids: [] };
    nodes.set(page.id, node);
    ((page.under && nodes.get(page.under)?.kids) || top).push(node);
  }
  return top;
}

/**
 * What a closed branch hides: how much, how many of it were a source, and how
 * many are not read as they should be. How many and not how often: an answer
 * rests on several pages, so their counts added up came to more answers than
 * the widget had given.
 */
export function below(node: FlowNode): { nodes: number; used: number; warned: number } {
  const sum = { nodes: 0, used: 0, warned: 0 };
  for (const kid of node.kids) {
    const under = below(kid);
    sum.nodes += 1 + under.nodes;
    sum.used += (kid.used ? 1 : 0) + under.used;
    sum.warned += (kid.warn ? 1 : 0) + under.warned;
  }
  return sum;
}

/** How many nodes a level may bring and still be opened by itself: about what one look takes in. */
const AT_ONCE = 12;

/**
 * The pages that stand open at first: a level at a time from the named ones,
 * while the next one brings no more than one look takes in. A whole level or none of
 * it — with every small branch open and every large one shut, which one is
 * large would be the first thing the picture said. A hundred pages drawn at
 * once are a wall, and a handful behind five presses are a chore.
 */
export function openAtFirst(nodes: FlowNode[]): string[] {
  const open: string[] = [];
  for (let level = nodes; level.length;) {
    const next = level.flatMap((node) => node.kids);
    if (next.length > AT_ONCE) break;
    open.push(...level.filter((node) => node.kids.length).map((node) => node.id));
    level = next;
  }
  return open;
}

/** Every branch there is, for "open all". */
export const branches = (nodes: FlowNode[]): string[] =>
  nodes.flatMap((node) => (node.kids.length ? [node.id, ...branches(node.kids)] : []));
