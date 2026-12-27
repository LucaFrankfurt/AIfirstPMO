/**
 * What stops working when a column, a label or a template goes.
 *
 * The dialogs that delete one belong to `planning` and `pages`. What rules and
 * buttons say belongs to `automation`, which leans on `planning`, so neither
 * dialog can ask it. This is the shape they meet in; the wiring hands it over.
 * Without it a column was deleted, the review rule that waited for it was
 * switched off, and nobody at the dialog had been told there was one.
 */
export type UsedKind = 'state' | 'label' | 'template';

export interface Use {
  id: string;
  name: string;
  /** Whether the person deleting may change it themselves. The others are switched off either way. */
  mine: boolean;
}

/** Whoever is deleting. Handed in, because who that is is known a storey further up. */
export interface Who { me: string; admin: boolean }

export interface Uses {
  /** The rules and buttons that are on and name this. */
  of: (kind: UsedKind, id: string, who: Who) => Use[];
  /** What the ones are called that are for every project and go by a column's name: they stay on, and find none here any more. */
  here: (stateId: string) => string[];
  /** Have them name another one. Answers with the way back. */
  replace: (kind: UsedKind, from: string, to: string) => Promise<() => Promise<void>>;
  /** Switch these on again: what they name is back. */
  resume: (ids: string[]) => void;
}

let uses: Uses | null = null;

/** @port which rules and buttons name a column, a label or a template */
export function provideUses(own: Uses): void {
  uses = own;
}

export const usesOf: Uses['of'] = (kind, id, who) => uses?.of(kind, id, who) ?? [];
export const usesHere: Uses['here'] = (stateId) => uses?.here(stateId) ?? [];
export const replaceUses: Uses['replace'] = async (kind, from, to) => (uses ? uses.replace(kind, from, to) : async () => undefined);
export const resumeUses: Uses['resume'] = (ids) => uses?.resume(ids);
