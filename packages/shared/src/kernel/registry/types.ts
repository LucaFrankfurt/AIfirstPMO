import type { Filters, ID, ISODate, Priority, Recipient, RelationKind, StateGroup, WorkspaceRole } from './basics.ts';
import type { EntityName } from './entities.ts';
import type { AttachmentSubject } from './attachments.ts';
import type { CrdtState } from '../../modules/pages/text-crdt.ts';
import type { HLC } from './hlc.ts';
import type { RuleChannel, RuleDefinition } from './rules.ts';
import type { Anchor, Pin } from '../../modules/pages/anchor.ts';
import type { ChannelKind, ChannelNotify, InvitePolicy } from '../../modules/chat/chat.ts';
import type { SecretAccess, SecretKind } from '../../modules/secrets/secret.ts';

export * from './basics.ts';

/* ------------------------------------------------------------------ enums */

/** The longest task title the write path stores; MCP's `create_task` cuts to it instead of refusing. */
export const TASK_TITLE_MAX = 500;

/**
 * What a page status *means*, underneath whatever it is called.
 *
 * The names are a workspace's own — "Entwurf", "Freigegeben", "v2 pending" —
 * so nothing downstream may read them. Three things do need to know more than
 * the order: the export marker (anything not `final` says so when it leaves),
 * the tidy screen's finding (a `review` nobody finished), and a new page's
 * default (the first `draft`). `group_key` on a task state is the same device
 * for the same reason, and this is deliberately its smaller cousin: four
 * kinds, not five, because a wiki page is not a workflow.
 *
 * `superseded` is the fourth, and the one a page reaches by being *replaced*
 * rather than by being finished. It exists because the only other way to say
 * "this is history now" was to archive the page — which takes it out of every
 * list, so the reader following an old link finds nothing where they should
 * have found "read this one instead". The first real wiki on an instance kept
 * a hand-written list of pages to "mark as history" for exactly that reason.
 */
export const PAGE_STATUS_KINDS = ['draft', 'review', 'final', 'superseded'] as const;
export type PageStatusKind = (typeof PAGE_STATUS_KINDS)[number];

/**
 * A state group that means the work has stopped, one way or the other.
 *
 * Here beside the groups rather than in `work/risk.ts`, where it was written
 * first, because it is a fact about the groups and two capabilities ask it:
 * what is at risk, and how much of a product's work is done. Asked from
 * `work`, the roadmap made `products` lean on `work` — which stopped `work`
 * from ever showing which product a task is part of, since that would have been
 * a circle. `CLAUDE.md` says to move the shared thing down; this is it.
 */
export const DONE_GROUPS: readonly StateGroup[] = ['completed', 'cancelled'];

export const isDoneGroup = (group: string | null | undefined): boolean =>
  DONE_GROUPS.includes(group as StateGroup);

export const PROJECT_ROLES = ['lead', 'member', 'viewer'] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];

export const LAYOUTS = ['list', 'board', 'calendar', 'table', 'gantt'] as const;
export type Layout = (typeof LAYOUTS)[number];

export const PROJECT_STATUS = ['planned', 'in_progress', 'paused', 'completed', 'cancelled'] as const;
export type ProjectStatus = (typeof PROJECT_STATUS)[number];

/**
 * What a custom field holds. Deliberately short: every kind here is one input
 * a person already knows how to use, and each has an obvious empty value. A
 * formula or a rollup is a different feature wearing the same word.
 */
export const FIELD_KINDS = ['text', 'long_text', 'number', 'select', 'multi_select', 'date', 'checkbox', 'url', 'person'] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

/* ----------------------------------------------------------------- budgets */

/**
 * What a planned cost *is*, in the words a finance report uses.
 *
 * Deliberately a fixed list rather than free text: the whole point of a
 * category is that two people writing down the same cost pick the same word,
 * and a text box guarantees they will not — "AWS", "aws", "Cloud" and
 * "Infrastruktur" are four rows in every chart that groups by it.
 *
 * `contingency` is here because a budget without one is a budget that will be
 * wrong, and a PMO that hides its buffer inside the other lines cannot answer
 * how much of it is left.
 */
export const COST_CATEGORIES = [
  'infrastructure', 'investment', 'people', 'licences', 'services',
  'travel', 'training', 'contingency', 'other',
] as const;
export type CostCategory = (typeof COST_CATEGORIES)[number];

/**
 * Money spent to run, or money spent to build.
 *
 * The one accounting distinction that changes who has to approve a line and
 * which report it lands in, so it is a field rather than something inferred
 * from the category — a server is infrastructure whether it is rented by the
 * month or bought outright, and only the team knows which they did.
 */
export const COST_KINDS = ['opex', 'capex'] as const;
export type CostKind = (typeof COST_KINDS)[number];

/**
 * How often a planned cost repeats inside its window.
 *
 * `once` is an amount; everything else is an amount *per period*, expanded
 * across the line's window when the plan is added up. This is what makes a
 * monthly hosting bill one row instead of twelve, and it is why the forecast
 * can say what is still to come rather than only what a spreadsheet totalled.
 */
export const COST_RECURRENCES = ['once', 'monthly', 'quarterly', 'yearly'] as const;
export type CostRecurrence = (typeof COST_RECURRENCES)[number];

/**
 * How sure the plan is that this money will be spent.
 *
 * A forecast that treats a signed contract and somebody's guess as the same
 * number is not a forecast. Committed is contracted; likely is expected and
 * unsigned; possible is on the list because leaving it off would be worse.
 * Nothing here is weighted automatically — a scenario decides what to do with
 * the three, because how much of a maybe to carry is a judgement, not a fact.
 */
export const COST_CONFIDENCE = ['committed', 'likely', 'possible'] as const;
export type CostConfidence = (typeof COST_CONFIDENCE)[number];

/**
 * How far real money has got.
 *
 * `committed` is the one people forget and the one that ruins a month: a
 * purchase order raised against next quarter's budget is money that is already
 * gone, and a report that counts only paid invoices says a budget is healthy
 * right up until the invoices arrive.
 */
export const SPEND_STAGES = ['committed', 'invoiced', 'paid'] as const;
export type SpendStage = (typeof SPEND_STAGES)[number];

export const BUDGET_STATUS = ['draft', 'active', 'closed'] as const;
export type BudgetStatus = (typeof BUDGET_STATUS)[number];

/* ---------------------------------------------------------------- products */

/**
 * What a product is: one thing, or several sold as one.
 *
 * A package is a product rather than a table of its own, and that is the whole
 * design. It has an owner, a price, capabilities, costs and a break-even
 * exactly as a single product does, so every screen, every total and every
 * tool works on it without knowing which it is holding — and the one thing
 * that *is* different, the parts it contains, is a list of rows hanging off it
 * the way a budget's lines hang off the budget.
 *
 * The alternative was a `bundles` table with a price, a list of members and a
 * second set of everything. That is the shape where the catalogue total counts
 * a package and its parts twice, and where somebody has to remember which of
 * the two reports is the one that does not.
 */
export const PRODUCT_KINDS = ['single', 'bundle', 'topic'] as const;
export type ProductKind = (typeof PRODUCT_KINDS)[number];

/**
 * The kinds that are *sold*: everything the catalogue's arithmetic is about.
 *
 * `topic` is the third kind and the one that is not. A topic is something on
 * the roadmap that is not a product — a feature, an initiative, "domain
 * purchase through us" — which may become one later. It is a row of `products`
 * rather than a table of its own for the reason a package is: turning one into
 * a product is then a change of `kind`, and its id, its rung, its target, its
 * linked work and its files are simply still there. A second table would have
 * made that a copy, with every link re-made under a new id — and links have
 * derived ids, so a phone that was away would write the old one back.
 *
 * What it costs is a rule the catalogue keeps in exactly one place:
 * `catalogue()` reads only these kinds, so no price list, total, break-even or
 * simulation ever counts a topic. The pickers that offer products to a package,
 * a campaign or a scenario read this list too, and the write path refuses a
 * price, a cost, a person or a part on a topic outright — so a topic cannot
 * quietly grow a commercial half that no screen shows.
 */
export const CATALOGUE_KINDS = ['single', 'bundle'] as const satisfies readonly ProductKind[];

/** Whether a row of `products` is a roadmap topic rather than something sold. */
export const isTopic = (product: { kind?: string | null }): boolean => product.kind === 'topic';

/**
 * Where a product is in its life.
 *
 * Three, and the third is the one people forget. `retired` is not `deleted`: a
 * product that is no longer sold was still sold, its costs were still real, and
 * a catalogue that loses it loses every figure that referred to it. So it stops
 * appearing in what is on offer and keeps appearing in what happened.
 */
export const PRODUCT_STATUS = ['draft', 'active', 'retired'] as const;
export type ProductStatus = (typeof PRODUCT_STATUS)[number];

/**
 * How far a product has come, as one ladder the people building it and the
 * people selling it both read.
 *
 * Ordered, and the order is the point: "is it at least a pilot" is the question
 * sales asks before a demo, and an unordered list of words cannot answer it.
 * The rungs are the ones a conversation between the two actually uses —
 * *it works, but only for us* (`internal`) and *we can put it in front of a
 * customer, with someone beside it* (`pilot`) are the two that were missing
 * from every status field this replaced, and they are where the arguments are.
 *
 * Not `PRODUCT_STATUS` again, and the difference is deliberate. `status` says
 * whether the catalogue *offers* it — a commercial decision; `stage` says how
 * ready it *is* — a fact about the work. They are allowed to disagree, and when
 * they do the roadmap says so (`roadmapSignals`) rather than letting one of
 * them silently win: a product on offer that is still being built is exactly
 * the thing the roadmap exists to make visible.
 *
 * There is no `retired` rung. A product nobody sells any more is
 * `status: retired`, and keeping that in one field is what stops the two from
 * contradicting each other about the one fact they share.
 */
export const PRODUCT_STAGES = ['idea', 'planned', 'building', 'internal', 'pilot', 'available', 'sunset'] as const;
export type ProductStage = (typeof PRODUCT_STAGES)[number];

/**
 * What work a product can be linked to.
 *
 * Every one of these is a subject `canSeeSubject` on the server already
 * answers for, which is the whole reason the list is this one: a link has no
 * visibility of its own — it is whatever it points at — and a kind with no
 * existing rule would need a new one written, which is how the two
 * disclosures recorded beside `ATTACHMENT_SUBJECTS` came about.
 */
export const PRODUCT_LINK_KINDS = ['project', 'module', 'cycle', 'task', 'page'] as const;
export type ProductLinkKind = (typeof PRODUCT_LINK_KINDS)[number];

/**
 * Why a product or a topic was taken off the roadmap.
 *
 * Off the roadmap is not off the catalogue, and that is why this is not
 * `archived` or `status: retired` again. A product that is *done* — available,
 * nothing more planned — is still sold: archiving it would take it out of the
 * price list, retiring it would say nobody sells it, and both would be wrong.
 * What is true is that the roadmap, which is about what is coming, has nothing
 * left to say about it. The same for a topic somebody decided not to do.
 *
 * A reason rather than a flag, because the first question about a product that
 * is not on the roadmap is why, and "done" and "out of scope" send a
 * salesperson in opposite directions. `other` takes a note; every reason may.
 */
export const ROADMAP_HIDE_REASONS = ['done', 'out_of_scope', 'on_hold', 'other'] as const;
export type RoadmapHideReason = (typeof ROADMAP_HIDE_REASONS)[number];

/**
 * What a price *is*, when a product has several.
 *
 * Almost every product has more than one, and a model with a single `price`
 * column forces the other three into a note nobody can compute with: the
 * published one, the one for ten seats or more, the one a reseller pays, and
 * the one an internal department is charged. Naming them is what lets
 * `priceFor` pick the right one rather than the first one.
 *
 * `internal` is here because a transfer price is not a discount — it never
 * appears in revenue — and treating it as one is how an internal cross-charge
 * ends up in a sales forecast.
 */
export const PRICE_KINDS = ['list', 'volume', 'partner', 'internal'] as const;
export type PriceKind = (typeof PRICE_KINDS)[number];

/**
 * What a cost varies with. The one distinction a break-even is made of.
 *
 * Three, and they are not a taxonomy of cost *types* — `CostCategory` already
 * is that, and this reuses it. This is about behaviour, which is the only
 * property that changes the arithmetic:
 *
 * - `period` is incurred as long as the product exists: a platform licence,
 *   the tooling, somebody's retainer. It is charged per month of the horizon.
 * - `delivery` is incurred each time the product is delivered: the room, the
 *   catering, an external speaker's day fee. It is charged per delivery,
 *   whether one person attends or twelve.
 * - `unit` is incurred per unit sold: the printed handbook, the payment fee,
 *   the licence passed through. It is the only one that comes off the price.
 *
 * Fixed and variable is the split every break-even formula needs, and `period`
 * and `delivery` are both fixed — separated because a seminar run four times a
 * year and a seminar run monthly have the same room hire per run and very
 * different room hire per year, and one number cannot say both.
 *
 * **On a subscription a `unit` cost recurs.** `simulate` charges it for every
 * *active* customer every month, beside the price and over the same period, so
 * a euro of hosting per customer per month is `unit` and not `period`. This is
 * written here because the distinction that matters is whether a cost grows
 * with the number of customers, and the labels used to lead with how often it
 * is billed instead: somebody costing a website at "1 € per customer per
 * month" read *Every month*, picked `period`, and the catalogue answered a 100%
 * contribution and twelve euros of cost a year where the truth was 96% and 780.
 * The screens now say it; so does the type it is a fact about.
 */
export const COST_BASIS = ['period', 'delivery', 'unit'] as const;
export type CostBasis = (typeof COST_BASIS)[number];

/**
 * What a promotion does to a price.
 *
 * Three ways of saying it, because people mean three different things and
 * converting between them at entry loses the intent: "20% off" stays 20% when
 * the list price changes, "€200 off" does not, and "€990 for the summer" is
 * neither — it is a price, and it is the one a campaign is actually written
 * around.
 */
export const PROMOTION_KINDS = ['percent', 'amount', 'price'] as const;
export type PromotionKind = (typeof PROMOTION_KINDS)[number];

/**
 * Whether a promotion counts.
 *
 * Deliberately not a phase: `upcoming`, `running` and `ended` are facts about
 * today and the dates, so `promotionPhase` derives them and nothing stores a
 * value that is wrong by the next morning. What cannot be derived is whether
 * anybody has agreed to run it, which is what this says.
 */
export const PROMOTION_STATUS = ['draft', 'live', 'cancelled'] as const;
export type PromotionStatus = (typeof PROMOTION_STATUS)[number];

/**
 * What happens at the end of a term.
 *
 * The field that separates a subscription from a sale, and the one the whole
 * of `Kundenbindung` — retention — rests on: a product that does not renew has
 * no churn to speak of and no lifetime value beyond its term, and showing one
 * for it would be inventing a number.
 */
export const RENEWALS = ['none', 'manual', 'auto'] as const;
export type Renewal = (typeof RENEWALS)[number];

/* --------------------------------------------------------------------- KPI */

/**
 * How a measurement is rendered, and nothing else.
 *
 * Deliberately about *shape* rather than about meaning: `percent` puts a sign
 * after it, `duration` reads minutes as hours and minutes, `number` takes
 * whatever word the KPI supplies in `unit_label`. There is no `currency`
 * member, because money already has a system in here — an amount, a code, and
 * one currency per container — and a second half-built one whose totals cannot
 * be added to the first is worse than sending somebody to a budget.
 */
export const MEASURE_UNITS = ['number', 'percent', 'duration', 'score'] as const;
export type MeasureUnit = (typeof MEASURE_UNITS)[number];

/**
 * Which way is better.
 *
 * Two members and not three. A KPI that has to land inside a band — a stock
 * level, a response time with a floor as well as a ceiling — needs a second
 * bound on every target, and every screen would then carry a second figure for
 * the sake of a case that is rare here. `range` is written down as a limit
 * rather than half-built; see `docs/kpi.md`.
 */
export const MEASURE_DIRECTIONS = ['up', 'down'] as const;
export type MeasureDirection = (typeof MEASURE_DIRECTIONS)[number];

/**
 * How often somebody has undertaken to measure it.
 *
 * This exists to make staleness answerable. A KPI is the one kind of figure
 * that looks equally confident whether it was taken this morning or in March,
 * and "we are at 94%" from a reading nobody has refreshed in two quarters is
 * not a fact about today. Without a stated cadence there is no honest way to
 * say so, so every KPI carries one.
 */
export const MEASURE_CADENCES = ['daily', 'weekly', 'monthly', 'quarterly'] as const;
export type MeasureCadence = (typeof MEASURE_CADENCES)[number];

/**
 * Where a KPI stands, under one rule used everywhere.
 *
 * Listed worst first, which is also the order the index sorts by and the order
 * a summary row reads in. The three that are not judgements sit in the middle
 * rather than at either end: `no_data`, `no_target` and `stale` are the states
 * a dashboard usually paints green by omission, and none of them is a crisis or
 * a success — nobody has measured it, nobody has said what it should be, or the
 * last measurement is too old to stand for today.
 */
export const MEASURE_HEALTH = ['off_track', 'at_risk', 'stale', 'no_target', 'no_data', 'on_track'] as const;
export type MeasureHealth = (typeof MEASURE_HEALTH)[number];

/**
 * A number somebody has undertaken to watch.
 *
 * Scoped exactly as a budget, a cycle and a module are, so `coversProject`
 * answers for this too. What it is *not* is a query over Kolibri's own rows:
 * the numbers a PMO actually reports on — uptime, churn, NPS, headcount, lead
 * time out of a system that is not this one — are typed in or posted over MCP,
 * and a KPI feature that could only measure what happened to be in this
 * database would cover almost none of them. So a KPI is a definition, and the
 * measurements are rows against it: the same shape as a budget, where the plan
 * and what actually happened are two lists that get compared.
 */
export interface Kpi extends Base {
  workspace_id: ID;
  /** The project that owns it, or null when it is shared. See `coversProject`. */
  project_id: ID | null;
  /** The projects it covers. Empty means *every* project, not none. */
  projects: ID[];
  name: string;
  description: string | null;
  unit: MeasureUnit;
  /** The word after the figure when `unit` is `number`. "Tickets", "customers". */
  unit_label: string | null;
  /**
   * Where the decimal point goes, for every value on this KPI and its targets.
   *
   * Values are integers scaled by `10 ** decimals`, for the reason money is:
   * 99.95 stored as a float and summed twice is not 99.95, and these figures
   * get averaged and compared against a target. `parseMeasure` and
   * `formatMeasure` are the only two places a decimal point exists.
   */
  decimals: number;
  direction: MeasureDirection;
  /**
   * Where it stood before anybody started, if that is known.
   *
   * Null is honest and common — most KPIs are defined halfway through. Progress
   * then runs from the first reading instead, and the screens say which.
   */
  baseline: number | null;
  cadence: MeasureCadence;
  owner_id: ID | null;
  archived: number;
  sort_order: string;
}

/**
 * What it has to reach, and by when.
 *
 * Its own row rather than a field on the KPI because a target is rarely one
 * number: "85% by June, 90% by December" is the ordinary case, and a single
 * column would make the June figure unrecoverable the moment somebody typed
 * the December one.
 *
 * `module_id` is the milestone link, and it is a link rather than a copied
 * date on purpose: a target tied to a milestone *moves with it*. A milestone
 * that slips a month drags its targets along, because the sentence was never
 * "90% by 30 June" — it was "90% by the time we ship".
 */
export interface KpiTarget extends Base {
  workspace_id: ID;
  kpi_id: ID;
  /** The milestone this is due by. When set, its date wins over `due_on`. */
  module_id: ID | null;
  due_on: ISODate | null;
  value: number;
  note: string | null;
  sort_order: string;
}

/** One measurement. `source` is where the number came from, and saying so is the point. */
export interface KpiReading extends Base {
  workspace_id: ID;
  kpi_id: ID;
  measured_on: ISODate;
  value: number;
  source: string | null;
  note: string | null;
}

/* --------------------------------------------------------------- decisions */

/**
 * How many options one person may hold.
 *
 * Two, and deliberately no third. Ranked and weighted ballots — order your
 * five, spend ten points across them — answer a different question and need a
 * different count, a different bar and a different explanation of who won; see
 * `TODO.md`. A vote nobody can read the result of is worse than no vote.
 */
export const DECISION_MODES = ['single', 'multiple'] as const;
export type DecisionMode = (typeof DECISION_MODES)[number];

/**
 * Whether it is known who voted how.
 *
 * `open` is the default because it is the honest one for a team decision: a
 * vote you have to defend is a vote worth having, and the trail is what makes
 * a decision reviewable six months later.
 *
 * `anonymous` is not the same feature with a checkbox. It is a promise about
 * where the rows go: a secret ballot's votes are not sent to anybody's device
 * but the voter's own, so the count comes off the server's counters and no
 * client can reconstruct who chose what. Drawn at the pull, exactly where
 * `rate` draws its line — hiding a column on the screen would leave the answer
 * sitting in IndexedDB.
 */
export const DECISION_VISIBILITY = ['open', 'anonymous'] as const;
export type DecisionVisibility = (typeof DECISION_VISIBILITY)[number];

/** Whether it is still being taken. See `isOpen` — the deadline is the other half. */
export const DECISION_STATUS = ['open', 'closed'] as const;
export type DecisionStatus = (typeof DECISION_STATUS)[number];

/**
 * A question the team is being asked, with the options on the ballot.
 *
 * Scoped by one project rather than by the `projects` list a budget or a cycle
 * carries: a decision is taken *somewhere*, and a vote that half a workspace
 * can see and half cannot is a result nobody can quote. `project_id` null is
 * the workspace's own — the same rule a page follows, and the same clause in
 * the sync filter.
 *
 * `task_id` is the ordinary case rather than the exotic one, which is why it is
 * a column and not a link in the description: "which of these three do we do"
 * is a question about a piece of work, and a decision that cannot be reached
 * from the work is a decision nobody finds again.
 */
export interface Decision extends Base {
  workspace_id: ID;
  /** Where it is taken. Null is the whole workspace. */
  project_id: ID | null;
  /** The work it is about, if it is about one. Its project wins over `project_id`. */
  task_id: ID | null;
  question: string;
  description: string | null;
  mode: DecisionMode;
  visibility: DecisionVisibility;
  status: DecisionStatus;
  /**
   * When it stops taking votes, as epoch milliseconds. Null is "until somebody
   * closes it". Nothing runs at that moment — see `isOpen`.
   */
  closes_at: number | null;
  created_by: ID | null;
  /**
   * When the workspace was told this ballot exists, or null while it has not
   * been. Set by the write path once the question is answerable — open, and
   * with something to choose between — because a ballot announced before its
   * options arrive sends people to an empty screen. It is a *marker* rather
   * than a date anybody reads: what it prevents is a second announcement.
   */
  announced_at: number | null;
  /**
   * People with at least one live vote, maintained by the write path.
   *
   * The denominator of every share, and the one figure a secret ballot cannot
   * be counted without: a device holding only its own vote would otherwise
   * report a turnout of one. Recounted inside the transaction that changes a
   * vote, so it cannot drift from the rows it counts.
   */
  voters: number;
  sort_order: string;
}

/**
 * One thing that can be chosen.
 *
 * Its own row rather than a list on the decision, for the reason a budget line
 * is a row: two people adding two options from two devices should end up with
 * both, and a JSON array would leave whichever synced second holding the whole
 * ballot.
 */
export interface DecisionOption extends Base {
  workspace_id: ID;
  decision_id: ID;
  label: string;
  description: string | null;
  /** Live votes for it, maintained by the write path. See `Decision.voters`. */
  tally: number;
  sort_order: string;
}

/**
 * One person's vote for one option.
 *
 * A row per option rather than a list per person, so two devices ticking two
 * different options in a multiple-choice vote merge instead of one of them
 * winning the whole ballot. Its id is derived from the three ids it names —
 * see `voteId` — so the same vote cast twice is one row.
 *
 * `voter_id` is the server's to set and nobody else's: a vote a client could
 * file under another name is not a vote.
 */
export interface DecisionVote extends Base {
  workspace_id: ID;
  decision_id: ID;
  option_id: ID;
  voter_id: ID;
}

/* ---------------------------------------------------------------- meetings */

/**
 * Whether a meeting is still ahead of the people in it.
 *
 * Two, and the date is not one of them: a meeting whose hour has passed and
 * that nobody closed is not over, it is one whose minutes nobody wrote. `done`
 * is what somebody says, the way a decision's `closed` is.
 */
export const MEETING_STATUS = ['planned', 'done'] as const;
export type MeetingStatus = (typeof MEETING_STATUS)[number];

/** How often a meeting comes round. Null is once. */
export const MEETING_REPEATS = ['weekly', 'fortnightly', 'monthly'] as const;
export type MeetingRepeat = (typeof MEETING_REPEATS)[number];

/**
 * Where a point on the agenda got to.
 *
 * `deferred` is a state rather than a deletion because "we did not get to it"
 * is a fact about the meeting worth keeping — and it is the one carrying a
 * point over to the next meeting leaves behind. See `carryOver`.
 */
export const AGENDA_STATUS = ['open', 'discussed', 'deferred'] as const;
export type AgendaStatus = (typeof AGENDA_STATUS)[number];

/**
 * A meeting, and the agenda is its rows.
 *
 * Workspace-wide and for members: a meeting gathers points from several
 * projects at once, so scoping it by one of them would hide it from half the
 * room. A guest — a client, a contractor — is not in the room; see the sync
 * filter.
 */
export interface Meeting extends Base {
  workspace_id: ID;
  title: string;
  /** What it is for, if that is not obvious from the title. */
  description: string | null;
  /** When it starts, as epoch milliseconds. Null while nobody has set a time. */
  starts_at: number | null;
  /** A room, or the link to a call. */
  location: string | null;
  /** Who is expected, by user id. */
  attendees: ID[];
  status: MeetingStatus;
  /**
   * How often it comes round, or null for once. A meeting in a series that is
   * closed calls the next one, and carrying its topics forward uses the same
   * step. Added after meetings synced, so a device that had a meeting before
   * may have it without this field: read it with `?? null`.
   */
  repeats: MeetingRepeat | null;
  /**
   * The wiki page the minutes were filed as, once they have been.
   *
   * A pointer and not a copy: the minutes are an ordinary page with an
   * ordinary history, so filing them again replaces the text and keeps the
   * previous version where every other page keeps one.
   */
  minutes_page_id: ID | null;
  created_by: ID | null;
}

/**
 * One point on a meeting's agenda.
 *
 * Its own row rather than a list on the meeting, so two people adding topics
 * at once from two devices both end up on the agenda — which is the whole of
 * "everybody can bring a topic".
 *
 * `notes_body` is the notes as a text CRDT and `notes` is what it reads as,
 * the arrangement a page has with `body` and `content`: several people write
 * in the same point during the meeting, and a merge rather than a race is
 * what keeps both of their sentences.
 */
export interface AgendaItem extends Base {
  workspace_id: ID;
  meeting_id: ID;
  title: string;
  description: string | null;
  /** The projects this point is about. Any number, and none is fine. */
  projects: ID[];
  /**
   * Who is responsible for the point — presents it, owns the question, takes
   * it forward. Any number of the workspace's members, and none is fine.
   *
   * Not who brought it, which is `created_by` and a fact about the past: the
   * person who raises "the pricing page is wrong" is rarely the one who has to
   * fix it, and the agenda wants to say both.
   */
  assignees: ID[];
  status: AgendaStatus;
  notes: string | null;
  notes_body: CrdtState | null;
  /** Who brought it. The server's to set, the way a ballot's asker is. */
  created_by: ID | null;
  /** The point this one continues, when it was carried over from an earlier meeting. */
  carried_from: ID | null;
  sort_order: string;
}

/* --------------------------------------------------------------- incidents */

/**
 * Where an incident has got to.
 *
 * Two vocabularies, deliberately merged. ITIL's — new, on hold, resolved,
 * closed, cancelled — is what an auditor and a service desk speak; the
 * status-page one — investigating, identified, monitoring — is what the people
 * fighting the fire say to each other every twenty minutes, and it is the half
 * a timeline is worth reading for. One list rather than two fields, because two
 * fields that each say "where it is" disagree the first time somebody updates
 * only one of them.
 *
 * `resolved` is "the service is back"; `closed` is "and the paperwork is done"
 * — the root cause written down, the follow-ups filed. The gap between the two
 * is where post-incident reviews go to die, which is why it is a state and not
 * a checkbox. See `isActive` for which of them count as still burning.
 */
export const INCIDENT_STATUS = [
  'new', 'investigating', 'identified', 'monitoring', 'on_hold', 'resolved', 'closed', 'cancelled',
] as const;
export type IncidentStatus = (typeof INCIDENT_STATUS)[number];

/**
 * How bad it is, as a number a pager understands.
 *
 * Four rather than ServiceNow's five: its fifth, "planning", is a change
 * request wearing an incident's clothes. The order is the order of the list —
 * `p1` first — and every sort that asks "what next" reads it from here.
 */
export const INCIDENT_PRIORITIES = ['p1', 'p2', 'p3', 'p4'] as const;
export type IncidentPriority = (typeof INCIDENT_PRIORITIES)[number];

/**
 * The two questions a priority is the answer to: how many are hit, and how fast
 * it hurts. Kept beside the priority rather than instead of it — see
 * `priorityFor` for the matrix and for why it is a suggestion.
 */
export const INCIDENT_IMPACTS = ['high', 'medium', 'low'] as const;
export type IncidentImpact = (typeof INCIDENT_IMPACTS)[number];
export const INCIDENT_URGENCIES = ['high', 'medium', 'low'] as const;
export type IncidentUrgency = (typeof INCIDENT_URGENCIES)[number];

/** What broke, as a word a report can group by. `other` rather than a free field. */
export const INCIDENT_CATEGORIES = [
  'application', 'infrastructure', 'network', 'security', 'data', 'access', 'performance', 'other',
] as const;
export type IncidentCategory = (typeof INCIDENT_CATEGORIES)[number];

/**
 * How it ended, as a code a report can count.
 *
 * A workaround and a fix are different promises about next week, and the
 * difference is the one thing a monthly review of incidents is asking: how
 * many of these will come back.
 */
export const INCIDENT_RESOLUTIONS = [
  'fixed', 'workaround', 'rolled_back', 'third_party', 'not_reproducible', 'duplicate', 'other',
] as const;
export type IncidentResolution = (typeof INCIDENT_RESOLUTIONS)[number];

/** How much an application matters when it is down. Orders the dropdown; suggests nothing on its own. */
export const APPLICATION_CRITICALITY = ['critical', 'high', 'medium', 'low'] as const;
export type ApplicationCriticality = (typeof APPLICATION_CRITICALITY)[number];

/**
 * Something that can break: an application, a service, a system people use.
 *
 * Its own short list rather than the infrastructure register's components,
 * because the two answer different questions — the register says what runs
 * where and what it costs, this says what the people affected would call the
 * thing that stopped working. `component_id` is the bridge for a workspace
 * that keeps both: the CRM here, the three servers it runs on there.
 */
export interface Application extends Base {
  workspace_id: ID;
  name: string;
  description: string | null;
  owner_id: ID | null;
  criticality: ApplicationCriticality;
  /** The register's row for it, where the infrastructure register is in use. */
  component_id: ID | null;
  archived: number;
  sort_order: string;
}

/**
 * Something that stopped working, and what was done about it.
 *
 * `number` and `identifier` are the server's: `INC-1`, `INC-2`, counted per
 * workspace by the write path, never reused — a tombstoned incident keeps its
 * number, because a number somebody quoted in an email has to keep meaning the
 * one thing.
 *
 * The three times are three different facts, and conflating any two of them
 * is how a report ends up flattering itself: `started_at` is when people were
 * first hurt, `detected_at` when somebody here noticed, `ended_at` when the
 * hurting stopped. `resolved_at` and `closed_at` are not times anybody types —
 * they are the moments the status said so, stamped by the write path.
 */
export interface Incident extends Base {
  workspace_id: ID;
  number: number;
  identifier: string;
  summary: string;
  description: string | null;
  status: IncidentStatus;
  priority: IncidentPriority;
  impact: IncidentImpact;
  urgency: IncidentUrgency;
  category: IncidentCategory;
  /** A major incident: its own call, its own communication, its own review. */
  major: number;
  /** Application ids, from the workspace's list. Missing on rows a device synced before it existed. */
  applications: ID[];
  /** Who runs it. One person, on purpose — see `docs/incidents.md`. */
  manager_id: ID | null;
  /** Who is working on it. */
  responders: ID[];
  /** Who reported it, as they would be named: a person, a customer, a monitor. */
  reported_by: string | null;
  started_at: number | null;
  detected_at: number | null;
  ended_at: number | null;
  resolved_at: number | null;
  closed_at: number | null;
  /** In minor units of `currency`. Null is "nobody has costed it", which is not zero. */
  financial_impact: Minor | null;
  currency: string;
  /** People or customers affected, where somebody has counted. */
  affected_users: number | null;
  resolution_code: IncidentResolution | null;
  resolution: string | null;
  root_cause: string | null;
  /** Linked pages: the runbook, the knowledge-base article, the post-incident review. */
  pages: ID[];
  /** Linked tasks: the follow-ups that stop it happening again. */
  tasks: ID[];
  created_by: ID | null;
  /** When the workspace was told about a P1. A marker, like a ballot's — see `notifications/effects.ts`. */
  announced_at: number | null;
}

/**
 * What a line on an incident's timeline is.
 *
 * `update` is said to whoever is waiting — what is known, what is next.
 * `note` is said among the people working it. `change` is written by the
 * server when the status, the priority or the manager moved, so the timeline
 * is complete without anybody having to remember to say so.
 */
export const INCIDENT_UPDATE_KINDS = ['update', 'note', 'change'] as const;
export type IncidentUpdateKind = (typeof INCIDENT_UPDATE_KINDS)[number];

/**
 * One line on an incident's timeline.
 *
 * Its own row rather than a list on the incident, for the reason an agenda
 * point is a row: three people write updates during the same outage, from
 * three devices, and a JSON array would keep whichever synced last.
 *
 * `occurred_at` is when it happened rather than when it was typed, so a
 * timeline can be put together afterwards — "14:02, the alerts fired" written
 * at five o'clock is still a line at 14:02. A `change` row says what moved in
 * `field`, `old_value` and `new_value` rather than in a sentence, so every
 * device reads it in its own language.
 */
export interface IncidentUpdate extends Base {
  workspace_id: ID;
  incident_id: ID;
  kind: IncidentUpdateKind;
  body: string | null;
  occurred_at: number;
  field: string | null;
  old_value: string | null;
  new_value: string | null;
  /** Who wrote it. The server's, as a ballot's asker is. */
  author_id: ID | null;
}

/**
 * What an hour is worth, in the two senses a team needs at once.
 *
 * `cost` is what the hour costs the organisation; `billable` is what it is
 * charged at. Both, rather than one, because the interesting figure is the
 * difference and a single rate cannot produce it — and because a team that
 * bills nobody still wants to know what a project cost, while an agency needs
 * both columns on the same screen.
 */
export const RATE_KINDS = ['cost', 'billable'] as const;
export type RateKind = (typeof RATE_KINDS)[number];

/* ------------------------------------------------------------- landscape */

/** What sort of thing you buy from somebody. Only affects grouping and an icon. */
export const VENDOR_KINDS = ['cloud', 'saas', 'hosting', 'licence', 'service', 'other'] as const;
export type VendorKind = (typeof VENDOR_KINDS)[number];

/**
 * What a component *is*.
 *
 * `server` and `instance` are both here and both needed: a machine is a thing
 * you pay for and a thing that holds other things, and an instance running on
 * it is a thing you can move somewhere else without touching the machine. The
 * nesting is `parent_id`, so a cluster holding nodes holding databases is the
 * same shape as a project holding projects.
 */
export const COMPONENT_KINDS = [
  'server', 'instance', 'database', 'saas', 'service', 'storage', 'network', 'endpoint', 'other',
] as const;
export type ComponentKind = (typeof COMPONENT_KINDS)[number];

export const ENVIRONMENTS = ['production', 'staging', 'development', 'shared'] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

/**
 * Where a component is in its life.
 *
 * A label rather than the mechanism: which components make up the landscape on
 * a given day is decided by `live_from` and `live_until`, not by this. See
 * `livenessOn` — the two agree for anything with dates on it, and this is what
 * answers when the dates are missing.
 */
export const LIFECYCLES = ['planned', 'live', 'retiring', 'retired'] as const;
export type Lifecycle = (typeof LIFECYCLES)[number];

/** How far a documented step between two landscapes has got. */
export const MOVE_STATUS = ['proposed', 'agreed', 'in_progress', 'done', 'abandoned'] as const;
export type MoveStatus = (typeof MOVE_STATUS)[number];

/* ------------------------------------------------- templates + automation */

/** What a template is for. Only affects the icon and how it is grouped. */
export const TEMPLATE_KINDS = ['feedback', 'review', 'task', 'bug', 'checklist'] as const;
export type TemplateKind = (typeof TEMPLATE_KINDS)[number];

export const AUTOMATION_TRIGGERS = [
  'state_entered', 'state_group_entered', 'task_created',
  /** A number of days before the due date — the one trigger a clock fires. */
  'due_in',
  /** Somebody edited a page's body. */
  'page_changed',
  /** Somebody commented on a task. */
  'comment_added',
] as const;

/** What a rule does when it fires. */
export const AUTOMATION_ACTIONS = ['file_template', 'set_fields'] as const;
export type AutomationAction = (typeof AUTOMATION_ACTIONS)[number];
export type AutomationTriggerKind = (typeof AUTOMATION_TRIGGERS)[number];

/** One task with everybody on it, or one task each. */
export const FAN_OUT = ['single', 'each'] as const;
export type FanOut = (typeof FAN_OUT)[number];

/* -------------------------------------------------------------- base rows */

export interface Base {
  id: ID;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
  /** Server-assigned, workspace-monotonic sync cursor. */
  seq: number;
}

export interface User extends Base {
  name: string;
  email: string;
  avatar_url: string | null;
  timezone: string | null;
  /** Interface and email language, e.g. `en` or `de`. Empty means "ask the browser". */
  locale: string | null;
  bio: string | null;
  /** `off` | `daily` | `weekly` — how often the inbox is summarised by email. */
  digest: string;
}

export interface Member extends Base {
  workspace_id: ID;
  user_id: ID;
  role: WorkspaceRole;
}

/**
 * What a workspace has switched on.
 *
 * Off by default, all of it. A feature that is on for everybody until they
 * find the switch is a feature that has already cluttered the screen of every
 * team that did not want it — and the ones who do want it are the ones who
 * will go looking.
 */
export interface WorkspaceFeatures {
  /**
   * A place to keep credentials that is not a page and not a chat message.
   *
   * Off by default, and for a reason the other flags do not have: switching it
   * on is a promise about where the team's keys live, and a half-adopted vault
   * — three secrets in it and eleven still pasted into the handbook — is worse
   * than none, because it makes people believe the handbook has been cleaned
   * up. Turn it on when somebody has decided to move them.
   */
  secrets?: boolean;
  /**
   * Logging time on a task, the timer, and the totals that come with them.
   *
   * Off by default because estimates here are in points: until an estimate
   * carries a unit, "spent versus estimated" cannot be shown, and a team that
   * turns this on gets a number they cannot compare to anything. The data and
   * the API stay whatever the switch says — turning it off hides the feature,
   * it does not throw anything away.
   */
  time?: boolean;
  /**
   * Asking a model to review a task before anybody else has to read it.
   *
   * Two switches guard this rather than one, because it is the only feature
   * that sends a workspace's own words to somebody else's computer: the
   * operator supplies a key in the environment, and a workspace admin turns it
   * on here. Either one off means no button and no request.
   */
  ai?: boolean;
  /**
   * Budgets: what things cost, what was planned, and what has actually gone.
   *
   * Off by default like the rest, and for a reason of its own: money is the
   * one thing in here that everybody in a workspace can see the moment it
   * exists, and a team that has not decided to track it should not find a
   * half-filled budget screen in their sidebar. Switching it off hides the
   * screens and makes MCP refuse to write; the rows are untouched, so a
   * workspace that turns it back on finds its figures where it left them.
   */
  budget?: boolean;
  /**
   * The estate: vendors, what runs where, and the moves between one shape of it
   * and the next.
   *
   * Off by default like the rest. Independent of `budget` on purpose — an
   * estate is worth writing down whether or not anybody is costing it — and
   * the two only meet when both are on, where a component names the plan line
   * it is charged to.
   */
  infrastructure?: boolean;
  /**
   * KPIs: numbers somebody has undertaken to watch, and what they have to reach.
   *
   * Off by default like the rest. Independent of `budget` and `infrastructure`
   * — a team measuring lead time is not thereby costing servers — and the only
   * thing it borrows from elsewhere is the milestone: a target can be due by a
   * module, which every workspace already has.
   */
  kpi?: boolean;
  /**
   * Decisions: a question with options on it, and who picked what.
   *
   * Off by default like the rest. Worth its own switch rather than being always
   * on, because a vote is a social instrument before it is a feature: a team
   * that has not decided *how* it decides will use it to avoid a conversation,
   * and the screens are then a record of an argument nobody had. Switching it
   * off hides them and makes MCP refuse; the rows are untouched, so a workspace
   * that turns it back on finds its ballots where it left them.
   */
  decisions?: boolean;
  /**
   * Meetings: an agenda everybody can add to, notes written together, and the
   * tasks that come out of it.
   *
   * Off by default like the rest, though it is the least contentious switch
   * here: a workspace that already runs its meetings somewhere else should not
   * find a second, empty agenda in its sidebar. Switching it off hides the
   * screens and makes MCP refuse; the rows are untouched.
   */
  meetings?: boolean;
  /**
   * Incidents: what stopped working, who is running it, what it cost, and what
   * was done so it does not happen again.
   *
   * Off by default like the rest, because a workspace that runs no service has
   * nothing to page anybody about, and an empty incident screen in its sidebar
   * reads as a promise of an on-call rota it has not got. Switching it off
   * hides the screens and makes MCP refuse; the rows are untouched.
   */
  incidents?: boolean;
  /**
   * The catalogue: products, packages, campaigns, what they cost and what they
   * earn.
   *
   * Off by default like the rest, and independent of `budget` on purpose. The
   * two look adjacent and ask opposite questions: a budget is money the
   * organisation has decided to spend, a product is money it hopes to take in,
   * and a team modelling what it sells is not thereby tracking what it spends.
   * Where both are on they meet in one word — `CostCategory`, which a product
   * cost and a budget line share — so the two can be read side by side.
   *
   * Switching it off hides the screens and makes MCP refuse; the rows are
   * untouched, so a workspace that turns it back on finds its prices where it
   * left them.
   */
  products?: boolean;
  /**
   * Connected mailboxes: shared inboxes, searchable from one place and from an
   * assistant.
   *
   * Off by default, and this is the switch with the most behind it. Turning it
   * on means this instance holds a credential to somebody else's mail server
   * and a copy of what is in it — which is a decision about the company rather
   * than about a screen, and the only feature here where switching it off is
   * not enough to undo it. So the switch hides the screens and makes MCP refuse
   * to read, and the mailbox settings screen says in as many words that
   * disconnecting a mailbox is what removes the messages.
   */
  mail?: boolean;
  /**
   * Chat widgets on other websites, and the inbox the team answers them from.
   *
   * Off by default, and for a reason of its own: switching it on is the first
   * time people outside the workspace can write to it live. Switching it off
   * hides the screens and closes the widgets — an embedded button that opens
   * onto nobody is worse than no button — and the conversations stay.
   */
  support?: boolean;
  /**
   * Dedicated QA / UAT testing workflow: plain-language test briefs,
   * structured test rounds, and GitHub PR / CI / preview badges.
   */
  testing?: boolean;
}

export interface Workspace {
  id: ID;
  name: string;
  slug: string;
  logo_url: string | null;
  created_at: number;
  features?: WorkspaceFeatures;
}

export interface Team extends Base {
  workspace_id: ID;
  name: string;
  key: string;
  description: string | null;
  icon: string | null;
  color: string | null;
  archived: number;
}

export interface TeamMember extends Base {
  workspace_id: ID;
  team_id: ID;
  user_id: ID;
  role: string;
}

export interface Project extends Base {
  workspace_id: ID;
  team_id: ID | null;
  /** The project this one sits under. Nesting is for reading, not for access. */
  parent_id: ID | null;
  name: string;
  key: string;
  description: string | null;
  icon: string | null;
  color: string | null;
  lead_id: ID | null;
  start_date: ISODate | null;
  target_date: ISODate | null;
  status: ProjectStatus;
  visibility: 'public' | 'private';
  /**
   * A project that only holds other projects.
   *
   * A flag rather than a separate "folder" entity, because a folder would need
   * its own sync, permissions, trash, REST and MCP surface — and would make
   * every tree in the app ask whether a parent is a folder or a project. A
   * container is an ordinary project that has said it has no work of its own,
   * so it keeps all of that for free and can be turned back at any time.
   */
  is_container: number;
  archived: number;
  default_state_id: ID | null;
  /**
   * The saved view this project opens on. On the project rather than a flag on
   * the view, so that two people pinning two different views merge into one
   * answer instead of two rows both claiming to be the default.
   */
  default_view_id: ID | null;
  /**
   * Where work moved in from another project lands. Null: the column that
   * means the same as the one it left, which is right for a hand-over between
   * two teams and wrong for an accepted idea that was "in review" as an idea.
   * For the task that is moved, not for its sub-tasks: see `landingState`.
   */
  arrival_state_id?: ID | null;
  /** Where the messages of this project's rules go. Null until somebody decides; see `RULE_CHANNELS`. */
  rule_channels?: RuleChannel[] | null;
  /** The workspace rules this private project lets in, each with the version somebody here read. */
  rules_let_in?: { rule: ID; saved_at: number | null; by?: ID; says?: string }[];
  /**
   * Which weekdays this project works on, as `Date.getUTCDay()` numbers. On the
   * project rather than the workspace because a support rota and an office team
   * can genuinely disagree inside one company. Empty means every day counts.
   */
  working_days: number[] | null;
  sort_order: string;
}

export interface ProjectMember extends Base {
  workspace_id: ID;
  project_id: ID;
  user_id: ID;
  role: ProjectRole;
}

export interface State extends Base {
  workspace_id: ID;
  project_id: ID;
  name: string;
  group_key: StateGroup;
  color: string;
  sort_order: string;
  /** How many tasks may sit here at once. 0 means no limit. */
  wip_limit: number;
  /**
   * Who may move a task *into* this column. Empty means anybody who can write.
   * Workspace roles, so "only a lead signs work off" is one entry.
   */
  allowed_roles: WorkspaceRole[];
  /** What a task has to have before it comes in. Missing on rows from before it: nothing is asked. */
  needs?: ColumnNeed[];
  /** What happens to one that does not: let in with a word, or not let in. */
  needs_mode?: NeedsMode;
  /**
   * Whether moving a task into this column puts it into the Testing queue
   * (and triggers automatic AI test-brief generation when configured).
   * Read defensively as `Number(state.is_testing ?? 0) === 1` for offline clients.
   */
  is_testing?: number;
}

/** What a column can ask of a task that comes into it. */
export const COLUMN_NEEDS = ['assignee', 'due_date', 'estimate', 'subtasks', 'unblocked', 'reviewer'] as const;
export type ColumnNeed = (typeof COLUMN_NEEDS)[number];
export const NEEDS_MODES = ['warn', 'refuse'] as const;
export type NeedsMode = (typeof NEEDS_MODES)[number];

/** What a share link points at. */
/**
 * `intake` is the odd one: every other share hands a stranger something to
 * *read*, and this one hands them a form to write into. It lives here anyway,
 * because it is the same idea — one link, scoped to one project, minted by the
 * server and revocable by deleting a row — and one place to reason about
 * anonymous access is worth more than a tidy noun.
 */
export const SHARE_KINDS = ['page', 'tasks', 'intake'] as const;
export type ShareKind = (typeof SHARE_KINDS)[number];

export interface Share extends Base {
  workspace_id: ID;
  project_id: ID | null;
  kind: ShareKind;
  page_id: ID | null;
  view_id: ID | null;
  name: string;
  /** Epoch millis, or null for a link that does not expire on its own. */
  expires_at: number | null;
  include_done: number;
  /**
   * Whether strangers may leave a note on a shared page. Off by default: an
   * unauthenticated write is a thing somebody opts into, not a default.
   */
  allow_comments: number;
  created_by: ID | null;
  /** Server-side only: the secret in the URL. Sent to the link's maker and to nobody else. */
  token?: string | null;
  views?: number;
  last_seen_at?: number | null;
}

/**
 * Something somebody outside the workspace reported.
 *
 * Deliberately *not* a task. Letting an anonymous form write straight into the
 * backlog points a stranger's keyboard at the thing the team looks at every
 * morning; a report becomes a task when a person says so, and until then it
 * sits in one queue that only people who asked for it are looking at.
 */
export interface Intake extends Base {
  workspace_id: ID;
  project_id: ID;
  share_id: ID | null;
  /** What the reporter typed about themselves. Neither is verified. */
  reporter: string | null;
  email: string | null;
  title: string;
  body: string | null;
  status: 'new' | 'accepted' | 'declined';
  /** The task it became, once somebody accepted it. */
  task_id: ID | null;
  handled_by: ID | null;
  handled_at: number | null;
  /** The language the form was in when it was filled in: an answer is written in it. Missing on older rows. */
  locale?: string | null;
  /** What the reporter has been written back, oldest first. Missing on older rows. */
  answers?: IntakeAnswer[];
}

/** One mail to somebody who reported something. Sent by a person, each time. */
export interface IntakeAnswer {
  at: number;
  by: ID;
  about: 'accepted' | 'finished' | 'dropped';
  text: string;
}

/** Dates as they were when somebody said "this is the plan". */
export interface Baseline extends Base {
  workspace_id: ID;
  project_id: ID;
  name: string;
  taken_at: number;
  /** `taskId → [start, due]`, with `null` for a date the task did not have. */
  entries: Record<ID, [ISODate | null, ISODate | null]>;
}

export interface Field extends Base {
  workspace_id: ID;
  /** Null when the field is not one project's own — see `projects`. */
  project_id: ID | null;
  /**
   * The projects that ask it, when it is not one project's own. Empty with no
   * owner means every project. Optional because a device that synced the row
   * before the column existed holds it without one; read it through
   * `coversProject`, which treats the two alike.
   */
  projects?: ID[];
  name: string;
  kind: FieldKind;
  /** Choices, for the two select kinds. Ignored by every other kind. */
  options: string[];
  help: string | null;
  /**
   * A prompt, not a gate. Nothing refuses to save a task without it: a task
   * created offline, by a rule or over the API would otherwise be impossible
   * to write, and a required field that only sometimes applies teaches people
   * to type a full stop into it.
   */
  required: number;
  /** Offer it as a column in the table view. */
  show_in_table: number;
  archived: number;
  sort_order: string;
}

export interface FieldValue extends Base {
  workspace_id: ID;
  project_id: ID;
  task_id: ID;
  field_id: ID;
  /** Always text on the wire; `readFieldValue` turns it back into its kind. */
  value: string | null;
}

/**
 * What a label may be put on.
 *
 * Tasks and pages drew from one pool, so the menu on a handbook page offered
 * eight labels called "Bug" — one seeded per project — and a page about the
 * pricing model was labelled from the same list as a regression. `all` is what
 * every label written before this meant, and stays the default.
 */
export const LABEL_SCOPES = ['all', 'tasks', 'pages'] as const;
export type LabelScope = (typeof LABEL_SCOPES)[number];

export interface Label extends Base {
  workspace_id: ID;
  project_id: ID | null;
  name: string;
  color: string;
  description: string | null;
  /**
   * Tasks, pages or both. Read through `labelApplies` and never directly: a
   * label a device synced before the column existed has none, and that means
   * `all`.
   */
  applies_to?: LabelScope;
}

export interface Task extends Base {
  workspace_id: ID;
  project_id: ID;
  number: number;
  identifier: string;
  title: string;
  description: string | null;
  state_id: ID;
  priority: Priority;
  assignees: ID[];
  labels: ID[];
  subscribers: ID[];
  parent_id: ID | null;
  cycle_id: ID | null;
  module_id: ID | null;
  estimate: number | null;
  start_date: ISODate | null;
  due_date: ISODate | null;
  sort_order: string;
  completed_at: number | null;
  archived: number;
  created_by: ID;
  /**
   * How this repeats, if it does: `daily`, `weekly:2`, `monthly`.
   *
   * The next one is created when this one is finished, not on a calendar. A
   * weekly task nobody did four times is one task that is late, not four.
   */
  recurrence: string | null;
  /** The task this one was created from, when it is a repeat. */
  recurred_from: ID | null;
  /**
   * The agenda point this came out of, when a meeting is where it was agreed.
   *
   * On the task rather than as a list on the agenda point, for the reason a
   * vote is its own row: two people turning the same point into two tasks from
   * two devices should end up with both, and a list on the point would leave
   * whichever synced second holding the only one.
   */
  agenda_item_id: ID | null;
  /**
   * Who is asked to look at it. One person, because "somebody should review
   * this" said to three is said to nobody. Missing on rows a device synced
   * before it existed, like the three below: read them defensively.
   */
  reviewer_id?: ID | null;
  /** When it came to its present column. The server's to say, whichever way it moved. */
  state_since?: number | null;
  /** When a person last changed it or wrote on it. A rule, a recount and a cascade do not count. */
  touched_at?: number | null;
  /** The rule that filed it, when one did — so a rule can tell its own work from a person's. */
  rule_id?: ID | null;
  /** The template this task was instantiated from, when created via a template or automation rule. */
  template_id?: ID | null;
}

export interface Relation extends Base {
  workspace_id: ID;
  task_id: ID;
  related_task_id: ID;
  kind: RelationKind;
  /**
   * Working days of breathing room, on a `blocks` link. Never negative — see
   * `schedule.ts`. Ignored on the other kinds, which say nothing about time.
   */
  lag: number;
}

export interface Cycle extends Base {
  workspace_id: ID;
  /** The project that owns it, or null when several run it. See `coversProject`. */
  project_id: ID | null;
  /** The projects that run it. Empty means *every* project, not none. */
  projects: ID[];
  name: string;
  description: string | null;
  start_date: ISODate | null;
  end_date: ISODate | null;
  status: string | null;
}

export interface Module extends Base {
  workspace_id: ID;
  /** The project that owns it, or null when several share it. See `coversProject`. */
  project_id: ID | null;
  /** The projects it covers. Empty means *every* project, not none. */
  projects: ID[];
  name: string;
  description: string | null;
  lead_id: ID | null;
  start_date: ISODate | null;
  target_date: ISODate | null;
  status: string;
  sort_order: string;
}

/**
 * What a page is written in. Anything else is folded to markdown on the way in.
 *
 * `canvas` and `board` are the odd ones out: their `content` is not the page —
 * the page is its artboards, rows of their own — so every reader that only
 * knows the first two sees them as empty markdown pages, which is what an older
 * client shows and is harmless. A canvas holds any number of boards and notes
 * laid out on a plane; a `board` page holds exactly one board and shows it on
 * its own, the way a markdown page shows its text.
 */
export type PageFormat = 'markdown' | 'html' | 'canvas' | 'board';

/** The formats whose page is its artboards rather than its text. */
export const isBoardFormat = (format: PageFormat | null | undefined): format is 'canvas' | 'board' =>
  format === 'canvas' || format === 'board';

/**
 * How a comment was settled. `resolved` closes any thread; a suggestion is
 * `accepted` — its replacement written into the text — or `rejected`.
 */
export type CommentResolution = 'resolved' | 'accepted' | 'rejected';
export const COMMENT_RESOLUTIONS: readonly CommentResolution[] = ['resolved', 'accepted', 'rejected'];

/** The two things a canvas holds: a board of HTML, or a note beside the boards. */
export type ArtboardKind = 'html' | 'note';

/**
 * One board on a canvas page. See the registry entry for why a board is a row.
 */
export interface Artboard extends Base {
  workspace_id: ID;
  page_id: ID;
  title: string;
  kind: ArtboardKind;
  /** Where the board's top-left corner sits on the canvas, in canvas pixels. */
  x: number;
  y: number;
  /** The board's frame. Its document may be taller and scrolls inside it. */
  w: number;
  h: number;
  /** A note's colour, by name; ignored on a board. */
  color: string | null;
  /** Front to back. A fractional key, compared with `compareOrder`. */
  sort_order: string;
  /** The board's HTML, or a note's text. Derived from `body` whenever there is one. */
  content: string;
  /** The same as a CRDT, merged rather than replaced on write. */
  body: CrdtState | null;
  /** Who made it. The server's to set. */
  created_by: ID | null;
}

/**
 * One rung of a workspace's own ladder for how finished a page is.
 *
 * A workspace's, not a project's: a wiki crosses projects, and the handbook
 * page that belongs to nobody would otherwise have no ladder to stand on. That
 * is the one way this differs from `State`, which it is otherwise modelled on
 * — including the `kind` beside the name, so renaming "Review" to "Gegenlesen"
 * does not stop the tidy screen recognising it.
 */
export interface PageStatus extends Base {
  workspace_id: ID;
  name: string;
  kind: PageStatusKind;
  color: string;
  sort_order: string;
}

/**
 * What kind of document a page is — a concept, the minutes of a meeting, a
 * runbook — in a workspace's own words.
 *
 * One per page, where labels are many: "what kind" and "what about" are two
 * questions, and a wiki that answers both with labels answers neither, because
 * the menu that holds `Protokoll` also holds `Pricing` and `Bug`. Modelled on
 * `PageStatus` and for the same reason workspace-wide: a handbook belongs to no
 * project and still has a kind. No `kind` underneath the name — nothing in the
 * product branches on what a type is called, only on which one a page has.
 */
export interface PageType extends Base {
  workspace_id: ID;
  name: string;
  icon: string | null;
  color: string;
  sort_order: string;
}

/** How a page shows what is under it; see `Page.layout`. */
export const PAGE_LAYOUTS = ['chapters', 'space'] as const;
export type PageLayout = typeof PAGE_LAYOUTS[number];
export const isPageLayout = (value: unknown): value is PageLayout => (PAGE_LAYOUTS as readonly unknown[]).includes(value);

export interface Page extends Base {
  workspace_id: ID;
  project_id: ID | null;
  parent_id: ID | null;
  title: string;
  icon: string | null;
  /**
   * What the page says. Derived from `body` whenever there is one, so that
   * everything reading a page — search, export, the share document, the
   * renderer, the API — carries on reading plain text.
   */
  content: string;
  /**
   * Which language `content` is written in.
   *
   * Two languages, read by two different renderers with two different safety
   * arguments: markdown is escaped and re-emitted as tags this app wrote, HTML
   * is parsed and put through an allowlist. The column exists so that decision
   * is made once per page and stored, rather than sniffed per render — a
   * document that renders as markdown on one screen and as HTML on the next is
   * a document nobody can edit with confidence. `canvas` and `board` are not
   * languages: their page is their artboards, and their `content` stays an
   * ordinary, usually empty, markdown text.
   */
  format: PageFormat;
  /**
   * The same text as a CRDT, which is what makes two people typing at once a
   * merge rather than a race. Merged rather than replaced on write; see
   * `text-crdt.ts`. Null on a page nobody has edited since this existed.
   */
  body: CrdtState | null;
  sort_order: string;
  archived: number;
  access: 'workspace' | 'project' | 'private';
  labels: ID[];
  /** Who asked to hear about changes — a page has no assignees to fall back on. */
  watchers: ID[];
  /** A page kept as a starting point rather than as content. */
  is_template: number;
  /**
   * Written for people outside the workspace: everything on it may be told to
   * a visitor. Only a page marked so can be a support assistant's knowledge.
   *
   * A mark rather than a separate kind of page, because the risk it answers is
   * a sentence, not a format: a planning page with a margin calculation in it
   * was given to a widget, and the model quoted its proposals to a customer as
   * prices. The mark is what the person editing the page sees. Read it
   * defensively — a page synced before the column existed has none.
   */
  public_knowledge?: number;
  /**
   * Where a visitor can read this page themselves, e.g. a help centre's
   * article: what a support answer's source links to. Optional because a page
   * synced before the column existed has none.
   */
  public_url?: string | null;
  created_by: ID;
  cover_url: string | null;
  /**
   * How finished this page is — a row in `page_statuses`, not a word.
   *
   * Null on every page written before there were any, and on a page whose
   * status somebody deleted. `statusOf` reads that as the workspace's draft,
   * which is the honest answer: a page nobody has said anything about is a
   * draft, and the alternative — rewriting every row to point at a status the
   * moment the feature shipped — would claim an editorial decision nobody made.
   */
  status_id: ID | null;
  /*
   * Everything below arrived after pages had synced to devices, so a device
   * that was there first holds rows without any of it until each row is next
   * edited — the trap `agenda_items.assignees` fell into. Optional on purpose:
   * the compiler then refuses a read that forgets it may be missing.
   */
  /** A row in `page_types`, or none. One per page; see `PageType`. */
  type_id?: ID | null;
  /**
   * A reference page: pinned to the top of the wiki as *the* page on its
   * subject. A workspace's statement, so it syncs — unlike a fold, which is a
   * fact about one device.
   */
  pinned?: number;
  /** The page that replaced this one. Set together with a `superseded` rung; see `isSuperseded`. */
  superseded_by?: ID | null;
  /**
   * A page whose sub-pages are dated entries of one recurring document — the
   * minutes of a weekly, a scorecard per week. It draws its entries newest
   * first and makes the next one with a title in one date format.
   */
  series?: number;
  /**
   * How the page shows what is under it. `chapters`: its sub-pages are read
   * as chapters of it, one after another, and the tree shows them as a count;
   * `space`: a top of the wiki, with a landing page of its sections. Absent —
   * and absent on rows a device synced before the field existed — is the
   * page and its list of sub-pages.
   */
  layout?: PageLayout | null;
  /**
   * The version cut when this page last reached a `final` rung — what "Final"
   * was said *about*. Server-written: the version table is the server's.
   */
  settled_version_id?: ID | null;
  /** Whether the text has changed since that version. Server-written beside it. */
  settled_drift?: number;
}

/**
 * A credential the team keeps.
 *
 * The value is not on this type, and that is the point rather than an
 * omission: it never leaves the server, so no client type should offer a field
 * a client can never hold. Revealing one is a request with an answer, not a
 * property of a row — see `docs/secrets.md`.
 */
export interface Secret extends Base {
  workspace_id: ID;
  project_id: ID | null;
  name: string;
  description: string | null;
  kind: SecretKind;
  /** Who it is for. `private` means its author and nobody else, ever. */
  access: SecretAccess;
  created_by: ID;
  /**
   * Which environment's value this is, or null for one that is the same
   * everywhere. Null is not a wildcard: see `docs/secrets.md` — there is no
   * fallback between environments, so a process asking for `production` never
   * quietly receives the `development` value.
   */
  environment_id: ID | null;
  /** 0 or null for a secret nobody has undertaken to rotate. */
  rotate_after_days: number | null;
  /** When the value was last written. Null on one nobody has changed since. */
  rotated_at: number | null;
  /** When somebody last revealed it, and who — the two facts a vault owes you. */
  last_used_at: number | null;
  last_used_by: ID | null;
  archived: number;
}

/**
 * The rank an environment may demand before anyone reads what is in it.
 *
 * The workspace roles, minus `guest`: a guest is refused the vault outright,
 * so offering it as a floor would describe a door that is already shut.
 */
export const ENVIRONMENT_ROLES = ['member', 'admin', 'owner'] as const;
export type EnvironmentRole = (typeof ENVIRONMENT_ROLES)[number];

/**
 * One environment a value can differ in.
 *
 * `name` is the whole identity a person and a machine both use — one field
 * rather than a handle beside a label, because `production` is already the
 * word for both, and a second spelling is a second thing to keep in step.
 * Renaming is therefore free: everything points at `id`.
 */
export interface EnvironmentRow extends Base {
  workspace_id: ID;
  name: string;
  color: string | null;
  /** The rank required to read a secret in it. `member` is no restriction. */
  min_role: EnvironmentRole;
  sort_order: string | null;
  archived: number;
}

export interface Comment extends Base {
  workspace_id: ID;
  task_id: ID | null;
  page_id: ID | null;
  parent_id: ID | null;
  body: string;
  author_id: ID;
  /**
   * Who said it, when nobody here said it.
   *
   * Set only on a comment left through a public share link, where there is no
   * account behind it. Never verified, and shown as unverified everywhere: a
   * name in a box is a name in a box.
   */
  guest_name: string | null;
  /** The rule that wrote it, by name; `author_id` is whoever set the rule off. Empty where the rule is a private project's and the task is not in it. Missing on older rows. */
  rule_name?: string | null;
  reactions: Record<string, ID[]>;
  /**
   * The passage this comment is about, for a comment made on a selection.
   * A quote with its surroundings rather than an offset, because an offset is
   * wrong the moment somebody types a word above it. See `anchor.ts`.
   */
  anchor: Anchor | Pin | null;
  /**
   * What the anchored passage should say instead, when the comment is a
   * suggestion. Accepting it writes the replacement into the page or the board
   * — on the server, against the text as it is then, through the same CRDT an
   * edit goes through. Missing on a row a device synced before the column
   * existed, which reads as an ordinary comment.
   */
  suggestion?: string | null;
  /** How the comment was settled, or null while it is open. */
  resolution?: CommentResolution | null;
  /** Who settled it, and when. The server's to stamp. */
  resolved_by?: ID | null;
  resolved_at?: number | null;
  /**
   * Stamped by the server when the body changes, never taken from a client.
   *
   * The same column a message carries, for the same reason: "edited" is a claim
   * about this server's clock, and a comment that can be rewritten has to say
   * that it was. `updated_at` cannot answer it — a reaction moves that too.
   */
  edited_at: number | null;
}

export interface Attachment extends Base {
  workspace_id: ID;
  task_id: ID | null;
  page_id: ID | null;
  comment_id: ID | null;
  /**
   * Anything else a file may hang on — a decision, a budget, a component.
   *
   * Never one of the three above, and never set alongside one of them:
   * `soleLink` reduces whatever a write names to the single link every reader
   * reads, so nobody has to ask which of two fields wins. See
   * `kernel/registry/attachments.ts`.
   */
  subject_kind: AttachmentSubject | null;
  subject_id: ID | null;
  name: string;
  mime: string;
  size: number;
  url: string;
  thumb_url: string | null;
  width: number | null;
  height: number | null;
  uploaded_by: ID;
}

/**
 * Time actually spent, as opposed to `Task.estimate`, which is time guessed.
 *
 * A row with `started_at` set and `minutes` still 0 is a running timer;
 * stopping it writes the minutes and clears `started_at`. Keeping both in one
 * row means a timer survives a reload, a second device and being offline —
 * it is a fact about the past, not a piece of interface state.
 */
export interface TimeEntry extends Base {
  workspace_id: ID;
  project_id: ID | null;
  task_id: ID | null;
  user_id: ID;
  /** Whole minutes. Nobody logs seconds and everybody argues about decimals. */
  minutes: number;
  /** The day the work happened, which is not always the day it was entered. */
  spent_on: ISODate;
  note: string | null;
  /** Epoch millis while a timer is running, null otherwise. */
  started_at: number | null;
  billable: number;
}

/* ----------------------------------------------------------------- budgets */

/**
 * Money is stored in **minor units as an integer**, everywhere, without
 * exception: 1250 in a budget whose currency is EUR is €12.50.
 *
 * Not a style preference. `0.1 + 0.2` is not `0.3` in any language with IEEE
 * doubles, and a budget is a column of numbers that get added up thousands of
 * times and then compared to another column that was added up differently. A
 * cent of drift is a report somebody has to reconcile by hand, and SQLite
 * would happily store the drift forever. Integers cannot drift.
 *
 * The conversion lives at the two edges — `parseMoney` reads what somebody
 * typed, `formatMoney` writes what they read — and nothing in between ever
 * sees a decimal point. See `budget.ts`.
 */
export type Minor = number;

/**
 * How much of a cost lands on which project.
 *
 * This is the difference between a budget tracker and a spreadsheet with a
 * project column. A Kubernetes cluster is not "for" one project; it is 60% the
 * platform rebuild and 40% everything else, and both of those numbers have to
 * appear in both projects' figures without the money being counted twice.
 *
 * `share` is in **basis points** — 10000 is the whole cost — for the same
 * reason the amount is in cents: three projects splitting a cost equally is
 * 3333 + 3333 + 3334, which is exact, whereas 1/3 three times is not. Shares
 * on one line must add up to 10000; the server normalises them if they do not,
 * because a cost that is 90% allocated is a cost 10% of which has silently
 * left the report.
 *
 * An empty list is not "nobody". It is *unallocated* — a real and common
 * state, and one worth showing rather than forcing somebody to invent an owner
 * for the office coffee machine on the day they enter it.
 */
export interface Allocation {
  project_id: ID;
  /** Basis points of the cost. The list sums to 10000. */
  share: number;
}

/**
 * An envelope of money over a period.
 *
 * Scoped exactly the way a cycle and a module are — `project_id` set is one
 * project's own, `project_id` null with an empty `projects` is the whole
 * workspace, `projects` non-empty is exactly those — so `coversProject` in
 * `scope.ts` answers for this too. That scope is about *who sees it*; the
 * per-line `allocations` are about whose figures it lands in, and the two are
 * deliberately different questions: a central infrastructure budget is
 * workspace-wide and still charges 40% of itself to one project.
 */
export interface Budget extends Base {
  workspace_id: ID;
  /** The project that owns it, or null when it is shared. See `coversProject`. */
  project_id: ID | null;
  /** The projects it covers. Empty means *every* project, not none. */
  projects: ID[];
  name: string;
  description: string | null;
  /**
   * ISO 4217, upper case. One currency per budget and no conversion anywhere:
   * a rate is a fact about a day, and a report that silently picks today's to
   * add up last year's is worse than one that declines to add them at all. Two
   * currencies in a portfolio are shown as two totals.
   */
  currency: string;
  /**
   * What was signed off, if anything. `0` means nobody has approved a number
   * and the plan is the only figure there is — which is honest, and different
   * from an approved budget of nothing.
   */
  approved: Minor;
  period_start: ISODate | null;
  period_end: ISODate | null;
  status: BudgetStatus;
  owner_id: ID | null;
  archived: number;
  sort_order: string;
}

/**
 * One planned cost. The plan is the sum of these; nothing stores a total.
 *
 * A stored total is a number that goes stale the moment somebody edits a line
 * offline, and two devices that each edited a different line would then have
 * two totals and no way to merge them. Adding up nine rows costs nothing.
 */
export interface BudgetLine extends Base {
  workspace_id: ID;
  budget_id: ID;
  name: string;
  category: CostCategory;
  kind: CostKind;
  /** Per occurrence, not for the whole window. See `recurrence`. */
  amount: Minor;
  recurrence: CostRecurrence;
  /** The line's own window. Null falls back to the budget's period. */
  starts_on: ISODate | null;
  ends_on: ISODate | null;
  vendor: string | null;
  confidence: CostConfidence;
  /** Whose figures this lands in. Empty is unallocated — see `Allocation`. */
  allocations: Allocation[];
  note: string | null;
  sort_order: string;
}

/**
 * Money that actually moved, or is about to.
 *
 * `line_id` is nullable on purpose. An invoice nobody planned for is the most
 * interesting row in the whole system, and a model that forces every actual to
 * name a plan line would have people filing it under "other" — which is how a
 * budget report stops describing reality.
 */
export interface BudgetActual extends Base {
  workspace_id: ID;
  budget_id: ID;
  /** The plan line this pays for, or null when nothing planned it. */
  line_id: ID | null;
  description: string;
  category: CostCategory;
  amount: Minor;
  /** The day the money moved, which is not the day somebody typed it in. */
  spent_on: ISODate;
  stage: SpendStage;
  vendor: string | null;
  /** Invoice or purchase-order number — what an auditor asks for. */
  reference: string | null;
  /** Empty inherits the line's split; see `allocationsFor` in `budget.ts`. */
  allocations: Allocation[];
  note: string | null;
  recorded_by: ID | null;
}

/**
 * A what-if, kept beside the plan rather than instead of it.
 *
 * A scenario never edits a line. It is a list of adjustments applied on the
 * way to a total, so "what if the migration slips a quarter and we drop the
 * training" is a thing somebody can show a steering committee on Tuesday and
 * throw away on Wednesday — and the plan the team is working to is untouched
 * either way.
 */
export interface BudgetScenario extends Base {
  workspace_id: ID;
  budget_id: ID;
  name: string;
  description: string | null;
  /**
   * What to do differently. Applied in order; a line named twice takes both.
   * See `applyScenario` in `budget.ts`.
   */
  adjustments: ScenarioAdjustment[];
  /**
   * How much of an unsigned cost this scenario carries, in basis points, per
   * confidence level. Absent means "all of it" — the plan as written.
   */
  weights: Partial<Record<CostConfidence, number>> | null;
  sort_order: string;
}

/**
 * One move in a scenario.
 *
 * `line_id` empty means every line the filters match, which is what makes
 * "cut all travel by a third" one adjustment rather than eleven.
 */
export interface ScenarioAdjustment {
  /** One line, or empty for every line matching `category` / `kind`. */
  line_id?: ID | null;
  category?: CostCategory | null;
  kind?: CostKind | null;
  /** Basis points of the original amount. 12000 is "20% more". */
  factor?: number | null;
  /** Added after the factor, in minor units. Negative takes money out. */
  delta?: Minor | null;
  /** Move the line's window by whole months. Negative pulls it earlier. */
  shift_months?: number | null;
  /** Take the line out of this scenario entirely. */
  drop?: boolean;
  /** Why. Shown beside the number, because a number alone is not an argument. */
  note?: string | null;
}

/**
 * What an hour is worth, from a date, for somebody or for everybody.
 *
 * **Dated, and that is the whole point.** A rate stored as one current number
 * means raising it in April silently rewrites what March cost — every report
 * anybody has ever exported stops matching the screen, and nothing announces
 * it. So a rate is valid *from* a day and an entry is costed at whatever was
 * in force on the day the work happened. Changing a rate is writing a new row,
 * not editing the old one.
 *
 * **Most specific wins**, in one fixed order — this person on this project,
 * then this person anywhere, then anybody on this project, then the
 * workspace's own — so "Ada is more expensive on the client work" is one row
 * rather than a rate on every project she is not on. See `resolveRate`.
 *
 * A rate is **not** a salary and must not be read as one: it is a planning
 * figure a workspace agrees on, usually rounded, often a blended team number.
 * It is nonetheless close enough to pay that it is owner-and-admin-only, along
 * with everything computed from it.
 */
export interface Rate extends Base {
  workspace_id: ID;
  /** Whose hour. Null is anybody's — the workspace's own default. */
  user_id: ID | null;
  /** Where. Null is everywhere. */
  project_id: ID | null;
  kind: RateKind;
  /** Per hour, in minor units. See `Minor`. */
  amount: Minor;
  /** ISO 4217. A workspace mixing two is shown two totals, never a sum. */
  currency: string;
  /** Valid from this day. There is no end: the next row's start is the end. */
  starts_on: ISODate;
  note: string | null;
}

/* ---------------------------------------------------------------- products */

/**
 * Something the organisation sells, and everything needed to say whether
 * selling it is worth doing.
 *
 * Workspace-wide on purpose, and it is the one scoping decision here worth
 * defending. A budget, a cycle and a KPI carry the three-state project scope
 * because each of them is *about* some projects; a catalogue is not. What a
 * company sells is the same fact for everybody in it, and scoping it would
 * mean a price list that reads differently depending on which projects you
 * happen to be on — which is the worst possible property for the document
 * sales, delivery and finance are meant to be arguing from. The feature switch
 * is the control instead: a workspace that has not decided to model products
 * does not see any of this at all.
 *
 * Money is `Minor`, like everywhere else, and there is one currency per
 * product for the reason there is one per budget — see `Budget.currency`.
 */
export interface Product extends Base {
  workspace_id: ID;
  /** The family it belongs to, or null. See `ProductGroup`. */
  group_id: ID | null;
  name: string;
  /**
   * The short handle people say out loud and type into other systems.
   *
   * Not a key and not unique: two products may share one while somebody is
   * reorganising, and refusing the second write would mean losing it. It is a
   * label that happens to be short, and nothing looks a product up by it
   * except a human reading a list.
   */
  code: string | null;
  description: string | null;
  kind: ProductKind;
  status: ProductStatus;
  /** Who answers for it when the margin goes the wrong way. */
  owner_id: ID | null;
  /** ISO 4217, upper case. Nothing anywhere converts between two. */
  currency: string;
  /**
   * What one sold unit is called: a seat, a licence, a day, a booking.
   *
   * A word rather than an enum, because the list is the organisation's and not
   * ours — and unlike a cost category, nothing groups or sums across products
   * by it, so two spellings cost nothing but a reader's eyebrow.
   */
  unit_label: string | null;
  /**
   * The Umfang: how much of something one unit contains, and of what.
   *
   * Two fields rather than a sentence, because this is the number people
   * compare products by — two days against three, twelve months against
   * twenty-four — and a sentence cannot be sorted or added up. `scope_amount`
   * is 0 when nobody has said, which is different from a product whose scope
   * is genuinely nothing.
   */
  scope_amount: number;
  scope_unit: string | null;
  /**
   * How many units **one delivery** can take. Null is no ceiling.
   *
   * A seminar with twelve seats cannot sell thirteen, and a simulation that
   * does not know that will happily forecast a number the business cannot
   * deliver. Null means the question does not apply — software, mostly — and
   * is honest rather than a very large number standing in for it.
   *
   * It is a ceiling per delivery and therefore no ceiling at all for a product
   * that is not delivered. A licence with `capacity: 1` is not a licence sold
   * once a month; it is somebody filling in a field that should not have been
   * on their screen, which is why the form now asks it only where deliveries
   * exist. See `simulate`.
   */
  capacity: number | null;
  /**
   * The minimum a customer commits to, in months. `0` is no commitment.
   *
   * A **floor**, not a decoration: inside the term a customer cannot leave, so
   * a churn that would have them gone sooner does not get to say so. See
   * `retentionOf`, which had this wrong and answered "stays 10 months" for a
   * twelve-month contract.
   *
   * Together with `renewal` and `churn_bps` this is the whole of what is stored
   * about retention — how often the customer is *charged* is on the price, not
   * here, because the same product is sold monthly and yearly at once. See
   * `TODO.md` for the customer register that deliberately is not here.
   */
  term_months: number;
  renewal: Renewal;
  /**
   * Customers lost per month, in basis points. 500 is 5% a month.
   *
   * An assumption, always — nothing in Kolibri counts customers, so this is a
   * number somebody types in from the system that does, and every figure
   * derived from it says so. Basis points for the reason `Allocation.share` is
   * in them: a percentage stored as a float is a percentage that drifts.
   */
  churn_bps: number;
  /**
   * What winning one customer costs: the campaign, the sales time, the trial.
   *
   * Here rather than as a `unit` cost because it is not a cost of *delivering*
   * a unit — it is paid once, before any revenue, and it belongs on the other
   * side of the payback question. Counting it as variable cost would depress
   * every month's margin by a cost that was only incurred in the first.
   */
  acquisition_cost: Minor;
  /** What it can do: ids into the workspace's capability catalogue. */
  capabilities: ID[];
  archived: number;
  sort_order: string;
  /*
   * The roadmap's five fields. All optional, and that is the trap in
   * `CLAUDE.md` rather than a style: `products` has synced, so a device keeps
   * every row it already had *without* these until that row is next edited.
   * Read them through `stageOf` and friends, never straight.
   */
  /**
   * How ready it is. Null is **nobody has said** — not `idea`.
   *
   * Every product that predates the roadmap has null, and that is the honest
   * migration: guessing `available` for everything on offer would put a claim
   * on the screen sales reads that nobody in delivery ever made.
   */
  stage?: ProductStage | null;
  /** The rung it is meant to reach by `target_date`. Null is `available`. */
  target_stage?: ProductStage | null;
  target_date?: ISODate | null;
  /** Who it is for, in sales' words: the customer it is shown to. */
  audience?: string | null;
  /**
   * What it does not do yet, said out loud.
   *
   * The field the word *vertretbar* is about. A pilot is only something sales
   * can stand behind when they know where its edges are, and the edges are
   * otherwise known only to whoever built it — which is exactly the knowledge
   * that does not survive the hallway between the two departments.
   */
  limitations?: string | null;
  /** When `stage` last changed. Stamped by the server; null where nobody knows. */
  stage_changed_at?: number | null;
  /**
   * The linked work over everything, counted by the server — the private
   * projects a reader cannot open included, as a number and never as names.
   * Missing on rows a device synced before the field; read through `sharedWork`.
   */
  work_total?: number;
  work_done?: number;
  /** Who is told when it changes rung, besides its owner. */
  watchers?: ID[];
  /**
   * Why it is off the roadmap, or null when it is on it. See
   * `ROADMAP_HIDE_REASONS`. For everybody: the reason is a fact about the
   * product, not a reader's preference — that is what `archived` is for.
   */
  roadmap_hidden?: RoadmapHideReason | null;
  /** What somebody wrote about why. Cleared when it comes back. */
  roadmap_hidden_note?: string | null;
  /** When it was taken off. Stamped by the server. */
  roadmap_hidden_at?: number | null;
  /**
   * 1 when the workspace's rule took it off (`dueForAutoHide`), 0 when a
   * person did. Set by the server only, and back to 0 the moment a person
   * changes the reason: from then on it is their decision.
   */
  roadmap_hidden_auto?: number | null;
  /** When somebody last put it back on the roadmap. Stamped by the server. */
  roadmap_shown_at?: number | null;
}

/**
 * A piece of work that is part of a product: a project, a milestone, a cycle,
 * a task or a page.
 *
 * A row per link rather than a `products` list on the task, the module and the
 * cycle, for three reasons, and the third decides it:
 *
 * - **Many to many.** A shared sprint works on three products and a platform
 *   project serves all of them; a column on the work could hold one.
 * - **It merges.** Two people linking two tasks from two devices both keep
 *   theirs, which a list on the product would not do — the reason every other
 *   child of a product is a row.
 * - **Nothing that has synced changes shape.** A column added to `tasks`
 *   reaches no device's copy of a task until that task is next edited (the
 *   trap in `CLAUDE.md`); a new table has no old rows to be missing it.
 *
 * The id is derived from the three fields — see `productLinkId` — so linking
 * the same task from a phone and a laptop while both are offline writes one
 * row, not two, and unlinking is a tombstone on a known id.
 *
 * It has no visibility of its own: a link reaches exactly the people who may
 * see what it points at, on every door. See `case 'productLink'` in the pull.
 */
export interface ProductLink extends Base {
  workspace_id: ID;
  product_id: ID;
  subject_kind: ProductLinkKind;
  subject_id: ID;
}

/** Somebody's dashboard in one workspace: the tiles they chose, in their order. */
export interface Dashboard extends Base {
  workspace_id: ID;
  /** Whose it is. Set by the server from who wrote it, never from the row. */
  user_id: ID;
  /** Tile ids, in the order they are drawn. Read defensively: it may be missing or hold ids this build does not know. */
  tiles: string[];
  /**
   * What is set on each tile, by id — width, rows, a project. Added after the
   * table had synced, so missing on rows a device already held: read it with
   * `readTileOptions`, which reads nothing as no options.
   */
  options?: Record<string, { wide?: boolean; rows?: number; project?: string | null }>;
}

/** The one id a person's dashboard in a workspace has, on every device. */
export const dashboardId = (workspaceId: ID, userId: ID): ID => `${workspaceId}.${userId}.dashboard`;

/**
 * A saved way of looking at the roadmap. See `roadmapView` in the registry,
 * and `RoadmapView` in `modules/products/roadmap-view.ts` for what `config`
 * holds once it has been read.
 */
export interface RoadmapViewRow extends Base {
  workspace_id: ID;
  name: string;
  /** Who made it, and the only person who may change it. */
  owner_id: ID;
  /** 1 offers it to everybody in the workspace; 0 keeps it to its owner's menu. */
  shared: number;
  /** As stored: read it with `readRoadmapView`, never as it is. */
  config: unknown;
  sort_order: string;
}

/**
 * A family of products, for the reports that ask about a line of business.
 *
 * Flat, with no parent. A tree is what a catalogue grows into over five years
 * and what nobody can navigate after three, and the question a group answers
 * here — "how is the training business doing against the licence business" —
 * is answered by one level. A product belongs to one or to none.
 */
export interface ProductGroup extends Base {
  workspace_id: ID;
  name: string;
  description: string | null;
  owner_id: ID | null;
  archived: number;
  sort_order: string;
}

/**
 * One price a product can be sold at.
 *
 * Its own row for the reason a budget line is: a product has several, two
 * people edit two of them from two devices, and a `prices` array on the
 * product would merge by one of them winning the whole list.
 *
 * `min_quantity` is what makes a volume price a price rather than a note: ten
 * seats at the ten-seat price is something `priceFor` can work out, and "ask
 * sales" is not.
 */
export interface ProductPrice extends Base {
  workspace_id: ID;
  product_id: ID;
  name: string;
  kind: PriceKind;
  /** Per unit, per `recurrence`. See `Minor`. */
  amount: Minor;
  /** The smallest order this price applies to. 1 is the ordinary case. */
  min_quantity: number;
  /** How often it is charged. Usually the product's own `billing`. */
  recurrence: CostRecurrence;
  /**
   * What the customer commits to for this price, in months. Null is the
   * product's own `term_months`, and is what nearly every price means.
   *
   * On the price because the product can hold only one, and a catalogue that
   * sells the same module monthly, on a year and on two years at three
   * different monthly amounts has three. `0` here is an explicit "no
   * commitment" and is not the same as null: one says it, the other defers.
   */
  term_months: number | null;
  /** The window it is valid in. Both null is "until somebody changes it". */
  valid_from: ISODate | null;
  valid_to: ISODate | null;
  note: string | null;
  sort_order: string;
}

/**
 * What the product costs to have and to deliver.
 *
 * The category speaks the same vocabulary a budget line does — deliberately,
 * so that a product's cost structure and the budget that pays for it can be
 * read side by side without a translation table. What a budget line does not
 * have is `basis`, and that is the field this table exists for: see
 * `CostBasis` for why fixed and variable is the only distinction a break-even
 * is made of.
 */
export interface ProductCost extends Base {
  workspace_id: ID;
  product_id: ID;
  name: string;
  category: CostCategory;
  basis: CostBasis;
  /** Per period, per delivery or per unit, according to `basis`. */
  amount: Minor;
  vendor: string | null;
  note: string | null;
  sort_order: string;
}

/**
 * Somebody outside the organisation who is part of the product: the external
 * speaker, the trainer, the subcontracted specialist.
 *
 * A row of its own rather than a `ProductCost` named "Referentin Müller", and
 * the difference is not pedantry. A cost line is a number; a person has to be
 * asked whether they are free in March, has an organisation, has an address,
 * and is the reason the product cannot run if they are not. Folding them into
 * the cost table loses all of that the first time somebody tidies up the
 * figures — and the fee is *also* a cost, which is why `basis` is the same
 * enum and `unitEconomics` counts both sides from one place.
 */
export interface ProductContributor extends Base {
  workspace_id: ID;
  product_id: ID;
  name: string;
  /** What they do here: "Referent", "Trainer", "Co-Autorin". */
  role: string | null;
  organisation: string | null;
  email: string | null;
  /** What they are paid, per `fee_basis`. */
  fee: Minor;
  fee_basis: CostBasis;
  note: string | null;
  sort_order: string;
}

/**
 * One thing a product can do, named once for the whole workspace.
 *
 * A catalogue rather than a list of words on each product, for exactly the
 * reason `CostCategory` is a fixed list: the point of a capability is that two
 * products claiming the same one say it the same way, and a free-text field
 * guarantees they will not — "SSO", "Single Sign-On" and "sso" are three rows
 * in every comparison table that tries to line two products up.
 */
export interface ProductCapability extends Base {
  workspace_id: ID;
  name: string;
  description: string | null;
  archived: number;
  sort_order: string;
}

/**
 * One product inside a package.
 *
 * `quantity` is how many of it the package contains — three days of support
 * with the licence — and it is what makes the package's list value computable
 * and therefore its discount visible. A package priced above the sum of its
 * parts is a real thing somebody should see on purpose rather than by
 * accident.
 */
export interface ProductPart extends Base {
  workspace_id: ID;
  /** The package. */
  product_id: ID;
  /** What is in it. */
  part_id: ID;
  quantity: number;
  sort_order: string;
}

/**
 * A campaign: a price that is different for a while, and what it costs to say so.
 *
 * Kept away from the prices on purpose. A promotion is not a fourth
 * `ProductPrice` with dates, because it applies to *sets* — a group, several
 * products, the whole catalogue — and because it has two figures a price does
 * not: what running it costs, and what it is expected to do to volume. Without
 * those two a promotion cannot be judged, only announced.
 *
 * Empty `products` and empty `groups` means the whole catalogue, the same way
 * an empty `projects` list means every project. Both non-empty is a union.
 */
export interface Promotion extends Base {
  workspace_id: ID;
  name: string;
  description: string | null;
  kind: PromotionKind;
  /**
   * Basis points off when `kind` is `percent`; minor units otherwise — off the
   * price for `amount`, the price itself for `price`.
   */
  value: number;
  starts_on: ISODate | null;
  ends_on: ISODate | null;
  /** Products it applies to. Empty, with `groups` empty, is all of them. */
  products: ID[];
  /** Groups it applies to. Every product in one is covered. */
  groups: ID[];
  /** What running it costs: the advertising, the stand, the giveaway. */
  spend: Minor;
  /**
   * How much more is expected to sell because of it, in basis points. 2500 is
   * a quarter again. A guess, and the screens say so — but a guess written
   * down is a guess that can be compared with what happened.
   */
  uplift_bps: number;
  status: PromotionStatus;
  owner_id: ID | null;
  currency: string;
  sort_order: string;
}

/**
 * A what-if over a product, kept beside it rather than instead of it.
 *
 * The same instrument `BudgetScenario` is, pointed at the other question: a
 * budget scenario asks what the plan costs under different assumptions, this
 * asks what the product earns. Nothing it holds edits a price or a cost — it
 * is a set of assumptions applied on the way to a projection, so "what if we
 * run the summer campaign and lose 3% a month" is something to show on a
 * Tuesday and throw away on Wednesday.
 */
export interface ProductScenario extends Base {
  workspace_id: ID;
  /** The product it is about, or null for the whole catalogue. */
  product_id: ID | null;
  name: string;
  description: string | null;
  assumptions: ProductAssumptions;
  sort_order: string;
}

/**
 * What a simulation assumes. Every field is a number somebody chose.
 *
 * One JSON column rather than fourteen, because these are read together,
 * written together and never queried across — the same call `BudgetScenario`
 * made for `adjustments`. A missing field reads as the default in
 * `DEFAULT_ASSUMPTIONS`, so a scenario written by an older build keeps working
 * and a scenario written by hand over MCP need only say what it is changing.
 */
export interface ProductAssumptions {
  /** How many months to project. */
  months?: number;
  /** Units sold in the first month. */
  units?: number;
  /** Month-on-month change in units sold, in basis points. 500 is +5% a month. */
  growth_bps?: number;
  /** The price moved by this, in basis points. -1000 is 10% off. */
  price_bps?: number;
  /** Every cost moved by this, in basis points. */
  cost_bps?: number;
  /** Deliveries a month — how often a `delivery` cost is incurred. */
  deliveries?: number;
  /** Promotions to apply, by id. Their own windows still decide when. */
  promotions?: ID[];
  /** Churn to use instead of the product's own, in basis points. */
  churn_bps?: number | null;
  /** Which price to start from. Null lets `priceFor` decide. */
  price_id?: ID | null;
}

/* ------------------------------------------------------------- landscape */

/** Somebody you buy from. A component names one; the register groups by it. */
export interface Vendor extends Base {
  workspace_id: ID;
  name: string;
  kind: VendorKind;
  website: string | null;
  contact: string | null;
  /** When the contract runs to. The date a renewal is a surprise without. */
  contract_start: ISODate | null;
  contract_end: ISODate | null;
  /**
   * How many days before `contract_end` you have to give notice.
   *
   * Its own field rather than a line in the note, because it is the one thing
   * about a contract that has a *deadline* attached: the day you stop being
   * able to leave is `contract_end` minus this, and nothing can compute that
   * from prose.
   */
  notice_days: number;
  note: string | null;
  archived: number;
}

/**
 * One thing in the estate: a server, an instance on it, a SaaS subscription.
 *
 * Nested through `parent_id`, so a machine holds its instances and an account
 * holds its seats — the same shape a project or a page already uses, and the
 * server refuses a loop rather than trusting the interface.
 *
 * The cost fields deliberately speak the same vocabulary a budget line does —
 * an amount per occurrence plus a recurrence — so a component can be turned
 * into a plan line without a translation step, and so the two figures can be
 * compared without one of them having been converted first.
 */
export interface Component extends Base {
  workspace_id: ID;
  vendor_id: ID | null;
  /** The server this runs on, or the account this seat belongs to. */
  parent_id: ID | null;
  name: string;
  kind: ComponentKind;
  environment: Environment;
  status: Lifecycle;
  /**
   * When it joined the estate and when it leaves. These, not `status`, are what
   * decide whether it is in the landscape on a given day — see `livenessOn`.
   */
  live_from: ISODate | null;
  live_until: ISODate | null;
  /** Where it physically is: a region, a data centre, a rack. */
  location: string | null;
  /** What it is called where it lives — a hostname, an account, an ARN. */
  reference: string | null;
  /** Per occurrence, like a budget line's. `0` means nobody has priced it. */
  amount: Minor;
  recurrence: CostRecurrence;
  currency: string;
  /** The plan line this is charged to, so the two can be reconciled. */
  line_id: ID | null;
  owner_id: ID | null;
  /**
   * Projects that depend on this. A dependency, not a cost split — the split
   * lives on the budget line, and this answers "who breaks if it goes".
   */
  projects: ID[];
  note: string | null;
  sort_order: string;
}

/**
 * A documented step from one landscape to the next.
 *
 * The "how do we get there" half. It names what goes and what arrives rather
 * than describing it in prose, so the same two lists that make it readable also
 * make it checkable: a move is finished when everything in `leaving` has a
 * `live_until` in the past and everything in `arriving` is live.
 */
export interface Move extends Base {
  workspace_id: ID;
  name: string;
  description: string | null;
  status: MoveStatus;
  /** Components this retires. */
  leaving: ID[];
  /** Components this brings in. */
  arriving: ID[];
  target_date: ISODate | null;
  owner_id: ID | null;
  /** The project doing the work, when somebody has made one. */
  project_id: ID | null;
  sort_order: string;
}

export interface View extends Base {
  workspace_id: ID;
  project_id: ID | null;
  team_id: ID | null;
  name: string;
  icon: string | null;
  layout: Layout;
  filters: Filters;
  group_by: string;
  order_by: string;
  /** Whether completed and cancelled tasks are part of the view. */
  show_done: number;
  /** 0 keeps it to its owner; 1 offers it to everyone who can see the project. */
  shared: number;
  owner_id: ID;
  sort_order: string;
}

/**
 * A task, pre-written. Used by hand ("new task from template") and by the
 * automations below, which is why the two are separate entities: a template is
 * useful without a rule, and a rule needs a template to have something to say.
 */
export interface Template extends Base {
  workspace_id: ID;
  /** Null means the whole workspace can use it. */
  project_id: ID | null;
  name: string;
  kind: TemplateKind;
  icon: string | null;
  /** Both support `{identifier}`, `{title}`, `{project}`, `{actor}`, `{state}`, `{url}`. */
  title: string;
  description: string | null;
  priority: Priority;
  labels: ID[];
  /** Always assigned on top of whatever an automation resolves. */
  assignees: ID[];
  estimate: number | null;
  /** One sub-task per line, created with the task. */
  subtasks: string[];
  /** Null means "the project the source task is in". */
  target_project_id: ID | null;
  /** Days from creation; null leaves the due date empty. */
  due_in_days: number | null;
  /** Whether the checklist becomes sub-tasks, or lines to tick in the description. Missing means sub-tasks. */
  as_subtasks?: number;
  created_by?: ID | null;
  archived: number;
  sort_order: string;
}

/**
 * A rule: when something happens, only if it matches, do these things.
 *
 * `definition` is the rule. The flat columns are what a rule was before there
 * was one, and are read as a definition for as long as nobody has saved it
 * since — see `modules/automation/legacy.ts`.
 */
export interface Automation extends Base {
  workspace_id: ID;
  /** Null means every project in the workspace. */
  project_id: ID | null;
  name: string;
  enabled: number;
  trigger_kind: AutomationTriggerKind;
  /** For `state_entered`. */
  trigger_state_id: ID | null;
  /** For `state_group_entered`. */
  trigger_group: StateGroup | null;
  /** For `due_in`: how many days before the due date. */
  trigger_days: number;
  /** What it does when it fires. */
  action_kind: AutomationAction;
  /** For `set_fields`: the patch to apply to the task that triggered it. */
  action_patch: Record<string, unknown>;
  /** Required for `file_template`; empty otherwise. */
  template_id: ID;
  recipients: Recipient[];
  fan_out: FanOut;
  /** Leave out whoever caused the trigger — you rarely review your own work. */
  exclude_actor: number;
  /** How the new task is linked back to the one that triggered it; '' for none. */
  link_kind: RelationKind | '';
  /** Whether the rule also applies to tasks an automation created. Off by default. */
  apply_to_generated: number;
  /** Fire at most once per task, rather than on every entry. */
  once: number;
  sort_order: string;
  /** Null on a rule nobody has saved since, and missing on one a device holds from before. */
  definition?: RuleDefinition | null;
  created_by?: ID | null;
  /** Whoever saved it last. The rule can do no more than they could. */
  saved_by?: ID | null;
  saved_at?: number | null;
  /**
   * Why it is off, when nobody switched it off: `failed`, `gone:…` for
   * something it needs, `same:…` for the rule for every project that does the
   * same in a project that was opened, or an assistant wrote it (`drafted`) or changed it
   * (`redrafted`) and nobody has switched it on since. On a rule that is on,
   * `idle:…` says why not all of it can be done any more.
   */
  paused_reason?: string | null;
}

/** An HTTP call out when something happens. Rules act inwards; this acts out. */
/**
 * Which way an integration points.
 *
 * `out` posts to somebody else when something happens here. `in` gives another
 * service a URL to post *to* — the same row, because both are "this workspace
 * talks to that service", and one screen for both beats two that look alike.
 */
export const HOOK_DIRECTIONS = ['out', 'in'] as const;
export type HookDirection = (typeof HOOK_DIRECTIONS)[number];

/** The shape of the message, for receivers that will not read ours. */
export const HOOK_FORMATS = ['kolibri', 'slack', 'discord'] as const;
export type HookFormat = (typeof HOOK_FORMATS)[number];

/**
 * What a receiver can subscribe to.
 *
 * Here rather than on the server because the screen that offers the checkboxes
 * and the code that fires them have to agree, and they used to agree by having
 * been typed twice.
 *
 * Two rules hold the list together. Every name is `subject.verb`, past tense,
 * because a receiver reacts to something that already happened. And a name is
 * only added when a workflow could not be written without it: `task.moved`
 * exists because "when it reaches In Review" cannot be reconstructed from
 * `task.updated` without the state it left, and that is the archetypal
 * automation. Anything a workflow can fetch for itself over the API is not an
 * event — a hook that fires on everything is a hook somebody switches off.
 *
 * The last group is the exception, and on purpose: whatever a rule here can wait
 * for, a receiver can subscribe to. Which moment is which event is said once, in
 * the vocabulary (`MOMENTS`), and one listener sends them all.
 *
 * A state change fires `task.moved` **in addition to** `task.updated` or
 * `task.completed`, rather than instead of them: the classification a hook
 * already subscribed to does not change under it.
 */
export const WEBHOOK_EVENTS = [
  'task.created', 'task.updated', 'task.moved', 'task.completed', 'task.deleted',
  /*
   * The only project event, and it is here rather than beside a
   * `project.created` because of the second rule above: a receiver can fetch a
   * new or a renamed project over the API whenever it likes, and a deleted one
   * is precisely what the API stops answering about. `findProject` refuses it
   * and `list_projects` does not show it, so what a receiver would go back and
   * read is a tombstone.
   *
   * Nor can it be reconstructed from the `task.deleted` burst that accompanies
   * it: a run of deletions sharing a `project_id` looks identical to somebody
   * clearing out a project that is still there. The burst says what happened
   * to each row; this says what happened to all of them at once, and carries
   * the counts so a receiver can reconcile rather than assume.
   */
  'project.deleted',
  'comment.created',
  'page.created', 'page.updated',
  'cycle.created', 'cycle.updated',
  'module.created', 'module.updated',
  'time.logged',
  'intake.created',
  /*
   * Money. `budget.spent` fires when an invoice or a commitment is recorded,
   * because that is the moment a finance system has something to reconcile
   * against — and it is the one event here that a workflow cannot reconstruct
   * by polling, since an actual recorded and then corrected looks identical to
   * one that was always right.
   */
  'budget.created', 'budget.updated', 'budget.spent',
  /*
   * What happens in the other areas, as opposed to what is written there. A chat
   * begins with its first line and a KPI falls behind because a day went by, so
   * no list of rows somebody polls has these in it.
   */
  'budget.exceeded', 'kpi.missed',
  'support.opened', 'support.assigned', 'support.resolved',
  'incident.opened', 'incident.resolved',
  'decision.closed',
  'mail.arrived',
  'page.status_changed',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/**
 * What came of the last thing an incoming hook was sent, for its card.
 *
 * Counts and a word rather than a sentence, because the reader's language is
 * not known where it is written. `held` is the tasks a commit would have
 * finished, had it been on the repository's main branch — the one outcome that
 * otherwise looks like the hook not working.
 */
export interface HookResult {
  outcome: 'done' | 'no-task' | 'no-commits' | 'repeat';
  linked: number;
  closed: number;
  held: number;
  /** Finished in a commit and still open, because the finished column asks for something the task does not have. Missing where there were none. */
  kept?: number;
  /** Rules that did something about it. Missing where none did, and on older rows. */
  rules?: number;
  /** Rules that looked at it and left it, where none did anything. */
  asked?: number;
}

export interface Webhook extends Base {
  workspace_id: ID;
  project_id: ID | null;
  name: string;
  url: string;
  /** Comma-separated event names. */
  events: string;
  enabled: number;
  direction: HookDirection;
  format: HookFormat;
  last_status: number | null;
  last_error: string | null;
  last_sent_at: number | null;
  /** When something last arrived at an incoming hook, and what came of it. Missing on older rows. */
  last_received_at?: number | null;
  last_result?: HookResult | null;
  /** The header its own key is sent in, when it has one. The key itself never leaves the server. Missing on older rows. */
  auth_header?: string | null;
  /** Incoming hooks only, and only for the person who can already see the row. */
  secret?: string;
}

export interface Notification extends Base {
  workspace_id: ID;
  user_id: ID;
  /** What happened; the list is in docs/notifications.md. A device meets kinds newer than itself, so it is a string. */
  kind: string;
  title: string;
  body: string | null;
  task_id: ID | null;
  page_id: ID | null;
  /** Where to go when it is about neither one task nor one page. */
  project_id: ID | null;
  /** The conversation, when it is about something somebody said in one. */
  channel_id: ID | null;
  /** The ballot, when it is a question the workspace is being asked. */
  decision_id: ID | null;
  /** The meeting, when somebody was made responsible for a point on it. */
  meeting_id: ID | null;
  /**
   * The support conversation, when a visitor wrote through a widget. Missing,
   * not null, on rows a device synced before it existed — read defensively.
   */
  conversation_id?: ID | null;
  /** The incident, when somebody was put on one or a P1 was opened. Missing on older rows. */
  incident_id?: ID | null;
  /** The product or topic, when it moved on the roadmap. Missing on older rows. */
  product_id?: ID | null;
  /** A path in the app, for what has no field of its own here: a KPI, a budget, a mail. Missing on older rows. */
  link?: string | null;
  actor_id: ID | null;
  read_at: number | null;
  archived_at: number | null;
}

export interface Activity extends Base {
  workspace_id: ID;
  project_id: ID | null;
  task_id: ID | null;
  page_id: ID | null;
  /** A product's or topic's own trail. */
  product_id?: ID | null;
  actor_id: ID;
  verb: string;
  field: string | null;
  old_value: string | null;
  new_value: string | null;
  /** The door it came through when not the actor at a screen: `assistant`, `rule`, `hook`, … Missing on older rows. */
  via?: string | null;
  cause_id?: ID | null;
  /** What the rule or hook was called then — the row itself may be gone. */
  cause_name?: string | null;
}

/**
 * A tombstone that was itself thrown away.
 *
 * Emptying the trash cannot simply drop the row: deletion here *is* the
 * tombstone, and a device holding one would keep offering to put the thing back.
 * So the row goes and this marker takes its place — small enough to keep, and
 * enough for every device to forget the same thing.
 */
export interface Purge extends Base {
  workspace_id: ID;
  entity: EntityName;
  row_id: ID;
  /** `manual` if somebody pressed the button, `retention` if the clock did; `role` and `place` if it is only gone for whoever is told. */
  reason: 'manual' | 'retention' | 'role' | 'place';
}

/* ---------------------------------------------------------------- support */

/**
 * How a widget learns who is writing.
 *
 * `signed`: the host site signs a short-lived token on its own server, so the
 * name and address are as true as that site's login. `anonymous`: whatever
 * the visitor typed, shown as unverified wherever it appears.
 */
export type WidgetIdentity = 'signed' | 'anonymous';
export type ConversationStatus = 'open' | 'resolved';
export type ConversationAuthor = 'visitor' | 'agent' | 'bot';
/** What the model does in a widget: nothing, drafts for the team, or answers first. */
export type WidgetAssistant = 'off' | 'suggest' | 'answer';

/** One fact about a signed-in visitor the host may put in its token, and what the model calls it. */
/** A screen of the host's app a widget's model may send a visitor to: what it is called, and where. */
/** A name the knowledge writes, and what the visitor's screen says instead, per language. */
export type WidgetTerms = Record<string, Record<string, string>>;

export interface WidgetAppScreen {
  name: string;
  /** On the host's own origin: `/` and a path, no scheme, no host. */
  path: string;
}

/**
 * Something the host's app can do for the visitor, and a widget's model may
 * offer: open a form filled in, or change something at once (`saves`). The
 * host page carries it out, in the visitor's browser and on their own login,
 * after they have pressed the button — never the model and never this server.
 */
export interface WidgetAppAction {
  /** The name the host page has registered it under. */
  name: string;
  label: string;
  saves: boolean;
  fields: { key: string; label: string }[];
}

export interface WidgetContextField {
  /** The name inside the token's `ctx` claim. */
  key: string;
  /** What the model and the visitor read, e.g. "Plan". */
  label: string;
  /** Up to `CONTEXT_LONG_VALUE_MAX` characters rather than `CONTEXT_VALUE_MAX`; absent on a short field. */
  long?: boolean;
}

/**
 * A chat window embedded on somebody else's site, for one audience.
 *
 * It belongs to a project because that is the visibility rule people already
 * understand: whoever can see the project sees its conversations, and a
 * conversation that turns into work becomes a task there.
 */
export interface Widget extends Base {
  workspace_id: ID;
  project_id: ID;
  name: string;
  /** Exact origins allowed to frame it, e.g. `https://example.com`. */
  origins: string[];
  identity: WidgetIdentity;
  /** The first thing a visitor reads. */
  greeting: string | null;
  /** `#rrggbb`, or null for the app's accent. */
  color: string | null;
  /** Who is told about a new message. Empty means the workspace's owners and admins. */
  agents: ID[];
  enabled: number;
  /**
   * The Reply-To of a support email: a connected inbox, so the visitor's answer
   * reaches the conversation. Null leaves the instance's own.
   */
  reply_to: string | null;
  assistant: WidgetAssistant;
  /** The pages the model may read, and nothing else. */
  knowledge: ID[];
  /**
   * 1: the pages under each of `knowledge` are read too, on the same terms.
   * Optional because a widget synced before the column existed has none.
   */
  knowledge_subpages?: number;
  /** Answers a day the model may give from this widget. */
  assistant_budget: number;
  /**
   * The facts about a signed-in visitor the host may send in its token's `ctx`
   * claim, and the only ones kept: anything else in the claim is dropped.
   * Read defensively — a widget synced before the column existed has none.
   */
  context_fields?: WidgetContextField[];
  /**
   * How the model writes for this business, in the admin's words: the form of
   * address, names it never translates. Optional because a widget synced
   * before the column existed has none.
   */
  assistant_style?: string | null;
  /**
   * The screens of the host's app the model may link a visitor to. Optional
   * because a widget synced before the column existed has none.
   */
  app_screens?: WidgetAppScreen[];
  /** What the host's app can do when the visitor agrees. Optional, as above. */
  app_actions?: WidgetAppAction[];
  /**
   * What the host's app calls a name the knowledge writes, per language the
   * visitor may write in: `{ de: { 'Add Staff': 'Mitarbeiter hinzufügen' } }`.
   * Optional because a widget synced before the column existed has none.
   */
  terms?: WidgetTerms;
  /** What the window's start page offers to ask. Optional: older synced rows have none. */
  questions?: string[];
  /**
   * 1: the start page says who of the team is here and how long an answer
   * usually takes. Off unless switched on, because it tells anybody on the
   * site a colleague's first name before a word is written.
   */
  show_team?: number;
  /** When the team is there, in the admin's words: "Mon–Fri, 9:00–17:00". */
  hours?: string | null;
  /**
   * Questions with what their answer has to be, one string each: "How much is
   * the Team plan? = 49" (`testOf`). Optional: older synced rows have none.
   */
  test_questions?: string[];
  created_by: ID | null;
}

/** One visitor's thread with one widget. A visitor has exactly one per widget. */
export interface Conversation extends Base {
  workspace_id: ID;
  project_id: ID;
  widget_id: ID;
  /** The host site's user id when signed; a random id when anonymous. */
  visitor_id: string;
  visitor_name: string | null;
  visitor_email: string | null;
  /** Whether the name and address came from a signed token. */
  verified: number;
  status: ConversationStatus;
  assignee_id: ID | null;
  task_id: ID | null;
  last_message_at: number | null;
  last_author: ConversationAuthor | null;
  /** The newest message the team has seen. Shared: one person reading is the team reading. */
  agent_read_at: number | null;
  visitor_read_at: number | null;
  /** When the model handed over, the visitor asked for a person, or a person took the conversation. */
  handover_at: number | null;
  /**
   * Who asked for a person: `model` — it was unsure, and keeps answering what
   * its pages cover until a person writes; `visitor` — they asked, or were
   * upset, and it keeps answering all the same; `member` — a person answered,
   * and the model is quiet until somebody of the team gives the conversation
   * back to it, or the visitor writes on after it was resolved.
   * Read defensively: null on a conversation handed over before the column,
   * which stays as quiet as it was.
   */
  handover_by?: HandoverBy | null;
  /**
   * Since when somebody of the team is waited for; null while nobody is. Read
   * through `waitingSince`, where `waitsForTeam`: a conversation from before
   * the column has none, and a resolved one keeps its last.
   */
  waiting_since?: number | null;
  /** Who closed it; null while it is open, and on one closed before the column. */
  resolved_by?: 'visitor' | 'member' | 'silence' | null;
  /** What the visitor wants and what was tried, in the model's words, for whoever picks it up. */
  handover_note?: string | null;
  /** What the team says to itself about it, oldest first. The visitor's side has no way to these. */
  notes?: { by: ID; at: number; body: string }[];
}

/** Who asked for a person in a support conversation. See `Conversation.handover_by`. */
export type HandoverBy = 'model' | 'visitor' | 'member';

/**
 * Why a question went to the team: `unsure` — no page the assistant was given
 * answers it; `asked` — the visitor wants a person, or is upset; `budget` — the
 * day's answers are spent; `failed` — the model did not answer, or not in a way
 * that could be read.
 */
export type HandoverReason = 'unsure' | 'asked' | 'budget' | 'failed';

/** A picture or file sent in a conversation. */
export interface ConversationFile {
  hash: string;
  name: string;
  type: string;
  size: number;
  width?: number | null;
  height?: number | null;
}

export interface ConversationMessage extends Base {
  workspace_id: ID;
  conversation_id: ID;
  author: ConversationAuthor;
  /** The member who wrote it; null for the visitor and for the model. */
  author_id: ID | null;
  body: string;
  files: ConversationFile[];
  /** The knowledge pages a model's answer rests on, by title — as they were called when it answered. */
  sources: string[];
  /** The same pages by id, in the same order. Read defensively: a line synced before the column has none. */
  source_ids?: ID[];
  /**
   * The addresses a model's line may link to, checked by the server against the
   * pages it was given; a link to anything else is drawn as its words. Empty
   * on every line but the model's, and on its lines written before the check.
   */
  links?: string[];
  /**
   * Why this went to the team: on the assistant's line that handed over, and on
   * the visitor's lines it was the answer to. Null on everything else. Read
   * defensively: a line synced before the column has none, whatever it said.
   */
  handover?: HandoverReason | null;
  /** What the visitor can tap under a model's line: questions to go on with, or the answers to one it asked back. */
  suggestions?: string[];
  rating?: AnswerRating | null;
  /** The screen of the site a visitor's line was written on, as the page called it. */
  page?: string | null;
  /** What a model's line offers to do in the host's app. */
  action?: ProposedAction | null;
  /** The member who gave the model the fact this answer rests on. */
  confirmed_by?: ID | null;
}

/** An action as it was offered: with its values, and what came of it. The host's page said the last. */
export interface ProposedAction {
  name: string;
  label: string;
  saves: boolean;
  values: { key: string; label: string; value: string }[];
  outcome?: 'done' | 'failed';
}

/**
 * What became of a model's answer. The first four are the visitor's word;
 * `again` is where they had to ask the same thing once more.
 */
export type AnswerRating = 'helped' | 'wrong' | 'incomplete' | 'beside' | 'again';

export interface EntityMap {
  user: User;
  member: Member;
  team: Team;
  teamMember: TeamMember;
  project: Project;
  projectMember: ProjectMember;
  state: State;
  label: Label;
  field: Field;
  fieldValue: FieldValue;
  baseline: Baseline;
  budget: Budget;
  budgetLine: BudgetLine;
  budgetActual: BudgetActual;
  budgetScenario: BudgetScenario;
  product: Product;
  productGroup: ProductGroup;
  productPrice: ProductPrice;
  productCost: ProductCost;
  productContributor: ProductContributor;
  productCapability: ProductCapability;
  productPart: ProductPart;
  promotion: Promotion;
  productScenario: ProductScenario;
  productLink: ProductLink;
  roadmapView: RoadmapViewRow;
  dashboard: Dashboard;
  rate: Rate;
  vendor: Vendor;
  component: Component;
  move: Move;
  share: Share;
  task: Task;
  relation: Relation;
  cycle: Cycle;
  module: Module;
  kpi: Kpi;
  kpiTarget: KpiTarget;
  kpiReading: KpiReading;
  decision: Decision;
  decisionOption: DecisionOption;
  decisionVote: DecisionVote;
  meeting: Meeting;
  agendaItem: AgendaItem;
  application: Application;
  incident: Incident;
  incidentUpdate: IncidentUpdate;
  pageStatus: PageStatus;
  pageType: PageType;
  page: Page;
  artboard: Artboard;
  comment: Comment;
  attachment: Attachment;
  view: View;
  timeEntry: TimeEntry;
  template: Template;
  automation: Automation;
  webhook: Webhook;
  notification: Notification;
  activity: Activity;
  intake: Intake;
  channel: Channel;
  message: Message;
  channelRead: ChannelRead;
  mailbox: Mailbox;
  secret: Secret;
  environment: EnvironmentRow;
  purge: Purge;
  widget: Widget;
  conversation: Conversation;
  conversationMessage: ConversationMessage;
  testBrief: TestBrief;
  testRun: TestRun;
  codeRef: CodeRef;
}

/* ---------------------------------------------------------------- testing */

export const TEST_BRIEF_READINESS = ['ready', 'needs_info', 'draft'] as const;
export type TestBriefReadiness = (typeof TEST_BRIEF_READINESS)[number];

export const TEST_BRIEF_SOURCES = ['ai', 'mcp', 'human'] as const;
export type TestBriefSource = (typeof TEST_BRIEF_SOURCES)[number];

export const TEST_RUN_VERDICTS = ['in_progress', 'passed', 'failed', 'blocked'] as const;
export type TestRunVerdict = (typeof TEST_RUN_VERDICTS)[number];

export const TEST_STEP_STATUSES = ['pass', 'fail', 'skip'] as const;
export type TestStepStatus = (typeof TEST_STEP_STATUSES)[number];

export const TEST_ENVIRONMENTS = ['preview', 'staging', 'production', 'local'] as const;
export type TestEnvironment = (typeof TEST_ENVIRONMENTS)[number];

export const CODE_REF_PROVIDERS = ['github', 'gitlab'] as const;
export type CodeRefProvider = (typeof CODE_REF_PROVIDERS)[number];

export const CODE_REF_KINDS = ['pr', 'commit'] as const;
export type CodeRefKind = (typeof CODE_REF_KINDS)[number];

export const CODE_REF_STATES = ['draft', 'open', 'merged', 'closed'] as const;
export type CodeRefState = (typeof CODE_REF_STATES)[number];

export const CODE_REF_REVIEWS = ['pending', 'approved', 'changes_requested'] as const;
export type CodeRefReview = (typeof CODE_REF_REVIEWS)[number];

export const CODE_REF_CI = ['pending', 'success', 'failure'] as const;
export type CodeRefCi = (typeof CODE_REF_CI)[number];

export interface TestStep {
  id: string;
  title: string;
  instructions: string;
  expected: string;
}

export interface TestStepResult {
  step_id: string;
  status: TestStepStatus;
  note?: string;
}

/**
 * A plain-language, audience-adapted test plan hanging off a task.
 * Kept separate from `tasks.description` so engineering context and
 * tester-facing checklists stay decoupled.
 */
export interface TestBrief extends Base {
  workspace_id: ID;
  project_id: ID;
  task_id: ID;
  readiness: TestBriefReadiness;
  summary: string;
  where_to_test: string | null;
  preconditions?: string[];
  steps?: TestStep[];
  risks?: string[];
  open_questions?: string[];
  source_kind: TestBriefSource;
  model: string | null;
  source_fingerprint: string;
  authored_by: ID | null;
}

/**
 * One execution round of testing on a task (Pass / Fail / Blocked),
 * tracking exact build metadata and per-step verdicts.
 */
export interface TestRun extends Base {
  workspace_id: ID;
  project_id: ID;
  task_id: ID;
  brief_id: ID | null;
  round: number;
  tester_id: ID | null;
  verdict: TestRunVerdict;
  environment: TestEnvironment;
  environment_url: string | null;
  commit_sha: string | null;
  pr_number: number | null;
  step_results?: TestStepResult[];
  notes: string | null;
  started_at: number;
  finished_at: number | null;
}

/**
 * A GitHub/GitLab PR, commit, or preview deployment linked to a task
 * via inbound webhooks.
 */
export interface CodeRef extends Base {
  workspace_id: ID;
  project_id: ID;
  task_id: ID;
  provider: CodeRefProvider;
  kind: CodeRefKind;
  external_id: string;
  repo: string;
  number: number | null;
  title: string;
  url: string;
  branch: string | null;
  author: string | null;
  state: CodeRefState;
  head_sha: string | null;
  review_state: CodeRefReview | null;
  ci_status: CodeRefCi | null;
  ci_url: string | null;
  preview_url: string | null;
  deploy_env: string | null;
  deploy_state: CodeRefCi | null;
  summary: string | null;
}

/* ------------------------------------------------------------------- chat */

/**
 * A conversation: a named channel, or the direct one between two people.
 *
 * A direct channel's `id` is derived from its two members rather than invented
 * — see `chat.ts`. That is what lets two people open a conversation with each
 * other while both are offline and still end up in one conversation.
 */
export interface Channel extends Base {
  workspace_id: ID;
  /** Set to tie the channel to a project; it then follows that project's visibility. */
  project_id: ID | null;
  kind: ChannelKind;
  /** Lowercase and dash-joined. Empty for a direct conversation, which has no name of its own. */
  name: string;
  topic: string | null;
  is_private: number;
  /** Who can see it. Empty means the workspace, not nobody. */
  members: ID[];
  /** Who may change that list: anybody in it, or only its creator and workspace admins. */
  invite_policy: InvitePolicy;
  archived_at: number | null;
  created_by: ID | null;
}

export interface Message extends Base {
  workspace_id: ID;
  channel_id: ID;
  author_id: ID | null;
  body: string;
  /** The message this one answers, for a short thread inside the stream. */
  reply_to: ID | null;
  /** `{ "👍": [userId, …] }` — the same shape comments use. */
  reactions: Record<string, ID[]>;
  /** Stamped by the server when the body changes, never taken from a client. */
  edited_at: number | null;
}

/**
 * How far one person has read one conversation.
 *
 * Private to them: where somebody has got to is nobody else's business, and a
 * read receipt is deliberately not a feature here.
 */
export interface ChannelRead extends Base {
  workspace_id: ID;
  channel_id: ID;
  user_id: ID;
  last_read_at: number;
  notify: ChannelNotify;
}

/* ------------------------------------------------------------------- mail */

/** How the connection to a mail server is protected. Same three as the relay. */
export type MailEncryption = 'none' | 'starttls' | 'tls';

/** Who may read a mailbox — see `canReadMailbox`, which is the one place that decides. */
export type MailboxAccessLevel = 'workspace' | 'members';

/** What the poller made of its last attempt. */
export type MailboxStatus = 'never' | 'ok' | 'failing';

/**
 * A mail account this workspace has connected.
 *
 * The credential is not here. `password` is a `secret` in the registry, so it
 * is never sent to a client and never written by one — it goes in through its
 * own admin-only route, sealed with the instance key, and the screen shows only
 * whether one is set. See `docs/mail.md`.
 */
export interface Mailbox extends Base {
  workspace_id: ID;
  /** The address itself, folded to lower case. `support@calendoora.de`. */
  address: string;
  /** What to call it on screen. Empty means show the address. */
  name: string;
  host: string;
  port: number;
  encryption: MailEncryption;
  /** Usually the address, sometimes not — Microsoft and a few hosts differ. */
  username: string;
  /** Which folders to read. Empty means INBOX alone. */
  folders: string[];
  access: MailboxAccessLevel;
  /** Who may read it, when `access` is `members`. Empty means nobody. */
  members: ID[];
  enabled: number;
  /** How far back to fetch on the first pass. 0 means everything. */
  sync_days: number;
  created_by: ID | null;
  last_sync_at: number | null;
  last_error: string | null;
  last_status: MailboxStatus;
  message_count: number;
}

/**
 * One message, as it is handed to a reader.
 *
 * Not an entity and deliberately not synced — see the registry's note on
 * `mailbox`. This is the shape the API and MCP return, which is why the body is
 * optional: a search returns a hundred of these and none of them carry one.
 */
export interface MailMessage {
  id: ID;
  mailbox_id: ID;
  /** The address of the mailbox it was found in, so a result set can say where. */
  mailbox: string;
  folder: string;
  message_id: string;
  /** The header that ties a reply to what it answers, when there was one. */
  thread_key: string;
  subject: string;
  from_name: string;
  from_address: string;
  to_addresses: string[];
  cc_addresses: string[];
  /** When the message says it was sent, as epoch milliseconds. */
  sent_at: number;
  seen: number;
  has_attachments: number;
  size: number;
  snippet: string;
  body?: string;
  attachments?: MailAttachment[];
}

export interface MailAttachment {
  id: ID;
  message_id: ID;
  filename: string;
  mime: string;
  size: number;
  /** Where in the message it is, so the bytes can be fetched on demand. */
  part: string;
}

/* --------------------------------------------------------- sync protocol */

export interface Mutation {
  /** Client-generated, so retries are idempotent. */
  id: ID;
  entity: EntityName;
  entityId: ID;
  op: 'upsert' | 'delete';
  /** Only the fields the user actually touched. */
  patch: Record<string, unknown>;
  hlc: HLC;
  /**
   * The button somebody pressed, when this is part of what it does. Their change all the same; the history says how.
   * A rule's id, or `SENT_BACK` for the one the app was born with whose two changes are one thing to say.
   */
  button?: ID;
  /** Beside `button`: its steps that came to nothing on this task, for the button's log. Nothing else can know them. */
  short?: StepShort[];
  /**
   * Beside `button`: what the same press has changed about the task this one is
   * about. A comment that says "Finished" is refused with a move that was
   * refused. A `press` has a list of its own.
   */
  after?: ID[];
  /**
   * Set when this is no edit at all but the part of a button only the server
   * can do, pressed without a connection. The entity is the button then, and
   * `patch` is empty.
   */
  press?: QueuedPress;
}

/** A step that did nothing, by its number, and why. `needs` is what a column asked for. */
export interface StepShort {
  index: number;
  why: string;
  needs?: string[];
}

/** What is left of one press on one task: a message, a new task, a call. */
export interface QueuedPress {
  task_id: ID;
  /** The steps still to do, by their number in the button as it was pressed. */
  steps: number[];
  answers: Record<string, string>;
  /** The version of the button that was on the screen. Another one is not what somebody pressed. */
  saved_at: number | null;
  /** The edits this press made itself. A message about a move does not go out beside a move that was refused. */
  after: ID[];
}

export interface PushRequest {
  workspaceId: ID;
  clientId: string;
  mutations: Mutation[];
}

export interface PushResponse {
  /** Mutation ids that were applied or already known. */
  accepted: ID[];
  /**
   * `status` is the HTTP status the error would have had; 5xx is the server
   * failing, not a refusal. `code` names a refusal a device can say in its own
   * language — the reason is the server's English, and a refusal that only
   * ever happens on the way back from being offline is read by somebody who
   * was not looking at the screen when they made the change.
   */
  rejected: { id: ID; reason: string; status?: number; code?: string }[];
  /** Server-side values for rows the server rewrote (e.g. task identifiers). */
  patched: ChangeSet;
  cursor: number;
}

export type ChangeSet = { [K in EntityName]?: Record<string, unknown>[] };

export interface PullResponse {
  changes: ChangeSet;
  cursor: number;
  /**
   * The server truncated this page and has more to give from `cursor`.
   *
   * Stated rather than inferred: a client guessing from "was any page exactly
   * full" is right until a workspace has exactly a page of changes, and being
   * wrong there means it silently stops syncing.
   */
  hasMore?: boolean;
  /** Server asks the client to drop its cache and re-pull from zero. */
  reset?: boolean;
  /**
   * Where the server stood when it answered. A device that begins with nothing
   * says it again (`fresh`) with every page of the same pull: what was closed or
   * opened to somebody before that is in the rows it is sent already.
   */
  upto?: number;
  now: number;
}

export interface SessionInfo {
  /** `two_factor` is derived rather than stored on the row: the secret itself never leaves the server. */
  user: User & { two_factor?: boolean };
  workspaces: (Workspace & { role: WorkspaceRole })[];
  token?: string;
  /**
   * Whoever holds the *instance* — the account that claimed the server, not an
   * owner of a workspace inside it. It is what decides whether Settings shows
   * the relay, the bot token and the model key at all.
   */
  instanceAdmin?: boolean;
}

/* ------------------------------------------------------------ task review */

/**
 * What a review can say about, and what happens when it is applied.
 *
 * `title` and `description` are the two fields a suggestion may rewrite, and
 * they are named here rather than left as a free string so that a model
 * inventing a third one is caught by the parser instead of by `update()`.
 */
export type ReviewField = 'title' | 'description';

export const REVIEW_FIELDS: ReviewField[] = ['title', 'description'];

/**
 * What a finding is about. The kind is a label for the reader — nothing
 * branches on it — so a model naming a kind nobody thought of is not an error.
 */
export type ReviewKind = 'title' | 'description' | 'acceptance' | 'scope' | 'other';

export interface ReviewFinding {
  kind: ReviewKind;
  /** What is unclear, in one sentence, addressed to whoever wrote the task. */
  problem: string;
  /**
   * The field this finding offers to rewrite, and the text to put there.
   *
   * Both or neither. A finding with no replacement is an observation somebody
   * has to act on themselves — worth showing, and shown without a button,
   * because a button that does nothing is worse than no button.
   */
  field?: ReviewField;
  replacement?: string;
}

export interface TaskReview {
  verdict: 'clear' | 'needs-work';
  /** One sentence. The thing somebody reads before deciding to read the rest. */
  summary: string;
  findings: ReviewFinding[];
  /**
   * What only a person can answer.
   *
   * Kept apart from the findings on purpose: a model that cannot tell which
   * export is meant must ask rather than pick one and write it into the
   * description with confidence. These are offered as a comment, so the
   * ambiguity lands on the person who can settle it.
   */
  questions: string[];
  /**
   * The task as it was when this was written.
   *
   * Echoed back so the panel can notice it is talking about text that has since
   * been edited, rather than offering a replacement for a paragraph that is no
   * longer there.
   */
  reviewed_at: number;
  /** Which model answered, so the panel can say so without guessing. */
  model: string;
}

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
