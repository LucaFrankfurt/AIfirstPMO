/**
 * What is worth telling somebody about, once — decided here, not in the write
 * path.
 *
 * This used to be a function `repo.ts` called by name, which is how a write
 * path came to hold the rule about who hears when a comment lands on a task
 * they are subscribed to, and the one about a page autosaving while somebody
 * types. `repo` offers the moment now and knows nothing about who takes it.
 *
 * It registers on `onCommitted` rather than `onWrite` because a notification
 * reaches a phone and a rollback cannot take that back: inside a wrapped
 * transaction it waits for the commit. See `onCommitted` for the whole of that
 * argument.
 */
import { assignedLines, assignmentCounts, excerpt, isActive, SENT_BACK, withoutAssignees, type EntityName, type Incident } from '@kolibri/shared';
import { all, get, type Row } from '../../kernel/platform/db/index.ts';
import { translatorFor } from '../../kernel/i18n/i18n.ts';

type Translator = ReturnType<typeof translatorFor>;
import {
  canSeeChannel, canSeeProject, canSeeSubject, displayName, findMentions, onCommitted, onWrite, parseIds, workspacePeople,
  writeEntity, type WriteOpts,
} from '../../kernel/write-path/repo.ts';
import { cameAbout, didItThemselves, faceFor, isNews } from './audience.ts';
import { tellInvited } from './invited.ts';
import { asShown, createNotification } from './notify.ts';
import { goesWithEnding, noteTogether, saidWith, toldTogether } from './one-act.ts';
import { aboutChat, aboutReview, aboutState, tellFreed } from './task-news.ts';
import { withdrawUndone } from './withdraw.ts';
import { hasFeature } from '../../kernel/platform/features.ts';

/**
 * Notification titles are written in the recipient's language, not the actor's:
 * a row belongs to exactly one person, so it can be rendered once, at the
 * moment it is created, and never needs translating again.
 *
 * Whoever acted is left out, and which question that is depends on the branch:
 * `didItThemselves` where something is put on somebody or happens to their
 * work, the plain actor where it does not. `audience.ts` says why.
 *
 * `only` narrows it to some of the people it would tell; see `tellUnheard`.
 */
function notify(entity: EntityName, row: Row, before: Row | undefined, changed: Record<string, unknown>, opts: WriteOpts, only?: Set<string>): void {
  if (!isNews(opts)) return;
  const targets = new Map<string, { kind: string; title: (t: Translator) => string; body: string | null; channelId?: string; conversationId?: string }>();

  if (entity === 'task' && changed.assignees !== undefined) {
    const now = parseIds(row.assignees);
    const previous = new Set(parseIds(before?.assignees));
    for (const userId of now) {
      if (previous.has(userId) || didItThemselves(userId, opts)) continue;
      targets.set(userId, {
        kind: 'assigned',
        title: (t) => t('notify.assigned', { identifier: row.identifier, title: row.title }),
        body: null,
      });
    }
  }

  // Finished, dropped or sent back. Over an assignment in the same write,
  // because what became of the task is the newer half of it.
  if (entity === 'task' && before) {
    for (const [userId, notice] of aboutState(row, before, changed, opts)) {
      if (!toldTogether(userId, String(row.id), opts)) targets.set(userId, { ...notice, body: notice.body ?? saidWith(userId, row, opts) });
    }
  }

  // The task came out of a support chat, and is over. Over the plain notice for
  // the same person, because this one says what is left to do.
  if (entity === 'task' && before) {
    for (const [userId, notice] of aboutChat(row, before, changed, opts)) targets.set(userId, { ...notice, body: saidWith(userId, row, opts) });
  }

  // Where a mention can be written: a comment, a task's description, a page's
  // body. Anything else is a field nobody writes prose into.
  const mentionField = entity === 'comment' ? 'body' : entity === 'task' ? 'description' : entity === 'page' ? 'content' : null;
  const mentionSource = mentionField ? changed[mentionField] : undefined;
  if (mentionField && mentionSource !== undefined) {
    const context = entity === 'comment' ? commentContext(row) : row;
    // Only handles that were not there before. A page autosaves while you type,
    // so notifying on every write would ping the same person once a second for
    // a name they were already told about.
    //
    // A line's owner, `{@richard}`, is read without: it contains `@richard`,
    // and it is an assignment rather than a mention — told about below, as
    // one, and only to somebody who may open the page.
    const already = new Set(before ? findMentions(opts.workspaceId, withoutAssignees(String(before[mentionField] ?? ''))) : []);
    for (const userId of findMentions(opts.workspaceId, withoutAssignees(String(mentionSource ?? '')))) {
      if (didItThemselves(userId, opts) || already.has(userId)) continue;
      targets.set(userId, {
        kind: 'mention',
        title: (t) => t('notify.mentionedIn', { context: context?.identifier ?? context?.title ?? 'Kolibri' }),
        body: asShown(mentionSource),
      });
    }
  }

  // Lines of a page given to somebody: `{@richard}` at the end of a finding.
  // See `assign.ts` in shared for why the owner is written into the text.
  if (entity === 'page' && changed.content !== undefined && String(row.content ?? '').includes('{@')) {
    tellLineOwners(row, before, opts, (userId, body) => {
      targets.set(userId, {
        kind: 'assigned',
        title: (t) => t('notify.assignedLines', { title: row.title }),
        body,
      });
    });
  }

  if (entity === 'comment' && !before && row.task_id) {
    const task = get<Row>(`SELECT * FROM tasks WHERE id = ?`, row.task_id);
    if (task) {
      for (const userId of new Set([...parseIds(task.assignees), ...parseIds(task.subscribers), task.created_by])) {
        if (!userId || userId === opts.actorId || goesWithEnding(userId, String(row.id), opts)) continue;
        if (targets.get(userId)?.kind === 'mention') continue; // a mention is the stronger signal
        targets.set(userId, {
          kind: 'comment',
          title: (t) => t('notify.newComment', { identifier: task.identifier }),
          body: asShown(row.body),
        });
      }
      // What a reviewer wrote on sending it back: whoever is on it hears it
      // with the move that follows, as one notice — `sentenceWith`. Everybody
      // else hears of a comment, as of any other.
      if (opts.cause?.ref === SENT_BACK) for (const userId of parseIds(task.assignees)) targets.delete(userId);
    }
  }

  // Somebody watching a page hears about a change to its body. Not about every
  // field: renaming a page or moving it between projects is bookkeeping, and a
  // notification for it teaches people to ignore the bell.
  if (entity === 'page' && before && changed.content !== undefined && String(before.content ?? '') !== String(row.content ?? '')) {
    for (const userId of parseIds(row.watchers)) {
      if (!userId || userId === opts.actorId) continue;
      if (targets.has(userId)) continue; // a mention in the same edit is the stronger signal
      targets.set(userId, {
        kind: 'page_changed',
        title: (t) => t('notify.pageChanged', { title: row.title }),
        body: null,
      });
    }
  }

  // A page has no assignees to fall back on, so its audience is the people who
  // have shown up: whoever wrote it, and whoever has said something on it.
  // Everybody who *can* see a page is the whole workspace, and notifying them
  // would teach people to ignore the bell.
  if (entity === 'comment' && !before && row.page_id) {
    const page = get<Row>(`SELECT id, title, created_by, watchers FROM pages WHERE id = ?`, row.page_id);
    if (page) {
      const talkers = all<Row>(
        `SELECT DISTINCT author_id FROM comments WHERE page_id = ? AND deleted_at IS NULL`,
        row.page_id,
      ).map((entry) => entry.author_id);
      for (const userId of new Set([page.created_by, ...talkers, ...parseIds(page.watchers)])) {
        if (!userId || userId === opts.actorId) continue;
        if (targets.get(userId)?.kind === 'mention') continue;
        targets.set(userId, {
          kind: 'comment',
          title: (t) => t('notify.newPageComment', { title: page.title }),
          body: asShown(row.body),
        });
      }
    }
  }

  // A message. The default is deliberately not "tell everyone about every
  // line": a channel that pings its whole membership on every message is a
  // channel people mute, and a muted channel tells nobody anything. So a
  // channel notifies whoever was *named*, plus whoever asked for all of it;
  // a direct message notifies the other person, because being written to
  // directly is exactly the case where silence would be wrong.
  if (entity === 'message' && !before && !row.deleted_at) {
    const channel = get<Row>(`SELECT * FROM channels WHERE id = ?`, row.channel_id);
    if (channel && !channel.deleted_at) {
      const direct = String(channel.kind) === 'direct';
      const named = new Set(findMentions(opts.workspaceId, String(row.body ?? '')));
      const audience = direct
        ? parseIds(channel.members)
        : [...new Set([...named, ...subscribersOf(String(channel.id))])];

      for (const userId of audience) {
        if (!userId || userId === opts.actorId) continue;
        /*
         * Only somebody who may read the room hears what was said in it. A
         * notification carries the message's words, so it is a door onto the
         * channel like the pull and the REST row are, and it was the one
         * without the lock: naming `@max` in a private channel he was not in
         * sent him the line, and so did a read marker set to "all" that
         * outlived being taken off the list. `findMentions` reads the whole
         * workspace, and a read marker is nobody's to revoke but its owner's,
         * so the check belongs here rather than in either of them.
         */
        if (!canSeeChannel(userId, String(channel.id))) continue;
        if (notifyLevel(String(channel.id), userId, direct) === 'none') continue;
        if (!direct && !named.has(userId) && notifyLevel(String(channel.id), userId, direct) !== 'all') continue;
        targets.set(userId, {
          kind: 'message',
          title: (t) => (direct
            ? t('notify.directMessage', { name: displayName(opts.actorId) })
            : t('notify.message', { name: displayName(opts.actorId), channel: `#${channel.name}` })),
          // Through `excerpt` rather than sliced raw: a push notification
          // renders no markdown, and a phone buzzing with `**` and `](` reads
          // as a bug in exactly the moment the message was urgent enough to
          // buzz for.
          body: excerpt(String(row.body ?? ''), 280),
          // Without this the notification says something happened and then has
          // nowhere to take you, which is worse than not sending it.
          channelId: String(channel.id),
        });
      }
    }
  }

  if (entity === 'task' && !before && parseIds(row.assignees).length) {
    for (const userId of parseIds(row.assignees)) {
      if (didItThemselves(userId, opts)) continue;
      targets.set(userId, {
        kind: 'assigned',
        title: (t) => t('notify.assigned', { identifier: row.identifier, title: row.title }),
        body: null,
      });
    }
  }

  // Asked to look at it, last: over being assigned it in the same write, or
  // named in its text, because it is the one that says what to do.
  if (entity === 'task') {
    for (const [userId, notice] of aboutReview(row, before, opts)) targets.set(userId, { ...notice, body: null });
  }

  // A ballot is the one thing here that tells the whole workspace, and it is
  // written apart from the rest for that reason — see `announce`.
  if (entity === 'decision' || entity === 'decisionOption') {
    /*
     * Never fatal, and this is the scar rather than caution.
     *
     * `afterWrite` runs inside the write's own transaction when nothing has
     * opened a deferral window, so a throw in here does not merely skip the
     * notification — it rolls back the row that caused it. An upgraded
     * instance was missing `notifications.decision_id`, the announcement fires
     * on the write that makes a ballot answerable, and that is its *second*
     * option: so every second option was written, rejected, and then forgotten
     * by the client, which is correct behaviour for a row the server 404s.
     * Every ballot came out with one option and nothing anywhere said why.
     *
     * The column is in the upgrade list now, so this particular cause is gone.
     * The trade it protects is the one `reclaimFiles` already takes: losing
     * somebody's option because telling the team about it failed is the worse
     * half by a distance, and a server log is where a failure like this belongs.
     */
    try {
      announce(String(entity === 'decision' ? row.id : row.decision_id), opts);
    } catch (error) {
      console.error('[notify] could not announce a decision', error);
    }
  }

  // Somebody is in a private project from now on. Never fatal, for the reason above.
  if (entity === 'projectMember') {
    try {
      tellInvited(row, before, opts);
    } catch (error) {
      console.error('[notify] could not tell somebody they are in a project', error);
    }
  }

  // An incident tells the people newly put on it, and a P1 tells the room.
  // Never fatal, for the reason the ballot's announcement above is not: losing
  // somebody's edit to an outage because telling a colleague failed is the
  // worse half, and the colleague is about to be told on the call anyway.
  if (entity === 'incident') {
    try {
      announceIncident(row, opts, tellIncidentPeople(row, before, opts));
      allClear(row, before, opts);
    } catch (error) {
      console.error('[notify] could not tell anybody about an incident', error);
    }
  }

  // A point on a meeting tells the people newly responsible for it. Never
  // fatal, for the reason the ballot's announcement above is not: this runs
  // inside the write's own transaction, and losing somebody's agenda edit
  // because telling a colleague about it failed is the worse half.
  if (entity === 'agendaItem' && changed.assignees !== undefined) {
    try {
      tellResponsible(row, before, opts);
    } catch (error) {
      console.error('[notify] could not tell who is responsible for an agenda point', error);
    }
  }

  /*
   * Nobody is told about what they may not open — asked once, here, of every
   * notification this function writes about a page, a task or a comment.
   *
   * A notification carries the words: up to 280 characters of a mention's
   * source, a comment's body, a finding's line. So it is a door onto the thing
   * like the pull and the REST row are, and it was the one without the lock.
   * `@grace` written on a private page sent Grace the paragraph around her name
   * while the page itself answered her 403; a mention in a task of a private
   * project did the same. `findMentions` reads the whole workspace, which is
   * right for who a handle names and says nothing about who may read the text
   * it was written in.
   *
   * At the door rather than in each branch, because the branches are where it
   * was missed: the message branch had the check, the mention branch beside it
   * did not, and the next branch added here would have had to remember. A
   * message is left to its own branch, whose subject is the channel.
   */
  const subject = entity === 'page' || entity === 'task' || entity === 'comment' ? entity : null;
  for (const [userId, payload] of targets) {
    if (only && !only.has(userId)) continue;
    // `aboutChat` asked its own question: about the chat, which is what it opens.
    if (subject && !payload.conversationId && !canSeeSubject(userId, subject, String(row.id))) continue;
    const t = translatorFor(userId);
    createNotification({
      // A notification about a direct message has to reach somebody who may
      // not be in this workspace, so it belongs outside one exactly as the
      // conversation does. Everything else belongs where it happened.
      // `??` would be wrong here: null is the *answer* for a direct message,
      // not a missing value, and coalescing it would file the notification in
      // the sender's workspace where the other person cannot reach it.
      workspaceId: (row.workspace_id === undefined ? opts.workspaceId : row.workspace_id) as string | null,
      userId,
      kind: payload.kind,
      title: payload.title(t),
      // A notice with no words of its own says how it came about: "Assigned"
      // from your own assistant is a sentence with the interesting half missing.
      body: payload.body ?? cameAbout(t, userId, opts),
      // The chat, for the one notice about a task that sends somebody back to
      // the person who asked for it.
      conversationId: payload.conversationId ?? null,
      taskId: payload.conversationId ? null : entity === 'task' ? row.id : row.task_id ?? null,
      pageId: entity === 'page' ? row.id : row.page_id ?? null,
      channelId: payload.channelId ?? null,
      actorId: faceFor(userId, opts),
    });
  }
}

/**
 * What a reviewer wrote on sending work back, for whoever is on the task and
 * did not hear it with the move.
 *
 * Asked once the whole push is through, because the move comes after the
 * sentence and may be refused, or never come: the column began to ask for
 * something, or is somebody else's to fill by now. The comment stands then, and
 * its words would have reached everybody but the people they were meant for.
 */
export function tellUnheard(commentId: string): void {
  const said = get<Row>(`SELECT * FROM comments WHERE id = ? AND deleted_at IS NULL`, commentId);
  const task = said?.task_id ? get<Row>(`SELECT assignees FROM tasks WHERE id = ?`, said.task_id) : undefined;
  if (!said || !task) return;
  const unheard = parseIds(task.assignees).filter((userId) => !get(
    `SELECT 1 FROM notifications WHERE user_id = ? AND task_id = ? AND kind = 'sent_back' AND created_at >= ?`,
    userId, said.task_id, said.created_at,
  ));
  if (!unheard.length) return;
  // Never fatal, for the reason a ballot's announcement above is not: the push it follows is done.
  try {
    notify('comment', said, undefined, { body: said.body }, {
      workspaceId: String(said.workspace_id), actorId: String(said.author_id ?? ''), hlc: '',
    }, new Set(unheard));
  } catch (error) {
    console.error('[notify] could not pass on what a reviewer wrote', error);
  }
}

/**
 * Somebody holds more lines of this page than they did before the write.
 *
 * Counted, not compared line by line, because a page autosaves while it is
 * typed in. Fixing a typo in Richard's finding changes the line, and if a
 * changed line were a new assignment, every keystroke in it would tell him
 * again. One more line than before is the event; editing a line he already
 * has, or moving his marker from one finding to another, is not.
 *
 * What he is told is the lines that are new to him by their words — usually
 * the one that was just given — and failing that all of his, since a count
 * that went up must have come from somewhere.
 *
 * Only somebody who may open the page hears about it — asked where every
 * notification of this function is written, below `notify`'s branches. A
 * private page's finding given to somebody outside it is the author's mistake
 * to see on the page, not a way to show that person the finding.
 */
function tellLineOwners(
  row: Row, before: Row | undefined, opts: WriteOpts, tell: (userId: string, body: string) => void,
): void {
  const people = workspacePeople(opts.workspaceId);
  const now = String(row.content ?? '');
  const was = String(before?.content ?? '');
  const held = assignmentCounts(was, people);
  const lines = assignedLines(now, people);
  const earlier = was.includes('{@') ? assignedLines(was, people) : [];
  for (const [userId, count] of assignmentCounts(now, people)) {
    if (didItThemselves(userId, opts) || count <= (held.get(userId) ?? 0)) continue;
    const known = new Set(earlier.filter((line) => line.people.includes(userId)).map((line) => line.text));
    const theirs = lines.filter((line) => line.people.includes(userId));
    const fresh = theirs.filter((line) => !known.has(line.text));
    tell(userId, (fresh.length ? fresh : theirs).map((line) => `– ${line.text}`).join('\n').slice(0, 280));
  }
}

/**
 * A new ballot tells everybody who may see it — once, and only once it can be
 * answered.
 *
 * This is the one rule in this file that notifies a whole workspace, and the
 * two paragraphs above arguing *against* exactly that are not being ignored.
 * They are about a page and a chat channel: things that change many times a
 * day, where telling everybody about each change is what teaches people to
 * ignore the bell. A ballot is the opposite shape. It happens once, it is a
 * question addressed to the room by construction, and a vote nobody was told
 * about collects no votes — which makes silence here not restraint but a
 * broken feature.
 *
 * **Once it can be answered**, not once it exists. A decision is created and
 * its options are written immediately afterwards, in separate writes: the web
 * form does it, and so does `create_decision` over MCP. Announcing on creation
 * would therefore send people to a question with nothing under it. So the test
 * is the state rather than the event — open, and with at least two options —
 * and `announced_at` is what keeps a third option from announcing it again.
 *
 * **Who** is every member who could open it, which is not the same as every
 * member: a decision taken in a private project would otherwise put its
 * question in the inbox of people who cannot see what it is about. Guests are
 * left out because they cannot vote at all, and a request for an answer
 * somebody is not allowed to give is worse than no notification.
 */
function announce(decisionId: string, opts: WriteOpts): void {
  if (!decisionId) return;
  const decision = get<Row>(`SELECT * FROM decisions WHERE id = ?`, decisionId);
  if (!decision || decision.deleted_at || decision.announced_at) return;
  // The status alone, not `isOpen`: a ballot with a deadline already behind it
  // is somebody typing dates rather than asking a question, and the people who
  // could not have answered it should not be told they failed to.
  if (String(decision.status) !== 'open') return;
  if (decision.closes_at !== null && Number(decision.closes_at) <= Date.now()) return;

  const options = all<Row>(
    `SELECT id FROM decision_options WHERE decision_id = ? AND deleted_at IS NULL`, decisionId,
  );
  if (options.length < 2) return;

  const audience = all<Row>(
    `SELECT user_id FROM workspace_members
      WHERE workspace_id = ? AND role <> 'guest' AND deleted_at IS NULL`,
    decision.workspace_id,
  );
  for (const member of audience) {
    const userId = String(member.user_id);
    if (userId === opts.actorId) continue;
    if (decision.project_id && !canSeeProject(userId, String(decision.project_id))) continue;
    createNotification({
      workspaceId: String(decision.workspace_id),
      userId,
      kind: 'decision',
      title: translatorFor(userId)('notify.decision', { question: String(decision.question) }),
      body: (decision.description as string | null) ?? null,
      projectId: (decision.project_id as string | null) ?? null,
      decisionId,
      actorId: opts.actorId,
    });
  }

  /*
   * Stamped even when the audience was empty — a workspace of one, or a private
   * project nobody else is on. "Nobody was told" is an answer, and leaving it
   * null would re-ask the question on every subsequent write to the ballot.
   *
   * Through the write path rather than an UPDATE, so the column reaches every
   * device the way anything else does. It re-enters this function once, finds
   * the stamp, and stops.
   */
  writeEntity('decision', decisionId, { announced_at: Date.now() }, {
    ...opts, op: undefined, system: true, silent: true,
  });
}

/**
 * Somebody was made responsible for a point on a meeting.
 *
 * Only the people who were not responsible before, and never the person who
 * did it — the rule a task's assignees follow. A point carried forward from
 * the last meeting is compared with the point it continues rather than with
 * nothing, so pressing "carry forward" does not tell everybody again that they
 * still own what they already owned; the meeting moved, the responsibility
 * did not.
 *
 * A meeting the workspace has switched off, or one in the trash, tells nobody.
 * Guests cannot be named in the first place — see the meeting rules — so every
 * recipient here can open the meeting the notification points at.
 */
function tellResponsible(row: Row, before: Row | undefined, opts: WriteOpts): void {
  if (row.deleted_at || !row.workspace_id || !hasFeature(String(row.workspace_id), 'meetings')) return;
  const meeting = get<Row>(`SELECT id, title, deleted_at FROM meetings WHERE id = ?`, String(row.meeting_id));
  if (!meeting || meeting.deleted_at) return;

  const earlier = before
    ? before.assignees
    : row.carried_from
      ? get<Row>(`SELECT assignees FROM agenda_items WHERE id = ?`, String(row.carried_from))?.assignees
      : null;
  const previous = new Set(parseIds(earlier));
  for (const userId of parseIds(row.assignees)) {
    if (previous.has(userId) || didItThemselves(userId, opts)) continue;
    createNotification({
      workspaceId: String(row.workspace_id),
      userId,
      kind: 'agenda',
      title: translatorFor(userId)('notify.agenda', { title: String(row.title), meeting: String(meeting.title) }),
      body: (row.description as string | null) ?? null,
      meetingId: String(meeting.id),
      actorId: faceFor(userId, opts),
    });
  }
}

/**
 * Somebody was made the incident's manager, or put on it as a responder.
 *
 * Only the people new to the role, and never the person who did it — the rule
 * a task's assignees follow. Being moved from responder to manager is a new
 * role and says so; being left where one was says nothing. A workspace that has
 * switched incidents off tells nobody, and an incident already over tells
 * nobody either: being put on a closed record is filing, not a call to arms.
 *
 * Returns whom it told, for the announcement that may follow from the same write.
 */
function tellIncidentPeople(row: Row, before: Row | undefined, opts: WriteOpts): Set<string> {
  const told = new Set<string>();
  if (row.deleted_at || !row.workspace_id || !hasFeature(String(row.workspace_id), 'incidents')) return told;
  if (['resolved', 'closed', 'cancelled'].includes(String(row.status))) return told;
  const tell = (userId: string, key: 'notify.incidentManager' | 'notify.incidentResponder') => {
    if (didItThemselves(userId, opts)) return;
    told.add(userId);
    createNotification({
      workspaceId: String(row.workspace_id),
      userId,
      kind: 'incident',
      title: translatorFor(userId)(key, { identifier: String(row.identifier), summary: String(row.summary) }),
      body: (row.description as string | null) ? excerpt(String(row.description), 200) : null,
      incidentId: String(row.id),
      actorId: faceFor(userId, opts),
    });
  };

  const manager = row.manager_id ? String(row.manager_id) : null;
  if (manager && manager !== (before?.manager_id ?? null)) tell(manager, 'notify.incidentManager');

  const previous = new Set(parseIds(before?.responders));
  for (const userId of parseIds(row.responders)) {
    if (previous.has(userId) || userId === manager) continue;
    tell(userId, 'notify.incidentResponder');
  }
  return told;
}

/**
 * A P1 or a major incident tells every member — once.
 *
 * The ballot's argument, with more at stake: the rest of this file argues
 * against telling a whole workspace anything, because a bell that rings for
 * every page edit teaches people to ignore it. A critical outage is the
 * opposite shape. It is rare, it is about everybody's day, and the colleague
 * who keeps telling a customer "everything is fine" because nobody told them
 * otherwise is the cost of staying quiet.
 *
 * It fires when the incident *becomes* critical while still active — opened as
 * a P1, or escalated to one later — and `announced_at` is what keeps the next
 * edit from ringing again. A de-escalated incident that is escalated a second
 * time does not announce twice; the room already knows its name.
 *
 * Not to `told`, who have just heard that it is theirs to deal with: that is the
 * same incident, and the more urgent half of it.
 */
function announceIncident(row: Row, opts: WriteOpts, told: ReadonlySet<string>): void {
  if (row.deleted_at || row.announced_at || !row.workspace_id) return;
  if (!(String(row.priority) === 'p1' || Number(row.major) === 1)) return;
  if (!['new', 'investigating', 'identified', 'monitoring', 'on_hold'].includes(String(row.status))) return;
  if (!hasFeature(String(row.workspace_id), 'incidents')) return;

  const audience = all<Row>(
    `SELECT user_id FROM workspace_members
      WHERE workspace_id = ? AND role <> 'guest' AND deleted_at IS NULL`,
    row.workspace_id,
  );
  for (const member of audience) {
    const userId = String(member.user_id);
    if (userId === opts.actorId || told.has(userId)) continue;
    createNotification({
      workspaceId: String(row.workspace_id),
      userId,
      kind: 'incident_major',
      title: translatorFor(userId)('notify.incidentMajor', { identifier: String(row.identifier), summary: String(row.summary) }),
      body: (row.description as string | null) ? excerpt(String(row.description), 200) : null,
      incidentId: String(row.id),
      actorId: opts.actorId,
    });
  }

  // Stamped even when nobody else was there to tell, for the ballot's reason:
  // "nobody was told" is an answer, and null would re-ask on every edit.
  writeEntity('incident', String(row.id), { announced_at: Date.now() }, {
    ...opts, op: undefined, system: true, silent: true,
  });
}

/**
 * It is over, to everybody who was told it had begun.
 *
 * The alarm went to every member and the all-clear to nobody, so the colleague
 * who had stopped promising customers anything went on not promising. Whoever
 * was sent a notice about this incident hears that it has ended — the ones put
 * on it, and for a P1 the whole room — and so does whoever opened it, who
 * raised the alarm rather than being sent it.
 *
 * Every time it is resolved: an incident that came back and is resolved again
 * is news again. From resolved to closed is not; the service was back already.
 */
function allClear(row: Row, before: Row | undefined, opts: WriteOpts): void {
  if (!before || row.deleted_at || !row.workspace_id || !hasFeature(String(row.workspace_id), 'incidents')) return;
  if (!isActive(before as unknown as Incident) || isActive(row as unknown as Incident)) return;
  const told = all<Row>(
    `SELECT DISTINCT m.user_id FROM workspace_members m
      WHERE m.workspace_id = ? AND m.role <> 'guest' AND m.deleted_at IS NULL
        AND (m.user_id = ? OR m.user_id IN (SELECT user_id FROM notifications WHERE incident_id = ? AND kind IN ('incident', 'incident_major')))`,
    row.workspace_id, row.created_by, row.id,
  );
  for (const member of told) {
    const userId = String(member.user_id);
    if (didItThemselves(userId, opts)) continue;
    const t = translatorFor(userId);
    createNotification({
      workspaceId: String(row.workspace_id),
      userId,
      kind: 'incident_over',
      title: t(row.status === 'cancelled' ? 'notify.incidentCancelled' : 'notify.incidentOver', { identifier: String(row.identifier), summary: String(row.summary) }),
      body: row.resolution ? excerpt(String(row.resolution), 200) : cameAbout(t, userId, opts),
      incidentId: String(row.id),
      actorId: faceFor(userId, opts),
    });
  }
}

/** People who asked to hear about everything in this channel. */
const subscribersOf = (channelId: string): string[] =>
  all<Row>(
    `SELECT user_id FROM channel_reads WHERE channel_id = ? AND notify = 'all' AND deleted_at IS NULL`,
    channelId,
  ).map((row) => String(row.user_id));

/**
 * What one person wants from one conversation.
 *
 * No row means they have never opened it, which is not the same as having
 * opted out — so the answer is the default for that kind rather than silence.
 */
function notifyLevel(channelId: string, userId: string, direct: boolean): string {
  const row = get<Row>(
    `SELECT notify FROM channel_reads WHERE channel_id = ? AND user_id = ? AND deleted_at IS NULL`,
    channelId, userId,
  );
  return String(row?.notify ?? (direct ? 'all' : 'mentions'));
}

/** What a comment is about — a task or a page — for a notification title. */
function commentContext(row: Row): Row | undefined {
  if (row.task_id) return get<Row>(`SELECT identifier, title FROM tasks WHERE id = ?`, row.task_id);
  if (row.page_id) return get<Row>(`SELECT title FROM pages WHERE id = ?`, row.page_id);
  return undefined;
}

/** Hung off the write path by `wiring.ts`. `tellFreed` and `noteTogether` say why they are the ones that do not wait. */
export const installNotifications = (): void => {
  onCommitted(withdrawUndone);
  onCommitted(notify);
  onWrite(tellFreed);
  onWrite(noteTogether);
};
