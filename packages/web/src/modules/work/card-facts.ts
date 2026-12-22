/**
 * What a board's card says besides the usual.
 *
 * A card carried nine facts, and three of them — the cycle, the module, the
 * points — are the same word on most cards of a board, or a number only a
 * planning meeting reads. A card is its title, its labels, when it is due, how
 * much it matters and whose it is; these three are a press away in the board's
 * *View* menu, for whoever plans by them.
 *
 * On this device, like a folded panel, and not in a saved view: it is how
 * somebody reads a board, not which tasks are on it.
 */
import { useSyncExternalStore } from 'react';

export const CARD_FACTS = ['cycle', 'module', 'estimate'] as const;
export type CardFact = (typeof CARD_FACTS)[number];

const KEY = 'kolibri.card-facts';
const waiting = new Set<() => void>();

function read(): readonly CardFact[] {
  try {
    const held = (localStorage.getItem(KEY) ?? '').split(',');
    return CARD_FACTS.filter((fact) => held.includes(fact));
  } catch {
    return [];
  }
}

let shown = read();

export function toggleCardFact(fact: CardFact): void {
  shown = CARD_FACTS.filter((one) => (one === fact ? !shown.includes(one) : shown.includes(one)));
  try { localStorage.setItem(KEY, shown.join(',')); } catch { /* private window: it lasts as long as the tab */ }
  waiting.forEach((tell) => tell());
}

const listen = (tell: () => void) => {
  waiting.add(tell);
  return () => { waiting.delete(tell); };
};

export const useCardFacts = (): readonly CardFact[] => useSyncExternalStore(listen, () => shown);
