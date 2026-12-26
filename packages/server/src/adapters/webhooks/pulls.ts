/**
 * A pull request, read out of what whoever hosts it sends.
 *
 * GitHub's shape, which Gitea and Forgejo share, and GitLab's merge request.
 * Only the three moments a rule can wait for are one: a request that got a
 * label or another commit is an event of theirs and nothing here.
 */
import type { PullRequest } from '../../modules/automation/calls.ts';

const text = (value: unknown, max = 50_000): string => (typeof value === 'string' ? value.slice(0, max) : '');

/** An address for a comment, or nothing: it is read off somebody else's JSON and ends up as a link. */
const link = (value: unknown): string => {
  const url = text(value, 500).trim();
  return /^https?:\/\/[^\s<>"]+$/i.test(url) ? url : '';
};

/**
 * What somebody wrote, without what the template told them to write.
 *
 * `<!-- e.g. WEB-12 -->` sits in half of all pull request templates, and is
 * read by nobody but a program looking for `WEB-12`.
 */
const written = (body: unknown): string => text(body).split('<!--').map((part, index) => {
  if (!index) return part;
  const end = part.indexOf('-->');
  return end < 0 ? '' : part.slice(end + 3);
}).join(' ');

const GITLAB: Record<string, PullRequest['what']> = { open: 'opened', reopen: 'opened', merge: 'merged', close: 'closed' };

/** The branch it went into, where the sender names its main one and this is another. */
const beside = (into: unknown, main: unknown): { aside?: string } =>
  (typeof into === 'string' && typeof main === 'string' && into && main && into !== main ? { aside: into.slice(0, 200) } : {});

export function pullRequestIn(raw: unknown): PullRequest | null {
  const body = raw as any;
  if (body?.object_kind === 'merge_request') {
    const request = body.object_attributes ?? {};
    const what = Object.hasOwn(GITLAB, String(request.action)) ? GITLAB[String(request.action)] : null;
    return what && {
      what,
      title: text(request.title, 1000),
      url: link(request.url),
      branch: text(request.source_branch, 500),
      body: written(request.description),
      author: text(body.user?.name ?? body.user?.username, 200),
      ...beside(request.target_branch, body.project?.default_branch),
    };
  }

  const request = body?.pull_request;
  if (!request || typeof request !== 'object') return null;
  const what = body.action === 'opened' || body.action === 'reopened' ? 'opened'
    : body.action === 'closed' ? (request.merged === true ? 'merged' : 'closed') : null;
  return what && {
    what,
    title: text(request.title, 1000),
    url: link(request.html_url ?? request.url),
    branch: text(request.head?.ref, 500),
    body: written(request.body),
    author: text(request.user?.login ?? request.user?.name, 200),
    ...beside(request.base?.ref, body.repository?.default_branch),
  };
}
