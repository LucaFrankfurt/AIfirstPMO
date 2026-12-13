/**
 * Testing Management end-to-end suite:
 *   1. Shared pure helpers (`isTestingState`, `testingTargetState`, `sourceFingerprint`, `isBriefStale`, `testingStats`).
 *   2. Zero-trust AI brief parser (`parseTestBrief`).
 *   3. GitHub Tier 1 inbound webhooks (`pull_request`, `pull_request_review`, `check_suite`, `deployment_status`, HMAC check).
 *   4. Automatic AI brief drafting on moving a task into a Testing column (`maybeAutoDraftBrief`).
 *   5. Test run completion route (`POST /api/tasks/:id/test-runs/:runId/complete`).
 *   6. MCP tools (`list_testing_queue`, `upsert_test_brief`, `get_test_brief`, `record_test_run`, `list_test_runs`).
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-testing-${process.pid}`;

import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { rmSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import {
  feedbackSourceTaskId,
  feedbackSummary,
  isBriefStale,
  isFeedbackTask,
  isInMyTestingQueue,
  isTestingState,
  linkedFeedbackTasks,
  sourceFingerprint,
  testingStats,
  testingTargetState,
  type State,
} from '@kolibri/shared';

const { server } = await import('../src/index.ts');
const { all, get, run } = await import('../src/kernel/platform/db/index.ts');
const { env } = await import('../src/kernel/platform/env.ts');
const { uid } = await import('../src/kernel/platform/ids.ts');
const { backfillTaskTemplateIds } = await import('../src/kernel/write-path/bootstrap.ts');
const { resetRateLimits } = await import('../src/kernel/identity/ratelimit.ts');
const { provideModel } = await import('../src/modules/ai-review/model.ts');
const { describeTaskForTesting, parseTestBrief } = await import('../src/modules/testing/brief.ts');
const { maybeAutoDraftBrief } = await import('../src/modules/testing/effects.ts');

let base = '';
let cookie = '';
let token = '';
let workspaceId = '';
let projectId = '';
let userId = '';
let hookUrl = '';
let hookSecret = '';
let states: State[] = [];
let task1: any;
let task2: any;

async function api<T = any>(path: string, body?: unknown, method?: string): Promise<T> {
  const response = await fetch(`${base}${path}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = response.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const text = await response.text();
  if (response.status >= 400) throw new Error(`${response.status} ${path}: ${text}`);
  return text ? (JSON.parse(text) as T) : (null as T);
}

let rpc = 0;
async function mcpTool(name: string, args: Record<string, unknown> = {}): Promise<any> {
  const response = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: ++rpc,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  const payload = (await response.json()) as any;
  if (payload.error) throw new Error(payload.error.message);
  if (payload.result?.isError) throw new Error(payload.result.content?.[0]?.text ?? 'mcp error');
  return payload.result.structuredContent;
}

before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const reg = await api('/api/auth/register', {
    email: 'qa@example.com',
    name: 'Quinn Tester',
    password: 'correct horse battery',
  });
  userId = reg.user.id;
  workspaceId = reg.workspaces[0].id;

  const createdToken = await api('/api/tokens', { name: 'CI Agent', workspaceId, scopes: 'read,write' });
  token = createdToken.token;

  const project = await api(`/api/workspaces/${workspaceId}/projects`, { name: 'Checkout', key: 'CHK' });
  projectId = project.id;
  states = await api(`/api/workspaces/${workspaceId}/states?project_id=${projectId}`);

  task1 = await api(`/api/workspaces/${workspaceId}/tasks`, {
    project_id: projectId,
    title: 'Support discount vouchers in checkout',
    description: 'Users can enter code SAVE10 at step 2 of checkout.',
  });
  task2 = await api(`/api/workspaces/${workspaceId}/tasks`, {
    project_id: projectId,
    title: 'Fix PDF invoice rounding',
    description: 'Round tax to 2 decimals per line item.',
  });

  const hook = await api(`/api/workspaces/${workspaceId}/webhooks`, {
    name: 'GitHub', direction: 'in', project_id: projectId, events: '', enabled: 1,
  });
  const secretInfo = await api(`/api/webhooks/${hook.id}/secret`);
  hookSecret = secretInfo.secret;
  hookUrl = secretInfo.url.startsWith('http') ? secretInfo.url : `${base}${secretInfo.url}`;
  resetRateLimits();
});

after(() => {
  server.close();
  rmSync(process.env.KOLIBRI_DATA_DIR!, { recursive: true, force: true });
});

describe('shared testing domain helpers', () => {
  it('auto-detects In Review when no explicit is_testing flag exists, and respects explicit flags once set', () => {
    const inReview = states.find((s) => s.name === 'In Review');
    const inProgress = states.find((s) => s.name === 'In Progress');
    assert.ok(inReview && inProgress);
    assert.equal(isTestingState(inReview, states), true);
    assert.equal(isTestingState(inProgress, states), false);

    const marked = states.map((s) => ({ ...s, is_testing: s.id === inProgress.id ? 1 : 0 }));
    assert.equal(isTestingState(marked.find((s) => s.id === inProgress.id), marked), true);
    assert.equal(isTestingState(marked.find((s) => s.id === inReview.id), marked), false);
  });

  it('chooses completed state on pass and non-testing started state on fail', () => {
    const passTarget = testingTargetState(states, 'passed');
    const failTarget = testingTargetState(states, 'failed');
    assert.equal(passTarget?.group_key, 'completed');
    assert.equal(failTarget?.name, 'In Progress');
  });

  it('tracks content-based brief staleness and 30-day first-pass rate', () => {
    const srcTask = { title: 'Checkout promo codes', description: 'Apply SAVE10 at checkout', subtask_titles: ['Subtask A'] };
    const refs = [{ external_id: 'org/repo#1', head_sha: 'abc', state: 'open' as const }];
    const fp = sourceFingerprint(srcTask, refs);
    assert.equal(isBriefStale({ source_fingerprint: fp }, srcTask, refs), false);
    assert.equal(isBriefStale({ source_fingerprint: fp }, { ...srcTask, description: 'Changed desc' }, refs), true);
    assert.equal(isBriefStale({ source_fingerprint: fp }, { ...srcTask, subtask_titles: ['Subtask B'] }, refs), true);
    assert.equal(isBriefStale({ source_fingerprint: fp }, srcTask, [{ external_id: 'org/repo#1', head_sha: 'def', state: 'open' }]), true);

    const now = Date.now();
    const summary = testingStats([
      { task_id: 'a', round: 1, verdict: 'passed', started_at: now - 1000, finished_at: now - 500 },
      { task_id: 'b', round: 1, verdict: 'failed', started_at: now - 1000, finished_at: now - 500 },
      { task_id: 'b', round: 2, verdict: 'passed', started_at: now - 400, finished_at: now - 100 },
    ], now, 30);
    assert.equal(summary.passed30d, 2);
    assert.equal(summary.failed30d, 1);
    assert.equal(summary.firstPassRate, 50);
  });
});

describe('parseTestBrief', () => {
  it('parses valid and fenced JSON and coerces needs_info when steps are missing with questions', () => {
    const fenced = '```json\n' + JSON.stringify({
      readiness: 'ready',
      summary: 'Wait on missing details.',
      where_to_test: null,
      preconditions: [],
      steps: [],
      risks: [],
      open_questions: ['Which user role should see this button?'],
    }) + '\n```';
    const parsed = parseTestBrief(fenced, 'openrouter/test', 'fp-1');
    assert.equal(parsed.readiness, 'needs_info');
    assert.equal(parsed.open_questions.length, 1);
    assert.throws(() => parseTestBrief('not json at all', 'm', 'fp'), /not a test brief/);
  });
});

describe('GitHub Tier 1 inbound webhooks', () => {
  it('links PRs, updates review/CI status, attaches deployment preview URL, and verifies optional HMAC', async () => {
    const prBody = JSON.stringify({
      action: 'opened',
      repository: { full_name: 'acme/shop' },
      pull_request: {
        number: 88,
        title: 'feat: voucher codes at checkout',
        body: `Implements ${task1.identifier}`,
        html_url: 'https://github.com/acme/shop/pull/88',
        state: 'open',
        draft: false,
        merged: false,
        user: { login: 'dev1' },
        head: { ref: `feat/${task1.identifier.toLowerCase()}-vouchers`, sha: 'sha111' },
      },
    });
    const goodSig = `sha256=${createHmac('sha256', hookSecret).update(prBody).digest('hex')}`;

    // Inbound hooks configured with a separate sender secret still succeed via URL-token auth.
    const mismatchSigRes = await fetch(hookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request', 'x-hub-signature-256': 'sha256=deadbeef' },
      body: prBody,
    });
    assert.equal(mismatchSigRes.status, 200);
    const mismatchJson = (await mismatchSigRes.json()) as any;
    assert.equal(mismatchJson.linked, 1);

    const prRes = await fetch(hookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request', 'x-hub-signature-256': goodSig },
      body: prBody,
    });
    assert.equal(prRes.status, 200);
    const prJson = (await prRes.json()) as any;
    assert.equal(prJson.updated, 1);

    await fetch(hookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request_review' },
      body: JSON.stringify({
        repository: { full_name: 'acme/shop' },
        pull_request: { number: 88 },
        review: { state: 'approved' },
      }),
    });

    await fetch(hookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-github-event': 'check_suite' },
      body: JSON.stringify({
        repository: { full_name: 'acme/shop', html_url: 'https://github.com/acme/shop' },
        check_suite: { head_sha: 'sha111', status: 'completed', conclusion: 'success' },
      }),
    });

    await fetch(hookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-github-event': 'deployment_status' },
      body: JSON.stringify({
        deployment: { sha: 'sha111', ref: `feat/${task1.identifier.toLowerCase()}-vouchers`, environment: 'preview' },
        deployment_status: { state: 'success', environment_url: 'https://preview-88.acme.test' },
      }),
    });

    const ref = get<any>(`SELECT * FROM code_refs WHERE task_id = ? AND external_id = 'acme/shop#88'`, task1.id);
    assert.ok(ref);
    assert.equal(ref.state, 'open');
    assert.equal(ref.review_state, 'approved');
    assert.equal(ref.ci_status, 'success');
    assert.equal(ref.preview_url, 'https://preview-88.acme.test');
    assert.equal(ref.deploy_env, 'preview');
  });
});

describe('MCP tools & feature gating', () => {
  it('refuses testing MCP tools when testing feature is off, then allows full workflow when switched on', async () => {
    await assert.rejects(() => mcpTool('list_testing_queue'), /switched off/);

    await api(`/api/workspaces/${workspaceId}`, { features: { testing: true, ai: true } }, 'PATCH');

    // Move task1 into In Review so it appears in the testing queue.
    const inReview = states.find((s) => s.name === 'In Review')!;
    await api(`/api/tasks/${task1.id}`, { state_id: inReview.id }, 'PATCH');

    const upserted = await mcpTool('upsert_test_brief', {
      task: task1.identifier,
      summary: 'Customers can apply voucher SAVE10 during checkout.',
      where_to_test: 'https://preview-88.acme.test/checkout',
      preconditions: ['Sign in as buyer@example.com'],
      steps: [
        { title: 'Apply valid code', instructions: 'Enter SAVE10 at step 2', expected: 'Total drops by 10%.' },
      ],
    });
    assert.equal(upserted.brief.source_kind, 'mcp');
    assert.equal(upserted.brief.readiness, 'ready');

    const queue = await mcpTool('list_testing_queue');
    assert.equal(queue.items.some((i: any) => i.identifier === task1.identifier), true);

    const fetched = await mcpTool('get_test_brief', { task: task1.identifier });
    assert.equal(fetched.brief.summary, 'Customers can apply voucher SAVE10 during checkout.');
    assert.equal(fetched.code_refs.length, 1);
    assert.equal(fetched.stale, false);
  });
});

describe('auto-trigger & test run completion', () => {
  it('auto-drafts an AI brief when a task enters Testing, while preserving existing MCP briefs', async () => {
    let calls = 0;
    const prevKey = env.ai.key;
    const prevModel = env.ai.model;
    env.ai.key = 'test-key';
    env.ai.model = 'stub-model';
    provideModel(env.aiProvider === 'off' ? 'openrouter' : env.aiProvider, () => ({
      model: 'openrouter/stub-tester',
      ask: async () => {
        calls++;
        return JSON.stringify({
          readiness: 'ready',
          summary: 'Line-item tax totals now round cleanly to two decimal places.',
          where_to_test: 'Billing → Invoices',
          preconditions: ['Order with 3 items'],
          steps: [{ title: 'Download PDF', instructions: 'Open invoice PDF', expected: 'Totals match cents.' }],
          risks: ['Check zero-tax items'],
          open_questions: [],
        });
      },
    }));
    // Ensure env.aiProvider resolves when key is set via env
    const beforeOpenRouterKey = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = 'test-key';

    try {
      const inReview = states.find((s) => s.name === 'In Review')!;
      const todo = states.find((s) => s.name === 'Todo')!;
      const row2 = get<any>(`SELECT * FROM tasks WHERE id = ?`, task2.id)!;

      // Move task2 into In Review -> triggers auto-draft
      const movedRow2 = { ...row2, state_id: inReview.id };
      const pending = maybeAutoDraftBrief(movedRow2, { ...row2, state_id: todo.id }, userId);
      assert.ok(pending);
      await pending;
      assert.equal(calls, 1);

      const saved = get<any>(`SELECT * FROM test_briefs WHERE task_id = ? AND deleted_at IS NULL`, task2.id);
      assert.ok(saved);
      assert.equal(saved.source_kind, 'ai');
      assert.equal(saved.model, 'openrouter/stub-tester');

      // task1 already has an MCP brief -> moving it into Testing must NOT overwrite it
      const row1 = get<any>(`SELECT * FROM tasks WHERE id = ?`, task1.id)!;
      const skipped = maybeAutoDraftBrief({ ...row1, state_id: inReview.id }, { ...row1, state_id: todo.id }, userId);
      assert.equal(skipped, null);
      assert.equal(calls, 1);
    } finally {
      env.ai.key = prevKey;
      env.ai.model = prevModel;
      if (beforeOpenRouterKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = beforeOpenRouterKey;
    }
  });

  it('completes test runs with fail (returns to In Progress + comment) and pass (moves to Done)', async () => {
    const run1 = await api(`/api/tasks/${task1.id}/test-runs/${crypto.randomUUID()}/complete`, {
      verdict: 'failed',
      environment: 'preview',
      step_results: [{ step_id: 'step-1', status: 'fail', note: 'Showed 500 error' }],
      notes: 'Discount returned 500 on checkout.',
    });
    assert.equal(run1.run.round, 1);
    assert.equal(run1.run.verdict, 'failed');
    assert.equal(run1.moved_to?.name, 'In Progress');

    const commentsAfterFail = all<any>(`SELECT * FROM comments WHERE task_id = ? AND deleted_at IS NULL`, task1.id);
    assert.equal(commentsAfterFail.some((c) => String(c.body).includes('Testing Round 1: Failed')), true);

    const failedViaMcp = await mcpTool('list_test_runs', { task: task1.identifier, verdict: 'failed' });
    assert.equal(failedViaMcp.runs.length, 1);

    const run2 = await api(`/api/tasks/${task1.id}/test-runs/${crypto.randomUUID()}/complete`, {
      verdict: 'passed',
      environment: 'preview',
      step_results: [{ step_id: 'step-1', status: 'pass' }],
    });
    assert.equal(run2.run.round, 2);
    assert.equal(run2.run.verdict, 'passed');
    assert.equal(run2.moved_to?.name, 'Done');
    assert.deepEqual(run2.closed_feedback, []);
    assert.equal(run2.remaining_feedback_count, 0);

    // Passing an already Done task a second time is rejected with 409 Conflict.
    await assert.rejects(
      () => api(`/api/tasks/${task1.id}/test-runs/${crypto.randomUUID()}/complete`, {
        verdict: 'passed',
        environment: 'preview',
      }),
      /409/,
    );
    const runsAfterDuplicatePass = all<any>(`SELECT * FROM test_runs WHERE task_id = ? AND deleted_at IS NULL`, task1.id);
    assert.equal(runsAfterDuplicatePass.length, 2);

    // Reporting a regression (failed) on a Done task IS allowed and moves it back to In Progress.
    const run3 = await api(`/api/tasks/${task1.id}/test-runs/${crypto.randomUUID()}/complete`, {
      verdict: 'failed',
      environment: 'preview',
      notes: 'Regression after deploy.',
    });
    assert.equal(run3.run.round, 3);
    assert.equal(run3.run.verdict, 'failed');
    assert.equal(run3.moved_to?.name, 'In Progress');
  });
});

describe('feedback-ticket coordination', () => {
  it('shared helpers identify feedback tasks, source links, and My Queue membership', () => {
    const templateById = new Map([
      ['tpl-fb', { kind: 'feedback' as const }],
      ['tpl-bug', { kind: 'bug' as const }],
    ]);
    const stateById = new Map([
      ['s-todo', { group_key: 'unstarted' as const }],
      ['s-done', { group_key: 'completed' as const }],
    ]);
    const src = { id: 't-src', template_id: null, archived: 0, created_at: 1, assignees: ['dev-1'], state_id: 's-todo' };
    const fb1 = { id: 't-fb1', template_id: 'tpl-fb', archived: 0, created_at: 2, assignees: ['rev-1'], state_id: 's-todo' };
    const fb2 = { id: 't-fb2', template_id: 'tpl-fb', archived: 0, created_at: 3, assignees: ['rev-2'], state_id: 's-done' };
    const other = { id: 't-other', template_id: 'tpl-bug', archived: 0, created_at: 4, assignees: ['rev-1'], state_id: 's-todo' };
    const rels = [
      { task_id: 't-fb1', related_task_id: 't-src', kind: 'relates_to' as const },
      { task_id: 't-fb2', related_task_id: 't-src', kind: 'relates_to' as const },
      { task_id: 't-other', related_task_id: 't-src', kind: 'relates_to' as const },
    ];

    assert.equal(isFeedbackTask(fb1, templateById), true);
    assert.equal(isFeedbackTask(other, templateById), false);
    assert.equal(feedbackSourceTaskId(fb1, rels, templateById), 't-src');
    assert.equal(feedbackSourceTaskId(src, rels, templateById), null);

    const linked = linkedFeedbackTasks('t-src', [src, fb1, fb2, other], rels, templateById);
    assert.deepEqual(linked.map((t) => t.id), ['t-fb1', 't-fb2']);

    const summary = feedbackSummary(linked, stateById, 'rev-1');
    assert.equal(summary.total, 2);
    assert.equal(summary.open, 1);
    assert.equal(summary.done, 1);
    assert.equal(summary.mineOpen, 1);
    assert.equal(summary.isAssignedViaFeedback, true);

    assert.equal(isInMyTestingQueue(src, 'rev-1', linked, stateById), true);
    assert.equal(isInMyTestingQueue(src, 'rev-2', linked, stateById), false);
    assert.equal(isInMyTestingQueue(src, 'dev-1', linked, stateById), true);
  });

  it('leverages feedback tickets end-to-end for single and multi-reviewer workflows', async () => {
    resetRateLimits();
    const ownerCookie = cookie;

    const regRevA = await api('/api/auth/register', {
      email: 'rev-a@example.com',
      name: 'Reviewer A',
      password: 'correct horse battery',
    });
    const revAId = regRevA.user.id;
    const revACookie = cookie;

    const regRevB = await api('/api/auth/register', {
      email: 'rev-b@example.com',
      name: 'Reviewer B',
      password: 'correct horse battery',
    });
    const revBId = regRevB.user.id;
    const revBCookie = cookie;

    // Switch back to workspace owner to invite reviewers.
    cookie = ownerCookie;
    const invA = await api(`/api/workspaces/${workspaceId}/invites`, { role: 'member' });
    const invB = await api(`/api/workspaces/${workspaceId}/invites`, { role: 'member' });

    cookie = revACookie;
    await api(`/api/invites/${invA.code}/accept`, {});
    cookie = revBCookie;
    await api(`/api/invites/${invB.code}/accept`, {});

    cookie = ownerCookie;
    // Set project lead to Reviewer A so seeded feedback rule spawns a ticket on In Review.
    await api(`/api/projects/${projectId}`, { lead_id: revAId }, 'PATCH');

    const srcTask = await api(`/api/workspaces/${workspaceId}/tasks`, {
      project_id: projectId,
      title: 'Two-factor SMS fallback',
      description: 'Allow backup SMS code entry on login.',
    });
    const inReview = states.find((s) => s.name === 'In Review')!;
    const todo = states.find((s) => s.name === 'Todo')!;
    await api(`/api/tasks/${srcTask.id}`, { state_id: inReview.id }, 'PATCH');

    const projectTasks = await api<any[]>(`/api/workspaces/${workspaceId}/tasks?project_id=${projectId}`);
    const fbTicket = projectTasks.find((t) => String(t.title).startsWith('Feedback:') && String(t.title).includes(srcTask.identifier));
    assert.ok(fbTicket, 'seeded automation created a feedback ticket');
    assert.ok(fbTicket.template_id, 'feedback ticket records its template_id');

    // Moving feedback ticket itself into In Review must NOT enter MCP queue or auto-draft an AI brief.
    await api(`/api/tasks/${fbTicket.id}`, { state_id: inReview.id }, 'PATCH');
    const fbRow = get<any>(`SELECT * FROM tasks WHERE id = ?`, fbTicket.id)!;
    assert.equal(maybeAutoDraftBrief({ ...fbRow, state_id: inReview.id }, { ...fbRow, state_id: todo.id }, revAId), null);

    const queue = await mcpTool('list_testing_queue', { project: projectId });
    assert.equal(queue.items.some((i: any) => i.id === fbTicket.id), false);
    const srcQueueItem = queue.items.find((i: any) => i.id === srcTask.id);
    assert.ok(srcQueueItem);
    assert.equal(srcQueueItem.feedback_tickets.total, 1);
    assert.equal(srcQueueItem.feedback_tickets.open, 1);

    // describeTaskForTesting incorporates review checklist subtasks from linked feedback ticket.
    const srcRow = get<any>(`SELECT * FROM tasks WHERE id = ?`, srcTask.id)!;
    const { prompt } = describeTaskForTesting(srcRow, []);
    assert.match(prompt, /Review Checklist Criteria/);
    assert.match(prompt, /Does it do what the task asked for\?/);

    // get_test_brief exposes linked feedback tickets.
    const briefInfo = await mcpTool('get_test_brief', { task: srcTask.identifier });
    assert.equal(briefInfo.feedback_tickets.length, 1);
    assert.equal(briefInfo.feedback_tickets[0].id, fbTicket.id);

    // Reviewer A fails Round 1 -> closes Reviewer A's feedback ticket and returns source task to In Progress.
    cookie = revACookie;
    const failRun = await api(`/api/tasks/${srcTask.id}/test-runs/${crypto.randomUUID()}/complete`, {
      verdict: 'failed',
      environment: 'preview',
      notes: 'SMS resend button disabled prematurely.',
    });
    assert.equal(failRun.moved_to?.name, 'In Progress');
    assert.deepEqual(failRun.closed_feedback.map((f: any) => f.id), [fbTicket.id]);

    const fbAfterFail = get<any>(`SELECT t.state_id, s.group_key FROM tasks t JOIN states s ON s.id = t.state_id WHERE t.id = ?`, fbTicket.id);
    assert.equal(fbAfterFail.group_key, 'completed');

    // Now test multi-reviewer `fan_out: 'each'` with Reviewer A and Reviewer B.
    cookie = ownerCookie;
    const rule = get<any>(
      `SELECT id, name, project_id, definition, saved_at FROM automations
        WHERE workspace_id = ? AND (project_id = ? OR project_id IS NULL) AND deleted_at IS NULL
        ORDER BY project_id IS NULL ASC LIMIT 1`,
      workspaceId,
      projectId,
    );
    assert.ok(rule, 'seeded feedback rule exists');
    const def = JSON.parse(String(rule.definition));
    await api(`/api/rules/${rule.id}`, {
      name: rule.name,
      project_id: rule.project_id,
      enabled: true,
      base: rule.saved_at,
      definition: {
        ...def,
        then: [{ ...def.then[0], who: [{ kind: 'user', ref: revAId }, { kind: 'user', ref: revBId }], each: true }],
      },
    }, 'PUT');

    // Re-enter In Review -> creates two open feedback tickets (one per reviewer).
    await api(`/api/tasks/${srcTask.id}`, { state_id: inReview.id }, 'PATCH');
    const multiBrief = await mcpTool('get_test_brief', { task: srcTask.identifier });
    const openMulti = multiBrief.feedback_tickets.filter((f: any) => !f.completed);
    assert.equal(openMulti.length, 2);

    // Reviewer A passes -> closes Reviewer A's feedback ticket and moves srcTask to Done by default.
    cookie = revACookie;
    const passA = await api(`/api/tasks/${srcTask.id}/test-runs/${crypto.randomUUID()}/complete`, {
      verdict: 'passed',
      environment: 'preview',
    });
    assert.equal(passA.moved_to?.name, 'Done');
    assert.equal(passA.closed_feedback.length, 1);
    assert.equal(passA.remaining_feedback_count, 1);

    const srcDoneState = get<any>(`SELECT s.group_key FROM tasks t JOIN states s ON s.id = t.state_id WHERE t.id = ?`, srcTask.id);
    assert.equal(srcDoneState.group_key, 'completed');

    // Duplicate pass after srcTask moved to Done is rejected (HTTP 409 & MCP).
    cookie = revBCookie;
    await assert.rejects(
      () => api(`/api/tasks/${srcTask.id}/test-runs/${crypto.randomUUID()}/complete`, {
        verdict: 'passed',
        environment: 'preview',
      }),
      /409/,
    );
    await assert.rejects(
      () => mcpTool('record_test_run', { task: srcTask.identifier, verdict: 'passed' }),
      /already completed/,
    );

    // Manual review request via POST /api/templates/:id/apply with source_task_id links to sourceTask & fills placeholders.
    cookie = ownerCookie;
    const templates = await api<any[]>(`/api/workspaces/${workspaceId}/templates`);
    const fbTemplate = templates.find((tp) => tp.kind === 'feedback');
    assert.ok(fbTemplate);
    const manualTarget = await api(`/api/workspaces/${workspaceId}/tasks`, {
      project_id: projectId,
      title: 'Export invoices CSV',
    });
    const manualFb = await api(`/api/templates/${fbTemplate.id}/apply`, {
      project_id: projectId,
      assignees: [revBId],
      source_task_id: manualTarget.id,
    });
    assert.equal(manualFb.template_id, fbTemplate.id);
    assert.match(manualFb.title, new RegExp(manualTarget.identifier));
    assert.match(manualFb.title, /Export invoices CSV/);
    assert.deepEqual(manualFb.assignees, [revBId]);

    const manualBrief = await mcpTool('get_test_brief', { task: manualTarget.identifier });
    assert.equal(manualBrief.feedback_tickets.length, 1);
    assert.equal(manualBrief.feedback_tickets[0].id, manualFb.id);

    // Passing with close_feedback_tickets: false moves source task to Done while keeping feedback open.
    const keepTarget = await api(`/api/workspaces/${workspaceId}/tasks`, {
      project_id: projectId,
      title: 'Keep feedback open target',
    });
    const keepFb = await api(`/api/templates/${fbTemplate.id}/apply`, {
      project_id: projectId,
      assignees: [revBId],
      source_task_id: keepTarget.id,
    });
    const keepPass = await api(`/api/tasks/${keepTarget.id}/test-runs/${crypto.randomUUID()}/complete`, {
      verdict: 'passed',
      environment: 'preview',
      close_feedback_tickets: false,
    });
    assert.equal(keepPass.moved_to?.name, 'Done');
    assert.equal(keepPass.closed_feedback.length, 0);
    const keepFbAfter = get<any>(`SELECT s.group_key FROM tasks t JOIN states s ON s.id = t.state_id WHERE t.id = ?`, keepFb.id);
    assert.notEqual(keepFbAfter.group_key, 'completed');

    // Passing with close_all_feedback_tickets: true closes feedback assigned to others too and leaves a reference comment.
    const closeAllPass = await api(`/api/tasks/${manualTarget.id}/test-runs/${crypto.randomUUID()}/complete`, {
      verdict: 'passed',
      environment: 'staging',
      close_feedback_tickets: true,
      close_all_feedback_tickets: true,
    });
    assert.equal(closeAllPass.moved_to?.name, 'Done');
    assert.deepEqual(closeAllPass.closed_feedback.map((f: any) => f.id), [manualFb.id]);
    const manualFbComments = all<any>(`SELECT body FROM comments WHERE task_id = ? AND deleted_at IS NULL`, manualFb.id);
    assert.equal(
      manualFbComments.some((c) => String(c.body).includes('Closed automatically by Testing Round 1') && String(c.body).includes(manualTarget.identifier)),
      true,
    );

    // Completing a test run by task identifier is supported and idempotent across retries with the same runId:
    // retrying after the task moved back to Review must NOT re-move the task or re-close new feedback.
    const idemFb = await api(`/api/templates/${fbTemplate.id}/apply`, {
      project_id: projectId,
      assignees: [userId],
      source_task_id: manualTarget.id,
    });
    const inReviewId = states.find((s) => s.name === 'In Review')!.id;
    const idemRunId = crypto.randomUUID();
    const firstTry = await api(`/api/tasks/${manualTarget.identifier}/test-runs/${idemRunId}/complete`, {
      verdict: 'failed',
      environment: 'preview',
      notes: 'Button aligned wrong in widget capture.',
      close_feedback_tickets: false,
    });
    assert.equal(firstTry.run.task_id, manualTarget.id);
    await api(`/api/tasks/${manualTarget.id}`, { state_id: inReviewId }, 'PATCH');

    const secondTry = await api(`/api/tasks/${manualTarget.identifier}/test-runs/${idemRunId}/complete`, {
      verdict: 'failed',
      environment: 'preview',
      notes: 'Button aligned wrong in widget capture.',
      close_all_feedback_tickets: true,
    });
    assert.equal(secondTry.run.id, firstTry.run.id);
    assert.equal(secondTry.already_completed, true);
    assert.equal(secondTry.moved_to, null);
    assert.deepEqual(secondTry.closed_feedback, []);
    const afterRetryTask = get<any>(`SELECT state_id FROM tasks WHERE id = ?`, manualTarget.id);
    assert.equal(afterRetryTask.state_id, inReviewId, 'retry of finished run must not re-move task');
    const idemFbAfter = get<any>(`SELECT s.group_key FROM tasks t JOIN states s ON s.id = t.state_id WHERE t.id = ?`, idemFb.id);
    assert.notEqual(idemFbAfter.group_key, 'completed', 'retry of finished run must not close feedback');
    const retryComments = all<any>(
      `SELECT * FROM comments WHERE task_id = ? AND body LIKE '%Button aligned wrong in widget capture.%' AND deleted_at IS NULL`,
      manualTarget.id,
    );
    assert.equal(retryComments.length, 1, 'idempotent retry must not duplicate the test-run comment');
  });
});

describe('PR review hardening regressions', () => {
  it('enforces project_id scoping on /complete when provided (#1)', async () => {
    const otherProject = await api(`/api/workspaces/${workspaceId}/projects`, { name: 'Other', key: 'OTH' });
    await assert.rejects(
      () => api(`/api/tasks/${task1.id}/test-runs/${crypto.randomUUID()}/complete`, {
        project_id: otherProject.id,
        verdict: 'failed',
      }),
      /403/,
    );
  });

  it('migrates testing entities project_id when a task moves projects (#3)', async () => {
    const destProject = await api(`/api/workspaces/${workspaceId}/projects`, {
      name: 'PrivateVault',
      key: 'PRV',
      visibility: 'private',
    });
    const destStates = await api<State[]>(`/api/workspaces/${workspaceId}/states?project_id=${destProject.id}`);
    const destTodo = destStates.find((s) => s.name === 'Todo')!;
    await api(`/api/tasks/${task1.id}`, { project_id: destProject.id, state_id: destTodo.id }, 'PATCH');

    const briefs = all<any>(`SELECT project_id FROM test_briefs WHERE task_id = ? AND deleted_at IS NULL`, task1.id);
    const runs = all<any>(`SELECT project_id FROM test_runs WHERE task_id = ? AND deleted_at IS NULL`, task1.id);
    const refs = all<any>(`SELECT project_id FROM code_refs WHERE task_id = ? AND deleted_at IS NULL`, task1.id);
    assert.ok(briefs.length > 0 && runs.length > 0 && refs.length > 0);
    for (const row of [...briefs, ...runs, ...refs]) {
      assert.equal(row.project_id, destProject.id);
    }

    // Move task1 back to the main project so subsequent tests see it there.
    const mainTodo = states.find((s) => s.name === 'Todo')!;
    await api(`/api/tasks/${task1.id}`, { project_id: projectId, state_id: mainTodo.id }, 'PATCH');
  });

  it('backfills task template_id via writeEntity so seq advances for already-synced clients (#4)', () => {
    const tpl = get<any>(
      `SELECT id FROM templates WHERE workspace_id = ? AND kind = 'feedback' AND deleted_at IS NULL LIMIT 1`,
      workspaceId,
    );
    assert.ok(tpl);
    const autoId = uid();
    const tId = uid();
    const runId = uid();
    const now = Date.now();
    const todo = states.find((s) => s.name === 'Todo')!;
    run(
      `INSERT INTO automations (id, workspace_id, project_id, name, template_id, created_at, updated_at)
       VALUES (?, ?, ?, 'Legacy feedback rule', ?, ?, ?)`,
      autoId, workspaceId, projectId, tpl.id, now, now,
    );
    run(
      `INSERT INTO tasks (id, workspace_id, project_id, number, identifier, title, state_id, created_by, seq, created_at, updated_at)
       VALUES (?, ?, ?, 9901, 'CHK-9901', 'Legacy FB', ?, ?, 1, ?, ?)`,
      tId, workspaceId, projectId, todo.id, userId, now, now,
    );
    run(
      `INSERT INTO automation_runs (id, workspace_id, automation_id, task_id, created_task_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      runId, workspaceId, autoId, task1.id, tId, now,
    );

    backfillTaskTemplateIds();

    const updated = get<any>(`SELECT template_id, seq FROM tasks WHERE id = ?`, tId);
    assert.equal(updated.template_id, tpl.id);
    assert.ok(Number(updated.seq) > 1, 'seq must advance so synced devices pull template_id');
  });

  it('record_test_run returns warning instead of throwing on allowed_roles refusal (#7)', async () => {
    const ownerCookie = cookie;
    await api('/api/auth/register', {
      email: 'mcp-member@example.com',
      name: 'MCP Member',
      password: 'correct horse battery',
    });
    const memberCookie = cookie;
    cookie = ownerCookie;
    const inv = await api(`/api/workspaces/${workspaceId}/invites`, { role: 'member' });
    cookie = memberCookie;
    await api(`/api/invites/${inv.code}/accept`, {});
    const memTok = await api('/api/tokens', { name: 'Member MCP', workspaceId, scopes: 'read,write' });

    cookie = ownerCookie;
    const roleProj = await api(`/api/workspaces/${workspaceId}/projects`, { name: 'RoleGate', key: 'ROL' });
    const roleStates = await api<State[]>(`/api/workspaces/${workspaceId}/states?project_id=${roleProj.id}`);
    const doneState = roleStates.find((s) => s.group_key === 'completed')!;
    const reviewState = roleStates.find((s) => s.name === 'In Review')!;
    await api(`/api/states/${doneState.id}`, { allowed_roles: ['owner'] }, 'PATCH');
    const gatedTask = await api(`/api/workspaces/${workspaceId}/tasks`, {
      project_id: roleProj.id,
      title: 'Gated Done transition',
      state_id: reviewState.id,
    });

    const resp = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${memTok.token}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: ++rpc,
        method: 'tools/call',
        params: { name: 'record_test_run', arguments: { task: gatedTask.identifier, verdict: 'passed' } },
      }),
    });
    const payload = (await resp.json()) as any;
    assert.equal(Boolean(payload.result?.isError), false);
    assert.equal(payload.result.structuredContent.run.verdict, 'passed');
    assert.equal(payload.result.structuredContent.moved_to, null);
    assert.ok(payload.result.structuredContent.warning);
  });

  it('does not overwrite an MCP brief written while an automatic AI draft is in flight (#8)', async () => {
    const prevKey = env.ai.key;
    const prevModel = env.ai.model;
    const beforeOpenRouterKey = process.env.OPENROUTER_API_KEY;
    env.ai.key = 'test-key';
    env.ai.model = 'stub-model';
    process.env.OPENROUTER_API_KEY = 'test-key';

    let resolveAsk!: (value: string) => void;
    provideModel(env.aiProvider === 'off' ? 'openrouter' : env.aiProvider, () => ({
      model: 'openrouter/stub-tester',
      ask: () => new Promise<string>((resolve) => { resolveAsk = resolve; }),
    }));

    try {
      const raceTask = await api(`/api/workspaces/${workspaceId}/tasks`, {
        project_id: projectId,
        title: 'Race check task',
        description: 'Avoid overwriting MCP brief.',
      });
      const inReview = states.find((s) => s.name === 'In Review')!;
      const todo = states.find((s) => s.name === 'Todo')!;
      const row = get<any>(`SELECT * FROM tasks WHERE id = ?`, raceTask.id)!;

      const draftPromise = maybeAutoDraftBrief({ ...row, state_id: inReview.id }, { ...row, state_id: todo.id }, userId);
      assert.ok(draftPromise);

      // While AI call is suspended, coding agent writes an MCP brief.
      await mcpTool('upsert_test_brief', {
        task: raceTask.identifier,
        summary: 'Human/MCP brief saved mid-flight.',
      });

      resolveAsk(JSON.stringify({
        readiness: 'ready',
        summary: 'Late AI reply that must be discarded.',
        where_to_test: null,
        preconditions: [],
        steps: [{ title: 'Step', instructions: 'Do', expected: 'Done' }],
        risks: [],
        open_questions: [],
      }));
      await draftPromise;

      const finalBrief = get<any>(
        `SELECT source_kind, summary FROM test_briefs WHERE task_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1`,
        raceTask.id,
      );
      assert.equal(finalBrief.source_kind, 'mcp');
      assert.equal(finalBrief.summary, 'Human/MCP brief saved mid-flight.');
    } finally {
      env.ai.key = prevKey;
      env.ai.model = prevModel;
      if (beforeOpenRouterKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = beforeOpenRouterKey;
    }
  });

  it('caps concurrent bulk auto-drafts at 50/day per workspace (#9)', async () => {
    const prevKey = env.ai.key;
    const prevModel = env.ai.model;
    const beforeOpenRouterKey = process.env.OPENROUTER_API_KEY;
    env.ai.key = 'test-key';
    env.ai.model = 'stub-model';
    process.env.OPENROUTER_API_KEY = 'test-key';

    let askCount = 0;
    const alreadyUsed = Number(
      get<any>(`SELECT COALESCE(SUM(calls), 0) AS c FROM ai_usage WHERE workspace_id = ? AND kind = 'testing'`, workspaceId)?.c ?? 0,
    );
    const remainingBudget = Math.max(0, 50 - alreadyUsed);

    provideModel(env.aiProvider === 'off' ? 'openrouter' : env.aiProvider, () => ({
      model: 'openrouter/stub-tester',
      ask: async () => {
        askCount++;
        await new Promise((r) => setTimeout(r, 5));
        return JSON.stringify({
          readiness: 'ready',
          summary: 'Bulk draft.',
          where_to_test: null,
          preconditions: [],
          steps: [{ title: 'Verify', instructions: 'Run flow', expected: 'Works' }],
          risks: [],
          open_questions: [],
        });
      },
    }));

    try {
      const inReview = states.find((s) => s.name === 'In Review')!;
      const todo = states.find((s) => s.name === 'Todo')!;
      const promises: Promise<any>[] = [];
      for (let i = 0; i < 55; i++) {
        const taskRow = {
          id: uid(),
          workspace_id: workspaceId,
          project_id: projectId,
          title: `Bulk task ${i}`,
          description: '',
          state_id: inReview.id,
          created_by: userId,
          deleted_at: null,
          updated_at: Date.now(),
        };
        const p = maybeAutoDraftBrief(taskRow, { ...taskRow, state_id: todo.id }, userId);
        if (p) promises.push(p);
      }
      await Promise.all(promises);
      assert.equal(askCount, remainingBudget);
    } finally {
      env.ai.key = prevKey;
      env.ai.model = prevModel;
      if (beforeOpenRouterKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = beforeOpenRouterKey;
    }
  });

  it('aggregates CI status per check source on head_sha so passing suites never mask failures (#10)', async () => {
    const ciTask = await api(`/api/workspaces/${workspaceId}/tasks`, {
      project_id: projectId,
      title: 'Multi-suite CI check',
    });
    await fetch(hookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request' },
      body: JSON.stringify({
        repository: { full_name: 'acme/shop' },
        pull_request: {
          number: 99,
          title: `PR for ${ciTask.identifier}`,
          html_url: 'https://github.com/acme/shop/pull/99',
          state: 'open',
          head: { ref: 'feat/ci', sha: 'sha-multi-1' },
        },
      }),
    });

    // Suite A fails
    await fetch(hookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-github-event': 'check_suite' },
      body: JSON.stringify({
        check_suite: { head_sha: 'sha-multi-1', status: 'completed', conclusion: 'failure', app: { slug: 'github-actions' }, url: 'https://github.com/acme/shop/actions/1' },
      }),
    });
    let ref = get<any>(`SELECT ci_status FROM code_refs WHERE task_id = ?`, ciTask.id);
    assert.equal(ref.ci_status, 'failure');

    // Suite B (different app) passes -> overall stays failure
    await fetch(hookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-github-event': 'check_suite' },
      body: JSON.stringify({
        check_suite: { head_sha: 'sha-multi-1', status: 'completed', conclusion: 'success', app: { slug: 'vercel' }, url: 'https://github.com/acme/shop/actions/2' },
      }),
    });
    ref = get<any>(`SELECT ci_status FROM code_refs WHERE task_id = ?`, ciTask.id);
    assert.equal(ref.ci_status, 'failure');

    // Suite A reruns and passes -> overall recovers to success
    await fetch(hookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-github-event': 'check_suite' },
      body: JSON.stringify({
        check_suite: { head_sha: 'sha-multi-1', status: 'completed', conclusion: 'success', app: { slug: 'github-actions' } },
      }),
    });
    ref = get<any>(`SELECT ci_status FROM code_refs WHERE task_id = ?`, ciTask.id);
    assert.equal(ref.ci_status, 'success');
  });

  it('list_testing_queue includes old testing tasks even when >400 newer tasks exist (#12)', async () => {
    const inReview = states.find((s) => s.name === 'In Review')!;
    const todo = states.find((s) => s.name === 'Todo')!;
    const oldWaiting = await api(`/api/workspaces/${workspaceId}/tasks`, {
      project_id: projectId,
      title: 'Old waiting QA task',
      state_id: inReview.id,
    });
    run(`UPDATE tasks SET updated_at = 1000 WHERE id = ?`, oldWaiting.id);

    const baseTs = Date.now() + 10_000;
    for (let i = 0; i < 410; i++) {
      run(
        `INSERT INTO tasks (id, workspace_id, project_id, number, identifier, title, state_id, created_by, seq, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        uid(), workspaceId, projectId, 2000 + i, `CHK-${2000 + i}`, `Noise ${i}`, todo.id, userId, 1, baseTs + i, baseTs + i,
      );
    }

    const queue = await mcpTool('list_testing_queue', { project: projectId, limit: 100 });
    assert.equal(queue.items.some((i: any) => i.id === oldWaiting.id), true);
  });
});
