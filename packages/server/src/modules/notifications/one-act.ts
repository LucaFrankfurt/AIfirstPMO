/**
 * One act, one notice — where a program does several things in one go.
 *
 * A commit that finishes a task leaves a line on it and moves it. A rule that
 * finishes a card's parts moves twelve of them for one press. Each of those is a
 * write of its own, and each was a notice of its own: the same news twice, or
 * twelve times. A person who comments and then moves a card has done two things;
 * a program that does it in one run has done one.
 *
 * So the writes of one run — they carry the same chain — are looked at together
 * once they are all there. What was said on a task that was finished in the same
 * run goes out with the finish. Parts of one task that a rule finished are told
 * as that, to everybody who would have heard about more than one of them.
 */
import { markdownAsText, type EntityName } from '@kolibri/shared';
import { beforeCommit, get, type Row } from '../../kernel/platform/db/index.ts';
import { translatorFor } from '../../kernel/i18n/i18n.ts';
import { canSeeSubject, type WriteOpts } from '../../kernel/write-path/repo.ts';
import { cameAbout, faceFor, isNews } from './audience.ts';
import { createNotification } from './notify.ts';
import { aboutState } from './task-news.ts';

interface Ending { row: Row; before: Row; changed: Record<string, unknown>; opts: WriteOpts }
interface Run {
  /** What was finished or dropped in it, by task. */
  ended: Map<string, Ending>;
  /** What was said on a task in it, the last of it. */
  said: Map<string, string>;
  /** `person:task` pairs one notice about several has covered. */
  covered: Set<string>;
}

/** By the chain itself, which lives as long as the run does. */
const runs = new WeakMap<object, Run>();

const chainOf = (opts: WriteOpts): { id?: string } | undefined => {
  const chain = opts.cause?.chain;
  return chain && typeof chain === 'object' ? chain : undefined;
};
const runOf = (opts: WriteOpts): Run | undefined => {
  const chain = chainOf(opts);
  return chain && runs.get(chain);
};

/** On `onWrite`, while the run is still going: nobody is told anything before it is over. */
export function noteTogether(entity: EntityName, row: Row, before: Row | undefined, changed: Record<string, unknown>, opts: WriteOpts): void {
  const chain = chainOf(opts);
  if (!chain || row.deleted_at) return;
  const comment = entity === 'comment' && !before && row.task_id;
  const ending = entity === 'task' && before && changed.state_id !== undefined
    && [...aboutState(row, before, changed, opts).values()].some(({ kind }) => kind === 'finished' || kind === 'dropped');
  if (!comment && !ending) return;
  const run = runs.get(chain) ?? { ended: new Map(), said: new Map(), covered: new Set() };
  runs.set(chain, run);
  if (comment) run.said.set(String(row.task_id), String(row.body ?? ''));
  if (!ending) return;
  run.ended.set(String(row.id), { row, before: before!, changed, opts });
  beforeCommit(`run:${chain.id}`, () => tellParts(run));
}

/** Whether this task is still where that write put it. A rule that failed took its writes back, and not the note of them. */
const stands = ({ row }: Ending): boolean => get<Row>(`SELECT state_id FROM tasks WHERE id = ?`, row.id)?.state_id === row.state_id;

function tellParts(run: Run): void {
  for (const [id, ending] of run.ended) if (!stands(ending)) run.ended.delete(id);
  const parts = new Map<string, Map<string, Ending[]>>();
  for (const ending of run.ended.values()) {
    const { row, before, changed, opts } = ending;
    if (!row.parent_id || opts.cause?.door !== 'rule' || !isNews(opts)) continue;
    for (const [userId, { kind }] of aboutState(row, before, changed, opts)) {
      if (kind !== 'finished' || run.covered.has(`${userId}:${row.id}`) || !canSeeSubject(userId, 'task', String(row.id))) continue;
      const byPerson = parts.get(String(row.parent_id)) ?? new Map<string, Ending[]>();
      parts.set(String(row.parent_id), byPerson.set(userId, [...(byPerson.get(userId) ?? []), ending]));
    }
  }
  for (const [parentId, byPerson] of parts) {
    const whole = get<Row>(`SELECT identifier, title FROM tasks WHERE id = ?`, parentId);
    for (const [userId, theirs] of byPerson) {
      if (theirs.length < 2 || !whole || !canSeeSubject(userId, 'task', parentId)) continue;
      const t = translatorFor(userId);
      const { opts, row } = theirs[0];
      createNotification({
        workspaceId: String(row.workspace_id), userId, kind: 'finished',
        title: t('notify.finishedParts', { count: theirs.length, identifier: whole.identifier, title: whole.title }),
        body: cameAbout(t, userId, opts), taskId: parentId, actorId: faceFor(userId, opts),
      });
      for (const part of theirs) run.covered.add(`${userId}:${part.row.id}`);
    }
  }
}

/** Whether this person has been told about this task as one of several. */
export const toldTogether = (userId: string, taskId: string, opts: WriteOpts): boolean => !!runOf(opts)?.covered.has(`${userId}:${taskId}`);

/** What the same run said on the task it finished or dropped, which is then the second half of that notice. */
export const saidWith = (taskId: string, opts: WriteOpts): string | null => {
  const said = runOf(opts)?.said.get(taskId);
  return said ? markdownAsText(said).slice(0, 280) || null : null;
};

/** Whether whoever would hear of this comment hears of the finish that came with it. */
export function goesWithEnding(taskId: string, opts: WriteOpts): boolean {
  const ending = runOf(opts)?.ended.get(taskId);
  return !!ending && stands(ending);
}
