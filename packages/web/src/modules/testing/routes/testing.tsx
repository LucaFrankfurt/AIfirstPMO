/**
 * The `/testing` queue and focused QA/UAT test runner.
 *
 * Designed so non-technical business stakeholders and dedicated QA engineers
 * alike see *what changed in plain language*, *where to click*, and *what to
 * verify*, with technical markdown/subtasks/PR diffs tucked into a collapsed
 * drawer underneath.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  compareOrder,
  feedbackSourceTaskId,
  feedbackSummary,
  isBriefStale,
  isDoneGroup,
  isFeedbackTask,
  isFeedbackTemplateKind,
  isInMyTestingQueue,
  isTestingState,
  linkedFeedbackTasks,
  nextTestRound,
  primaryPreviewRef,
  sourceFingerprint,
  TEST_ENVIRONMENTS,
  testingStats,
  withBriefLists,
  withRunLists,
  type CodeRef,
  type State,
  type Task,
  type Template,
  type TestBrief,
  type TestEnvironment,
  type TestRun,
  type TestStepResult,
  type TestStepStatus,
} from '@kolibri/shared';
import { Header, Trail } from '../../../kernel/design-system/chrome';
import { relativeTime } from '../../../kernel/design-system/format';
import { useMinute } from '../../../kernel/design-system/minute';
import { useOpenTask } from '../../../kernel/design-system/navigation';
import { useTabStrip } from '../../../kernel/design-system/tab-strip';
import { Avatar } from '../../../kernel/design-system/ui/avatar';
import { Button } from '../../../kernel/design-system/ui/button';
import { Chip, chipDot } from '../../../kernel/design-system/ui/chip';
import { Empty } from '../../../kernel/design-system/ui/empty';
import { Input, Label, Select, Textarea } from '../../../kernel/design-system/ui/field';
import { Icon } from '../../../kernel/design-system/ui/icon';
import { StateDot } from '../../../kernel/design-system/ui/marks';
import { MenuButton } from '../../../kernel/design-system/ui/menu-button';
import { pageBody } from '../../../kernel/design-system/ui/page';
import { SectionHeading } from '../../../kernel/design-system/ui/section';
import { Sheet } from '../../../kernel/design-system/ui/sheet';
import { Stat, statRow } from '../../../kernel/design-system/ui/stat';
import { TabButton, TabList } from '../../../kernel/design-system/ui/tabs';
import { useToast } from '../../../kernel/design-system/ui/toast';
import { Attachments, useAttachments } from '../../../kernel/files/Attachments';
import { useT } from '../../../kernel/i18n/i18n';
import { useCanWrite, useFeature, useMe, useMemberMap, useMembers, useSession } from '../../../kernel/identity/session';
import { api, ApiError } from '../../../kernel/sync/api';
import { comment, create, update } from '../../../kernel/sync/mutations';
import { byId, list, useQuery } from '../../../kernel/sync/store';
import { pull } from '../../../kernel/sync/sync';
import { useAiProvider } from '../../ai-review/provider';
import { Markdown } from '../../pages/Markdown';
import {
  briefToForm,
  CodeRefChips,
  safeExternalUrl,
  TestingColumnsSheet,
  verdictToneColor,
  type BriefFormState,
} from '../testing-parts';

type QueueTab = 'ready' | 'mine' | 'failed' | 'passed';

function nextStepId(steps: readonly { id: string }[]): string {
  const existing = new Set(steps.map((s) => s.id));
  let max = 0;
  for (const s of steps) {
    const match = /^step-(\d+)$/.exec(s.id);
    if (match) max = Math.max(max, Number(match[1]));
  }
  const candidate = `step-${max + 1}`;
  return existing.has(candidate) ? crypto.randomUUID() : candidate;
}

function SwitchedOff() {
  const t = useT();
  return <Empty icon="flask" title={t('testing.offTitle')} hint={t('testing.offHint')} />;
}

function briefStatusBadge(
  brief: TestBrief | undefined,
  stale: boolean,
  t: ReturnType<typeof useT>,
): { label: string; tone: 'default' | 'on' } {
  if (!brief) return { label: t('testing.readiness.missing'), tone: 'default' };
  if (stale) return { label: t('testing.readiness.stale'), tone: 'default' };
  return {
    label: t(`testing.readiness.${brief.readiness}`),
    tone: brief.readiness === 'ready' ? 'on' : 'default',
  };
}

function TestingRunner({
  task,
  viaFeedbackTask,
  compactHeader = false,
}: {
  task: Task;
  viaFeedbackTask?: Task;
  compactHeader?: boolean;
}) {
  const t = useT();
  const me = useMe();
  const toast = useToast();
  const canWrite = useCanWrite();
  const openTask = useOpenTask();
  const members = useMemberMap();
  const allMembers = useMembers();
  const aiEnabled = useFeature('ai');
  const aiProvider = useAiProvider();

  const project = useQuery(() => byId('project', task.project_id), [task.project_id]);
  const state = useQuery(() => byId('state', task.state_id), [task.state_id]);
  const subtasks = useQuery(() => list('task', (row) => row.parent_id === task.id), [task.id]);
  const workspaceTasks = useQuery(() => list('task', (row) => row.workspace_id === task.workspace_id), [task.workspace_id]);
  const workspaceStates = useQuery(() => list('state', (s) => s.workspace_id === task.workspace_id), [task.workspace_id]);
  const relations = useQuery(
    () => list('relation', (r) => r.workspace_id === task.workspace_id && r.related_task_id === task.id),
    [task.workspace_id, task.id],
  );
  const templates = useQuery(() => list('template', (tp) => tp.workspace_id === task.workspace_id), [task.workspace_id]);
  const allComments = useQuery(
    () => list('comment', (c) => c.workspace_id === task.workspace_id).sort((a, b) => a.created_at - b.created_at),
    [task.workspace_id],
  );
  const briefs = useQuery(
    () => list('testBrief', (b) => b.task_id === task.id).sort((a, b) => b.updated_at - a.updated_at),
    [task.id],
  );
  const runs = useQuery(
    () => list('testRun', (r) => r.task_id === task.id).sort((a, b) => b.round - a.round || b.created_at - a.created_at),
    [task.id],
  );
  const refs = useQuery(
    () => list('codeRef', (c) => c.task_id === task.id).sort((a, b) => b.updated_at - a.updated_at),
    [task.id],
  );
  const comments = useMemo(
    () => allComments.filter((c) => c.task_id === task.id),
    [allComments, task.id],
  );
  const taskAttachments = useAttachments({ kind: 'task', id: task.id });

  const templateById = useMemo(
    () => new Map<string, Pick<Template, 'kind'>>(templates.map((tp) => [tp.id, tp])),
    [templates],
  );
  const stateById = useMemo(() => new Map(workspaceStates.map((s) => [s.id, s])), [workspaceStates]);
  const linkedFeedback = useMemo(
    () => linkedFeedbackTasks(task.id, workspaceTasks, relations, templateById),
    [task.id, workspaceTasks, relations, templateById],
  );
  const fbSummary = useMemo(
    () => feedbackSummary(linkedFeedback, stateById, me),
    [linkedFeedback, stateById, me],
  );
  const openFeedback = useMemo(
    () => linkedFeedback.filter((fb) => !isDoneGroup(stateById.get(fb.state_id ?? '')?.group_key)),
    [linkedFeedback, stateById],
  );
  const mineOpenFeedback = useMemo(
    () => openFeedback.filter((fb) => (fb.assignees ?? []).includes(me)),
    [openFeedback, me],
  );
  const feedbackTemplate = useMemo(
    () => templates.find((tp) => !tp.archived && tp.project_id === task.project_id && isFeedbackTemplateKind(tp.kind))
      ?? templates.find((tp) => !tp.archived && !tp.project_id && isFeedbackTemplateKind(tp.kind)),
    [templates, task.project_id],
  );

  const rawBrief = briefs[0];
  const brief = useMemo(() => (rawBrief ? withBriefLists(rawBrief) : undefined), [rawBrief]);
  const subtaskTitles = useMemo(
    () => workspaceTasks.filter((row) => row.parent_id === task.id).map((row) => row.title),
    [workspaceTasks, task.id],
  );
  const briefSourceTask = useMemo(
    () => ({ title: task.title, description: task.description, subtask_titles: subtaskTitles }),
    [task.title, task.description, subtaskTitles],
  );
  const stale = brief ? isBriefStale(brief, briefSourceTask, refs) : false;
  const latestRun = runs[0] ? withRunLists(runs[0]) : undefined;
  const preview = primaryPreviewRef(refs);

  const [generating, setGenerating] = useState(false);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<BriefFormState>(() => briefToForm(rawBrief));
  const [stepResults, setStepResults] = useState<Record<string, TestStepResult>>({});
  const [environment, setEnvironment] = useState<TestEnvironment>('preview');
  const envTouchedRef = useRef(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [askingOpen, setAskingOpen] = useState(false);
  const [questionText, setQuestionText] = useState('');
  const [questionsAsked, setQuestionsAsked] = useState(false);
  const [expandedChecks, setExpandedChecks] = useState<Record<string, boolean>>({});
  const [noteOpenFor, setNoteOpenFor] = useState<string | null>(null);
  const [fbNoteText, setFbNoteText] = useState('');
  const [requestOpen, setRequestOpen] = useState(false);
  const [requestReviewerId, setRequestReviewerId] = useState('');
  const [requesting, setRequesting] = useState(false);
  const [approveConfirmMode, setApproveConfirmMode] = useState<'submit' | 'move' | null>(null);

  const projectStates = useMemo(
    () => workspaceStates
      .filter((s) => s.project_id === task.project_id)
      .sort((a, b) => compareOrder(a.sort_order ?? '', b.sort_order ?? '')),
    [workspaceStates, task.project_id],
  );
  const inTestingColumn = isTestingState(state, projectStates);
  const isTaskDone = isDoneGroup(state?.group_key);
  const firstTestingState = useMemo(
    () => projectStates.find((s) => isTestingState(s, projectStates)),
    [projectStates],
  );
  const doneState = useMemo(
    () => projectStates.find((s) => s.group_key === 'completed'),
    [projectStates],
  );
  const alreadyPassedByMeHere = Boolean(
    inTestingColumn
    && latestRun?.verdict === 'passed'
    && latestRun.tester_id === me
    && mineOpenFeedback.length === 0
    && (latestRun.finished_at ?? latestRun.created_at) >= task.updated_at,
  );

  // Reset local runner state only when switching to a different task, so incoming
  // sync updates (e.g. a redeployed preview URL) never wipe in-progress test steps or notes.
  useEffect(() => {
    setEditing(false);
    setReportOpen(false);
    setNotes('');
    setAskingOpen(false);
    setQuestionText('');
    setQuestionsAsked(false);
    setExpandedChecks({});
    setNoteOpenFor(null);
    setFbNoteText('');
    setRequestOpen(false);
    setRequestReviewerId('');
    setApproveConfirmMode(null);
    setStepResults({});
    envTouchedRef.current = false;
    setEnvironment(preview?.preview_url ? 'preview' : 'staging');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.id]);

  // Update the default environment if a preview URL arrives before the tester picks one manually.
  useEffect(() => {
    if (!envTouchedRef.current) {
      setEnvironment(preview?.preview_url ? 'preview' : 'staging');
    }
  }, [task.id, preview?.preview_url]);

  // Never clobber local form state while the brief editor is open.
  useEffect(() => {
    if (!editing) {
      setForm(briefToForm(rawBrief));
    }
  }, [task.id, rawBrief?.id, rawBrief?.updated_at, editing]);

  const setStepStatus = (stepId: string, status: TestStepStatus) => {
    setStepResults((prev) => {
      const current = prev[stepId];
      if (current?.status === status) {
        const next = { ...prev };
        delete next[stepId];
        return next;
      }
      return { ...prev, [stepId]: { ...current, step_id: stepId, status } };
    });
  };

  const setStepNote = (stepId: string, note: string) => {
    setStepResults((prev) => ({
      ...prev,
      [stepId]: { step_id: stepId, status: prev[stepId]?.status ?? 'fail', note },
    }));
  };

  const generateWithAi = async () => {
    setGenerating(true);
    try {
      await api.draftTestBrief(task.id);
      await pull();
      toast(t('testing.briefGenerated'));
    } catch (err) {
      toast(err instanceof ApiError && err.message ? err.message : t('review.failed'));
    } finally {
      setGenerating(false);
    }
  };

  const saveBrief = () => {
    const seenStepIds = new Set<string>();
    const cleanSteps = form.steps
      .filter((s) => s.title.trim() || s.instructions.trim())
      .map((s, idx) => {
        let stepId = s.id?.trim() || nextStepId(form.steps);
        while (seenStepIds.has(stepId)) stepId = crypto.randomUUID();
        seenStepIds.add(stepId);
        return {
          id: stepId,
          title: s.title.trim() || `Step ${idx + 1}`,
          instructions: s.instructions.trim() || s.title.trim(),
          expected: s.expected.trim() || 'Works as expected.',
        };
      });
    const preconditions = form.preconditionsText.split('\n').map((l) => l.trim()).filter(Boolean);
    const risks = form.risksText.split('\n').map((l) => l.trim()).filter(Boolean);
    const fingerprint = sourceFingerprint(briefSourceTask, refs);
    const payload = {
      workspace_id: task.workspace_id,
      project_id: task.project_id,
      task_id: task.id,
      readiness: cleanSteps.length ? 'ready' : 'draft',
      summary: form.summary.trim(),
      where_to_test: form.where_to_test.trim() || null,
      preconditions,
      steps: cleanSteps,
      risks,
      open_questions: brief?.open_questions ?? [],
      source_kind: 'human',
      model: null,
      source_fingerprint: fingerprint,
      authored_by: me,
    };
    if (brief) update('testBrief', brief.id, payload);
    else create('testBrief', payload);
    setEditing(false);
    toast(t('testing.briefSaved'));
  };

  const submitVerdict = async (
    verdict: 'passed' | 'failed',
    opts?: { closeFeedback?: boolean; closeAllFeedback?: boolean },
  ) => {
    setSubmitting(true);
    try {
      const runId = crypto.randomUUID();
      const results = Object.values(stepResults);
      const res = await api.completeTestRun(task.id, runId, {
        verdict,
        brief_id: brief?.id ?? null,
        step_results: results,
        notes: notes.trim() || null,
        environment,
        environment_url: safeExternalUrl(preview?.preview_url),
        commit_sha: preview?.head_sha ?? refs[0]?.head_sha ?? null,
        pr_number: preview?.number ?? refs[0]?.number ?? null,
        move_task: true,
        post_comment: verdict === 'failed' || !!notes.trim(),
        close_feedback_tickets: opts?.closeFeedback ?? true,
        close_all_feedback_tickets: opts?.closeAllFeedback ?? false,
      });
      await pull();
      setReportOpen(false);
      setApproveConfirmMode(null);
      setNotes('');
      let msg = t(verdict === 'passed' ? 'testing.runPassed' : 'testing.runFailed');
      if (verdict === 'passed' && res.closed_feedback?.length) {
        msg = t('testing.runPassedClosed', { identifiers: res.closed_feedback.map((f) => f.identifier).join(', ') });
      }
      toast(res.warning ? `${msg} (${res.warning})` : msg);
    } catch (err) {
      toast(err instanceof ApiError && err.message ? err.message : t('common.somethingWentWrong'));
    } finally {
      setSubmitting(false);
    }
  };

  const moveAlreadyPassedToDone = (closeAllFeedback: boolean) => {
    if (!doneState) return;
    update('task', task.id, { state_id: doneState.id });
    const closedIds: string[] = [];
    if (closeAllFeedback) {
      const refEnv = t(`testing.env.${latestRun?.environment ?? environment}`);
      const refComment = t('testing.feedbackAutoClosedComment', {
        round: latestRun?.round ?? 1,
        env: refEnv,
        identifier: task.identifier,
      });
      for (const fb of openFeedback) {
        const fbStates = workspaceStates
          .filter((s) => s.project_id === fb.project_id)
          .sort((a, b) => compareOrder(a.sort_order ?? '', b.sort_order ?? ''));
        const fbDone = fbStates.find((s) => s.group_key === 'completed');
        if (!fbDone || fbDone.id === fb.state_id) continue;
        update('task', fb.id, { state_id: fbDone.id });
        comment({ task_id: fb.id }, refComment, me);
        closedIds.push(fb.identifier);
      }
    }
    setApproveConfirmMode(null);
    toast(
      closedIds.length
        ? t('testing.runPassedClosed', { identifiers: closedIds.join(', ') })
        : t('testing.runPassed'),
    );
  };

  const askBriefQuestions = () => {
    if (!brief?.open_questions.length) return;
    comment(
      { task_id: task.id },
      `${t('testing.openQuestions')}:\n\n${brief.open_questions.map((q) => `- ${q}`).join('\n')}`,
      me,
    );
    setQuestionsAsked(true);
    toast(t('testing.questionsSent'));
  };

  const sendDirectQuestion = () => {
    if (!questionText.trim()) return;
    comment({ task_id: task.id }, questionText.trim(), me);
    setQuestionText('');
    setAskingOpen(false);
    toast(t('testing.questionsSent'));
  };

  const toggleFeedbackSubtask = (sub: Task, completed: boolean) => {
    const projectStates = workspaceStates
      .filter((s) => s.project_id === sub.project_id)
      .sort((a, b) => compareOrder(a.sort_order ?? '', b.sort_order ?? ''));
    const nextState = completed
      ? projectStates.find((s) => s.group_key === 'unstarted' || s.group_key === 'started')
      : projectStates.find((s) => s.group_key === 'completed');
    if (nextState) update('task', sub.id, { state_id: nextState.id });
  };

  const setFeedbackDone = (fb: Task, done: boolean) => {
    const projectStates = workspaceStates
      .filter((s) => s.project_id === fb.project_id)
      .sort((a, b) => compareOrder(a.sort_order ?? '', b.sort_order ?? ''));
    const nextState = done
      ? projectStates.find((s) => s.group_key === 'completed')
      : projectStates.find((s) => s.group_key === 'started' || s.group_key === 'unstarted');
    if (!nextState) return;
    update('task', fb.id, { state_id: nextState.id });
    toast(t(done ? 'testing.feedbackSignedOffToast' : 'testing.feedbackReopenedToast', { identifier: fb.identifier }));
  };

  const claimFeedback = (fb: Task) => {
    if (!me) return;
    update('task', fb.id, { assignees: [me] });
    toast(t('testing.feedbackClaimedToast', { identifier: fb.identifier }));
  };

  const postFeedbackNote = (fb: Task) => {
    const body = fbNoteText.trim();
    if (!body) return;
    comment({ task_id: fb.id }, body, me);
    setFbNoteText('');
    setNoteOpenFor(null);
    toast(t('testing.feedbackNotePosted'));
  };

  const submitReviewRequest = async () => {
    if (!feedbackTemplate || !requestReviewerId) return;
    setRequesting(true);
    try {
      await api.applyTemplate(feedbackTemplate.id, {
        project_id: task.project_id,
        assignees: [requestReviewerId],
        source_task_id: task.id,
      });
      await pull();
      const reviewer = members.get(requestReviewerId);
      setRequestOpen(false);
      setRequestReviewerId('');
      toast(t('testing.reviewRequested', { name: reviewer?.name ?? 'Member' }));
    } catch (err) {
      toast(err instanceof ApiError && err.message ? err.message : t('common.somethingWentWrong'));
    } finally {
      setRequesting(false);
    }
  };

  const nextRoundNumber = nextTestRound(runs);
  const completedCount = brief?.steps.filter((s) => stepResults[s.id]?.status === 'pass').length ?? 0;

  return (
    <div className="flex flex-col gap-4">
      {viaFeedbackTask && (
        <div className="rounded border border-line bg-raised px-3 py-2 flex items-center justify-between gap-2 text-label text-soft">
          <span>{t('testing.openedFromFeedback', { identifier: viaFeedbackTask.identifier })}</span>
          <Button size="sm" variant="ghost" onClick={() => openTask(viaFeedbackTask)}>
            {viaFeedbackTask.identifier}
          </Button>
        </div>
      )}

      {/* Header strip for the selected ticket */}
      <div className="rounded border border-line bg-raised p-4">
        <div className="flex items-start flex-wrap gap-2">
          <div className="flex-1 min-w-0">
            <div className="flex items-center flex-wrap gap-2 text-label text-muted mb-1">
              <StateDot group={state?.group_key} color={state?.color} />
              <span className="font-mono">{task.identifier}</span>
              {project && <span>· {project.name}</span>}
              {state && <span>· {state.name}</span>}
              {latestRun && (!inTestingColumn || isTaskDone || alreadyPassedByMeHere) ? (
                <span>
                  · {t('testing.roundLabel', { round: latestRun.round })} · {t(`testing.verdict.${latestRun.verdict}`)}
                </span>
              ) : (
                <>
                  <span>· {t('testing.roundLabel', { round: nextRoundNumber })}</span>
                  {latestRun && (
                    <span>
                      · {t(`testing.verdict.${latestRun.verdict}`)}
                    </span>
                  )}
                </>
              )}
            </div>
            {!compactHeader && <h2 className="text-headline font-semibold m-0">{task.title}</h2>}
          </div>
          <Button size="sm" variant="ghost" onClick={() => openTask(task)}>
            <Icon name="link" size={13} />
            {t('testing.openFullTask')}
          </Button>
        </div>

        {refs.length > 0 && (
          <div className="mt-3 pt-3 border-t border-line flex items-center flex-wrap gap-2">
            <CodeRefChips refs={refs} taskId={task.id} />
            {refs[0]?.head_sha && (
              <span className="font-mono text-caption text-muted">{refs[0].head_sha.slice(0, 7)}</span>
            )}
          </div>
        )}
      </div>

      {/* Testing Brief */}
      <div className="rounded border border-line bg-raised p-4">
        <div className="flex items-center flex-wrap gap-2 mb-3">
          <strong className="text-title">{t('testing.briefTitle')}</strong>
          {brief?.source_kind === 'ai' && (
            <Chip title={t('testing.aiGenerated')}>
              <Icon name="sparkle" size={12} />
              <span>{t('testing.aiIndicator')}</span>
            </Chip>
          )}
          <span className="flex-1 min-w-0" />
          {canWrite && aiEnabled && aiProvider && !editing && (
            <Button size="sm" variant="soft" disabled={generating} onClick={generateWithAi}>
              <Icon name="sparkle" size={13} />
              {generating ? t('action.working') : brief ? t('testing.refreshAi') : t('testing.generateAi')}
            </Button>
          )}
          {canWrite && !editing && (
            <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
              <Icon name="pencil" size={13} />
              {brief ? t('testing.editBrief') : t('testing.writeBrief')}
            </Button>
          )}
        </div>

        {stale && !editing && (
          <div className="mb-3 rounded-sm border border-line bg-bg px-3 py-2 text-label text-soft flex items-center gap-2">
            <Icon name="alert" size={14} />
            <span>{t('testing.staleBanner')}</span>
          </div>
        )}

        {brief?.readiness === 'needs_info' && !editing && (
          <div className="mb-3 rounded-sm border border-line bg-bg px-3 py-2 text-label text-soft flex items-center gap-2">
            <Icon name="help" size={14} />
            <span>{t('testing.needsInfoBanner')}</span>
          </div>
        )}

        {editing ? (
          <div className="flex flex-col gap-3">
            <Label label={t('testing.summaryLabel')}>
              <Textarea
                rows={3}
                value={form.summary}
                onChange={(e) => setForm({ ...form, summary: e.target.value })}
              />
            </Label>
            <Label label={t('testing.whereToTest')}>
              <Input
                value={form.where_to_test}
                onChange={(e) => setForm({ ...form, where_to_test: e.target.value })}
              />
            </Label>
            <Label label={t('testing.preconditionsLabel')}>
              <Textarea
                rows={2}
                value={form.preconditionsText}
                onChange={(e) => setForm({ ...form, preconditionsText: e.target.value })}
              />
            </Label>

            <div>
              <div className="flex items-center justify-between mb-2">
                <strong className="text-label text-soft">{t('testing.checklist')}</strong>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setForm({
                    ...form,
                    steps: [...form.steps, { id: nextStepId(form.steps), title: '', instructions: '', expected: '' }],
                  })}
                >
                  <Icon name="plus" size={13} /> {t('testing.addStep')}
                </Button>
              </div>
              <div className="flex flex-col gap-2.5">
                {form.steps.map((step, index) => (
                  <div key={step.id} className="rounded border border-line bg-bg p-2.5 flex flex-col gap-2">
                    <div className="flex items-center gap-2">
                      <Input
                        placeholder={t('testing.stepTitle')}
                        value={step.title}
                        onChange={(e) => {
                          const next = [...form.steps];
                          next[index] = { ...next[index], title: e.target.value };
                          setForm({ ...form, steps: next });
                        }}
                      />
                      {form.steps.length > 1 && (
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={t('action.delete')}
                          onClick={() => setForm({ ...form, steps: form.steps.filter((_, i) => i !== index) })}
                        >
                          <Icon name="close" size={13} />
                        </Button>
                      )}
                    </div>
                    <Input
                      placeholder={t('testing.stepInstructions')}
                      value={step.instructions}
                      onChange={(e) => {
                        const next = [...form.steps];
                        next[index] = { ...next[index], instructions: e.target.value };
                        setForm({ ...form, steps: next });
                      }}
                    />
                    <Input
                      placeholder={t('testing.stepExpected')}
                      value={step.expected}
                      onChange={(e) => {
                        const next = [...form.steps];
                        next[index] = { ...next[index], expected: e.target.value };
                        setForm({ ...form, steps: next });
                      }}
                    />
                  </div>
                ))}
              </div>
            </div>

            <Label label={t('testing.risksLabel')}>
              <Textarea
                rows={2}
                value={form.risksText}
                onChange={(e) => setForm({ ...form, risksText: e.target.value })}
              />
            </Label>

            <div className="flex items-center gap-2">
              <Button size="sm" variant="primary" disabled={!form.summary.trim()} onClick={saveBrief}>
                {t('action.save')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => { setForm(briefToForm(rawBrief)); setEditing(false); }}>
                {t('action.cancel')}
              </Button>
            </div>
          </div>
        ) : !brief ? (
          <div className="py-4 text-center">
            <p className="text-body font-medium m-0">{t('testing.noBrief')}</p>
            <p className="text-label text-muted mt-1 mb-0">{t('testing.noBriefHint')}</p>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <div>
              <div className="text-caption font-medium text-muted mb-1">{t('testing.whatChanged')}</div>
              <p className="text-body m-0 whitespace-pre-wrap">{brief.summary}</p>
            </div>

            {brief.where_to_test && (
              <div>
                <div className="text-caption font-medium text-muted mb-1">{t('testing.whereToTest')}</div>
                <p className="text-body m-0">{brief.where_to_test}</p>
              </div>
            )}

            {brief.preconditions.length > 0 && (
              <div>
                <div className="text-caption font-medium text-muted mb-1">{t('testing.preconditions')}</div>
                <ul className="m-0 pl-5 text-body flex flex-col gap-1">
                  {brief.preconditions.map((item, idx) => <li key={idx}>{item}</li>)}
                </ul>
              </div>
            )}

            {brief.open_questions.length > 0 && (
              <div className="rounded border border-line bg-bg p-3">
                <div className="text-label font-semibold mb-1.5">{t('testing.openQuestions')}</div>
                <ul className="m-0 pl-5 text-label text-soft flex flex-col gap-1 mb-2.5">
                  {brief.open_questions.map((q, idx) => <li key={idx}>{q}</li>)}
                </ul>
                {canWrite && (
                  <Button size="sm" disabled={questionsAsked} onClick={askBriefQuestions}>
                    <Icon name="chat" size={13} />
                    {t('testing.askQuestions')}
                  </Button>
                )}
              </div>
            )}

            {/* Interactive test steps checklist */}
            {brief.steps.length > 0 && (
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-caption font-medium text-muted">
                    {t('testing.checklist')} ({completedCount} / {brief.steps.length})
                  </span>
                </div>
                <div className="flex flex-col gap-2">
                  {brief.steps.map((step, index) => {
                    const current = stepResults[step.id];
                    return (
                      <div key={step.id} className="rounded border border-line bg-bg p-3">
                        <div className="flex items-start flex-wrap gap-2">
                          <div className="flex-1 min-w-0">
                            <div className="text-body font-medium">
                              {index + 1}. {step.title}
                            </div>
                            <p className="text-label text-soft mt-1 mb-1">{step.instructions}</p>
                            <p className="text-caption text-muted m-0">
                              <strong>{t('testing.stepExpected')}:</strong> {step.expected}
                            </p>
                          </div>
                          {canWrite && (
                            <div className="flex items-center gap-1">
                              <Button
                                size="sm"
                                variant={current?.status === 'pass' ? 'primary' : 'secondary'}
                                onClick={() => setStepStatus(step.id, 'pass')}
                              >
                                <Icon name="check" size={12} /> {t('testing.stepPass')}
                              </Button>
                              <Button
                                size="sm"
                                variant={current?.status === 'fail' ? 'danger' : 'secondary'}
                                onClick={() => setStepStatus(step.id, 'fail')}
                              >
                                <Icon name="close" size={12} /> {t('testing.stepFail')}
                              </Button>
                              <Button
                                size="sm"
                                variant={current?.status === 'skip' ? 'soft' : 'ghost'}
                                onClick={() => setStepStatus(step.id, 'skip')}
                              >
                                {t('testing.stepSkip')}
                              </Button>
                            </div>
                          )}
                        </div>
                        {current?.status === 'fail' && canWrite && (
                          <div className="mt-2">
                            <Input
                              placeholder={t('testing.stepNotePlaceholder')}
                              value={current.note ?? ''}
                              onChange={(e) => setStepNote(step.id, e.target.value)}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {brief.risks.length > 0 && (
              <div>
                <div className="text-caption font-medium text-muted mb-1">{t('testing.risks')}</div>
                <ul className="m-0 pl-5 text-label text-soft flex flex-col gap-1">
                  {brief.risks.map((item, idx) => <li key={idx}>{item}</li>)}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Linked feedback reviews (shown when feedback tickets exist or user opens request picker) */}
      {(linkedFeedback.length > 0 || requestOpen) && (
        <div className="rounded border border-line bg-raised p-4 flex flex-col gap-3">
          <div className="flex items-center flex-wrap gap-2">
            <strong className="text-title">{t('testing.feedbackHeading')}</strong>
            {linkedFeedback.length > 0 && (
              <span className="text-caption text-muted">
                {t('testing.feedbackSignedOff', { done: fbSummary.done, total: fbSummary.total })}
              </span>
            )}
            <span className="flex-1 min-w-0" />
            {canWrite && feedbackTemplate && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setRequestOpen(!requestOpen)}
              >
                <Icon name="plus" size={13} /> {t('testing.requestReview')}
              </Button>
            )}
          </div>

          {requestOpen && feedbackTemplate && canWrite && (
            <div className="rounded border border-line bg-bg p-2.5 flex items-center flex-wrap gap-2">
              <Select
                className="flex-1 min-w-[180px]"
                value={requestReviewerId}
                onChange={(e) => setRequestReviewerId(e.target.value)}
                aria-label={t('testing.chooseReviewer')}
              >
                <option value="">{t('testing.chooseReviewer')}</option>
                {allMembers.map((m) => (
                  <option key={m.id} value={m.id}>{m.name}</option>
                ))}
              </Select>
              <Button
                size="sm"
                variant="primary"
                disabled={!requestReviewerId || requesting}
                onClick={() => void submitReviewRequest()}
              >
                {requesting ? t('action.working') : t('testing.sendReviewRequest')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setRequestOpen(false)}>
                {t('action.cancel')}
              </Button>
            </div>
          )}

          {linkedFeedback.length > 0 && (
            <div className="flex flex-col gap-2">
              {linkedFeedback.map((fb) => {
                const fbState = stateById.get(fb.state_id ?? '');
                const isDone = isDoneGroup(fbState?.group_key);
                const isMine = (fb.assignees ?? []).includes(me);
                const reviewer = fb.assignees?.[0] ? members.get(fb.assignees[0]) : undefined;
                const fbSubtasks = workspaceTasks
                  .filter((row) => row.parent_id === fb.id)
                  .sort((a, b) => compareOrder(a.sort_order ?? '', b.sort_order ?? ''));
                const checkedCount = fbSubtasks.filter((sub) => isDoneGroup(stateById.get(sub.state_id ?? '')?.group_key)).length;
                const checksOpen = expandedChecks[fb.id] ?? (isMine && !isDone);
                const fbNotes = allComments.filter((c) => c.task_id === fb.id);

                return (
                  <div key={fb.id} className="rounded border border-line bg-bg p-3 flex flex-col gap-2.5">
                    <div className="flex items-center flex-wrap gap-2 text-label">
                      <button
                        type="button"
                        className="font-mono text-accent hover:underline cursor-pointer bg-transparent border-0 p-0"
                        onClick={() => openTask(fb)}
                      >
                        {fb.identifier}
                      </button>
                      {reviewer ? (
                        <span className="inline-flex items-center gap-1.5 text-fg">
                          <Avatar user={reviewer} size={16} />
                          <span>{reviewer.name}</span>
                        </span>
                      ) : (
                        <span className="text-muted">{t('testing.unassignedReviewer')}</span>
                      )}
                      {isMine && <Chip tone="on">{t('testing.feedbackYours')}</Chip>}
                      <Chip>
                        <span className={chipDot} style={{ background: isDone ? '#10b981' : '#f59e0b' }} />
                        <span>{isDone ? t('testing.feedbackStatusDone') : t('testing.feedbackStatusOpen')}</span>
                      </Chip>
                      {fb.due_date && <span className="text-caption text-muted">{fb.due_date}</span>}
                      <span className="flex-1 min-w-0" />
                      {fbSubtasks.length > 0 && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setExpandedChecks((prev) => ({ ...prev, [fb.id]: !checksOpen }))}
                        >
                          <Icon name={checksOpen ? 'chevronDown' : 'chevronRight'} size={12} />
                          <span>{t('testing.feedbackChecks', { done: checkedCount, total: fbSubtasks.length })}</span>
                        </Button>
                      )}
                      {canWrite && (
                        <Button
                          size="sm"
                          variant={noteOpenFor === fb.id ? 'soft' : 'ghost'}
                          onClick={() => {
                            setNoteOpenFor(noteOpenFor === fb.id ? null : fb.id);
                            setFbNoteText('');
                          }}
                        >
                          <Icon name="chat" size={12} />
                          <span>
                            {t('testing.feedbackNote')}
                            {fbNotes.length > 0 ? ` (${fbNotes.length})` : ''}
                          </span>
                        </Button>
                      )}
                      {canWrite && !isDone && isMine && (
                        <Button
                          size="sm"
                          variant={fbSubtasks.length > 0 && checkedCount === fbSubtasks.length ? 'primary' : 'soft'}
                          onClick={() => setFeedbackDone(fb, true)}
                        >
                          <Icon name="check" size={12} /> {t('testing.feedbackSignOff')}
                        </Button>
                      )}
                      {canWrite && !isDone && !isMine && (
                        <Button size="sm" variant="ghost" onClick={() => claimFeedback(fb)}>
                          {t('testing.feedbackClaim')}
                        </Button>
                      )}
                      {canWrite && isDone && (
                        <Button size="sm" variant="ghost" onClick={() => setFeedbackDone(fb, false)}>
                          {t('testing.feedbackReopen')}
                        </Button>
                      )}
                    </div>

                    {fbNotes.length > 0 && (
                      <div className="flex flex-col gap-1.5 pl-2 border-l-2 border-line">
                        {fbNotes.slice(-3).map((c) => {
                          const author = c.author_id ? members.get(c.author_id) : undefined;
                          return (
                            <div key={c.id} className="text-label">
                              <div className="flex items-center gap-2 text-caption text-muted">
                                <strong>{author?.name ?? c.guest_name ?? 'Member'}</strong>
                                <span>{relativeTime(c.created_at)}</span>
                              </div>
                              <Markdown source={c.body} />
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {noteOpenFor === fb.id && canWrite && (
                      <div className="flex items-center flex-wrap gap-2">
                        <Input
                          className="flex-1 min-w-[200px]"
                          placeholder={t('testing.feedbackNotePlaceholder')}
                          value={fbNoteText}
                          onChange={(e) => setFbNoteText(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.shiftKey && fbNoteText.trim()) {
                              e.preventDefault();
                              postFeedbackNote(fb);
                            }
                          }}
                        />
                        <Button size="sm" variant="primary" disabled={!fbNoteText.trim()} onClick={() => postFeedbackNote(fb)}>
                          {t('action.save')}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setNoteOpenFor(null)}>
                          {t('action.cancel')}
                        </Button>
                      </div>
                    )}

                    {checksOpen && fbSubtasks.length > 0 && (
                      <div className="flex flex-col gap-1 pl-1">
                        {fbSubtasks.map((sub) => {
                          const subDone = isDoneGroup(stateById.get(sub.state_id ?? '')?.group_key);
                          return (
                            <label key={sub.id} className="inline-flex items-center gap-2 text-label text-soft cursor-pointer">
                              <input
                                type="checkbox"
                                checked={subDone}
                                disabled={!canWrite}
                                onChange={() => toggleFeedbackSubtask(sub, subDone)}
                              />
                              <span className={subDone ? 'line-through text-muted' : ''}>{sub.title}</span>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Verdict Action Bar */}
      {canWrite && (() => {
        const envSelector = (
          <div className="flex items-center gap-2 text-label text-soft">
            <span>{t('testing.environment')}</span>
            <MenuButton
              size="sm"
              variant="secondary"
              align="start"
              title={t('testing.environment')}
              items={TEST_ENVIRONMENTS.map((envName) => ({
                id: envName,
                label: t(`testing.env.${envName}`),
                hint: environment === envName ? '✓' : undefined,
                onSelect: () => {
                  envTouchedRef.current = true;
                  setEnvironment(envName);
                },
              }))}
            >
              <span>{t(`testing.env.${environment}`)}</span>
              <Icon name="chevronDown" size={12} />
            </MenuButton>
          </div>
        );

        const doneMode = isTaskDone;
        const inDevMode = !inTestingColumn && !isTaskDone;
        const latestTester = latestRun?.tester_id ? members.get(latestRun.tester_id) : undefined;
        const canCompleteAlreadyPassed = alreadyPassedByMeHere && Boolean(doneState);
        const approveDisabled = submitting || (alreadyPassedByMeHere && !doneState);
        const approveLabel = canCompleteAlreadyPassed && doneState
          ? t('testing.moveToDoneBtn', { state: doneState.name })
          : alreadyPassedByMeHere
            ? t('testing.alreadyPassedBtn')
            : t('testing.approvePass');
        const handleApproveClick = () => {
          if (canCompleteAlreadyPassed) {
            if (openFeedback.length > 0) setApproveConfirmMode('move');
            else moveAlreadyPassedToDone(false);
            return;
          }
          if (openFeedback.length > 0) {
            setApproveConfirmMode('submit');
            return;
          }
          void submitVerdict('passed', { closeFeedback: false, closeAllFeedback: false });
        };

        return (
          <div className="rounded border border-line bg-raised p-3 sm:p-4 flex flex-col gap-3">
            {doneMode ? (
              <>
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center flex-wrap gap-2 text-label text-soft">
                    {latestRun?.verdict === 'passed' ? (
                      <span className={chipDot} style={{ background: '#10b981' }} />
                    ) : (
                      <StateDot group={state?.group_key} color={state?.color} />
                    )}
                    <strong className="text-fg font-medium">
                      {latestRun?.verdict === 'passed' ? t('testing.statusApprovedDone') : (state?.name ?? '')}
                    </strong>
                    {latestRun && (
                      <span className="text-muted">
                        · {t('testing.roundLabel', { round: latestRun.round })}
                        {' · '}{t(`testing.env.${latestRun.environment}`)}
                        {latestTester ? ` · ${latestTester.name}` : ''}
                        {' · '}{relativeTime(latestRun.finished_at ?? latestRun.created_at)}
                      </span>
                    )}
                  </div>
                  {linkedFeedback.length === 0 && feedbackTemplate && !requestOpen && (
                    <Button size="sm" variant="ghost" onClick={() => setRequestOpen(true)}>
                      <Icon name="plus" size={13} /> {t('testing.requestReview')}
                    </Button>
                  )}
                </div>
                <div className="flex items-center gap-1.5 sm:gap-2 flex-nowrap overflow-x-auto">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="px-2 sm:px-2.5 gap-1.5 shrink-0"
                    onClick={() => setAskingOpen(!askingOpen)}
                  >
                    <Icon name="help" size={13} /> {t('testing.askDev')}
                  </Button>
                  <span className="flex-1 min-w-0" />
                  <Button
                    size="sm"
                    variant="danger"
                    className="px-2 sm:px-2.5 gap-1.5 shrink-0"
                    disabled={submitting}
                    onClick={() => setReportOpen((prev) => !prev)}
                  >
                    <Icon name="close" size={13} /> {t('testing.reportIssue')}
                  </Button>
                </div>
              </>
            ) : inDevMode ? (
              <>
                <div className="flex items-center gap-2 text-label text-soft">
                  <StateDot group={state?.group_key} color={state?.color} />
                  <span>{t('testing.statusInDev', { state: state?.name ?? '' })}</span>
                </div>
                <div className="flex items-center gap-1.5 sm:gap-2 flex-nowrap overflow-x-auto">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="px-2 sm:px-2.5 gap-1.5 shrink-0"
                    onClick={() => setAskingOpen(!askingOpen)}
                  >
                    <Icon name="help" size={13} /> {t('testing.askDev')}
                  </Button>
                  <span className="flex-1 min-w-0" />
                  {firstTestingState && (
                    <Button
                      size="sm"
                      variant="secondary"
                      className="px-2 sm:px-2.5 gap-1.5 shrink-0"
                      onClick={() => update('task', task.id, { state_id: firstTestingState.id })}
                    >
                      <Icon name="chevronRight" size={13} /> {t('testing.moveToTestingBtn', { state: firstTestingState.name })}
                    </Button>
                  )}
                </div>
              </>
            ) : (
              <>
                {alreadyPassedByMeHere && latestRun && (
                  <div className="flex items-center gap-2 text-label text-soft">
                    <span className={chipDot} style={{ background: '#10b981' }} />
                    <span>{t('testing.alreadyPassedBanner', { round: latestRun.round })}</span>
                  </div>
                )}
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  {envSelector}
                  {linkedFeedback.length === 0 && feedbackTemplate && !requestOpen && (
                    <Button size="sm" variant="ghost" onClick={() => setRequestOpen(true)}>
                      <Icon name="plus" size={13} /> {t('testing.requestReview')}
                    </Button>
                  )}
                </div>
                <div className="flex items-center gap-1.5 sm:gap-2 flex-nowrap overflow-x-auto">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="px-2 sm:px-2.5 gap-1.5 shrink-0"
                    onClick={() => setAskingOpen(!askingOpen)}
                  >
                    <Icon name="help" size={13} /> {t('testing.askDev')}
                  </Button>
                  <span className="flex-1 min-w-0" />
                  <Button
                    size="sm"
                    variant="danger"
                    className="px-2 sm:px-2.5 gap-1.5 shrink-0"
                    disabled={submitting}
                    onClick={() => setReportOpen((prev) => !prev)}
                  >
                    <Icon name="close" size={13} /> {t('testing.reportIssue')}
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    className="px-2 sm:px-2.5 gap-1.5 shrink-0"
                    disabled={approveDisabled}
                    onClick={handleApproveClick}
                  >
                    <Icon name="check" size={13} /> {approveLabel}
                  </Button>
                </div>
              </>
            )}

            {askingOpen && (
              <div className="rounded border border-line bg-bg p-3 flex flex-col gap-2">
                <Textarea
                  rows={2}
                  placeholder={t('testing.questionPrompt')}
                  value={questionText}
                  onChange={(e) => setQuestionText(e.target.value)}
                />
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="primary" disabled={!questionText.trim()} onClick={sendDirectQuestion}>
                    {t('testing.sendQuestion')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setAskingOpen(false)}>
                    {t('action.cancel')}
                  </Button>
                </div>
              </div>
            )}

            {reportOpen && !inDevMode && (
              <div className="rounded border border-line bg-bg p-3 flex flex-col gap-2.5">
                {doneMode && envSelector}
                <Label label={t('testing.failureNotes')}>
                  <Textarea
                    rows={3}
                    placeholder={t('testing.failureNotesPlaceholder')}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                  />
                </Label>
                <Attachments on={{ kind: 'task', id: task.id }} />
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={submitting}
                    onClick={() => void submitVerdict('failed')}
                  >
                    {t('testing.submitFail')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setReportOpen(false)}>
                    {t('action.cancel')}
                  </Button>
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {taskAttachments.length > 0 && !reportOpen && (
        <div className="rounded border border-line bg-raised p-4">
          <SectionHeading tight>{t('testing.evidenceHeading')} ({taskAttachments.length})</SectionHeading>
          <Attachments on={{ kind: 'task', id: task.id }} />
        </div>
      )}

      {/* Collapsed technical details & round history */}
      <details className="rounded border border-line bg-raised p-3">
        <summary className="cursor-pointer text-body font-medium select-none">
          {t('testing.technicalDetails')}
          {runs.length > 0 ? ` (${runs.length})` : ''}
        </summary>
        <div className="mt-3 flex flex-col gap-4">
          {runs.length > 0 && (
            <div>
              <SectionHeading tight>{t('testing.previousRounds')}</SectionHeading>
              <div className="flex flex-col gap-2">
                {runs.map((run) => {
                  const tester = run.tester_id ? members.get(run.tester_id) : undefined;
                  return (
                    <div key={run.id} className="rounded border border-line bg-bg p-2.5 text-label">
                      <div className="flex items-center flex-wrap gap-2">
                        <span className={chipDot} style={{ background: verdictToneColor(run.verdict) }} />
                        <strong>{t('testing.roundLabel', { round: run.round })}</strong>
                        <span>· {t(`testing.verdict.${run.verdict}`)}</span>
                        <span>· {t(`testing.env.${run.environment}`)}</span>
                        {tester && (
                          <span className="inline-flex items-center gap-1 text-muted">
                            <Avatar user={tester} size={16} />
                            {tester.name}
                          </span>
                        )}
                        <span className="text-muted ml-auto">{relativeTime(run.finished_at ?? run.started_at)}</span>
                      </div>
                      {run.notes && <p className="mt-1.5 mb-0 text-soft whitespace-pre-wrap">{run.notes}</p>}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {task.description && (
            <div>
              <SectionHeading tight>{t('task.description')}</SectionHeading>
              <Markdown source={task.description} />
            </div>
          )}

          {subtasks.length > 0 && (
            <div>
              <SectionHeading tight>{t('task.subtasks')}</SectionHeading>
              <ul className="m-0 pl-5 text-label flex flex-col gap-1">
                {subtasks.map((sub) => (
                  <li key={sub.id}>
                    <span className="font-mono text-muted">{sub.identifier}</span> {sub.title}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {comments.length > 0 && (
            <div>
              <SectionHeading tight>{t('task.comments')} ({comments.length})</SectionHeading>
              <div className="flex flex-col gap-2">
                {comments.slice(-5).map((c) => {
                  const author = c.author_id ? members.get(c.author_id) : undefined;
                  return (
                    <div key={c.id} className="rounded border border-line bg-bg p-2.5 text-label">
                      <div className="flex items-center gap-2 text-muted mb-1">
                        <strong>{author?.name ?? c.guest_name ?? 'Member'}</strong>
                        <span>{relativeTime(c.created_at)}</span>
                      </div>
                      <Markdown source={c.body} />
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </details>

      {approveConfirmMode && (
        <Sheet
          title={approveConfirmMode === 'move' && doneState ? t('testing.moveToDoneBtn', { state: doneState.name }) : t('testing.approvePass')}
          onClose={() => setApproveConfirmMode(null)}
          footer={(
            <>
              <Button size="sm" variant="ghost" disabled={submitting} onClick={() => setApproveConfirmMode(null)}>
                {t('action.cancel')}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={submitting}
                onClick={() => {
                  if (approveConfirmMode === 'move') moveAlreadyPassedToDone(false);
                  else void submitVerdict('passed', { closeFeedback: false, closeAllFeedback: false });
                }}
              >
                {t('testing.approveKeepFeedback')}
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={submitting}
                onClick={() => {
                  if (approveConfirmMode === 'move') moveAlreadyPassedToDone(true);
                  else void submitVerdict('passed', { closeFeedback: true, closeAllFeedback: true });
                }}
              >
                {t('testing.approveAndCloseFeedback')}
              </Button>
            </>
          )}
        >
          <p className="text-body mt-0 mb-3">
            {t('testing.approveCloseFeedbackPrompt', { count: openFeedback.length })}
          </p>
          <div className="flex flex-col gap-1.5">
            {openFeedback.map((fb) => {
              const reviewerId = (fb.assignees ?? [])[0];
              const reviewer = reviewerId ? members.get(reviewerId) : undefined;
              return (
                <div key={fb.id} className="rounded border border-line bg-bg px-2.5 py-2 flex items-center gap-2 text-label">
                  <span className="font-mono text-caption text-muted">{fb.identifier}</span>
                  {reviewer && <Avatar user={reviewer} size={18} />}
                  <span className="truncate flex-1 min-w-0">
                    {reviewer?.name ?? t('testing.unassignedReviewer')}
                  </span>
                </div>
              );
            })}
          </div>
        </Sheet>
      )}
    </div>
  );
}

export function TestingIndex() {
  useMinute();
  const t = useT();
  const me = useMe();
  const navigate = useNavigate();
  const { workspaceId } = useSession();
  const enabled = useFeature('testing');

  const [tab, setTab] = useState<QueueTab>('ready');
  const strip = useTabStrip(tab);
  const [projectFilter, setProjectFilter] = useState('');
  const [cycleFilter, setCycleFilter] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [configuring, setConfiguring] = useState(false);

  const projects = useQuery(
    () => list('project', (p) => p.workspace_id === workspaceId && !p.archived && !p.is_container),
    [workspaceId],
  );
  const cycles = useQuery(
    () => list('cycle', (c) => c.workspace_id === workspaceId),
    [workspaceId],
  );
  const states = useQuery(() => list('state', (s) => s.workspace_id === workspaceId), [workspaceId]);
  const tasks = useQuery(
    () => list('task', (row) => row.workspace_id === workspaceId && !row.archived).sort((a, b) => b.updated_at - a.updated_at),
    [workspaceId],
  );
  const briefs = useQuery(() => list('testBrief', (b) => b.workspace_id === workspaceId), [workspaceId]);
  const runs = useQuery(() => list('testRun', (r) => r.workspace_id === workspaceId), [workspaceId]);
  const codeRefs = useQuery(() => list('codeRef', (c) => c.workspace_id === workspaceId), [workspaceId]);
  const relations = useQuery(() => list('relation', (r) => r.workspace_id === workspaceId), [workspaceId]);
  const templates = useQuery(() => list('template', (tp) => tp.workspace_id === workspaceId), [workspaceId]);

  const templateById = useMemo(
    () => new Map<string, Pick<Template, 'kind'>>(templates.map((tp) => [tp.id, tp])),
    [templates],
  );

  const statesByProject = useMemo(() => {
    const map = new Map<string, State[]>();
    for (const s of states) {
      const arr = map.get(s.project_id) ?? [];
      arr.push(s);
      map.set(s.project_id, arr);
    }
    return map;
  }, [states]);

  const stateById = useMemo(() => new Map(states.map((s) => [s.id, s])), [states]);
  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);

  const briefByTask = useMemo(() => {
    const map = new Map<string, TestBrief>();
    for (const b of briefs) {
      const prev = map.get(b.task_id);
      if (!prev || b.updated_at > prev.updated_at) map.set(b.task_id, b);
    }
    return map;
  }, [briefs]);

  const latestRunByTask = useMemo(() => {
    const map = new Map<string, TestRun>();
    for (const r of runs) {
      const prev = map.get(r.task_id);
      if (!prev || r.round > prev.round || (r.round === prev.round && r.created_at > prev.created_at)) {
        map.set(r.task_id, r);
      }
    }
    return map;
  }, [runs]);

  const refsByTask = useMemo(() => {
    const map = new Map<string, CodeRef[]>();
    for (const ref of codeRefs) {
      const arr = map.get(ref.task_id) ?? [];
      arr.push(ref);
      map.set(ref.task_id, arr);
    }
    return map;
  }, [codeRefs]);

  const subtaskTitlesByParent = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const row of tasks) {
      if (!row.parent_id) continue;
      const arr = map.get(row.parent_id) ?? [];
      arr.push(row.title);
      map.set(row.parent_id, arr);
    }
    return map;
  }, [tasks]);

  const feedbackByTask = useMemo(() => {
    const taskById = new Map(tasks.map((row) => [row.id, row]));
    const map = new Map<string, Task[]>();
    for (const rel of relations) {
      const fb = taskById.get(rel.task_id);
      if (!fb || fb.archived || fb.id === rel.related_task_id || !isFeedbackTask(fb, templateById)) continue;
      const arr = map.get(rel.related_task_id) ?? [];
      if (!arr.some((existing) => existing.id === fb.id)) arr.push(fb);
      map.set(rel.related_task_id, arr);
    }
    for (const arr of map.values()) arr.sort((a, b) => a.created_at - b.created_at);
    return map;
  }, [tasks, relations, templateById]);

  const scopedTasks = useMemo(
    () => tasks.filter((row) => (
      !isFeedbackTask(row, templateById)
      && (!projectFilter || row.project_id === projectFilter)
      && (!cycleFilter || row.cycle_id === cycleFilter)
    )),
    [tasks, templateById, projectFilter, cycleFilter],
  );

  const inTestingQueue = useMemo(
    () => scopedTasks.filter((row) => isTestingState(stateById.get(row.state_id), statesByProject.get(row.project_id) ?? [])),
    [scopedTasks, stateById, statesByProject],
  );

  const mineQueue = useMemo(
    () => inTestingQueue.filter((row) => isInMyTestingQueue(row, me, feedbackByTask.get(row.id) ?? [], stateById)),
    [inTestingQueue, me, feedbackByTask, stateById],
  );

  const failedQueue = useMemo(
    () => scopedTasks.filter((row) => {
      const st = stateById.get(row.state_id);
      if (isDoneGroup(st?.group_key)) return false;
      const latest = latestRunByTask.get(row.id);
      return latest?.verdict === 'failed';
    }),
    [scopedTasks, stateById, latestRunByTask],
  );

  const passedQueue = useMemo(
    () => scopedTasks.filter((row) => latestRunByTask.get(row.id)?.verdict === 'passed'),
    [scopedTasks, latestRunByTask],
  );

  const cycleOptions = useMemo(() => {
    const filtered = projectFilter
      ? cycles.filter((c) => (
        c.project_id === projectFilter
        || (c.project_id === null && (!c.projects?.length || c.projects.includes(projectFilter)))
      ))
      : cycles;
    return filtered
      .map((c) => {
        let label = c.name;
        if (!projectFilter) {
          if (c.project_id) {
            const p = projectById.get(c.project_id);
            if (p) label = `${p.name} · ${c.name}`;
          } else if (c.projects?.length === 1) {
            const p = projectById.get(c.projects[0]);
            if (p) label = `${p.name} · ${c.name}`;
          } else if (c.projects?.length > 1) {
            const prefix = c.projects
              .map((id) => projectById.get(id)?.key || projectById.get(id)?.name)
              .filter(Boolean)
              .join(', ');
            if (prefix) label = `${prefix} · ${c.name}`;
          }
        }
        return { id: c.id, label };
      })
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [cycles, projectFilter, projectById]);

  const stats = useMemo(() => testingStats(runs), [runs]);

  if (!enabled) {
    return (
      <>
        <Header title={t('testing.title')} />
        <SwitchedOff />
      </>
    );
  }

  const shown = tab === 'ready' ? inTestingQueue
    : tab === 'mine' ? mineQueue
      : tab === 'failed' ? failedQueue
        : passedQueue;

  const selected = shown.find((row) => row.id === selectedId) ?? shown[0];
  const handleProjectChange = (nextProject: string) => {
    setProjectFilter(nextProject);
    if (nextProject && cycleFilter) {
      const selectedCycle = cycles.find((c) => c.id === cycleFilter);
      const covers = selectedCycle && (
        selectedCycle.project_id === nextProject
        || (selectedCycle.project_id === null && (!selectedCycle.projects?.length || selectedCycle.projects.includes(nextProject)))
      );
      if (!covers) setCycleFilter('');
    }
  };

  return (
    <div className="flex flex-col lg:h-full lg:overflow-hidden">
      <Header title={t('testing.title')}>
        <Select
          className="hidden sm:block shrink-0 w-[150px]"
          value={projectFilter}
          onChange={(e) => handleProjectChange(e.target.value)}
          aria-label={t('testing.allProjects')}
        >
          <option value="">{t('testing.allProjects')}</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
        <Select
          className="hidden sm:block shrink-0 w-[190px]"
          value={cycleFilter}
          onChange={(e) => setCycleFilter(e.target.value)}
          aria-label={t('testing.allCycles')}
        >
          <option value="">{t('testing.allCycles')}</option>
          {cycleOptions.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </Select>
        <Button size="sm" variant="secondary" onClick={() => setConfiguring(true)}>
          <Icon name="sliders" size={14} />
          <span className="hide-sm">{t('testing.configureColumns')}</span>
        </Button>
      </Header>

      <div className="mx-auto w-full max-w-[1180px] px-3 pt-4 pb-20 sm:px-6 sm:pt-5 sm:pb-16 lg:flex lg:flex-col lg:flex-1 lg:min-h-0 lg:overflow-hidden lg:pb-0">
        <div className="lg:shrink-0">
          <div className="grid grid-cols-2 gap-2 mb-3 sm:hidden">
            <Select
              className="w-full min-w-0"
              value={projectFilter}
              onChange={(e) => handleProjectChange(e.target.value)}
              aria-label={t('testing.allProjects')}
            >
              <option value="">{t('testing.allProjects')}</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
            <Select
              className="w-full min-w-0"
              value={cycleFilter}
              onChange={(e) => setCycleFilter(e.target.value)}
              aria-label={t('testing.allCycles')}
            >
              <option value="">{t('testing.allCycles')}</option>
              {cycleOptions.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </Select>
          </div>

          <div className={statRow}>
            <Stat label={t('testing.statReady')} value={String(inTestingQueue.length)} onSelect={() => setTab('ready')} active={tab === 'ready'} />
            <Stat label={t('testing.statMine')} value={String(mineQueue.length)} onSelect={() => setTab('mine')} active={tab === 'mine'} />
            <Stat label={t('testing.statFailed')} value={String(failedQueue.length)} onSelect={() => setTab('failed')} active={tab === 'failed'} />
            <Stat
              label={t('testing.statPassRate')}
              value={stats.firstPassRate === null ? '—' : `${stats.firstPassRate}%`}
              hint={t('testing.last30')}
            />
          </div>

          <TabList ref={strip} className="tabs mb-4" aria-label={t('testing.title')}>
            <TabButton active={tab === 'ready'} onClick={() => setTab('ready')}>
              {t('testing.tab.ready')} ({inTestingQueue.length})
            </TabButton>
            <TabButton active={tab === 'mine'} onClick={() => setTab('mine')}>
              {t('testing.tab.mine')} ({mineQueue.length})
            </TabButton>
            <TabButton active={tab === 'failed'} onClick={() => setTab('failed')}>
              {t('testing.tab.failed')} ({failedQueue.length})
            </TabButton>
            <TabButton active={tab === 'passed'} onClick={() => setTab('passed')}>
              {t('testing.tab.passed')} ({passedQueue.length})
            </TabButton>
          </TabList>
        </div>

        {!shown.length ? (
          <Empty icon="flask" title={t('testing.emptyTitle')} hint={t('testing.emptyHint')} />
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-[340px_1fr] gap-4 items-start lg:items-stretch lg:flex-1 lg:min-h-0">
            {/* Queue list */}
            <div className="flex flex-col gap-2 min-w-0 lg:h-full lg:overflow-y-auto lg:pr-1 lg:pb-6 [scrollbar-gutter:stable]">
              {shown.map((item) => {
                const isSelected = selected?.id === item.id;
                const itemProject = projectById.get(item.project_id);
                const itemBrief = briefByTask.get(item.id);
                const itemRefs = refsByTask.get(item.id) ?? [];
                const itemRun = latestRunByTask.get(item.id);
                const itemFeedback = feedbackByTask.get(item.id) ?? [];
                const itemFbSummary = itemFeedback.length ? feedbackSummary(itemFeedback, stateById, me) : null;
                const stale = itemBrief
                  ? isBriefStale(
                    itemBrief,
                    { title: item.title, description: item.description, subtask_titles: subtaskTitlesByParent.get(item.id) ?? [] },
                    itemRefs,
                  )
                  : false;
                const badge = briefStatusBadge(itemBrief, stale, t);

                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (window.innerWidth < 1024) navigate(`/testing/${item.id}`);
                      else setSelectedId(item.id);
                    }}
                    className={`w-full min-w-0 shrink-0 overflow-hidden text-start rounded border p-3 transition-colors cursor-pointer ${
                      isSelected ? 'border-accent bg-raised' : 'border-line bg-bg hover:border-line-strong hover:bg-hover'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-caption text-muted mb-1">
                      <span className="font-mono">{item.identifier}</span>
                      {itemProject && <span className="truncate">{itemProject.name}</span>}
                    </div>
                    <div className="text-body font-medium mb-2 break-words">{item.title}</div>
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      <Chip tone={badge.tone}><span className="truncate">{badge.label}</span></Chip>
                      {itemRun && (
                        <Chip>
                          <span className={chipDot} style={{ background: verdictToneColor(itemRun.verdict) }} />
                          <span className="truncate">
                            {t('testing.roundLabel', { round: itemRun.round })} · {t(`testing.verdict.${itemRun.verdict}`)}
                          </span>
                        </Chip>
                      )}
                      {itemFbSummary && (
                        <Chip tone={itemFbSummary.isAssignedViaFeedback ? 'on' : 'default'}>
                          <span className="truncate">
                            {itemFbSummary.isAssignedViaFeedback
                              ? t('testing.feedbackBadgeMine')
                              : t('testing.feedbackBadgeCount', { done: itemFbSummary.done, total: itemFbSummary.total })}
                          </span>
                        </Chip>
                      )}
                    </div>
                    {itemRefs.length > 0 && (
                      <div className="mt-2 min-w-0" onClick={(e) => e.stopPropagation()}>
                        <CodeRefChips refs={itemRefs} compact taskId={item.id} />
                      </div>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Desktop focused runner */}
            <div className="hidden lg:block min-w-0 lg:h-full lg:overflow-y-auto lg:pr-1 lg:pb-6 [scrollbar-gutter:stable]">
              {selected ? (
                <TestingRunner task={selected} />
              ) : (
                <Empty icon="flask" title={t('testing.pickOne')} />
              )}
            </div>
          </div>
        )}
      </div>

      {configuring && <TestingColumnsSheet workspaceId={workspaceId} onClose={() => setConfiguring(false)} />}
    </div>
  );
}

export function TestingDetail() {
  useMinute();
  const t = useT();
  const navigate = useNavigate();
  const { id = '' } = useParams();
  const { workspaceId } = useSession();
  const enabled = useFeature('testing');
  const task = useQuery(() => byId('task', id), [id]);
  const templates = useQuery(() => list('template', (tp) => tp.workspace_id === workspaceId), [workspaceId]);
  const relations = useQuery(() => list('relation', (r) => r.workspace_id === workspaceId && r.task_id === id), [workspaceId, id]);
  const templateById = useMemo(
    () => new Map<string, Pick<Template, 'kind'>>(templates.map((tp) => [tp.id, tp])),
    [templates],
  );
  const sourceId = task ? feedbackSourceTaskId(task, relations, templateById) : null;
  const sourceTask = useQuery(() => (sourceId ? byId('task', sourceId) : undefined), [sourceId]);
  const runnerTask = sourceTask ?? task;
  const viaFeedbackTask = sourceTask && task ? task : undefined;

  if (!enabled) {
    return (
      <>
        <Header title={t('testing.title')} />
        <SwitchedOff />
      </>
    );
  }

  return (
    <>
      <Header title={runnerTask ? `${runnerTask.identifier} · ${runnerTask.title}` : t('testing.title')}>
        <Button
          size="iconSm"
          variant="ghost"
          onClick={() => navigate('/testing')}
          aria-label={t('nav.backToList')}
          title={t('nav.backToList')}
        >
          <Icon name="close" size={16} />
        </Button>
      </Header>
      <div className={pageBody}>
        <div className="mb-2">
          <Trail parts={[{ to: '/testing', label: t('nav.testing'), icon: <Icon name="chevronLeft" size={13} /> }]} />
        </div>
        {runnerTask ? (
          <TestingRunner task={runnerTask} viaFeedbackTask={viaFeedbackTask} compactHeader />
        ) : (
          <Empty
            icon="search"
            title={t('testing.gone')}
            action={<Link to="/testing" className="no-underline"><Button size="sm">{t('nav.testing')}</Button></Link>}
          />
        )}
      </div>
    </>
  );
}
