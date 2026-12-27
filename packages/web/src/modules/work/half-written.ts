/**
 * What somebody has written into an open task and nothing has saved yet.
 *
 * Asked wherever the pane is about to show something else: stepping on to the
 * next task waits for it, and a task that goes from under it leaves it there to
 * be copied. A project is closed, or somebody is taken out of it, in the middle
 * of a sentence, and there is nothing left the sentence could be saved to.
 *
 * Apart from the pane, so that a test can read it.
 */
import type { Task } from '@kolibri/shared';

export interface Writing {
  title: string;
  /** What stands in the description's editor, and whether that is open. */
  description: string;
  editing: boolean;
  /** The line a new sub-task is typed into. */
  subtask: string;
  comment: string;
}

export type HalfWritten = [field: 'title' | 'description' | 'subtask' | 'comment', text: string];

/** `saved` is the task as this device last knew it. */
export function halfWritten({ title, description, editing, subtask, comment }: Writing, saved?: Pick<Task, 'title' | 'description'>): HalfWritten[] {
  const all: HalfWritten[] = [
    // A space at the end of a title is not something anybody has yet to save.
    ['title', title.trim() === (saved?.title ?? '').trim() ? '' : title],
    ['description', editing && description !== (saved?.description ?? '') ? description : ''],
    ['subtask', subtask],
    ['comment', comment],
  ];
  return all.filter(([, text]) => text.trim());
}
