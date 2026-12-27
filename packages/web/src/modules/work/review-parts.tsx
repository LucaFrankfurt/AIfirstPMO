/** A review on the screen: who is asked, their two answers, and what waits for the reader. The rules are in `review.ts`. */
import { useState, type ReactNode } from 'react';
import type { State, Task } from '@kolibri/shared';
import { relativeTime } from '../../kernel/design-system/format';
import { useMinute } from '../../kernel/design-system/minute';
import { useOpenTask } from '../../kernel/design-system/navigation';
import { Avatar } from '../../kernel/design-system/ui/avatar';
import { Button } from '../../kernel/design-system/ui/button';
import { formField, Textarea } from '../../kernel/design-system/ui/field';
import { Icon } from '../../kernel/design-system/ui/icon';
import { MenuButton, type MenuEntry, type MenuItem } from '../../kernel/design-system/ui/menu-button';
import { Sheet } from '../../kernel/design-system/ui/sheet';
import { useToast } from '../../kernel/design-system/ui/toast';
import { useProjectPeople } from '../../kernel/identity/project-people';
import { useCanWrite, useMe, useMemberMap, useMembers, useSession } from '../../kernel/identity/session';
import { outsideOf } from '../../kernel/identity/who-is-in';
import { useI18n, useT } from '../../kernel/i18n/i18n';
import { update } from '../../kernel/sync/mutations';
import { useQuery } from '../../kernel/sync/store';
import { answersFor, inReview, reviewsFor, sendBack, useOpenReview, waitingSince } from './review';
import { gate, gateSentence } from '../planning/needs';
import { TaskRow } from './task-parts';
import { useChangeTasks } from './use-gate';

/** The people who can be asked, as rows of a menu. */
function useReviewerItems(projectId: string, chosen: string | null | undefined, choose: (id: string | null) => void): MenuItem[] {
  const t = useT();
  const { people, invite } = useProjectPeople(projectId);
  const members = useMembers();
  // Whoever is asked and has since left the project stays in the list and is called that, as with whoever has the task.
  const outside = members.filter((person) => person.id === chosen && !people.includes(person));
  return [
    { id: 'nobody', label: t('common.nobody'), selected: !chosen, onSelect: () => choose(null) },
    ...[...people, ...outside].map((person) => ({
      id: person.id, label: person.name, icon: <Avatar user={person} size={20} />,
      hint: outside.includes(person) ? t('people.notIn') : undefined,
      selected: person.id === chosen, onSelect: () => choose(person.id),
    })),
    ...invite,
  ];
}

export function ReviewerPicker({ task }: { task: Task }) {
  const t = useT();
  const reviewer = useMemberMap().get(task.reviewer_id ?? '');
  const items = useReviewerItems(task.project_id, reviewer?.id, (id) => update('task', task.id, { reviewer_id: id }));
  // Said where the name stands: the task waits for somebody who cannot open it.
  const outside = useQuery(() => !!reviewer && outsideOf([reviewer.id], task.project_id).length > 0, [reviewer, task.project_id]);
  return (
    <MenuButton items={items} search variant="ghost" size="sm" title={t('task.reviewer')}>
      {reviewer ? <Avatar user={reviewer} size={20} /> : <Icon name="eye" size={14} />}
      <span className="truncate">{reviewer?.name ?? <span className="text-muted">{t('common.nobody')}</span>}</span>
      {outside && <span className="flex-none text-label text-muted">{t('people.notIn')}</span>}
    </MenuButton>
  );
}

/**
 * Giving one of the two answers, from the strip or from the pane's menu.
 *
 * "Send back" asks for its sentence first. Work that comes back without one is
 * a riddle, and the person who could solve it is the one who has just left.
 */
function useAnswer(task: Task): {
  approve?: () => void; back?: () => void; dialog: ReactNode;
} {
  const { t, locale } = useI18n();
  const toast = useToast();
  const me = useMe();
  const { role } = useSession();
  const [asking, setAsking] = useState<State | null>(null);
  const answers = useQuery(() => answersFor(task, role), [task, role]);
  const change = useChangeTasks();
  /** Whether the column will not have the task, having said why. */
  const kept = (column: State): boolean => {
    const asked = gate([task], () => ({ state_id: column.id }));
    if (asked.kept.length) toast(gateSentence(asked, t, locale));
    return asked.kept.length > 0;
  };
  return {
    approve: answers?.approve && (() => {
      change([task], { state_id: answers.approve!.id }, () => t('review.approved', { task: task.identifier, state: answers.approve!.name }));
    }),
    // Asked before the sentence is written: one that cannot be sent is one written for nothing.
    back: answers?.back && (() => { if (!kept(answers.back!)) setAsking(answers.back!); }),
    dialog: asking && (
      <WhatIsMissing
        task={task} onClose={() => setAsking(null)}
        onSend={(sentence) => {
          setAsking(null);
          const undo = sendBack(task, asking, sentence, me);
          toast(t('review.sentBack', { task: task.identifier, state: asking.name }), { label: t('action.undo'), run: undo });
        }}
      />
    ),
  };
}

function WhatIsMissing({ task, onClose, onSend }: { task: Task; onClose: () => void; onSend: (sentence: string) => void }) {
  const t = useT();
  const [sentence, setSentence] = useState('');
  const send = () => { if (sentence.trim()) onSend(sentence); };
  return (
    <Sheet
      title={t('review.sendBackTitle', { task: task.identifier })} onClose={onClose} dirty={!!sentence.trim()}
      footer={(
        <>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary" disabled={!sentence.trim()} onClick={send}>{t('review.sendBack')}</Button>
        </>
      )}
    >
      <div className={formField}>
        <label htmlFor="review-missing">{t('review.missing')}</label>
        <Textarea
          id="review-missing" rows={3} autoFocus value={sentence}
          onChange={(event) => setSentence(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) send(); }}
        />
      </div>
      <p className="mb-0 mt-2 text-label text-muted">{t('review.missingHint')}</p>
    </Sheet>
  );
}

/**
 * The question, put to the one it is put to: above everything they are asked
 * to look at, with the two answers beside it.
 */
export function ReviewQuestion({ task }: { task: Task }) {
  useMinute(); // re-reads the age below once a minute — `design-system/minute.ts`
  const t = useT();
  const me = useMe();
  const asked = useOpenReview(task) === me;
  const since = useQuery(() => (asked ? waitingSince(task, me) : 0), [task, me, asked]);
  const answer = useAnswer(task);
  if (!asked) return answer.dialog;
  return (
    <section className="mb-4 flex flex-wrap items-center gap-2 rounded-lg bg-accent-soft px-3 py-2" aria-label={t('myWork.reviews')}>
      <Icon name="eye" size={16} className="flex-none text-accent" />
      <span className="min-w-0 flex-1 basis-40 text-body">
        {t('review.yours')} <span className="whitespace-nowrap text-label text-soft">{relativeTime(since)}</span>
      </span>
      {(answer.approve || answer.back) && (
        <span className="flex flex-none gap-2">
          {answer.back && <Button size="sm" onClick={answer.back}>{t('review.sendBack')}</Button>}
          {answer.approve && <Button size="sm" variant="primary" onClick={answer.approve}>{t('review.approve')}</Button>}
        </span>
      )}
      {answer.dialog}
    </section>
  );
}

/**
 * The review in the pane's menu, for everybody the strip above is not for:
 * the two answers while there is something to answer, and whom to ask while
 * the row that says so is not among the properties.
 */
export function useReviewMenu(task: Task | undefined): { items: MenuEntry[]; dialog: ReactNode } {
  const t = useT();
  const canWrite = useCanWrite();
  const me = useMe();
  const mine = useOpenReview(task) === me;
  const held = task ?? ({ id: '', project_id: '' } as Task);
  const answer = useAnswer(held);
  const people = useReviewerItems(held.project_id, held.reviewer_id, (id) => update('task', held.id, { reviewer_id: id }));
  if (!task || !canWrite) return { items: [], dialog: null };
  return {
    dialog: answer.dialog,
    items: [
      ...(!mine && answer.approve ? [{ id: 'approve', label: t('review.approve'), icon: <Icon name="check" size={14} />, onSelect: answer.approve }] : []),
      ...(!mine && answer.back ? [{ id: 'send-back', label: t('review.sendBack'), icon: <Icon name="undo" size={14} />, onSelect: answer.back }] : []),
      ...(task.reviewer_id || inReview(task) ? [] : [{
        id: 'ask-review', label: t('task.askReview'), icon: <Icon name="eye" size={14} />, search: people.length > 8,
        // Nobody is asked, which is why this is here: there is no name to take off.
        items: people.filter((one) => one.id !== 'nobody'),
      }]),
    ],
  };
}

/** What others wait for the reader to look at: first on the day's screen, because somebody cannot go on until it is done. */
export function WaitingReviews() {
  useMinute();
  const t = useT();
  const me = useMe();
  const { workspaceId } = useSession();
  const openTask = useOpenTask();
  const members = useMemberMap();
  const waiting = useQuery(() => reviewsFor(me, workspaceId), [me, workspaceId]);
  if (!waiting.length) return null;
  return (
    <section aria-label={t('myWork.reviews')}>
      <h2 className="day-heading">{t('myWork.reviews')} <span className="count">{waiting.length}</span></h2>
      {waiting.map(({ task, since }) => {
        const names = (task.assignees ?? []).map((id) => members.get(id)?.name).filter(Boolean).join(', ');
        return (
          <TaskRow
            key={task.id} task={task} onOpen={openTask} showProject
            review={names ? t('review.from', { names, since: relativeTime(since) }) : relativeTime(since)}
          />
        );
      })}
    </section>
  );
}
