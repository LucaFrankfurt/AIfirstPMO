/**
 * Asking somebody to look at a task, and what their answer does.
 *
 * Every write here is an ordinary edit of this device's own copy, so a review
 * can be asked for and answered on a train. The questions themselves — does
 * this wait, where does approved work go, where does it go back to — are
 * `review.ts` in shared, which the server asks as well.
 *
 * Apart from the components so a test can read it; the runner does not load JSX.
 */
import {
  approvedInto, isReviewColumn, mayEnter, SENT_BACK, sentBackInto, waitsForReview, type State, type Task, type User,
} from '@kolibri/shared';
import { comment, remove, updateTasks } from '../../kernel/sync/mutations';
import { byId, list, useQuery } from '../../kernel/sync/store';
import { asButton } from '../../kernel/sync/sync';

const columnsOf = (projectId: string): State[] => list('state', (state) => state.project_id === projectId);

/**
 * Every task that waits for the person named on it, and who that is.
 *
 * One pass for the whole app rather than one per row, for the reason
 * `openBlockers` in `blocked.ts` gives: `query` keeps an answer by the selector
 * it was asked with, and every caller hands it this one.
 */
export function openReviews(): Map<string, string> {
  const columns = new Map<string, State[]>();
  for (const state of list('state')) columns.set(state.project_id, [...(columns.get(state.project_id) ?? []), state]);
  return new Map(list('task', (task) => !!task.reviewer_id && waitsForReview(task, columns.get(task.project_id) ?? []))
    .map((task) => [task.id, task.reviewer_id!]));
}

/** Who this task waits for, or nothing while nobody is asked to look. */
export const useOpenReview = (task: Task | undefined): string | undefined => useQuery(openReviews).get(task?.id ?? '');

/** Whether it stands in the column for it, whoever is asked. */
export const inReview = (task: Task): boolean => isReviewColumn(byId('state', task.state_id));

/**
 * Since when it has waited for this person: since it came to its column, or
 * since they were last asked, whichever is later. A task can lie in a column
 * for weeks before somebody thinks of whom to ask.
 */
export function waitingSince(task: Task, reviewer: string): number {
  const asked = list('notification', (one) => one.task_id === task.id && one.user_id === reviewer && one.kind === 'review_requested');
  return Math.max(task.state_since ?? task.created_at ?? 0, ...asked.map((one) => one.created_at));
}

/** What waits for this person, whoever has waited longest first. */
export function reviewsFor(me: string, workspaceId: string): { task: Task; since: number }[] {
  return [...openReviews()]
    .filter(([, reviewer]) => reviewer === me)
    .map(([id]) => byId('task', id)!)
    .filter((task) => task.workspace_id === workspaceId)
    .map((task) => ({ task, since: waitingSince(task, me) }))
    .sort((a, b) => a.since - b.since);
}

/**
 * Whom one can ask: everybody who can open every one of these projects.
 *
 * The server refuses the others, and a change made offline would come back
 * refused an hour later. So they are not offered.
 */
export function askable(people: User[], projectIds: Iterable<string>): User[] {
  const closed = [...projectIds].filter((id) => byId('project', id)?.visibility === 'private')
    .map((id) => new Set(list('projectMember', (row) => row.project_id === id).map((row) => row.user_id)));
  return people.filter((person) => closed.every((inside) => inside.has(person.id)));
}

/** The two answers, each with the column it leads to. One that is missing cannot be given here. */
export interface Answers { approve?: State; back?: State }

/**
 * What this person can answer about a task: something that waits, or that
 * stands in the column for it with nobody asked. Nothing for anything else,
 * nor for somebody who may only read.
 *
 * A column that does not let them in is passed over, not offered and refused.
 */
export function answersFor(task: Task, role: string | undefined): Answers | null {
  if (!role || role === 'guest' || task.archived) return null;
  const columns = columnsOf(task.project_id);
  if (!inReview(task) && !waitsForReview(task, columns)) return null;
  const open = columns.filter((column) => column.id === task.state_id || mayEnter(column.allowed_roles, role));
  const answers = { approve: approvedInto(open), back: sentBackInto(open, task.state_id) };
  return answers.approve || answers.back ? answers : null;
}

/** Approved: into the finished column. Returns the way back. */
export const approve = (task: Task, column: State): (() => void) => updateTasks([task], { state_id: column.id }).undo;

/**
 * Not there yet: the sentence as a comment, and the card back to where it is
 * worked on. Returns the way back, which takes both away again.
 *
 * The comment first, and both marked: the server then tells whoever is on the
 * task once, with the sentence, instead of twice. The reviewer's name stays
 * for the next round — except in a project without a column for reviews, where
 * the name is all that says something waits.
 */
export function sendBack(task: Task, column: State, sentence: string, me: string): () => void {
  let said = '';
  let undo = (): void => undefined;
  asButton(SENT_BACK, () => {
    said = comment({ task_id: task.id }, sentence.trim(), me);
    undo = updateTasks([task], { state_id: column.id, ...(inReview(task) ? {} : { reviewer_id: null }) }).undo;
  });
  return () => { undo(); remove('comment', said); };
}
