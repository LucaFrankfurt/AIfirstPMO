/**
 * The lines of the visitor's conversation as the window holds them, and what
 * hearing one does to them.
 *
 * Apart from the window because it went wrong where nobody was looking: which
 * pending line a stored one stands for is decided here, and a wrong pick takes
 * a visitor's words off the screen.
 */
import type { ConversationFile, ProposedAction } from '@kolibri/shared';

export interface Line {
  id: string;
  author: 'visitor' | 'agent' | 'bot';
  agent: string | null;
  body: string;
  files: ConversationFile[];
  /** The knowledge pages a model's answer rests on, by title. */
  sources?: string[];
  /** The same pages, each with where the visitor can read it — none where it has no public address. */
  source_links?: { title: string; url: string | null }[];
  /** The addresses a model's line may link to, checked by the server; nothing else in it is a link. */
  links?: string[];
  /** What can be tapped under a model's line: questions to go on with, or answers to the one it asked back. */
  suggestions?: string[];
  /** What the visitor made of it. */
  rating?: string | null;
  /** The first name of whoever of the team this answer rests on the word of. */
  confirmed_by?: string | null;
  /** What a model's line offers to do in the host's app. */
  action?: ProposedAction | null;
  created_at: number;
  seq: number;
  pending?: boolean;
  failed?: boolean;
}

export const merge = (lines: Line[], line: Line): Line[] =>
  [...lines.filter((one) => one.id !== line.id), line].sort((a, b) => a.created_at - b.created_at || a.seq - b.seq);

/**
 * A line the server knows, into what the window shows. The visitor's own can
 * arrive before the post that sent it has answered — on the stream, or in the
 * first reading of a conversation that line has just opened. It replaces the
 * pending copy, or the window shows it twice until the answer arrives.
 *
 * Only the first time it is heard. A stored line is said again when something
 * about it changes, and by then the pending one with the same words is another:
 * two pictures sent without a word have the same, none.
 */
export const hear = (lines: Line[], line: Line): Line[] => merge(
  line.author === 'visitor' && !lines.some((one) => one.id === line.id)
    ? lines.filter((one) => !(one.pending && one.body === line.body)) : lines,
  line,
);
