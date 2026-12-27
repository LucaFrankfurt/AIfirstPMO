/**
 * Due dates, where somebody already looks.
 *
 * A subscribable `.ics` URL, so work with a date on it appears in whatever
 * calendar a person already has open — Google, Apple, Outlook, Thunderbird,
 * DAVx5 on a phone. It is the smallest possible answer to "it does not fit my
 * life", and it is deliberately *not* CalDAV: CalDAV is a write protocol with
 * discovery, ETags and sync-collection reports, and a read-only feed is a
 * fraction of it that covers most of what people actually want.
 *
 * **The URL is the authorisation**, like a share link, and unlike a share link
 * it is pasted into somebody else's software and fetched forever by a machine.
 * So: the token is per person and generated only when asked for, the feed is
 * rate limited by address, it is never cached by anything in between, and
 * regenerating it is one button that makes every copy of the old URL a 404.
 *
 * What it never does is widen what somebody can see. Every query runs as the
 * person the token belongs to — their workspaces, and in each the projects they
 * may open today — through the same `tasksMatching` a shared link uses. Today
 * is theirs as well: a view of what is overdue turns over at midnight where
 * they are, by the time zone in their profile, because the program fetching the
 * feed does not say where it is.
 */
import { all, get, run, type Row } from '../../../kernel/platform/db/index.ts';
import { requireAuth } from '../../../kernel/identity/auth.ts';
import { buildCalendar, ICAL_PRIORITY, type CalendarEntry } from '../ical.ts';
import { forbidden, notFound, type Ctx, type Router } from '../../../kernel/platform/http.ts';
import { token as randomToken } from '../../../kernel/platform/ids.ts';
import { publicOrigin } from '../../../kernel/platform/origin.ts';
import { contentDisposition } from '../../../kernel/files/mime.ts';
import { byAddress, enforce, LIMITS } from '../../../kernel/identity/ratelimit.ts';
import { readFilters, tasksMatching } from '../../../modules/work/viewquery.ts';
import { hasFeature } from '../../../kernel/platform/features.ts';
import { canSeeProject } from '../../../kernel/write-path/repo.ts';
import { isMeetingOf } from '@kolibri/shared';

/** What a state group means to a calendar client. */
const STATUS: Record<string, CalendarEntry['status']> = {
  backlog: 'NEEDS-ACTION',
  unstarted: 'NEEDS-ACTION',
  started: 'IN-PROCESS',
  completed: 'COMPLETED',
  cancelled: 'CANCELLED',
};

const ics = (ctx: Ctx, body: string, filename: string): undefined => {
  ctx.res.writeHead(200, {
    'content-type': 'text/calendar; charset=utf-8',
    'content-disposition': contentDisposition('inline', filename),
    // A calendar a client re-fetches on a schedule must not be served from
    // anybody's cache: the whole point is that it is current.
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
    'x-robots-tag': 'noindex, nofollow',
  });
  ctx.res.end(body);
  return undefined;
};

/** The person a feed token belongs to, or nothing. */
const holder = (token: string): Row | undefined =>
  (token.length >= 16
    ? get<Row>(`SELECT id, name, locale FROM users WHERE calendar_token = ? AND deleted_at IS NULL`, token)
    : undefined);

const memberships = (userId: string): string[] =>
  all<Row>(
    `SELECT workspace_id FROM workspace_members WHERE user_id = ? AND deleted_at IS NULL`,
    userId,
  ).map((row) => String(row.workspace_id));

/** How long a meeting is drawn: it has a start and no end, and an hour is what most of them are. */
const MEETING_MINUTES = 60;

/** How far back the feed reaches for meetings: a quarter is enough to look one up, and keeps the file small. */
const MEETINGS_SINCE_MS = 90 * 86_400_000;

/** The two fields `isMeetingOf` reads, from a row as the database holds it. */
const whoseMeeting = (row: Row): { attendees: string[]; created_by: string | null } => {
  let attendees: unknown = [];
  try { attendees = JSON.parse(String(row.attendees ?? '[]')); } catch { /* a meeting with nobody on it */ }
  return {
    attendees: Array.isArray(attendees) ? attendees.filter((id): id is string => typeof id === 'string') : [],
    created_by: row.created_by ? String(row.created_by) : null,
  };
};

/**
 * This person's meetings — expected at, or called by them (`isMeetingOf`) —
 * as timed events. The query narrows; the shared function decides, so the
 * feed and the dashboard cannot name different meetings.
 *
 * Only in workspaces that have meetings switched on and where they are a
 * member — never a guest, for the reason a guest is not sent meetings at all.
 * The feed is the invitation: there is no email and no reply, so moving a
 * meeting moves it in everybody's calendar on the next refresh.
 */
function meetingsFor(userId: string, origin: string, now = Date.now()): CalendarEntry[] {
  const rooms = all<Row>(
    `SELECT workspace_id FROM workspace_members WHERE user_id = ? AND deleted_at IS NULL AND role <> 'guest'`, userId,
  ).map((row) => String(row.workspace_id)).filter((workspaceId) => hasFeature(workspaceId, 'meetings'));
  return rooms.flatMap((workspaceId) => all<Row>(
    `SELECT m.* FROM meetings m
      WHERE m.workspace_id = ? AND m.deleted_at IS NULL AND m.starts_at IS NOT NULL AND m.starts_at >= ?
        AND (m.created_by = ? OR EXISTS (SELECT 1 FROM json_each(m.attendees) WHERE json_each.value = ?))`,
    workspaceId, now - MEETINGS_SINCE_MS, userId, userId,
  )).filter((meeting) => isMeetingOf(whoseMeeting(meeting), userId)).map((meeting) => ({
    uid: `${meeting.id}@kolibri-meeting`,
    summary: String(meeting.title ?? ''),
    description: [String(meeting.description ?? '').slice(0, 900), `${origin}/meetings/${meeting.id}`].filter(Boolean).join('\n\n'),
    url: `${origin}/meetings/${meeting.id}`,
    due: new Date(Number(meeting.starts_at)).toISOString().slice(0, 10),
    at: Number(meeting.starts_at),
    minutes: MEETING_MINUTES,
    location: meeting.location ? String(meeting.location) : null,
    updatedAt: Number(meeting.updated_at) || undefined,
  }));
}

function entriesFor(tasks: Row[], origin: string): CalendarEntry[] {
  return tasks
    .filter((task) => task.due_date)
    .map((task) => ({
      // The task id, so a client updates its copy instead of adding a second
      // one every time the feed is fetched.
      uid: `${task.id}@kolibri`,
      summary: `${task.identifier ? `${task.identifier} ` : ''}${String(task.title ?? '')}`,
      description: [String(task.description ?? '').slice(0, 900), `${origin}/t/${task.id}`]
        .filter(Boolean).join('\n\n'),
      url: `${origin}/t/${task.id}`,
      start: task.start_date ? String(task.start_date) : null,
      due: String(task.due_date),
      status: STATUS[String(task.group_key ?? '')] ?? 'NEEDS-ACTION',
      priority: ICAL_PRIORITY[String(task.priority ?? 'none')] || undefined,
      categories: [String(task.project_name ?? '')].filter(Boolean),
      updatedAt: Number(task.updated_at) || undefined,
    }));
}

/**
 * A calendar feed is a credential that covers every workspace, so a token
 * bounded to one may not obtain or replace it.
 *
 * The feed at `/calendar/:token` deliberately carries "everything with a due
 * date that is on this person, across every workspace they are in", and it
 * authenticates on the URL alone. Without this a confined token could ask for
 * that URL and read straight past its own boundary — the confinement would
 * hold on every route that reads the membership map and be handed away by the
 * one route that mints a second credential.
 */
const refuseConfined = (auth: { confinedTo: string | null }): void => {
  if (auth.confinedTo) throw forbidden('A workspace-confined token cannot use the calendar feed');
};

export function registerCalendarRoutes(router: Router): void {
  /**
   * The URL to paste into a calendar, and the button that revokes it.
   *
   * `POST` rather than `GET` for both, because both can *create* a token —
   * asking for the URL is what brings it into existence, and a fresh one is
   * what "regenerate" means.
   */
  router.post('/api/me/calendar', async (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
    refuseConfined(auth);
    const existing = get<Row>(`SELECT calendar_token FROM users WHERE id = ?`, auth.userId)?.calendar_token;
    const token = existing ? String(existing) : randomToken(24);
    if (!existing) run(`UPDATE users SET calendar_token = ? WHERE id = ?`, token, auth.userId);
    return { url: `${publicOrigin(ctx)}/calendar/${token}.ics` };
  });

  router.post('/api/me/calendar/rotate', async (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
    refuseConfined(auth);
    const token = randomToken(24);
    run(`UPDATE users SET calendar_token = ? WHERE id = ?`, token, auth.userId);
    return { url: `${publicOrigin(ctx)}/calendar/${token}.ics` };
  });

  router.delete('/api/me/calendar', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
    run(`UPDATE users SET calendar_token = NULL WHERE id = ?`, auth.userId);
    return { url: null };
  });

  /** Whether there is one, for the settings screen — without minting one. */
  router.get('/api/me/calendar', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    refuseConfined(auth);
    const existing = get<Row>(`SELECT calendar_token FROM users WHERE id = ?`, auth.userId)?.calendar_token;
    return { url: existing ? `${publicOrigin(ctx)}/calendar/${existing}.ics` : null };
  });

  /**
   * Everything with a due date that is on this person, across every workspace
   * they are in.
   *
   * `?kind=todo` writes `VTODO` instead of `VEVENT`, for a client that wants
   * tasks as tasks rather than as blocks in a grid. `?done=1` includes finished
   * work, which most people want off and some want on for the record.
   */
  router.get('/calendar/:token', (ctx: Ctx) => {
    // The token is unguessable; "unguessable" is not "un-hammerable".
    enforce(ctx, byAddress(ctx, LIMITS.invite, 'calendar'));
    // The `.ics` is for the client, which decides what to do with a URL by
    // looking at the end of it. The router does not care and neither does this.
    const user = holder(String(ctx.params.token ?? '').replace(/\.ics$/, ''));
    if (!user) throw notFound('No such calendar');

    const origin = publicOrigin(ctx);
    const includeDone = ctx.query.get('done') === '1';
    const tasks = memberships(String(user.id)).flatMap((workspaceId) => tasksMatching({
      workspaceId,
      // Being on a task is not the same as being in its project: somebody taken
      // off a private one keeps their name on its tasks and may not read them.
      reader: String(user.id),
      assignedTo: String(user.id),
      withDueDate: true,
      includeDone,
      orderBy: 'due_date',
      limit: 1000,
    }));

    return ics(ctx, buildCalendar({
      name: `Kolibri — ${user.name}`,
      kind: ctx.query.get('kind') === 'todo' ? 'todo' : 'event',
      entries: [...entriesFor(tasks, origin), ...meetingsFor(String(user.id), origin)],
    }), 'kolibri.ics');
  });

  /**
   * One saved view, as a calendar.
   *
   * A view is a question somebody already wrote down — "everything in this
   * cycle", "all the bugs" — so it is the natural second thing to subscribe to,
   * and it costs one lookup on top of the feed that already exists.
   */
  router.get('/calendar/:token/:view', (ctx: Ctx) => {
    enforce(ctx, byAddress(ctx, LIMITS.invite, 'calendar'));
    const user = holder(String(ctx.params.token ?? '').replace(/\.ics$/, ''));
    if (!user) throw notFound('No such calendar');

    const viewId = String(ctx.params.view ?? '').replace(/\.ics$/, '');
    const view = get<Row>(`SELECT * FROM views WHERE id = ? AND deleted_at IS NULL`, viewId);
    // Membership, not just existence: the token says who is asking, and a view
    // in a workspace they left is not theirs to read — nor is one that belongs
    // to a project they may not open, whose name alone says something.
    if (!view || !memberships(String(user.id)).includes(String(view.workspace_id))
      || !canSeeProject(String(user.id), view.project_id as string | null)) {
      throw notFound('No such calendar');
    }

    const tasks = tasksMatching({
      workspaceId: String(view.workspace_id),
      reader: String(user.id),
      projectId: view.project_id ? String(view.project_id) : null,
      filters: readFilters(view.filters),
      includeDone: !!view.show_done,
      withDueDate: true,
      orderBy: 'due_date',
      limit: 1000,
    });

    return ics(ctx, buildCalendar({
      name: `Kolibri — ${String(view.name ?? 'View')}`,
      kind: ctx.query.get('kind') === 'todo' ? 'todo' : 'event',
      entries: entriesFor(tasks, publicOrigin(ctx)),
    }), `${viewId}.ics`);
  });
}
