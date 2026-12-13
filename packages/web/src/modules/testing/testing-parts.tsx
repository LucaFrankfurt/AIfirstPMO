/**
 * Shared UI pieces for Testing Management:
 *   - `CodeRefChips`: PR state, CI check status, and live Preview URL chips.
 *   - `TestingColumnsSheet`: toggle `states.is_testing` per project.
 *   - `TaskTestingCard`: compact testing & PR summary embedded in `TaskDetail`.
 *
 * Imports only from `@kolibri/shared`, `kernel/*`, and `ai-review/provider`
 * so the capability dependency graph stays strictly acyclic.
 */
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  compareOrder,
  feedbackSourceTaskId,
  feedbackSummary,
  isBriefStale,
  isDoneGroup,
  isFeedbackTask,
  isFeedbackTemplateKind,
  isTestingState,
  linkedFeedbackTasks,
  primaryPreviewRef,
  withBriefLists,
  withRunLists,
  type CodeRef,
  type State,
  type Task,
  type Template,
  type TestBrief,
  type TestRun,
} from '@kolibri/shared';
import { relativeTime } from '../../kernel/design-system/format';
import { useMinute } from '../../kernel/design-system/minute';
import { useT } from '../../kernel/i18n/i18n';
import { useCanWrite, useFeature, useMe, useMemberMap, useMembers } from '../../kernel/identity/session';
import { useOpenTask } from '../../kernel/design-system/navigation';
import { update } from '../../kernel/sync/mutations';
import { byId, list, useQuery } from '../../kernel/sync/store';
import { Avatar } from '../../kernel/design-system/ui/avatar';
import { Button } from '../../kernel/design-system/ui/button';
import { Chip, chipDot } from '../../kernel/design-system/ui/chip';
import { checkRow } from '../../kernel/design-system/ui/field';
import { Icon } from '../../kernel/design-system/ui/icon';
import { StateDot } from '../../kernel/design-system/ui/marks';
import { SectionHeading } from '../../kernel/design-system/ui/section';
import { Sheet } from '../../kernel/design-system/ui/sheet';

const SAFE_URL = /^https?:\/\//i;

export function safeExternalUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  return SAFE_URL.test(trimmed) ? trimmed : null;
}

/**
 * Append Kolibri Testing context query parameters (`kolibri_task`, `kolibri_env`)
 * onto a preview URL so `@kolibri-day/feedback` widgets running inside that preview
 * automatically attach screenshots and notes directly to the active test run.
 */
export function testingPreviewUrl(url: string | null | undefined, taskId?: string): string | null {
  const safe = safeExternalUrl(url);
  if (!safe || !taskId) return safe;
  try {
    const parsed = new URL(safe);
    if (!parsed.searchParams.has('kolibri_task')) parsed.searchParams.set('kolibri_task', taskId);
    if (!parsed.searchParams.has('kolibri_env')) parsed.searchParams.set('kolibri_env', 'preview');
    return parsed.toString();
  } catch {
    return safe;
  }
}

const stateToneColor = (state: CodeRef['state']): string =>
  state === 'merged' ? '#8b5cf6'
    : state === 'open' ? '#10b981'
      : state === 'draft' ? '#94a3b8'
        : '#ef4444';

const ciToneColor = (ci: CodeRef['ci_status']): string =>
  ci === 'success' ? '#10b981' : ci === 'failure' ? '#ef4444' : '#f59e0b';

export const verdictToneColor = (verdict: TestRun['verdict'] | undefined): string =>
  verdict === 'passed' ? '#10b981'
    : verdict === 'failed' ? '#ef4444'
      : verdict === 'blocked' ? '#f59e0b'
        : '#94a3b8';

export function CodeRefChips({ refs, compact = false, taskId }: { refs: readonly CodeRef[]; compact?: boolean; taskId?: string }) {
  const t = useT();
  if (!refs.length) return null;
  const preview = primaryPreviewRef(refs);
  const previewUrl = testingPreviewUrl(preview?.preview_url, taskId);
  const shown = compact ? refs.slice(0, 1) : refs;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {previewUrl && (
        <a
          href={previewUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 rounded-sm bg-accent-soft px-2.5 h-8 text-caption font-medium text-accent hover:bg-accent-soft/70"
        >
          <Icon name="globe" size={12} />
          <span>{t('testing.openPreview')}</span>
        </a>
      )}
      {shown.map((ref) => {
        const href = safeExternalUrl(ref.url);
        const ciHref = safeExternalUrl(ref.ci_url);
        const prLabel = ref.kind === 'pr' && ref.number
          ? `#${ref.number} · ${t(`testing.prState.${ref.state}`)}`
          : ref.title || ref.repo;
        return (
          <span key={ref.id} className="inline-flex max-w-full min-w-0 flex-wrap items-center gap-1.5">
            {href ? (
              <a href={href} target="_blank" rel="noreferrer" className="no-underline max-w-full min-w-0">
                <Chip interactive>
                  <span className={chipDot} style={{ background: stateToneColor(ref.state) }} />
                  <span className="truncate">{prLabel}</span>
                </Chip>
              </a>
            ) : (
              <Chip>
                <span className={chipDot} style={{ background: stateToneColor(ref.state) }} />
                <span className="truncate">{prLabel}</span>
              </Chip>
            )}
            {ref.ci_status && (
              ciHref ? (
                <a href={ciHref} target="_blank" rel="noreferrer" className="no-underline max-w-full min-w-0">
                  <Chip interactive>
                    <span className={chipDot} style={{ background: ciToneColor(ref.ci_status) }} />
                    <span className="truncate">{t(`testing.ci.${ref.ci_status}`)}</span>
                  </Chip>
                </a>
              ) : (
                <Chip>
                  <span className={chipDot} style={{ background: ciToneColor(ref.ci_status) }} />
                  <span className="truncate">{t(`testing.ci.${ref.ci_status}`)}</span>
                </Chip>
              )
            )}
            {!compact && (ref.review_state === 'approved' || ref.review_state === 'changes_requested') && (
              <Chip>
                <span className="truncate">{t(`testing.review.${ref.review_state}`)}</span>
              </Chip>
            )}
          </span>
        );
      })}
    </div>
  );
}

export function TestingColumnsSheet({
  workspaceId,
  onClose,
}: {
  workspaceId: string;
  onClose: () => void;
}) {
  const t = useT();
  const canWrite = useCanWrite();
  const projects = useQuery(
    () => list('project', (p) => p.workspace_id === workspaceId && !p.archived && !p.is_container),
    [workspaceId],
  );
  const states = useQuery(
    () => list('state', (s) => s.workspace_id === workspaceId),
    [workspaceId],
  );
  const automations = useQuery(
    () => list('automation', (a) => a.workspace_id === workspaceId && a.enabled === 1 && a.trigger_kind === 'state_entered'),
    [workspaceId],
  );
  const templates = useQuery(
    () => list('template', (tp) => tp.workspace_id === workspaceId),
    [workspaceId],
  );
  const templateKindById = useMemo(
    () => new Map(templates.map((tp) => [tp.id, tp.kind])),
    [templates],
  );

  return (
    <Sheet title={t('testing.configureColumns')} onClose={onClose} wide>
      <p className="text-label text-muted mt-0 mb-4">{t('testing.configureColumnsHint')}</p>
      <div className="flex flex-col gap-4">
        {projects.map((project) => {
          const projectStates = states
            .filter((s) => s.project_id === project.id)
            .sort((a, b) => compareOrder(a.sort_order ?? '', b.sort_order ?? ''));
          const hasExplicit = projectStates.some((s) => Number(s.is_testing ?? 0) === 1);
          const autoNames = projectStates
            .filter((s) => isTestingState(s, projectStates))
            .map((s) => s.name)
            .join(', ');
          const testingStateIds = new Set(projectStates.filter((s) => isTestingState(s, projectStates)).map((s) => s.id));
          const hasFeedbackRule = automations.some(
            (a) => (!a.project_id || a.project_id === project.id)
              && !!a.trigger_state_id
              && testingStateIds.has(a.trigger_state_id)
              && !!a.template_id
              && isFeedbackTemplateKind(templateKindById.get(a.template_id)),
          );

          return (
            <div key={project.id} className="rounded border border-line bg-bg p-3">
              <div className="flex items-center justify-between gap-2 mb-2">
                <div>
                  <strong className="text-body">{project.name}</strong>
                  {hasFeedbackRule && (
                    <div className="text-caption text-muted">{t('testing.feedbackRuleActive')}</div>
                  )}
                </div>
                {!hasExplicit && autoNames && (
                  <span className="text-caption text-muted">
                    {t('testing.autoDetectedHint', { names: autoNames })}
                  </span>
                )}
              </div>
              <div className="flex flex-col">
                {projectStates.map((state: State) => {
                  const active = hasExplicit
                    ? Number(state.is_testing ?? 0) === 1
                    : isTestingState(state, projectStates);
                  return (
                    <label key={state.id} className={checkRow}>
                      <input
                        type="checkbox"
                        checked={active}
                        disabled={!canWrite}
                        onChange={(event) => {
                          // When switching away from implicit auto-detection, persist every
                          // currently auto-detected sibling as explicit alongside this toggle
                          // so ticking one column never silently drops auto-detected ones.
                          if (!hasExplicit) {
                            const checked = event.target.checked;
                            for (const sibling of projectStates) {
                              if (sibling.id === state.id) {
                                update('state', sibling.id, { is_testing: checked ? 1 : 0 });
                              } else if (isTestingState(sibling, projectStates)) {
                                update('state', sibling.id, { is_testing: 1 });
                              }
                            }
                          } else {
                            update('state', state.id, { is_testing: event.target.checked ? 1 : 0 });
                          }
                        }}
                      />
                      <span className="flex items-center gap-2">
                        <StateDot group={state.group_key} color={state.color} />
                        <span>{state.name}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </Sheet>
  );
}

/**
 * Compact Testing & PR card shown inside `TaskDetail` when `features.testing`
 * is enabled. Lets developers, PMs, and testers jump straight to `/testing/:id`.
 */
export function TaskTestingCard({ task }: { task: Task }) {
  useMinute();
  const t = useT();
  const me = useMe();
  const openTask = useOpenTask();
  const members = useMemberMap();
  const enabled = useFeature('testing');
  const [expanded, setExpanded] = useState(false);
  const [openPanel, setOpenPanel] = useState<'questions' | 'run' | 'feedback' | null>(null);

  useEffect(() => {
    setExpanded(false);
    setOpenPanel(null);
  }, [task.id]);

  const templates = useQuery(
    () => list('template', (tp) => tp.workspace_id === task.workspace_id),
    [task.workspace_id],
  );
  const templateById = useMemo(
    () => new Map<string, Pick<Template, 'kind'>>(templates.map((tp) => [tp.id, tp])),
    [templates],
  );
  const relations = useQuery(
    () => list('relation', (r) => r.workspace_id === task.workspace_id && (r.task_id === task.id || r.related_task_id === task.id)),
    [task.workspace_id, task.id],
  );
  const workspaceTasks = useQuery(
    () => list('task', (row) => row.workspace_id === task.workspace_id),
    [task.workspace_id],
  );
  const workspaceStates = useQuery(
    () => list('state', (s) => s.workspace_id === task.workspace_id),
    [task.workspace_id],
  );

  const isFeedback = isFeedbackTask(task, templateById);
  const sourceId = isFeedback ? feedbackSourceTaskId(task, relations, templateById) : null;
  const sourceTask = sourceId ? workspaceTasks.find((row) => row.id === sourceId) : undefined;
  const subjectTask = sourceTask ?? task;

  const brief = useQuery(
    () => list('testBrief', (b) => b.task_id === subjectTask.id).sort((a, b) => b.updated_at - a.updated_at)[0],
    [subjectTask.id],
  );
  const runs = useQuery(
    () => list('testRun', (r) => r.task_id === subjectTask.id).sort((a, b) => b.round - a.round || b.created_at - a.created_at),
    [subjectTask.id],
  );
  const refs = useQuery(
    () => list('codeRef', (c) => c.task_id === subjectTask.id).sort((a, b) => b.updated_at - a.updated_at),
    [subjectTask.id],
  );
  const stateById = useMemo(() => new Map(workspaceStates.map((s) => [s.id, s])), [workspaceStates]);
  const linkedFeedback = useMemo(
    () => (sourceTask ? [] : linkedFeedbackTasks(task.id, workspaceTasks, relations, templateById)),
    [sourceTask, task.id, workspaceTasks, relations, templateById],
  );
  const fbSummary = useMemo(
    () => feedbackSummary(linkedFeedback, stateById, me),
    [linkedFeedback, stateById, me],
  );

  if (!enabled) return null;

  const normalizedRuns = runs.map((r) => withRunLists(r));
  const latestRun = normalizedRuns[0];
  const normalizedBrief = brief ? withBriefLists(brief) : null;
  const subtaskTitles = useMemo(
    () => workspaceTasks.filter((row) => row.parent_id === subjectTask.id).map((row) => row.title),
    [workspaceTasks, subjectTask.id],
  );
  const stale = normalizedBrief
    ? isBriefStale(
      normalizedBrief,
      { title: subjectTask.title, description: subjectTask.description, subtask_titles: subtaskTitles },
      refs,
    )
    : false;

  const briefDotColor = !normalizedBrief ? '#94a3b8'
    : stale || normalizedBrief.readiness === 'needs_info' ? '#f59e0b'
      : normalizedBrief.readiness === 'ready' ? '#10b981'
        : '#94a3b8';

  const hasIndicators = Boolean(normalizedBrief || latestRun || (!sourceTask && linkedFeedback.length > 0));
  const indicatorsRow = hasIndicators ? (
    <div className="flex flex-wrap items-center gap-1.5 mb-2.5">
      {normalizedBrief && (
        normalizedBrief.open_questions.length > 0 ? (
          <button
            type="button"
            className="bg-transparent border-0 p-0 cursor-pointer"
            onClick={() => setOpenPanel(openPanel === 'questions' ? null : 'questions')}
          >
            <Chip interactive tone={openPanel === 'questions' ? 'on' : 'default'}>
              <span className={chipDot} style={{ background: briefDotColor }} />
              <span className="truncate">
                {stale ? t('testing.readiness.stale') : t(`testing.readiness.${normalizedBrief.readiness}`)} ({normalizedBrief.open_questions.length})
              </span>
              <Icon name={openPanel === 'questions' ? 'chevronDown' : 'chevronRight'} size={11} />
            </Chip>
          </button>
        ) : (
          <Link to={`/testing/${subjectTask.id}`} className="no-underline">
            <Chip interactive>
              <span className={chipDot} style={{ background: briefDotColor }} />
              <span className="truncate">
                {stale ? t('testing.readiness.stale') : t(`testing.readiness.${normalizedBrief.readiness}`)}
              </span>
            </Chip>
          </Link>
        )
      )}

      {latestRun && (
        <button
          type="button"
          className="bg-transparent border-0 p-0 cursor-pointer"
          onClick={() => setOpenPanel(openPanel === 'run' ? null : 'run')}
        >
          <Chip interactive tone={openPanel === 'run' ? 'on' : 'default'}>
            <span className={chipDot} style={{ background: verdictToneColor(latestRun.verdict) }} />
            <span>
              {t('testing.roundLabel', { round: latestRun.round })} · {t(`testing.verdict.${latestRun.verdict}`)}
            </span>
            <Icon name={openPanel === 'run' ? 'chevronDown' : 'chevronRight'} size={11} />
          </Chip>
        </button>
      )}

      {!sourceTask && linkedFeedback.length > 0 && (
        <button
          type="button"
          className="bg-transparent border-0 p-0 cursor-pointer"
          onClick={() => setOpenPanel(openPanel === 'feedback' ? null : 'feedback')}
        >
          <Chip interactive tone={openPanel === 'feedback' ? 'on' : 'default'}>
            <span className={chipDot} style={{ background: fbSummary.open > 0 ? '#f59e0b' : '#10b981' }} />
            <span className="truncate">
              {fbSummary.open > 0
                ? t('testing.feedbackOpenChip', { open: fbSummary.open })
                : t('testing.feedbackBadgeCount', { done: fbSummary.done, total: fbSummary.total })}
            </span>
            <Icon name={openPanel === 'feedback' ? 'chevronDown' : 'chevronRight'} size={11} />
          </Chip>
        </button>
      )}
    </div>
  ) : null;

  const activePanel = openPanel === 'questions' && normalizedBrief && normalizedBrief.open_questions.length > 0 ? (
    <div className="rounded border border-line bg-bg p-2.5 mb-2.5 text-label">
      <div className="font-medium text-fg mb-1">{t('testing.openQuestions')}</div>
      <ul className="m-0 pl-4 text-soft flex flex-col gap-1">
        {normalizedBrief.open_questions.map((q, idx) => <li key={idx}>{q}</li>)}
      </ul>
    </div>
  ) : openPanel === 'run' && normalizedRuns.length > 0 ? (
    <div className="rounded border border-line bg-bg p-2.5 mb-2.5 flex flex-col gap-2 text-label">
      {normalizedRuns.slice(0, 3).map((run) => {
        const tester = run.tester_id ? members.get(run.tester_id) : undefined;
        return (
          <div key={run.id} className="flex flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-1.5 text-soft">
              <span className={chipDot} style={{ background: verdictToneColor(run.verdict) }} />
              <strong className="text-fg font-medium">
                {t('testing.roundLabel', { round: run.round })} · {t(`testing.verdict.${run.verdict}`)}
              </strong>
              <span>· {t(`testing.env.${run.environment}`)}</span>
              {tester && <span>· {tester.name}</span>}
              <span className="text-muted">· {relativeTime(run.created_at)}</span>
            </div>
            {run.notes && (
              <p className="m-0 pl-3.5 text-soft whitespace-pre-wrap">{run.notes}</p>
            )}
          </div>
        );
      })}
      <div className="pt-1 border-t border-line flex justify-end">
        <Link to={`/testing/${subjectTask.id}`} className="no-underline text-caption text-accent hover:underline">
          {t('testing.openInTesting')}
        </Link>
      </div>
    </div>
  ) : openPanel === 'feedback' && !sourceTask && linkedFeedback.length > 0 ? (
    <div className="rounded border border-line bg-bg p-1.5 mb-2.5 flex flex-col gap-0.5">
      {linkedFeedback.map((fb) => {
        const reviewerId = (fb.assignees ?? [])[0];
        const reviewer = reviewerId ? members.get(reviewerId) : undefined;
        const done = isDoneGroup(stateById.get(fb.state_id ?? '')?.group_key);
        return (
          <button
            key={fb.id}
            type="button"
            onClick={() => openTask(fb)}
            className="w-full flex items-center gap-2 rounded-sm px-2 py-1.5 text-start text-label hover:bg-hover cursor-pointer bg-transparent border-0"
          >
            <span className="font-mono text-caption text-muted shrink-0">{fb.identifier}</span>
            {reviewer && <Avatar user={reviewer} size={18} />}
            <span className="truncate flex-1 min-w-0 text-fg">
              {reviewer?.name ?? t('testing.unassignedReviewer')}
            </span>
            <span className="inline-flex items-center gap-1 text-caption text-soft shrink-0">
              <span className={chipDot} style={{ background: done ? '#10b981' : '#f59e0b' }} />
              <span>{t(done ? 'testing.feedbackStatusDone' : 'testing.feedbackStatusOpen')}</span>
            </span>
            <Icon name="chevronRight" size={12} className="text-muted shrink-0" />
          </button>
        );
      })}
    </div>
  ) : null;

  const detailsBody = (
    <>
      {refs.length > 0 && (
        <div className="mb-2">
          <CodeRefChips refs={refs} taskId={subjectTask.id} />
        </div>
      )}

      {latestRun?.verdict === 'failed' && latestRun.notes && openPanel !== 'run' && (
        <div className="mb-2 rounded border border-line bg-bg px-2.5 py-2 text-label flex items-start gap-2">
          <span className={`${chipDot} mt-1.5`} style={{ background: '#ef4444' }} />
          <span className="text-soft whitespace-pre-wrap">{latestRun.notes}</span>
        </div>
      )}

      {normalizedBrief ? (
        <div>
          <p className="text-body m-0">{normalizedBrief.summary}</p>
          {normalizedBrief.where_to_test && (
            <div className="mt-1.5 text-label text-soft">
              <span className="text-muted">{t('testing.whereToTest')}:</span> {normalizedBrief.where_to_test}
            </div>
          )}
          {normalizedBrief.steps.length > 0 && (
            <button
              type="button"
              className="mt-1.5 inline-flex items-center gap-1 text-label text-soft hover:text-fg"
              onClick={() => setExpanded(!expanded)}
            >
              <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={12} />
              <span>{t('testing.checklist')} ({normalizedBrief.steps.length})</span>
            </button>
          )}
          {expanded && normalizedBrief.steps.length > 0 && (
            <ol className="mt-2 mb-0 pl-5 text-label text-soft flex flex-col gap-1">
              {normalizedBrief.steps.map((step) => (
                <li key={step.id}>
                  <strong className="text-fg">{step.title}</strong> — {step.expected}
                </li>
              ))}
            </ol>
          )}
        </div>
      ) : sourceTask ? (
        <p className="text-muted text-label m-0">{t('testing.noBrief')}</p>
      ) : null}
    </>
  );

  if (sourceTask) {
    return (
      <section className="mb-[18px]">
        <div className="flex items-center gap-2 mb-2">
          <button
            type="button"
            onClick={() => openTask(sourceTask)}
            className="text-body font-semibold text-fg hover:text-accent cursor-pointer bg-transparent border-0 p-0 text-start"
          >
            {t('testing.feedbackForSource', { identifier: sourceTask.identifier })}
          </button>
          <span className="flex-1 min-w-0" />
          <Link to={`/testing/${sourceTask.id}`} className="no-underline">
            <Button size="sm" variant="primary">
              <Icon name="flask" size={13} />
              {t('testing.testSourceTicket', { identifier: sourceTask.identifier })}
            </Button>
          </Link>
        </div>
        {indicatorsRow}
        {activePanel}
        {detailsBody}
      </section>
    );
  }

  if (!normalizedBrief && !refs.length && !latestRun && !linkedFeedback.length && !expanded) {
    return (
      <section className="mb-[18px]">
        <div className="flex items-center gap-2 mb-1.5">
          <strong className="text-body">{t('testing.title')}</strong>
          <span className="flex-1 min-w-0" />
          <Link to={`/testing/${task.id}`} className="no-underline">
            <Button size="sm" variant="ghost">{t('testing.openInTesting')}</Button>
          </Link>
        </div>
        <p className="text-muted text-label m-0">{t('testing.noBrief')}</p>
      </section>
    );
  }

  return (
    <section className="mb-[18px]">
      <div className="flex items-center gap-2 mb-2">
        <strong className="text-body">{t('testing.title')}</strong>
        <span className="flex-1 min-w-0" />
        <Link to={`/testing/${task.id}`} className="no-underline">
          <Button size="sm" variant="ghost">{t('testing.openInTesting')}</Button>
        </Link>
      </div>
      {indicatorsRow}
      {activePanel}
      {detailsBody}
    </section>
  );
}

export type BriefFormState = {
  summary: string;
  where_to_test: string;
  preconditionsText: string;
  risksText: string;
  steps: { id: string; title: string; instructions: string; expected: string }[];
};

export function briefToForm(brief: TestBrief | undefined): BriefFormState {
  const b = brief ? withBriefLists(brief) : undefined;
  return {
    summary: b?.summary ?? '',
    where_to_test: b?.where_to_test ?? '',
    preconditionsText: (b?.preconditions ?? []).join('\n'),
    risksText: (b?.risks ?? []).join('\n'),
    steps: (b?.steps ?? []).length
      ? b!.steps.map((s) => ({ ...s }))
      : [{ id: 'step-1', title: '', instructions: '', expected: '' }],
  };
}

interface ReviewMoveRequest {
  tasks: Task[];
  targetState: State;
  onConfirm: (assigneesOverride?: string[]) => void;
}

const reviewMoveListeners = new Set<(req: ReviewMoveRequest | null) => void>();
let activeReviewMove: ReviewMoveRequest | null = null;

function setReviewMove(next: ReviewMoveRequest | null): void {
  activeReviewMove = next;
  for (const listener of reviewMoveListeners) listener(next);
}

/**
 * Prompt the user to re-assign a task to a tester (or keep the current assignee)
 * before moving it from a non-testing column into a Review / Testing column.
 *
 * Skips the prompt when Testing is off, when moving within/out of Testing, or
 * when moving a feedback wrapper ticket.
 */
export function promptMoveToTesting(
  tasks: Task[],
  targetStateId: string,
  testingEnabled: boolean,
  onConfirm: (assigneesOverride?: string[]) => void,
): void {
  if (!testingEnabled || !tasks.length || !reviewMoveListeners.size) {
    onConfirm(undefined);
    return;
  }
  const targetState = byId('state', targetStateId);
  if (!targetState) {
    onConfirm(undefined);
    return;
  }
  const projectStates = list('state', (s) => s.project_id === targetState.project_id);
  if (!isTestingState(targetState, projectStates)) {
    onConfirm(undefined);
    return;
  }
  const templates = list('template', (tp) => tp.workspace_id === targetState.workspace_id);
  const templateById = new Map<string, Pick<Template, 'kind'>>(templates.map((tp) => [tp.id, tp]));

  const needsPrompt = tasks.some((task) => {
    if (task.state_id === targetStateId) return false;
    if (isFeedbackTask(task, templateById)) return false;
    const currentState = byId('state', task.state_id);
    return !isTestingState(currentState, projectStates);
  });

  if (!needsPrompt) {
    onConfirm(undefined);
    return;
  }

  setReviewMove({ tasks, targetState, onConfirm });
}

export function ReviewAssignHost() {
  const t = useT();
  const members = useMembers();
  const memberMap = useMemberMap();
  const [req, setReq] = useState<ReviewMoveRequest | null>(activeReviewMove);
  const [selected, setSelected] = useState('');

  useEffect(() => {
    reviewMoveListeners.add(setReq);
    return () => {
      reviewMoveListeners.delete(setReq);
    };
  }, []);

  useEffect(() => {
    setSelected('');
  }, [req]);

  if (!req) return null;

  const singleTask = req.tasks.length === 1 ? req.tasks[0] : null;
  const currentNames = singleTask
    ? (singleTask.assignees ?? []).map((id) => memberMap.get(id)?.name).filter(Boolean).join(', ')
    : '';
  const keepLabel = singleTask
    ? (currentNames ? t('testing.keepAssigneeNamed', { names: currentNames }) : t('testing.keepUnassigned'))
    : t('testing.keepAssignee');

  const project = singleTask ? byId('project', singleTask.project_id) : undefined;
  const sortedMembers = [...members].sort((a, b) => {
    const aLead = project?.lead_id === a.id ? 0 : 1;
    const bLead = project?.lead_id === b.id ? 0 : 1;
    return aLead - bLead || a.name.localeCompare(b.name);
  });
  const pickedMember = selected ? memberMap.get(selected) : undefined;

  const close = () => setReviewMove(null);
  const confirm = () => {
    const fn = req.onConfirm;
    const override = selected ? [selected] : undefined;
    setReviewMove(null);
    fn(override);
  };

  return (
    <Sheet
      title={t('testing.moveToReviewTitle', { state: req.targetState.name })}
      onClose={close}
      footer={
        <>
          <Button variant="ghost" onClick={close}>{t('action.cancel')}</Button>
          <Button variant="primary" onClick={confirm}>
            {pickedMember
              ? t('testing.moveAssignBtn', { name: pickedMember.name })
              : t('testing.moveKeepBtn')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="text-body font-medium">
          {singleTask
            ? t('testing.moveToReviewSingle', { identifier: singleTask.identifier, title: singleTask.title })
            : t('testing.moveToReviewMulti', { count: req.tasks.length })}
        </div>
        <p className="text-label text-soft m-0">{t('testing.moveToReviewPrompt')}</p>

        <button
          type="button"
          onClick={() => setSelected('')}
          className={`w-full text-start rounded border p-2.5 flex items-center gap-2.5 transition-colors cursor-pointer ${
            selected === '' ? 'border-accent bg-raised' : 'border-line bg-bg hover:border-line-strong hover:bg-hover'
          }`}
        >
          <Icon name={selected === '' ? 'check' : 'user'} size={15} />
          <span className="text-label font-medium text-fg flex-1 min-w-0 truncate">{keepLabel}</span>
        </button>

        <div>
          <SectionHeading tight>{t('testing.reassignToTester')}</SectionHeading>
          <div className="flex flex-col gap-1.5">
            {sortedMembers.map((member) => {
              const active = selected === member.id;
              return (
                <button
                  key={member.id}
                  type="button"
                  onClick={() => setSelected(member.id)}
                  className={`w-full text-start rounded border p-2.5 flex items-center gap-2.5 transition-colors cursor-pointer ${
                    active ? 'border-accent bg-raised' : 'border-line bg-bg hover:border-line-strong hover:bg-hover'
                  }`}
                >
                  <Avatar user={member} size={20} />
                  <span className="text-label text-fg flex-1 min-w-0 truncate">{member.name}</span>
                  {active && <Icon name="check" size={14} />}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </Sheet>
  );
}
