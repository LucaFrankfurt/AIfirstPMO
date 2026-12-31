import { Fragment, Suspense, lazy, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Task } from '@kolibri/shared';
import { useTabStrip } from '../../kernel/design-system/tab-strip';
import { TabButton, TabList } from '../../kernel/design-system/ui/tabs';
import { relativeTime, shortDate } from '../../kernel/design-system/format';
import { useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { list, useQuery, useRow } from '../../kernel/sync/store';
import { createTask, update } from '../../kernel/sync/mutations';
import { addressOf } from '../../kernel/sync/server';
import { useCanWrite, useFeature, useMe, useMemberMap } from '../../kernel/identity/session';
import { TaskReviewPanel } from '../ai-review/task-review';
import { TaskTestingCard } from '../testing/testing-parts';
import { TaskDecisions } from '../decisions/decision-parts';
import { TaskAgendaOrigin } from '../meetings/meeting-parts';
import { Markdown, MarkdownEditor } from '../pages/Markdown';
import { CommentBar, Comments } from './comments';
import { Relations } from './Relations';
import { nextListed } from './refile';
import { TaskExtras } from './task-extras';
import { extrasAbout, onLeaving } from '../../kernel/design-system/extras';
import { halfWritten, type HalfWritten } from './half-written';
import { inReview } from './review';
import { ReviewerPicker, ReviewQuestion, useReviewMenu } from './review-parts';
import { TaskTime } from '../time/time';
import { TaskFields } from './fields';
import { Reporter } from './reporter';
import { TaskTrail } from './task-trail';
import { Attachments } from '../../kernel/files/Attachments';
import {
  AssigneePicker, CyclePicker, LabelPicker, ModulePicker, ParentPicker, ParentTrail,
  PriorityPicker, ProjectPicker, StatePicker, stateOf, useDeleteTask,
} from './task-parts';
import { Empty } from '../../kernel/design-system/ui/empty';
import { Icon } from '../../kernel/design-system/ui/icon';
import { MenuButton } from '../../kernel/design-system/ui/menu-button';
import { drawnOrLeftOut } from '../../kernel/design-system/ui/long-rows';
import { Pane } from '../../kernel/design-system/ui/pane';
import { DateField } from '../../kernel/design-system/ui/date-field';
import { StateDot } from '../../kernel/design-system/ui/marks';
import { useToast } from '../../kernel/design-system/ui/toast';
import { Input, Select, Textarea } from '../../kernel/design-system/ui/field';
import { Button } from '../../kernel/design-system/ui/button';
import { useMinute } from '../../kernel/design-system/minute';

/**
 * Which products and topics this is part of. Fetched rather than imported,
 * for the reason `ProjectKpis` is in `planning/routes/projects.tsx`: a static
 * import would carry the products capability into the first load of every
 * workspace that has it switched off.
 */
const WorkProducts = lazy(() => import('../products/work-products').then((m) => ({ default: m.WorkProducts })));

/** One property: its name, and the control that is its value. */
const Property = ({ name, children }: { name: string; children: ReactNode }) => (
  <div className="prop">
    <span className="prop-name">{name}</span>
    <span className="prop-value [&>button]:justify-start max-[34rem]:[&>button]:justify-end">{children}</span>
  </div>
);

const REPEATS: [string, TranslationKey][] = [
  ['', 'task.repeatsNever'], ['daily', 'task.repeatsDaily'], ['weekly', 'task.repeatsWeekly'],
  ['weekly:2', 'task.repeatsFortnightly'], ['monthly', 'task.repeatsMonthly'],
];

/**
 * The six everybody uses, and the rest when they say something.
 *
 * There were eleven controls in a row that wrapped where it liked, three more
 * in a second row, and the description under both, 480px down. A task with no
 * module, no parent and no repeat was a third made of buttons saying so.
 */
function Properties({ task }: { task: Task }) {
  const t = useT();
  const [all, setAll] = useState(false);
  const extra: { key: string; set: boolean; row: ReactNode }[] = [
    // In the column for it with nobody named is a question too: whom to ask.
    { key: 'reviewer', set: !!task.reviewer_id || inReview(task), row: <Property name={t('task.reviewer')}><ReviewerPicker task={task} /></Property> },
    { key: 'labels', set: !!task.labels?.length, row: <Property name={t('task.labels')}><LabelPicker task={task} /></Property> },
    { key: 'module', set: !!task.module_id, row: <Property name={t('task.module')}><ModulePicker task={task} /></Property> },
    { key: 'parent', set: !!task.parent_id, row: <Property name={t('task.parent')}><ParentPicker task={task} /></Property> },
    {
      key: 'repeats', set: !!task.recurrence, row: (
        <Property name={t('task.repeats')}>
          <Select
            quiet aria-label={t('task.repeats')} value={task.recurrence ?? ''}
            onChange={(event) => update('task', task.id, { recurrence: event.target.value || null })}
          >
            {REPEATS.map(([value, key]) => <option key={value} value={value}>{t(key)}</option>)}
          </Select>
        </Property>
      ),
    },
  ];
  const hidden = extra.filter((one) => !one.set).length;
  return (
    <div className="props">
      <Property name={t('task.state')}><StatePicker task={task} /></Property>
      <Property name={t('task.assignees')}><AssigneePicker task={task} /></Property>
      <Property name={t('task.priority')}><PriorityPicker task={task} /></Property>
      <Property name={t('task.due')}>
        <DateField quiet label={t('task.due')} value={task.due_date} onChange={(value) => update('task', task.id, { due_date: value })} />
      </Property>
      <Property name={t('task.cycle')}><CyclePicker task={task} /></Property>
      <Property name={t('task.estimate')}>
        <Input
          type="number" min={0} step={1} quiet aria-label={t('task.estimate')} placeholder="–"
          value={task.estimate ?? ''}
          onChange={(event) => update('task', task.id, { estimate: event.target.value === '' ? null : Number(event.target.value) })}
        />
      </Property>
      {extra.filter((one) => all || one.set).map((one) => <Fragment key={one.key}>{one.row}</Fragment>)}
      {hidden > 0 && (
        <button type="button" className="props-more" aria-expanded={all} onClick={() => setAll(!all)}>
          {t(all ? 'task.fewerFields' : 'task.moreFields')}
          <Icon name={all ? 'chevronUp' : 'chevronDown'} size={13} />
        </button>
      )}
    </div>
  );
}

/**
 * The tasks on the screen behind, in the order it draws them.
 *
 * Read off that screen rather than worked out from the store: which tasks are
 * listed, in which groups and in what order is what the view, its filter and
 * its folded groups decided, and the one place all of that has come together
 * is the list somebody is looking at. A long one says which rows it has left
 * out, see `ui/long-rows.tsx`.
 */
const listed = (): string[] => [...new Set(drawnOrLeftOut('#content', 'task'))];

/** What each half-written thing is called, where its task has gone from under it. */
const WRITTEN: Record<HalfWritten[0], TranslationKey> = {
  title: 'task.titleLabel', description: 'task.description', subtask: 'task.subtasks', comment: 'trash.kindComment',
};

/** The task before and after this one on that screen. */
function neighbour(taskId: string, step: 1 | -1): string | undefined {
  const ids = listed();
  const at = ids.indexOf(taskId);
  return at < 0 ? undefined : ids[at + step];
}

export function TaskDetail({ taskId, onClose, onOpen, onStep, reply }: {
  taskId: string;
  onClose: () => void;
  onOpen: (task: Task) => void;
  /** Show another task in place of this one, without a step to go back over. */
  onStep: (taskId: string) => void;
  /** Opened to be answered: the comment box has the keyboard. */
  reply?: boolean;
}) {
  useMinute(); // re-reads the ages below once a minute — `design-system/minute.ts`
  const time = useFeature('time');
  const productsOn = useFeature('products');
  const canWrite = useCanWrite();
  const t = useT();
  const task = useRow('task', taskId);
  // As it last was. It can go from under a sentence somebody is writing, and come back.
  const last = useRef(task);
  if (task) last.current = task;
  const known = last.current?.id === taskId ? last.current : undefined;
  const me = useMe();
  const members = useMemberMap();
  const toast = useToast();
  const removal = useDeleteTask();
  const review = useReviewMenu(task);

  const [title, setTitle] = useState(task?.title ?? '');
  const [editingDescription, setEditingDescription] = useState(false);
  const [description, setDescription] = useState(task?.description ?? '');
  const [tab, setTab] = useState<'comments' | 'activity'>('comments');
  const [expanded, setExpanded] = useState(false);
  const strip = useTabStrip(tab);
  const [newSubtask, setNewSubtask] = useState('');
  const [around, setAround] = useState<{ before?: string; after?: string }>({});
  /** The comment nobody has sent, and which task it is about: half a sentence must not follow somebody to the next one. */
  const draft = useRef({ of: taskId, text: '' });
  const onDraft = useCallback((text: string) => { draft.current = { of: taskId, text }; }, [taskId]);
  const unsent = () => (draft.current.of === taskId ? draft.current.text : '');
  const writing = () => halfWritten({ title, description, editing: editingDescription, subtask: newSubtask, comment: unsent() }, known);
  /** A button finished with this one: on to the next, as after a move. See `kernel/design-system/extras.ts`. */
  const leaving = useRef<(ids: string[]) => void>(() => undefined);
  useEffect(() => onLeaving((ids) => leaving.current(ids)), []);

  const comments = useQuery(
    () => list('comment', (c) => c.task_id === taskId).sort((a, b) => a.created_at - b.created_at),
    [taskId],
  );
  const subtasks = useQuery(() => list('task', (t) => t.parent_id === taskId), [taskId]);
  const hasDescription = !!task?.description?.trim();

  useEffect(() => {
    setTitle(known?.title ?? '');
    setDescription(known?.description ?? '');
  }, [taskId, known?.title, known?.description]);

  // What was half typed belongs to the task it was typed in, and the pane shows
  // the next one without being closed in between.
  useEffect(() => { setEditingDescription(false); setNewSubtask(''); }, [taskId]);

  // After the frame, because on a link straight to a task the list behind is
  // drawn in the same pass as this.
  useEffect(() => {
    const frame = requestAnimationFrame(() => setAround({ before: neighbour(taskId, -1), after: neighbour(taskId, 1) }));
    return () => cancelAnimationFrame(frame);
  }, [taskId, task?.state_id]);

  if (!task) {
    const kept = writing();
    return (
      <Pane of={taskId} label={t('task.title')} title={t('task.title')} onClose={onClose} expanded={expanded} onExpand={setExpanded}>
        <Empty icon="search" title={t('task.gone')} hint={t('task.goneHint')} />
        {/* There is nothing left to save it to, so it stays here to be read and copied. */}
        {kept.length > 0 && <p role="status" className="mb-3 text-soft">{t('task.goneKept')}</p>}
        {kept.map(([field, text]) => (
          <section key={field} className="mb-4">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <strong>{t(WRITTEN[field])}</strong>
              <Button size="sm" onClick={() => { void navigator.clipboard?.writeText(text); toast(t('members.copied')); }}>
                <Icon name="copy" size={13} /> {t('action.copy')}
              </Button>
            </div>
            <Textarea readOnly aria-label={t(WRITTEN[field])} value={text} />
          </section>
        ))}
      </Pane>
    );
  }

  /** Who filed it — absent for somebody who has since left the workspace. */
  const author = members.get(String(task.created_by ?? ''));

  const saveTitle = () => {
    const next = title.trim();
    if (next && next !== task.title) update('task', task.id, { title: next });
  };
  // Asked again when it is pressed: the list may have moved since it was drawn.
  const step = (by: 1 | -1) => () => {
    const next = neighbour(taskId, by);
    if (next) onStep(next);
  };

  /**
   * File this one elsewhere, and go on to the next in the list.
   *
   * Moving is how an item in a triage list is finished with, and it used to be
   * where the pane went dead: the task had left the list behind, so it had no
   * neighbours, and every item ended with a close and a new open. The list is
   * read before the move for that reason. Nothing after it, and the task
   * stays; so it does while something here is half written, because stepping on
   * would throw it away over a choice that never mentioned it.
   */
  const refiled = (move: () => string[]) => {
    const behind = listed();
    const waits = writing().length > 0;
    const next = nextListed(behind, taskId, move());
    if (next && !waits) onStep(next);
  };
  leaving.current = (ids) => {
    if (!ids.includes(taskId)) return;
    // What stood after it when it was opened, before the list as it is now:
    // the task may already be drawn in its new column, and what follows it
    // there is not what somebody working down the list comes to next.
    const next = around.after && !ids.includes(around.after) ? around.after : nextListed(listed(), taskId, ids);
    if (next && !writing().length) onStep(next);
  };

  return (
    <>
      <Pane
        of={taskId} label={`${task.identifier} ${task.title}`} onClose={onClose}
        expanded={expanded} onExpand={setExpanded}
        title={
          <span className="flex min-w-0 items-center gap-1">
            <span className="mono font-mono text-label font-normal text-muted">{task.identifier}</span>
            <ProjectPicker task={task} onMove={refiled} />
          </span>
        }
        tools={
          <>
            <Button variant="ghost" size="iconSm" disabled={!around.before} onClick={step(-1)} title={t('task.previous')}>
              <Icon name="chevronUp" size={16} />
            </Button>
            <Button variant="ghost" size="iconSm" disabled={!around.after} onClick={step(1)} title={t('task.next')}>
              <Icon name="chevronDown" size={16} />
            </Button>
            <MenuButton
              variant="ghost" size="iconSm"
              label={t('common.moreActions')}
              items={[
                ...review.items,
                { id: 'copy', label: t('action.copyLink'), icon: <Icon name="link" size={14} />, onSelect: () => {
                  void navigator.clipboard?.writeText(addressOf(`/t/${task.id}`));
                  toast(t('common.copied'));
                } },
                { id: 'subscribe',
                label: (task.subscribers ?? []).includes(me) ? t('task.unsubscribe') : t('task.subscribe'),
                icon: <Icon name="bell" size={14} />,
                selected: (task.subscribers ?? []).includes(me),
                onSelect: () => {
                  const current = task.subscribers ?? [];
                  update('task', task.id, {
                    subscribers: current.includes(me) ? current.filter((id) => id !== me) : [...current, me],
                  });
                } },
              ...extrasAbout(task, canWrite).map((extra) => ({ id: extra.id, label: extra.label, icon: <Icon name="bolt" size={14} />, onSelect: extra.run })),
              { id: 'archive', label: task.archived ? t('action.unarchive') : t('action.archive'), icon: <Icon name="archive" size={14} />,
                  onSelect: () => update('task', task.id, { archived: task.archived ? 0 : 1 }) },
                { id: 'delete', label: t('task.delete'), icon: <Icon name="trash" size={14} />, danger: true, onSelect: async () => {
                  if (await removal.ask([task])) onClose();
                } },
              ]}
            >
              <Icon name="dots" size={15} />
            </MenuButton>
          </>
        }
        footer={canWrite ? <CommentBar key={task.id} target={{ task_id: task.id }} reply={reply} start={unsent()} onDraft={onDraft} /> : undefined}
      >
        {/* Above the title, because "what is this a part of" is read before the
            title rather than after it. */}
        <ParentTrail task={task} onOpen={onOpen} />

        {/* A textarea, so a title of two lines is two lines and not one that
            scrolls sideways under the cursor. Enter leaves it all the same. */}
        <Textarea
          rows={1}
          className="task-title min-h-0 resize-none border-none bg-transparent px-0 py-0.5 text-headline font-semibold sm:text-headline"
          value={title}
          aria-label={t('task.titleLabel')}
          onChange={(event) => setTitle(event.target.value.replace(/\n+/g, ' '))}
          onBlur={saveTitle}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            event.currentTarget.blur();
          }}
        />

        <ReviewQuestion task={task} />
        <TaskExtras tasks={[task]} show={4} className="mb-3 mt-1" />

        <Properties task={task} />

        {/* description */}
        <section className="mb-5">
          {/* Reading is what this section is for, so reading is what a click on
              it does. It used to open the editor — which meant a link in a
              description both navigated *and* dropped the editor over the
              screen you had just left, and a checklist could only be read by
              somebody willing to look at the markdown behind it. Editing is a
              button, the way it is on a page. */}
          {editingDescription ? (
            <>
              <MarkdownEditor value={description} onChange={setDescription} attachTo={{ kind: 'task', id: task.id }} autoFocus label={t('task.description')} />
              <div className="flex items-center gap-2 mt-2">
                <Button variant="primary" size="sm"
                  onClick={() => {
                    update('task', task.id, { description });
                    setEditingDescription(false);
                  }}
                >
                  {t('action.save')}
                </Button>
                <Button size="sm" onClick={() => { setDescription(task.description ?? ''); setEditingDescription(false); }}>
                  {t('action.cancel')}
                </Button>
              </div>
            </>
          ) : hasDescription ? (
            <div className="task-text">
              {/* A checklist in a description is meant to be ticked off without
                  opening anything, which is what `onChange` is for. */}
              <Markdown
                source={task.description}
                onChange={(next) => {
                  update('task', task.id, { description: next });
                  setDescription(next);
                }}
              />
              {canWrite && (
                <Button variant="ghost" size="sm" className="-ms-2.5" onClick={() => setEditingDescription(true)}>
                  <Icon name="pencil" size={13} /> {t('task.editDescription')}
                </Button>
              )}
            </div>
          ) : canWrite && (
            <button type="button" className="task-text-empty" onClick={() => setEditingDescription(true)}>
              {t('task.addDescription')}
            </button>
          )}
        </section>

        {/* Somebody outside asked for it. Where they are answered from. */}
        <Reporter task={task} />

        <TaskFields task={task} />

        {/* The product this is part of, directly or through its module, cycle
            or project — the line that tells somebody closing it what is
            waiting on it. */}
        {productsOn && (
          <Suspense fallback={null}>
            <WorkProducts kind="task" id={task.id} task={task} className="mb-[18px]" />
          </Suspense>
        )}

        {/* A review sits under the description, because the description is what
            it mostly has something to say about — and above the sub-tasks,
            because "this is three tasks" is a finding that ends up there. */}
        <TaskReviewPanel task={task} />

        <TaskTestingCard task={task} />

        {/* sub-tasks */}
        <section className="mb-[18px]">
          <div className="flex items-center gap-2 mb-1.5">
            <strong className="text-body">{t('task.subtasks')}</strong>
            <span className="text-muted text-label">
              {t('task.subtaskCount', {
                done: subtasks.filter((child) => stateOf(child)?.group_key === 'completed').length,
                total: subtasks.length,
              })}
            </span>
          </div>
          {subtasks.map((child) => (
            <div key={child.id} className="flex items-center gap-2" style={{ padding: '5px 0', borderTop: '1px solid var(--line)' }}>
              <StateDot group={stateOf(child)?.group_key} color={stateOf(child)?.color} />
              <Button variant="ghost" size="sm" className="flex-1 min-w-0" style={{ justifyContent: 'flex-start' }} onClick={() => onOpen(child)}>
                <span className="mono font-mono text-label text-muted">{child.identifier}</span>
                <span className="truncate">{child.title}</span>
              </Button>
            </div>
          ))}
          <form
            className="flex items-center gap-2 mt-2"
           
            onSubmit={(event) => {
              event.preventDefault();
              if (!newSubtask.trim()) return;
              createTask({ project_id: task.project_id, title: newSubtask, parent_id: task.id }, me);
              setNewSubtask('');
            }}
          >
            <Input placeholder={t('task.addSubtask')} aria-label={t('task.addSubtask')} value={newSubtask} onChange={(e) => setNewSubtask(e.target.value)} />
            <Button size="sm" type="submit" aria-label={t('task.addSubtask')}><Icon name="plus" size={14} /></Button>
          </form>
        </section>

        {time && <TaskTime taskId={task.id} projectId={task.project_id} />}

        <Relations task={task} onOpen={onOpen} />

        {/* The paperclip, which used to be written out here and is now the one
            component every screen with files uses. It gained a way to remove
            one in the move: this list had no delete at all, so a screenshot
            attached to the wrong task could only be got rid of over MCP. */}
        <Attachments on={{ kind: 'task', id: task.id }} className="mb-[18px]" />

        {/* What is being decided about this task. Under the sub-tasks and above
            the discussion, because a ballot is a question that has already been
            framed — the comments are where it was still being argued. */}
        <TaskDecisions taskId={task.id} projectId={task.project_id} />

        {/* The meeting it came out of. A task filed in a meeting is a promise
            made in front of people, and the notes around that promise are what
            says what was actually meant by the title. */}
        <TaskAgendaOrigin agendaItemId={task.agenda_item_id} />

        {/* discussion */}
        <section>
          <TabList ref={strip} className="tabs mb-2.5">
            <TabButton active={tab === 'comments'} onClick={() => setTab('comments')}>
              {t('task.comments')} {comments.length ? `(${comments.length})` : ''}
            </TabButton>
            <TabButton active={tab === 'activity'} onClick={() => setTab('activity')}>{t('task.activity')}</TabButton>
          </TabList>

          {tab === 'comments' ? (
            <Comments target={{ task_id: task.id }} composer={false} empty={t('task.noComments')} />
          ) : (
            <TaskTrail task={task} />
          )}
        </section>

        <div className="text-muted text-caption mt-[18px]">
          {/* Who filed it, where the line already says when. The trail under
              "Protokoll" has said it all along — behind a tab, in the past
              tense, and only for as long as the entry is still in the last
              fifty. `created_by` is forced on every task the write path makes,
              so this is the same fact without the digging. A creator who has
              left the workspace is not in `members`, and then the line reads
              as it always did rather than "Angelegt von Jemand". */}
          {author
            ? t('task.createdByUpdated', { by: author.name, created: shortDate(task.created_at), updated: relativeTime(task.updated_at) })
            : t('task.createdUpdated', { created: shortDate(task.created_at), updated: relativeTime(task.updated_at) })}
        </div>
      </Pane>
      {removal.dialog}
      {review.dialog}
    </>
  );
}
