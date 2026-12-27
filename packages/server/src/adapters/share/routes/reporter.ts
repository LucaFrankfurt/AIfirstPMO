/**
 * The mail to somebody who reported something: read over, and sent.
 *
 * Two routes because it is two steps. The first writes the text and sends
 * nothing; the second sends what somebody has read, and is asked for by a
 * person at a screen. An API token is refused: "never by itself" is a promise
 * to whoever left an address, and a script with a token is by itself.
 */
import { get, type Row } from '../../../kernel/platform/db/index.ts';
import { requireAuth, requireWorkspace, requireWrite } from '../../../kernel/identity/auth.ts';
import { byValue, enforce, LIMITS } from '../../../kernel/identity/ratelimit.ts';
import { forbidden, notFound, readJson, type Ctx, type Router } from '../../../kernel/platform/http.ts';
import { canSeeProject } from '../../../kernel/write-path/repo.ts';
import { prepareAnswer, sendAnswer } from '../reporter.ts';

/** The report, for somebody in the project it was sent to: the address is theirs to read and nobody else's. */
function reportFor(ctx: Ctx, userId: string): Row {
  const intake = get<Row>(`SELECT * FROM intakes WHERE id = ? AND deleted_at IS NULL`, ctx.params.id);
  if (!intake) throw notFound('Not found');
  requireWorkspace(ctx, String(intake.workspace_id), 'member');
  if (!canSeeProject(userId, String(intake.project_id))) throw forbidden('That project is private');
  return intake;
}

export function registerReporterRoutes(router: Router): void {
  router.get('/api/intakes/:id/answer', (ctx) => {
    const auth = requireAuth(ctx);
    return prepareAnswer(reportFor(ctx, auth.userId), auth.userId);
  });

  router.post('/api/intakes/:id/answer', async (ctx) => {
    const auth = requireWrite(ctx);
    if (auth.tokenId) throw forbidden('A reporter is answered by a person, not by a token');
    const intake = reportFor(ctx, auth.userId);
    const body = await readJson<{ text?: string; seen?: number }>(ctx);
    enforce(ctx, [
      byValue(LIMITS.reporterAnswers, 'reporter-by', auth.userId),
      byValue(LIMITS.reporterAnswer, 'reporter-about', String(intake.id)),
    ]);
    return { intake: sendAnswer(reportFor(ctx, auth.userId), auth.userId, body.text, body.seen) };
  });
}
