import {
  ENTITY_NAMES,
  ENTITIES,
  GENERIC_SUBJECTS,
  COLUMN_NEEDS,
  MAX_STEPS,
  STEP_SKIPS,
  PRODUCT_LINK_KINDS,
  definitionOf,
  SENT_BACK,
  entityDef,
  isCrossWorkspace,
  isGuestWritable,
  type ChangeSet,
  type EntityName,
  type Mutation,
  type PullResponse,
  type PushRequest,
  type PushResponse,
  type StepShort,
} from '@kolibri/shared';
import { all, constraintFailure, currentSeq, get, run, savepoint, tx, type Row } from '../../platform/db/index.ts';
import { hasRole, requireAuth, requireWorkspace, type Auth } from '../../identity/auth.ts';
import { badRequest, forbidden, HttpError, notFound, readJson, type Ctx, type Router } from '../../platform/http.ts';
import { canSeeProject, serializeFor, visiblePageSql, visibleProjectsSql, visibleTaskSql, writeEntity, type Cause, type WriteResult } from '../../write-path/repo.ts';
import { serverClock } from '../../write-path/bootstrap.ts';
import { closedTo, hangingOn, ITS_OWN, openedTo, PAGE_SIZE } from '../by-place.ts';
import { BY_ROLE, type ByRole } from '../by-role.ts';
import { subscribe, subscribeUser, type BusEvent } from '../../platform/bus.ts';
import { snapshot, subscribePresence, touch, visiblePeople } from '../../../modules/chat/presence.ts';
import { tellUnheard } from '../../../modules/notifications/effects.ts';
import { finishPress, pressBegins, saidWith } from '../../../modules/automation/save.ts';
import { openEnvironmentSql } from '../../../modules/secrets/rules/environments.ts';

/** Activities are history, not state: they are read on demand, never mirrored. */
const SYNCED: EntityName[] = ENTITY_NAMES.filter((name) => name !== 'activity');

/** How far ahead of the server a device's stamp may run before it is restamped on arrival. */
const STAMP_LEEWAY = 60_000;

/** Projects the caller is allowed to see, as a subquery to keep pulls in SQL. */
/**
 * Whether the caller runs this workspace. Used by exactly one entity.
 *
 * A rate is close enough to somebody's pay that it does not belong on every
 * member's device — and once it is on the device, the client computes cost
 * from it, so this clause is what decides who sees money at all rather than
 * merely who sees a settings screen.
 */
const IS_ADMIN = `
  EXISTS (SELECT 1 FROM workspace_members wm
           WHERE wm.workspace_id = ?1 AND wm.user_id = ?2
             AND wm.role IN ('owner', 'admin') AND wm.deleted_at IS NULL)`;

/**
 * Whether the caller is a member rather than a guest. Used by the vault and by
 * meetings, and for a sharper reason than the admin clause above.
 *
 * A guest is an outside collaborator on a project — a client, a contractor's
 * designer. `canSeeProject` will happily let one see a project they were added
 * to, and a workspace-level secret is scoped to no project at all, so without
 * this a guest's device would mirror the *names* of everything in the vault.
 * `Stripe live key` is a sentence about the company, not just a label.
 *
 * Not a role check on the reveal route — that one already refuses a guest.
 * This is the list, which is the disclosure that happens without anybody
 * pressing anything. A meeting's agenda is the same kind of sentence about the
 * company, which is why it asks the same question; see `case 'meeting'`.
 */
const IS_MEMBER = `
  EXISTS (SELECT 1 FROM workspace_members wm
           WHERE wm.workspace_id = ?1 AND wm.user_id = ?2
             AND wm.role IN ('owner', 'admin', 'member') AND wm.deleted_at IS NULL)`;

/** What `BY_ROLE` asks, in SQL: whether the caller's role lets a row of this kind onto their device. */
const ROLE_CLAUSE: Record<ByRole, (table: string) => string> = {
  rate: () => IS_ADMIN,
  intake: () => IS_MEMBER,
  meeting: () => IS_MEMBER,
  agendaItem: () => IS_MEMBER,
  application: () => IS_MEMBER,
  incident: () => IS_MEMBER,
  incidentUpdate: () => IS_MEMBER,
  /* The environment's floor is the second half, and it is why a device
     belonging to a member does not mirror the names of what is kept in an
     admin-only production. It reads the rank out of `workspace_members`
     itself rather than taking one passed in — see `openEnvironmentSql`,
     which is the same rule the two read routes ask as a function. */
  secret: (table) => `${IS_MEMBER} ${openEnvironmentSql(table, '?2')}`,
  attachment: (table) => `(COALESCE(${table}.subject_kind, '') <> 'incident' OR ${IS_MEMBER})`,
};

/*
 * Read from `repo.ts` rather than written here, because REST asks the same
 * question and the two used to disagree — see `canSeeTask` there for what that
 * cost. The numbered placeholders are this file's binding convention.
 */
const VISIBLE_PROJECTS = visibleProjectsSql('?1', '?2');

interface Scope {
  workspaceId: string;
  userId: string;
}

/**
 * "The subject this file hangs on reaches this device" — one `EXISTS` per kind.
 *
 * Generated from `GENERIC_SUBJECTS` and from each subject's own clause, so the
 * list of what may carry a file lives in `@kolibri/shared` and the rule about
 * who may see one lives wherever it already lived. Nothing about files is
 * decided here.
 *
 * A comment is skipped even though it is a subject: it is one of the three with
 * a column of its own, so `subject_kind` never holds it — and a comment-bound
 * attachment is covered by the two clauses beside this one, through the comment
 * the same way the comment itself is.
 *
 * **No `deleted_at` on the subject**, which is deliberate and was wrong in the
 * first draft of this. An attachment inherits its subject's *visibility*, not
 * its subject's existence — the same decision `canSeeTask` and `canSeePage`
 * record, and `visibleTaskSql` beside this clause does not ask either. Nothing
 * cascades a delete to an attachment, so adding the condition would mean a
 * device that first synced while a decision sat in the trash got the decision
 * and none of its files, and restoring it would never bring them: the rows'
 * `seq` has not moved, so that device would not be sent them again. "I restored
 * it and the files are gone" is a worse answer than mirroring a row whose
 * parent is in the trash — which is, after all, where the restore button is.
 */
const subjectVisibleSql = (table: string, kinds: readonly EntityName[] = GENERIC_SUBJECTS): string => kinds
  .map((kind) => `(${table}.subject_kind = '${kind}'
                   AND EXISTS (SELECT 1 FROM ${ENTITIES[kind].table} sub
                                WHERE sub.id = ${table}.subject_id
                                  AND sub.workspace_id = ?1
                                  ${filterFor(kind, 'sub')}))`)
  .join('\n OR ');

/**
 * Extra WHERE clause per entity so a pull never returns rows the user may not see.
 *
 * `table` is overridable because one case asks this function about a *different*
 * entity under an alias: an attachment's clause is its subject's clause, and
 * nothing else. See `case 'attachment'` below for why that recursion is the
 * point rather than a trick.
 */
function filterFor(entity: EntityName, table: string = ENTITIES[entity].table): string {
  switch (entity) {
    // Somebody in this workspace — or somebody you are in a direct conversation
    // with, who may be in none of yours. Without the second half their name
    // never reaches this device and the conversation is titled with a raw id.
    // It is not a directory: you only learn about people you are already
    // talking to.
    case 'user':
      return `AND (EXISTS (SELECT 1 FROM workspace_members wm
                            WHERE wm.user_id = ${table}.id AND wm.workspace_id = ?1 AND wm.deleted_at IS NULL)
                   OR EXISTS (SELECT 1 FROM channels c
                               WHERE c.kind = 'direct' AND c.deleted_at IS NULL
                                 AND EXISTS (SELECT 1 FROM json_each(c.members) WHERE json_each.value = ${table}.id)
                                 AND EXISTS (SELECT 1 FROM json_each(c.members) WHERE json_each.value = ?2)))`;
    case 'notification':
      return `AND ${table}.user_id = ?2`;
    // A conversation nobody has written in yet is not one: every visitor who
    // opens a widget makes one before saying a word, and the team's inbox
    // filled with them. It reaches a device with its first line, which moves
    // its `seq` (`last_message_at` is written then), so nothing is missed.
    case 'conversation':
      return `AND ${table}.project_id IN (${VISIBLE_PROJECTS}) AND ${table}.last_message_at IS NOT NULL`;
    // A report about a project is visible to people who can see the project —
    // the rule the tasks it may become already follow — and of those not to
    // guests. It holds the address of whoever sent it and what they were written
    // back, and the form told them that only the team sees it.
    case 'intake':
      return `AND ${table}.project_id IN (${VISIBLE_PROJECTS}) AND ${ROLE_CLAUSE.intake(table)}`;
    case 'widget':
      // Support follows its project for the same reason intake does.
    case 'task':
    case 'state':
    case 'fieldValue':
    case 'baseline':
    case 'projectMember':
    case 'testBrief':
    case 'testRun':
    case 'codeRef':
      return `AND ${table}.project_id IN (${VISIBLE_PROJECTS})`;
    case 'project':
      return `AND ${table}.id IN (${VISIBLE_PROJECTS})`;
    /*
     * A cycle or a module reaches a device when *any* project it covers does.
     *
     * Three shapes, and each needs its own half of this: one project's own
     * follows that project; one with no owner and no list is every project's
     * and follows the workspace; one with a list follows any project on it.
     * The last is what `json_each` is for, the same way a private channel's
     * membership is read below.
     *
     * Getting this wrong is quiet in the worst way. Before the workspace case
     * was added here, a shared cycle existed on the server, was returned by
     * REST and by MCP, and reached no client at all — every project's Cycles
     * tab was simply empty of it. `coversProject` in `@kolibri/shared` is the
     * same rule in TypeScript, and both entities are scoped by both of them.
     */
    case 'cycle':
    case 'module':
    // A custom field too, since one field can be asked in several projects
    // (KOL-15). Left in the `project_id` branch it would have reached no
    // device the moment it stopped being one project's own.
    case 'field':
      return `AND ((json_array_length(${table}.projects) = 0
                    AND (${table}.project_id IS NULL OR ${table}.project_id IN (${VISIBLE_PROJECTS})))
                   OR EXISTS (SELECT 1 FROM json_each(${table}.projects)
                               WHERE json_each.value IN (${VISIBLE_PROJECTS})))`;
    /*
     * A budget is scoped exactly as those two are, so it gets the same clause —
     * one project's own follows that project, one with no owner and no list is
     * the workspace's, one with a list follows any project on it.
     *
     * Note that this is *not* the same question as which projects a budget's
     * money is charged to. A central infrastructure budget is workspace-wide,
     * so everybody sees it, and still allocates 40% of itself to one team's
     * project. Visibility is the scope; `allocations` is the arithmetic. Making
     * them one field would mean either hiding a shared budget from the people
     * paying for it or showing every project's figures to everybody.
     */
    case 'budget':
      return `AND ((json_array_length(${table}.projects) = 0
                    AND (${table}.project_id IS NULL OR ${table}.project_id IN (${VISIBLE_PROJECTS})))
                   OR EXISTS (SELECT 1 FROM json_each(${table}.projects)
                               WHERE json_each.value IN (${VISIBLE_PROJECTS})))`;
    /*
     * Lines, invoices and scenarios inherit their budget's answer, exactly —
     * `deleted_at` included, the way a message inherits its channel's. Leaving
     * that out is the bug that shipped for chat: a deleted budget went on
     * sending its lines to devices that no longer had anything to put them in.
     */
    case 'budgetLine':
    case 'budgetActual':
    case 'budgetScenario':
      return `AND EXISTS (
                SELECT 1 FROM budgets b
                 WHERE b.id = ${table}.budget_id
                   AND b.deleted_at IS NULL
                   AND ((json_array_length(b.projects) = 0
                         AND (b.project_id IS NULL OR b.project_id IN (${VISIBLE_PROJECTS})))
                        OR EXISTS (SELECT 1 FROM json_each(b.projects)
                                    WHERE json_each.value IN (${VISIBLE_PROJECTS}))))`;
    /*
     * A KPI is scoped exactly as a budget, a cycle and a module are, so it gets
     * the same clause. Unlike a rate this is not restricted by role: a number
     * the team has undertaken to move is a number the team should be able to
     * see, and a KPI everybody is working toward and nobody may read is a
     * target in name only.
     */
    case 'kpi':
      return `AND ((json_array_length(${table}.projects) = 0
                    AND (${table}.project_id IS NULL OR ${table}.project_id IN (${VISIBLE_PROJECTS})))
                   OR EXISTS (SELECT 1 FROM json_each(${table}.projects)
                               WHERE json_each.value IN (${VISIBLE_PROJECTS})))`;
    /* Targets and readings inherit their KPI's answer, `deleted_at` included. */
    case 'kpiTarget':
    case 'kpiReading':
      return `AND EXISTS (
                SELECT 1 FROM kpis k
                 WHERE k.id = ${table}.kpi_id
                   AND k.deleted_at IS NULL
                   AND ((json_array_length(k.projects) = 0
                         AND (k.project_id IS NULL OR k.project_id IN (${VISIBLE_PROJECTS})))
                        OR EXISTS (SELECT 1 FROM json_each(k.projects)
                                    WHERE json_each.value IN (${VISIBLE_PROJECTS}))))`;
    /*
     * A decision follows the project it is taken in, the way a page and a
     * timesheet entry do: one with no project is the workspace's own.
     */
    case 'decision':
      return `AND (${table}.project_id IS NULL OR ${table}.project_id IN (${VISIBLE_PROJECTS}))`;
    /* Options inherit their decision's answer, `deleted_at` included. */
    case 'decisionOption':
      return `AND EXISTS (
                SELECT 1 FROM decisions d
                 WHERE d.id = ${table}.decision_id
                   AND d.deleted_at IS NULL
                   AND (d.project_id IS NULL OR d.project_id IN (${VISIBLE_PROJECTS})))`;
    /*
     * A secret ballot's votes go to the voter and to nobody else.
     *
     * This clause **is** the anonymity, in the way `rate`'s is: hiding the
     * names on the screen would leave every vote sitting in every device's
     * IndexedDB and coming back from the REST collection, which is not a secret
     * ballot — it is a secret ballot's user interface. So the line is drawn
     * here, at the pull, and the count a device shows instead comes off
     * `decision.voters` and `decision_options.tally`, which the write path
     * maintains. See `tallyOf` in @kolibri/shared, which is the only place that
     * knows which of the two it is reading.
     *
     * An open vote sends every row, because knowing who argued for what is the
     * whole point of one.
     */
    case 'decisionVote':
      return `AND EXISTS (
                SELECT 1 FROM decisions d
                 WHERE d.id = ${table}.decision_id
                   AND d.deleted_at IS NULL
                   AND (d.project_id IS NULL OR d.project_id IN (${VISIBLE_PROJECTS}))
                   AND (d.visibility <> 'anonymous' OR ${table}.voter_id = ?2))`;
    /*
     * A meeting goes to the members of the workspace, and not to its guests.
     *
     * Not scoped by project, which is the decision the whole feature rests on:
     * one meeting gathers points from several projects, and a weekly that half
     * its attendees cannot open is not a weekly. The line that *is* drawn is
     * the guest's — a client or a contractor is on a project, not in the room
     * where the projects are compared — and it is drawn here, at the pull,
     * for the reason `secret` draws its own here: a screen that hid the agenda
     * would leave it sitting in the guest's IndexedDB.
     */
    case 'meeting':
      return `AND ${ROLE_CLAUSE.meeting(table)}`;
    /*
     * An incident goes to the members of the workspace, and not to its guests.
     *
     * The meeting's line, for a reason of its own: an incident record says what
     * broke, what it cost and whose fault the root cause was, which is a
     * sentence about the company a client or a contractor on one project has no
     * business mirroring. Not scoped by project — an outage hits applications,
     * not boards — and drawn here, at the pull, for the reason every such line
     * is: a screen that hid it would leave it in the guest's IndexedDB.
     */
    case 'application':
    case 'incident':
      return `AND ${ROLE_CLAUSE[entity](table)}`;
    /* A timeline line inherits its incident's answer, `deleted_at` included. */
    case 'incidentUpdate':
      return `AND ${ROLE_CLAUSE.incidentUpdate(table)}
              AND EXISTS (SELECT 1 FROM incidents i
                           WHERE i.id = ${table}.incident_id AND i.deleted_at IS NULL)`;
    /* A point inherits its meeting's answer, `deleted_at` included. */
    case 'agendaItem':
      return `AND ${ROLE_CLAUSE.agendaItem(table)}
              AND EXISTS (SELECT 1 FROM meetings m
                           WHERE m.id = ${table}.meeting_id AND m.deleted_at IS NULL)`;
    /*
     * Rates go to owners and admins, and to nobody else.
     *
     * The only entity in the registry with a *role* in its filter, and it is
     * worth being clear about why the softer options were not taken. Sending
     * rates to everybody and hiding the screen is not a restriction: the rows
     * are in IndexedDB and the API returns them. Sending only a person their
     * own rate does not work either — a project total is a rate anybody can
     * divide back out, and with one person on a project it is exact.
     *
     * So the line is drawn here, at the pull, and every figure derived from a
     * rate follows it for free: a member's device simply has no rates, so its
     * cost columns are empty rather than wrong.
     */
    case 'rate':
      return `AND ${ROLE_CLAUSE.rate(table)}`;
    /*
     * A move tied to a project follows that project, the way everything else
     * tied to one does. Written here as well as in the REST list because the
     * two have to agree: a row a member cannot list but can receive in a pull
     * is on their device either way.
     *
     * Vendors and components carry no project of their own and reach the whole
     * workspace. Their cost is a supplier's price rather than somebody's pay,
     * so it follows the budget rule — visible to members — rather than the rate
     * rule.
     */
    case 'move':
      return `AND (${table}.project_id IS NULL OR ${table}.project_id IN (${VISIBLE_PROJECTS}))`;
    // A link to a page reaches only those who may read the page; its token is `serializeFor`'s business.
    case 'share':
      return `AND (${table}.project_id IS NULL OR ${table}.project_id IN (${VISIBLE_PROJECTS}))
              AND (${table}.page_id IS NULL OR ${visiblePageSql(`${table}.page_id`, '?1', '?2')})`;
    case 'label':
    case 'view':
    case 'webhook':
    case 'template':
    case 'automation':
    case 'timeEntry':
      // Time is not private: a lead has to be able to add up the project. It is
      // scoped to the project like everything else, and an entry with no
      // project is the writer's own loose time.
      return `AND (${table}.project_id IS NULL OR ${table}.project_id IN (${VISIBLE_PROJECTS}))`;
    case 'page':
      return `AND (${table}.project_id IS NULL OR ${table}.project_id IN (${VISIBLE_PROJECTS}))
              AND ${ITS_OWN[entity](table)}`;
    /*
     * A secret answers the same two questions as a page, and it is the same
     * clause on purpose: one rule about who a thing is for, applied to the row
     * that matters most.
     *
     * What travels here is only the *label* — `serialize` cannot emit `value`,
     * which the registry lists under `secret`. So a device mirrors what exists
     * and never a credential: the list works on a train, and a stolen laptop
     * yields a list of names.
     */
    case 'secret':
      return `AND ${ROLE_CLAUSE.secret(table)}
              AND (${table}.project_id IS NULL OR ${table}.project_id IN (${VISIBLE_PROJECTS}))
              AND ${ITS_OWN[entity](table)}`;
    // A conversation is visible when it is not private, or when the person is
    // named in it. A channel tied to a project follows that project as well:
    // an open channel inside a project people cannot see is still not theirs.
    case 'channel':
      return `AND (${table}.project_id IS NULL OR ${table}.project_id IN (${VISIBLE_PROJECTS}))
              AND ${ITS_OWN.channel(table)}`;
    // Messages inherit their channel's answer, exactly — including `deleted_at`.
    // Leaving that out was a real bug: a deleted conversation kept sending its
    // messages to members whose devices no longer had a channel to put them in.
    case 'message':
      return `AND EXISTS (
                SELECT 1 FROM channels c
                 WHERE c.id = ${table}.channel_id
                   AND c.deleted_at IS NULL
                   AND (c.project_id IS NULL OR c.project_id IN (${VISIBLE_PROJECTS}))
                   AND (c.is_private = 0
                        OR EXISTS (SELECT 1 FROM json_each(c.members) WHERE json_each.value = ?2)))`;
    case 'channelRead':
    // Somebody's dashboard is theirs: nobody else's device needs to know what
    // they keep an eye on.
    case 'dashboard':
      return `AND ${table}.user_id = ?2`;
    // A support message inherits its conversation's answer, `deleted_at`
    // included — the lesson `message` above learned the hard way.
    case 'conversationMessage':
      return `AND EXISTS (
                SELECT 1 FROM conversations cv
                 WHERE cv.id = ${table}.conversation_id
                   AND cv.deleted_at IS NULL
                   AND cv.project_id IN (${VISIBLE_PROJECTS}))`;
    /*
     * A mailbox reaches a device when its access rule says so — and note the
     * inversion against every other `members` list above: an empty list here
     * means **nobody**, not everybody.
     *
     * That is not this clause being clever; it is `canReadMailbox` in
     * `@kolibri/shared`, said in SQL, and the two have to agree or a device
     * holds a row the API would refuse it. The reason for the inversion is in
     * that function: an empty list everywhere else is a shorthand somebody
     * chose, whereas an empty one here is what removing the last person from a
     * private inbox leaves behind — and the reading where that opens `admin@`
     * to the whole company is not one to be surprised by.
     *
     * The credential is not part of this question. It is not on the row: it
     * lives in `mailbox_credentials`, which no pull selects from.
     */
    case 'mailbox':
      return `AND (${table}.access = 'workspace'
                   OR EXISTS (SELECT 1 FROM json_each(${table}.members) WHERE json_each.value = ?2))`;
    // A comment or an attachment on a *page* answers to the page's own access
    // rule above and not to this one, so no task is not this clause's business.
    // A relation always has a task — the column is `NOT NULL`.
    /*
     * A comment and an attachment follow whichever they hang off, and until
     * recently only the task half was asked. A row with no `task_id` fell
     * through the `IS NULL` and mirrored to every device in the workspace — so
     * the *names* of the files on somebody's private page, and the hashes to
     * fetch them with, reached people who could not open the page. The bytes
     * were the other half of that, and `canSeeFile` in `repo.ts` is where they
     * were answered wrongly; this is the same rule at the other door.
     *
     * Neither id is the one door: a comment can hang off a task or off a page,
     * and one that hangs off nothing at all is an avatar or a workspace logo
     * and belongs to everybody.
     */
    case 'comment':
      return `AND (${table}.task_id IS NULL OR ${visibleTaskSql(`${table}.task_id`, '?1', '?2')})
              AND (${table}.page_id IS NULL OR ${visiblePageSql(`${table}.page_id`, '?1', '?2')})`;
    /*
     * An attachment is the same, plus everything else a file may hang on.
     *
     * The three named columns keep their two clauses above, and the generic
     * `subject_kind` / `subject_id` pair gets one `EXISTS` per kind — built by
     * **asking this same function** for the subject's own clause under an
     * alias, rather than by writing a second rule about who may see a decision.
     *
     * That recursion is the whole design. A fifth named column would have meant
     * a fifth hand-written clause here, and the two disclosures recorded above
     * were both a clause that had been written out once too often and had
     * stopped agreeing with its original. This cannot drift: if a decision
     * stops reaching a device, the file attached to it stops with it, because
     * it is the same string.
     *
     * A kind this build cannot name matches none of the branches and so does
     * not travel, which is the safe direction: `canSeeFile` refuses the bytes
     * behind such a row too.
     */
    case 'attachment':
      return `AND (${table}.task_id IS NULL OR ${visibleTaskSql(`${table}.task_id`, '?1', '?2')})
              AND (${table}.page_id IS NULL OR ${visiblePageSql(`${table}.page_id`, '?1', '?2')})
              AND (${table}.subject_id IS NULL OR ${subjectVisibleSql(table)})`;
    case 'relation':
      return `AND ${visibleTaskSql(`${table}.task_id`, '?1', '?2')}`;
    /*
     * A product's link to a piece of work reaches exactly the people who may
     * see the work — by asking the work's own clause, the way an attachment
     * asks its subject's, and through the same helper so the two cannot drift.
     *
     * The product half needs no clause: a product is the whole workspace's, and
     * the workspace clause has already been asked. The work half is the one
     * that matters. Without it every member's device would learn that a
     * product counts six tasks in a private project — not their titles, but
     * their ids and the fact of them, and a progress bar that moves when work
     * nobody may see is closed.
     *
     * Not `deleted_at` on the work, for the reason `subjectVisibleSql` gives:
     * a milestone restored from the trash must come back still on its product.
     */
    case 'productLink':
      return `AND (${subjectVisibleSql(table, PRODUCT_LINK_KINDS)})`;
    /*
     * A board on a canvas is exactly as visible as its page, and has no
     * visibility of its own to add. Unlike a comment it always has a page, so
     * there is no `IS NULL` half: a board pointing at nothing reaches nobody.
     */
    case 'artboard':
      return `AND ${visiblePageSql(`${table}.page_id`, '?1', '?2')}`;
    default:
      return '';
  }
}

/**
 * Which workspace a row has to be in to come down this pull.
 *
 * This one, for almost everything. Two exceptions, and both are old news by
 * now: a `user` is not owned by a workspace, and neither is a direct
 * conversation — it is between two people who may share no workspace at all,
 * so it carries none and arrives whichever one the device happens to have
 * open. The entities that may do that say so in the registry rather than
 * being listed here, so the next one cannot be forgotten.
 *
 * The `filterFor` clause is what keeps that safe: a workspace-less channel is
 * always private and always has exactly two members, so "no workspace" widens
 * *where* it is delivered, never *to whom*.
 */
function workspaceClause(entity: EntityName, table: string): string {
  if (entity === 'user') return '';
  if (isCrossWorkspace(entity)) return `AND (${table}.workspace_id = ?1 OR ${table}.workspace_id IS NULL)`;
  return `AND ${table}.workspace_id = ?1`;
}

/**
 * A row that is not for this reader any more, as the word that it is gone.
 *
 * It is what a device is told of a row emptied out of the trash, so an app from
 * before this drops it as well, and it names the row by its id and nothing
 * else. Stored nowhere: when it is for them again, the row itself is sent.
 *
 * With the reason `role` it is said of every such row that moves, because the
 * pull cannot know which of them this device was sent while its owner's role
 * was another one.
 */
const takenBack = (entity: EntityName, row: Row, reason: 'role' | 'place'): Row => ({
  id: `${entity}:${row.id}`, workspace_id: row.workspace_id, entity, row_id: row.id, reason,
  created_at: row.updated_at, updated_at: row.updated_at, seq: row.seq,
});

/** That a row reaches this reader, for a query that has no other condition. */
const seen = (entity: EntityName): string => `1 ${workspaceClause(entity, ENTITIES[entity].table)} ${filterFor(entity)}`;

/**
 * What this reader may not see any more of what was closed between two cursors.
 *
 * Asked of the rows as they are now and with the clause that keeps them out of
 * a pull, so what came back into sight, or is in sight by another way, is left
 * alone. Not a page at a time: the rows are ids, and they are all of one moment.
 * What was somebody else's alone in there, or not for their role, they never
 * had, and are not told of now.
 */
function goneFrom({ workspaceId, userId }: Scope, since: number, upto: number): Row[] {
  return [...closedTo(workspaceId, userId, since, upto)].flatMap(([root, ids]) => {
    const { table } = ENTITIES[root];
    const open = new Set(all<Row>(`SELECT ${table}.id FROM ${table} WHERE ${table}.id IN (SELECT value FROM json_each(?3)) AND ${seen(root)}`, workspaceId, userId, JSON.stringify(ids)).map((row) => row.id));
    const gone = ids.filter((id) => !open.has(id));
    return gone.length ? hangingOn(root, 'theirs').flatMap(([entity, clause]) => all<Row>(
      `SELECT ${ENTITIES[entity].table}.id FROM ${ENTITIES[entity].table} WHERE (${clause}) AND (${seen(entity)}) IS NOT TRUE
        ${entity in BY_ROLE ? `AND ${ROLE_CLAUSE[entity as ByRole](ENTITIES[entity].table)}` : ''}`,
      workspaceId, userId, JSON.stringify(gone),
    ).map(({ id }) => takenBack(entity, { id, workspace_id: workspaceId, updated_at: Date.now(), seq: upto }, 'place'))) : [];
  });
}

/**
 * What moved between two cursors, a page at a time.
 *
 * A page ends between two `seq`s and never inside one. The client goes on
 * behind the last one it was given, so whatever of it had not fitted would be
 * passed over for good — and several rows may share one: they were written in
 * one go. Where one `seq` alone is more than a page, that page is longer.
 */
function fetchChanges(scope: Scope, since: number, upto: number, fresh: number): { changes: ChangeSet; cursor: number; hasMore: boolean } {
  const raw = new Map<EntityName, Row[]>();
  let cursor = upto;

  const page = (entity: EntityName, filter: string): Row[] => {
    const table = ENTITIES[entity].table;
    const ws = workspaceClause(entity, table);
    const read = (to: number, limit: number) => all<Row>(
      `SELECT ${table}.* FROM ${table}
        WHERE ${table}.seq > ?3 AND ${table}.seq <= ?4 ${ws} ${filter}
        ORDER BY ${table}.seq LIMIT ?5`,
      scope.workspaceId, scope.userId, since, to, limit,
    );
    const rows = read(upto, PAGE_SIZE + 1);
    if (rows.length <= PAGE_SIZE) return rows;
    // This entity is behind: stop the whole pull at its last complete seq so
    // the client can simply ask again from the returned cursor.
    const next = Number(rows[PAGE_SIZE].seq);
    const before = rows.filter((row) => Number(row.seq) < next);
    const whole = before.length ? before : read(next, -1);
    cursor = Math.min(cursor, Number(whole[whole.length - 1].seq));
    return whole;
  };
  for (const entity of SYNCED) raw.set(entity, page(entity, filterFor(entity)));
  // A device that begins now holds nothing that could be taken back from it, on none of its pages.
  if (since) raw.get('purge')!.push(...(Object.keys(BY_ROLE) as ByRole[]).flatMap((entity) =>
    page(entity, `AND NOT (${ROLE_CLAUSE[entity](ENTITIES[entity].table)})`).filter((row) => Number(row.seq) > fresh).map((row) => takenBack(entity, row, 'role'))));
  const news = Math.max(since, fresh);
  // What was there before this reader was let into it, which has not moved. What has since is in the pages above.
  let room = PAGE_SIZE;
  if (since) for (const { entity: root, id, after, until, seq } of openedTo(scope.workspaceId, scope.userId, news, cursor)) {
    if (room <= 0) { cursor = seq - 1; break; }
    for (const [entity, clause] of hangingOn(root)) {
      const { table } = ENTITIES[entity];
      const rows = all<Row>(
        `SELECT ${table}.* FROM ${table} WHERE (${clause}) AND ${table}.seq > ?4 AND ${table}.seq <= ?5 AND ${seen(entity)}`,
        scope.workspaceId, scope.userId, JSON.stringify([id]), after, Math.min(until, since),
      );
      raw.get(entity)!.push(...rows);
      room -= rows.length;
    }
  }
  // Up to where this page ends, which everything above has settled by now.
  if (since) raw.get('purge')!.push(...goneFrom(scope, news, cursor));

  const changes: ChangeSet = {};
  for (const [entity, rows] of raw) {
    const included = rows.filter((row) => Number(row.seq) <= cursor).map((row) => serializeFor(entity, row, scope.userId)!);
    if (included.length) (changes as Record<string, unknown[]>)[entity] = included;
  }
  // The server is the only side that knows it truncated: it asked for one row
  // more than a page and got it. The client used to infer this from a page
  // being exactly full, which is right until a workspace has exactly PAGE_SIZE
  // changes — and a wrong guess there means a client silently stops syncing.
  return { changes, cursor, hasMore: cursor < upto };
}

/**
 * For an app from before a rule was one definition.
 *
 * It would draw such a rule as an empty form, and saving that form would write
 * the old columns over it. So a rule it cannot read reaches it as one that was
 * deleted, which it knows how to show. A newer app says so when it asks — and
 * asks from the beginning once, because these rows are behind its cursor.
 */
function withoutNewRules(changes: ChangeSet): void {
  if (!changes.automation) return;
  changes.automation = changes.automation.map((row) => (row.definition ? { ...row, definition: undefined, deleted_at: row.deleted_at ?? row.updated_at } : row));
}

export function registerSyncRoutes(router: Router): void {
  /** Delta pull. `since=0` bootstraps a fresh client. */
  router.get('/api/sync/pull', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    const workspaceId = ctx.query.get('workspace') ?? '';
    requireWorkspace(ctx, workspaceId);
    const since = Number(ctx.query.get('since') ?? 0) || 0;
    const upto = currentSeq();
    const fresh = Number(ctx.query.get('fresh') ?? 0) || 0;
    const { changes, cursor, hasMore } = fetchChanges({ workspaceId, userId: auth.userId }, since, upto, fresh);
    if (!(ctx.query.get('knows') ?? '').split(',').includes('rules')) withoutNewRules(changes);
    const response: PullResponse = { changes, cursor, hasMore, now: Date.now(), reset: since === 0, upto };
    return response;
  });

  /** Batched mutation push from the offline queue. */
  router.post('/api/sync/push', async (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    const body = await readJson<PushRequest>(ctx);
    if (!body || typeof body !== 'object') throw badRequest('A push is a JSON object');
    const workspaceId = body.workspaceId;
    const role = requireWorkspace(ctx, workspaceId);
    if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
    // A guest writes nothing except the rows that are entirely about themselves
    // — see `guestWritable` in the registry. Refused per mutation rather than
    // per push: a read marker batched beside something a guest may not write
    // should still go, and the rejection of the rest already has a shape the
    // client understands.
    const guest = !hasRole(role, 'member');
    if (!Array.isArray(body.mutations)) throw badRequest('mutations must be an array');
    if (body.mutations.length > 500) throw badRequest('Too many mutations in one push (max 500)');

    const accepted: string[] = [];
    const rejected: PushResponse['rejected'] = [];
    const patched: ChangeSet = {};
    // What reviewers wrote on sending work back, which is told with the move beside it.
    const sentences: string[] = [];
    const refuse = (id: string, err: unknown): void => {
      const status = err instanceof HttpError ? err.status : constraintFailure(err) ? 400 : 500;
      rejected.push({
        id, reason: err instanceof Error ? err.message : 'failed', status,
        ...(err instanceof HttpError && err.code ? { code: err.code } : {}),
      });
    };

    for (const mutation of body.mutations) {
      // What a press left over, and what it said, goes the way of its own edits: refused with them, or kept to be sent again with them.
      const stopped = rejected.find((entry) => awaited(mutation).includes(entry.id));
      if (stopped) {
        rejected.push({ ...stopped, id: mutation.id });
        continue;
      }
      try {
        if (guest && !isGuestWritable(mutation?.entity as EntityName)) {
          throw forbidden('Guests cannot modify this workspace');
        }
        const { row, created, short } = applyMutation(mutation, workspaceId, auth, body.clientId);
        if (short) refuse(mutation.id, short);
        else accepted.push(mutation.id);
        if (row) {
          const list = ((patched as Record<string, Row[]>)[mutation.entity] ??= []);
          list.push(row);
        }
        if (created && mutation.entity === 'comment' && mutation.button === SENT_BACK) sentences.push(mutation.entityId);
      } catch (err) {
        // `mutation?.`: one malformed entry is rejected on its own rather than failing the batch.
        refuse(mutation?.id, err);
      }
    }
    // The move may have been refused, and the sentence stands all the same.
    for (const id of sentences) tellUnheard(id);

    const response: PushResponse = { accepted, rejected, patched, cursor: currentSeq() };
    return response;
  });

  /**
   * Heartbeat. "I am still here, and I am typing in this conversation."
   *
   * A POST rather than a message up the stream because the stream only goes one
   * way, and adding a second socket to carry three bytes every 25 seconds is a
   * worse trade than a request the browser already knows how to retry.
   */
  router.post('/api/presence', async (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    const body = await readJson<{ typing?: string | null }>(ctx).catch(() => ({}) as { typing?: string | null });
    // `undefined` means "just a heartbeat, leave the typing state alone";
    // `null` means "I stopped". They are not the same and the distinction is
    // the whole reason the composer can clear the indicator the moment it
    // empties instead of waiting eight seconds for it to expire.
    touch(auth.userId, body?.typing === undefined ? undefined : (body.typing || null));
    return { ok: true };
  });

  /** Realtime nudge: "the workspace moved to seq N, pull again". */
  router.get('/api/sync/stream', (ctx: Ctx) => {
    const auth = requireAuth(ctx);
    const workspaceId = ctx.query.get('workspace') ?? '';
    requireWorkspace(ctx, workspaceId);
    const clientId = ctx.query.get('client') ?? '';

    ctx.res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    ctx.res.write(`retry: 3000\n`);
    ctx.res.write(`event: hello\ndata: ${JSON.stringify({ cursor: currentSeq(), userId: auth.userId })}\n\n`);

    // Opening the stream is itself a sign of life, so the first heartbeat is
    // free and a name lights up the moment the app loads rather than 25
    // seconds later.
    touch(auth.userId);

    // Whom this connection may hear about. Recomputed at most twice a minute,
    // and only when somebody unknown turns up — a new direct conversation is
    // the one thing that can widen this set, and it is rare enough that a
    // query per presence event would be pure waste.
    let visible = visiblePeople(auth.userId);
    let visibleAt = Date.now();
    const mayHearAbout = (userId: string): boolean => {
      if (visible.has(userId)) return true;
      if (Date.now() - visibleAt < 30_000) return false;
      visible = visiblePeople(auth.userId);
      visibleAt = Date.now();
      return visible.has(userId);
    };

    ctx.res.write(`event: presence\ndata: ${JSON.stringify({ people: snapshot(visible) })}\n\n`);

    let heard = 0;
    const onChange = (event: BusEvent) => {
      if (event.origin && event.origin === clientId) return; // do not echo the sender
      if (event.seq <= heard) return; // the same write, published to the workspace and to this person
      heard = event.seq;
      ctx.res.write(`event: change\ndata: ${JSON.stringify({ cursor: event.seq, kind: event.kind })}\n\n`);
    };
    const unsubscribe = subscribe(workspaceId, onChange);
    // A direct conversation is in no workspace, so it is published to its people instead.
    const unsubscribeUser = subscribeUser(auth.userId, onChange);

    // Presence rides this connection but carries no cursor and never touches
    // one: it is a separate event, and a client that ignores it loses nothing.
    const unwatch = subscribePresence((event) => {
      if (event.userId === auth.userId) return; // you know whether you are typing
      if (!mayHearAbout(event.userId)) return;
      ctx.res.write(`event: presence\ndata: ${JSON.stringify({ people: [event] })}\n\n`);
    });

    const keepAlive = setInterval(() => ctx.res.write(`: ping\n\n`), 25_000);
    const stop = () => {
      clearInterval(keepAlive);
      unsubscribe();
      unsubscribeUser();
      unwatch();
      ctx.res.end();
    };
    ctx.req.on('close', stop);
    ctx.req.on('error', stop);
    return undefined; // response is streamed
  });
}

/**
 * The button a queued change came from, by the name it has now.
 *
 * Only a button, and only one this person can see: the history and the rule's
 * log would otherwise say whatever a device tells them to. One that is not
 * there is not a reason to lose the change, which is somebody's own.
 */
function pressed(mutation: Mutation, workspaceId: string, actorId: string): { cause?: Cause; pressedOn?: string } {
  const { button, short, entity, entityId, patch } = mutation;
  if (typeof button !== 'string') return {};
  // Not a rule's: the answer to a review, whose comment and move are told as one.
  if (button === SENT_BACK) return { cause: { door: 'person', ref: SENT_BACK } };
  const rule = get<Row>(`SELECT * FROM automations WHERE id = ? AND workspace_id = ?`, button, workspaceId);
  // Of the task's own project, or of the workspace: a button is offered nowhere
  // else. One that was switched off since it was pressed on a train did press.
  const task = entity === 'task' ? entityId : (patch as Row | undefined)?.task_id;
  const at = task && get<Row>(`SELECT project_id FROM tasks WHERE id = ?`, String(task))?.project_id;
  if (!rule || rule.deleted_at || definitionOf(rule)?.when.on !== 'button' || !canSeeProject(actorId, rule.project_id as string | null)) return {};
  // What the press said may arrive when a rule has taken the task on already.
  const said = entity === 'comment' && !!task && saidWith(String(rule.id), String(task), actorId, awaited(mutation));
  if (rule.project_id && rule.project_id !== at && !said) return {};
  return { cause: { door: 'button', ref: String(rule.id), name: String(rule.name), short: shortOf(short) }, ...(said ? { pressedOn: String(task) } : {}) };
}

/** Only words the rules have: this goes into a log other people read. */
const shortOf = (short: unknown): StepShort[] | undefined => (Array.isArray(short) ? (short as StepShort[])
  .filter((step) => Number.isInteger(step?.index) && (STEP_SKIPS as readonly string[]).includes(step.why)).slice(0, MAX_STEPS)
  .map(({ index, why, needs }) => ({ index, why, ...(Array.isArray(needs) ? { needs: COLUMN_NEEDS.filter((need) => needs.includes(need)) } : {}) })) : undefined);

/** The edits the rest of a press goes out with, or not at all. So does what it said about the task. */
const awaited = (mutation: Mutation | undefined): string[] => {
  const after = mutation?.press ? mutation.press.after : mutation?.after;
  return Array.isArray(after) ? after.map(String) : [];
};

/** What a row is called now that another one took its place, for a device that has not heard yet: somebody two people put into a project is in it once. */
function nowCalled(entity: EntityName, id: string): string {
  const next = get<Row>(`SELECT replaced_by FROM purges WHERE row_id = ? AND entity = ? AND replaced_by IS NOT NULL`, id, entity)?.replaced_by;
  return next ? nowCalled(entity, String(next)) : id;
}

interface Applied {
  /** What the server settled, for the device to take over. */
  row: Row | null;
  /** Whether it made the row, now and not with an earlier copy of the same push. */
  created?: boolean;
  /** The part of the change that was refused, where the rest of it was taken. */
  short?: HttpError;
}

function applyMutation(mutation: Mutation, workspaceId: string, auth: Auth, clientId?: string): Applied {
  const actorId = auth.userId;
  if (!mutation?.id || !mutation.entity || !mutation.entityId) throw badRequest('Malformed mutation');
  const def = entityDef(mutation.entity);
  if (!def) throw badRequest(`Unknown entity ${mutation.entity}`);

  return tx(() => {
    const seen = get(`SELECT id FROM applied_mutations WHERE id = ?`, mutation.id);
    if (seen) return { row: null }; // retried push, already applied
    run(`INSERT INTO applied_mutations (id, workspace_id, applied_at) VALUES (?, ?, ?)`, mutation.id, workspaceId, Date.now());

    // In the queue they stand before it, so one that is not here by now was refused in an earlier push.
    if (awaited(mutation).some((id) => !get(`SELECT 1 FROM applied_mutations WHERE id = ?`, id))) {
      throw new HttpError(409, 'The change this belongs to was refused, so the rest of the button was not done', 'press_refused');
    }

    // Not an edit: the rest of a button somebody pressed without a connection.
    if (mutation.press) {
      const { press } = mutation;
      // Named as what it is, so that whoever may not write a rule's row does not press one either.
      if (mutation.entity !== 'automation') throw badRequest('Malformed mutation');
      finishPress(mutation.entityId, workspaceId, actorId, press, auth.tokenId ? 'system' : 'person');
      return { row: null };
    }

    if (def.readOnly && !(mutation.entity === 'notification')) throw forbidden(`${mutation.entity} is read-only`);
    if (mutation.entity === 'notification') {
      // Users may only flip read/archived state on their own notifications.
      const row = get<Row>(`SELECT user_id FROM notifications WHERE id = ?`, mutation.entityId);
      if (!row || row.user_id !== actorId) throw forbidden('Not your notification');
    }

    // A device may change only a row it may pull, and what PATCH's project guard allows.
    const entity = mutation.entity as EntityName;
    const table = def.table;
    const entityId = nowCalled(entity, mutation.entityId);
    const existing = get<Row>(`SELECT * FROM ${table} WHERE id = ?`, entityId);
    if (existing && (
      !get(`SELECT 1 FROM ${table} WHERE ${table}.id = ?3 ${workspaceClause(entity, table)} ${filterFor(entity)}`,
        workspaceId, actorId, entityId)
      || (existing.project_id && !canSeeProject(actorId, String(existing.project_id)))
    )) {
      throw notFound(`${mutation.entity} not found`);
    }
    // Taken back before this server heard of it, by a device that could not know: it is gone, as asked.
    if (!existing && mutation.op === 'delete') return { row: null };

    const hlc = serverClock.admit(mutation.hlc, STAMP_LEEWAY);
    if (!hlc) throw badRequest('Malformed hlc');

    // A program that syncs is one, whatever it says it did: its own door, with the button's name beside it.
    const { cause: own, pressedOn } = pressed(mutation, workspaceId, actorId);
    const through = auth.tokenId ? { cause: { ...own, door: 'api' as const } } : own ? { cause: own } : {};
    if (own?.door === 'button') {
      const [task, into] = entity === 'task' ? [mutation.entityId, mutation.patch?.project_id] : [mutation.patch?.task_id];
      pressBegins(String(own.ref), task, actorId, awaited(mutation), into);
    }

    const { written: { row, forced, created }, short } = filed(entity, existing, { ...mutation.patch }, (patch) => writeEntity(entity, entityId, patch, {
      workspaceId,
      actorId,
      hlc,
      op: mutation.op === 'delete' ? 'delete' : 'upsert',
      origin: clientId,
      queued: true,
      ...(pressedOn ? { pressedOn } : {}),
      ...through,
    }));

    // What the server settled goes back as it is, past `serializeFor` — so a
    // secret minted on create is taken out here, or the device that made a
    // webhook keeps its signing key with the row.
    for (const field of def.secret ?? []) delete forced[field];
    return {
      row: Object.keys(forced).length ? { id: row.id, ...forced, seq: row.seq, updated_at: row.updated_at } : null,
      created, ...(short ? { short } : {}),
    };
  });
}

/**
 * Write it, and do not lose a new task over the column it was written into.
 *
 * On a train somebody writes two hours of notes into *In Progress*, and
 * meanwhile the column has begun to ask for somebody on the task, or to be
 * the administrators' to fill. Refused, the task and every comment on it were
 * gone from the device but for a line in the list of refused changes. A move
 * that is refused leaves the task where it was. A new one has nowhere to be
 * left, so it goes where new tasks start, and the device is told that the
 * column is the one thing it did not get.
 */
function filed(
  entity: EntityName, existing: Row | undefined, patch: Record<string, unknown>, write: (patch: Record<string, unknown>) => WriteResult,
): { written: WriteResult; short?: HttpError } {
  if (entity !== 'task' || existing || !patch.state_id) return { written: write(patch) };
  try {
    return { written: savepoint(() => write(patch)) };
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    const { state_id: _column, ...rest } = patch;
    try {
      const written = savepoint(() => write(rest));
      return { written, short: new HttpError(409, `${error.message}, so the task was filed where new tasks start`, 'filed_at_start') };
    } catch {
      // It was not about the column, or there is no other one for it either.
      throw error;
    }
  }
}
