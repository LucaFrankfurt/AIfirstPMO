/**
 * GitHub Tier 1 inbound webhook parser & `codeRef` updater.
 *
 * Receives `pull_request`, `pull_request_review`, `check_suite`, `workflow_run`,
 * `status`, and `deployment_status` payloads on the existing `/api/hooks/:token`
 * endpoint — zero outbound API calls, zero OAuth apps, zero runtime deps.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { CodeRefCi, CodeRefReview, CodeRefState } from '@kolibri/shared';
import { all, get, run, type Row } from '../../kernel/platform/db/index.ts';
import { uid } from '../../kernel/platform/ids.ts';
import { writeEntity, type WriteOpts } from '../../kernel/write-path/repo.ts';

const REFERENCE = /\b([A-Za-z][A-Za-z0-9]{0,9})-(\d{1,7})\b/g;

export function verifyWebhookSignature(raw: Buffer, header: string | undefined, secret: string): boolean {
  if (!header) return true;
  if (!header.startsWith('sha256=') || !secret) return false;
  const expected = `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function matchTasks(texts: (string | undefined | null)[], byIdentifier: Map<string, Row>): Row[] {
  const found = new Map<string, Row>();
  for (const text of texts) {
    if (!text) continue;
    for (const m of text.matchAll(REFERENCE)) {
      const key = `${m[1].toUpperCase()}-${m[2]}`;
      const task = byIdentifier.get(key);
      if (task) found.set(String(task.id), task);
    }
  }
  return [...found.values()];
}

function scopedRefs(hook: Row, sql: string, ...params: unknown[]): Row[] {
  return all<Row>(
    `SELECT * FROM code_refs
      WHERE workspace_id = ? AND deleted_at IS NULL
        ${hook.project_id ? 'AND project_id = ?' : ''}
        AND (${sql})`,
    hook.workspace_id,
    ...(hook.project_id ? [hook.project_id] : []),
    ...params,
  );
}

function aggregateCiStatus(refId: string, sha: string): { status: CodeRefCi | null; url: string | null } {
  const rows = all<Row>(
    `SELECT status, url FROM code_ref_checks WHERE code_ref_id = ? AND head_sha = ? ORDER BY updated_at DESC`,
    refId,
    sha,
  );
  if (!rows.length) return { status: null, url: null };
  const failed = rows.find((r) => r.status === 'failure');
  if (failed) return { status: 'failure', url: failed.url ? String(failed.url) : null };
  const pending = rows.find((r) => r.status === 'pending');
  if (pending) return { status: 'pending', url: pending.url ? String(pending.url) : null };
  const passed = rows.find((r) => r.status === 'success');
  if (passed) return { status: 'success', url: passed.url ? String(passed.url) : null };
  return { status: null, url: null };
}

function recordCiCheck(
  ref: Row,
  sha: string,
  sourceKey: string,
  status: CodeRefCi,
  url: string | null,
  opts: () => WriteOpts,
): void {
  const refId = String(ref.id);
  run(
    `DELETE FROM code_ref_checks WHERE code_ref_id = ? AND head_sha != ?`,
    refId,
    sha,
  );
  run(
    `INSERT INTO code_ref_checks (code_ref_id, head_sha, source_key, status, url, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (code_ref_id, head_sha, source_key)
     DO UPDATE SET status = excluded.status, url = COALESCE(excluded.url, code_ref_checks.url), updated_at = excluded.updated_at`,
    refId,
    sha,
    sourceKey,
    status,
    url,
    Date.now(),
  );
  const agg = aggregateCiStatus(refId, sha);
  writeEntity('codeRef', refId, {
    ci_status: agg.status,
    ...(agg.url ? { ci_url: agg.url } : {}),
  }, opts());
}

function prStateOf(pr: any): CodeRefState {
  if (pr?.merged || pr?.merged_at) return 'merged';
  if (pr?.state === 'closed') return 'closed';
  if (pr?.draft) return 'draft';
  return 'open';
}

function ciStatusOf(status: unknown, conclusion: unknown): CodeRefCi {
  const c = String(conclusion ?? '').toLowerCase();
  if (c === 'success' || c === 'neutral' || c === 'skipped') return 'success';
  if (c === 'failure' || c === 'timed_out' || c === 'action_required' || c === 'cancelled') return 'failure';
  const s = String(status ?? '').toLowerCase();
  if (s === 'success') return 'success';
  if (s === 'failure' || s === 'error') return 'failure';
  return 'pending';
}

function reviewStateOf(raw: unknown): CodeRefReview {
  const s = String(raw ?? '').toLowerCase();
  if (s === 'approved') return 'approved';
  if (s === 'changes_requested') return 'changes_requested';
  return 'pending';
}

function externalIdForPr(body: any, pr: any): { repo: string; externalId: string } {
  const repo = String(body?.repository?.full_name ?? pr?.base?.repo?.full_name ?? '');
  const number = pr?.number != null ? Number(pr.number) : null;
  const externalId = repo && number != null ? `${repo}#${number}` : String(pr?.html_url ?? pr?.id ?? number ?? '');
  return { repo, externalId };
}

export function inferGitHubEvent(headerEvent: string | undefined, body: any): string {
  if (headerEvent) return headerEvent.toLowerCase();
  if (Array.isArray(body?.commits)) return 'push';
  if (body?.review && body?.pull_request) return 'pull_request_review';
  if (body?.pull_request) return 'pull_request';
  if (body?.check_suite) return 'check_suite';
  if (body?.workflow_run) return 'workflow_run';
  if (body?.deployment_status) return 'deployment_status';
  if (body?.sha && body?.state && body?.context) return 'status';
  return 'unknown';
}

export interface GitHubHookOutcome {
  handled: boolean;
  event: string;
  linked: number;
  updated: number;
}

export function handleGitHubWebhook(
  event: string,
  body: any,
  hook: Row,
  byIdentifier: Map<string, Row>,
  opts: () => WriteOpts,
): GitHubHookOutcome {
  if (event === 'pull_request' && body?.pull_request) {
    const pr = body.pull_request;
    const { repo, externalId } = externalIdForPr(body, pr);
    if (!externalId) return { handled: true, event, linked: 0, updated: 0 };

    const branch = typeof pr.head?.ref === 'string' ? pr.head.ref : null;
    const title = String(pr.title ?? '').slice(0, 300);
    const summary = typeof pr.body === 'string' && pr.body.trim() ? pr.body.trim().slice(0, 4000) : null;
    const matched = matchTasks([branch, title, pr.body], byIdentifier);

    let linked = 0;
    let updated = 0;
    for (const task of matched) {
      const existing = get<Row>(
        `SELECT id, head_sha FROM code_refs WHERE task_id = ? AND external_id = ? AND deleted_at IS NULL LIMIT 1`,
        task.id,
        externalId,
      );
      const id = existing ? String(existing.id) : uid();
      const headSha = pr.head?.sha ? String(pr.head.sha) : null;
      const shaChanged = Boolean(existing && headSha && existing.head_sha && existing.head_sha !== headSha);
      const nextCi = shaChanged && headSha ? aggregateCiStatus(id, headSha) : null;
      writeEntity('codeRef', id, {
        workspace_id: hook.workspace_id,
        project_id: task.project_id,
        task_id: task.id,
        provider: 'github',
        kind: 'pr',
        external_id: externalId,
        repo,
        number: pr.number != null ? Number(pr.number) : null,
        title,
        url: String(pr.html_url ?? ''),
        branch,
        author: pr.user?.login ? String(pr.user.login) : null,
        state: prStateOf(pr),
        head_sha: headSha,
        summary,
        ...(nextCi ? { ci_status: nextCi.status, ci_url: nextCi.url } : {}),
      }, opts());
      if (existing) updated++;
      else linked++;
    }
    return { handled: true, event, linked, updated };
  }

  if (event === 'pull_request_review' && body?.pull_request && body?.review) {
    const { externalId } = externalIdForPr(body, body.pull_request);
    if (!externalId) return { handled: true, event, linked: 0, updated: 0 };
    const refs = scopedRefs(hook, `external_id = ?`, externalId);
    const reviewState = reviewStateOf(body.review.state);
    for (const ref of refs) {
      writeEntity('codeRef', String(ref.id), { review_state: reviewState }, opts());
    }
    return { handled: true, event, linked: 0, updated: refs.length };
  }

  if (event === 'check_suite' && body?.check_suite) {
    const suite = body.check_suite;
    const sha = String(suite.head_sha ?? '');
    if (!sha) return { handled: true, event, linked: 0, updated: 0 };
    const ciStatus = ciStatusOf(suite.status, suite.conclusion);
    const ciUrl = typeof suite.url === 'string' && suite.url.startsWith('https://github.com')
      ? suite.url
      : (typeof body.repository?.html_url === 'string' ? `${body.repository.html_url}/commit/${sha}/checks` : null);
    const sourceKey = `check_suite:${String(suite.app?.slug ?? suite.app?.id ?? suite.id ?? 'default')}`;
    const refs = scopedRefs(hook, `head_sha = ?`, sha);
    for (const ref of refs) {
      recordCiCheck(ref, sha, sourceKey, ciStatus, ciUrl, opts);
    }
    return { handled: true, event, linked: 0, updated: refs.length };
  }

  if (event === 'workflow_run' && body?.workflow_run) {
    const runObj = body.workflow_run;
    const sha = String(runObj.head_sha ?? '');
    if (!sha) return { handled: true, event, linked: 0, updated: 0 };
    const ciStatus = ciStatusOf(runObj.status, runObj.conclusion);
    const ciUrl = typeof runObj.html_url === 'string' ? runObj.html_url : null;
    const sourceKey = `workflow_run:${String(runObj.workflow_id ?? runObj.name ?? runObj.id ?? 'default')}`;
    const refs = scopedRefs(hook, `head_sha = ?`, sha);
    for (const ref of refs) {
      recordCiCheck(ref, sha, sourceKey, ciStatus, ciUrl, opts);
    }
    return { handled: true, event, linked: 0, updated: refs.length };
  }

  if (event === 'status' && body?.sha) {
    const sha = String(body.sha);
    const ciStatus = ciStatusOf(body.state, body.state);
    const ciUrl = typeof body.target_url === 'string' ? body.target_url : null;
    const sourceKey = `status:${String(body.context ?? 'default')}`;
    const refs = scopedRefs(hook, `head_sha = ?`, sha);
    for (const ref of refs) {
      recordCiCheck(ref, sha, sourceKey, ciStatus, ciUrl, opts);
    }
    return { handled: true, event, linked: 0, updated: refs.length };
  }

  if (event === 'deployment_status' && body?.deployment_status && body?.deployment) {
    const dep = body.deployment;
    const ds = body.deployment_status;
    const sha = dep.sha ? String(dep.sha) : '';
    const refName = dep.ref ? String(dep.ref) : '';
    const deployEnv = dep.environment ? String(dep.environment).slice(0, 80) : null;
    const deployState = ciStatusOf(ds.state, ds.state);
    const previewUrl = typeof ds.environment_url === 'string' && ds.environment_url
      ? ds.environment_url
      : (typeof ds.target_url === 'string' && ds.target_url ? ds.target_url : null);

    let refs: Row[] = [];
    if (sha) refs = scopedRefs(hook, `head_sha = ?`, sha);
    if (!refs.length && refName) refs = scopedRefs(hook, `branch = ?`, refName);
    if (!refs.length && refName) {
      const matched = matchTasks([refName], byIdentifier);
      if (matched.length) {
        refs = scopedRefs(
          hook,
          `task_id IN (${matched.map(() => '?').join(',')})`,
          ...matched.map((t) => t.id),
        );
      }
    }

    for (const ref of refs) {
      writeEntity('codeRef', String(ref.id), {
        deploy_state: deployState,
        ...(deployEnv ? { deploy_env: deployEnv } : {}),
        ...(previewUrl ? { preview_url: previewUrl } : {}),
      }, opts());
    }
    return { handled: true, event, linked: 0, updated: refs.length };
  }

  return { handled: false, event, linked: 0, updated: 0 };
}
