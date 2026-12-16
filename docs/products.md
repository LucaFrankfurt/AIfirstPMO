# Products

What the organisation sells, what it costs to deliver, and whether selling it is
worth doing — prices, packages, campaigns, break-even, simulations and what a
customer is worth over their life. And, read from the other side, how ready each
product is and what work is part of it: the [roadmap](#the-roadmap).

Off by default. A workspace admin switches products on under **Settings →
Workspace**; until then there is no sidebar entry and MCP refuses. Turning them
off again hides the screens and keeps the rows.

**Independent of budgets, on purpose.** The two look adjacent and ask opposite
questions: a budget is money the organisation has decided to spend, a product is
money it hopes to take in, and a team modelling what it sells is not thereby
tracking what it spends. Where both are on they meet in exactly one word — the
cost category, which a product cost and a budget line share — so the two can be
read side by side without a translation table.

## The shape of it

| | |
|---|---|
| **Product** | Something that is sold. A name, a currency, an owner, what one unit *is*, how much of something it contains, and — where it is delivered — how many of it one delivery can take. **Not** how often it is charged: that is the price's. |
| **Group** | A family of products, for the reports that ask about a line of business. Flat: a product belongs to one or to none. |
| **Price** | One price it can be sold at. A product has several; which applies is worked out from the order size and the day. |
| **Cost** | What it costs to have and to deliver, and — the field a break-even is made of — what that cost varies with. |
| **Contributor** | Somebody outside the organisation who is part of it: the external speaker, the trainer, the subcontractor. A person with a fee, not a cost line named after them. |
| **Capability** | One thing a product can do, named once for the whole workspace. |
| **Part** | One product inside a package. |
| **Promotion** | A campaign: a price that is different for a while, what it applies to, what running it costs and what it is expected to sell. |
| **Scenario** | A set of assumptions kept beside the catalogue rather than instead of it. |
| **Link** | A piece of work — a project, a module, a cycle, a task, a page — that is part of a product. See [the roadmap](#the-roadmap). |
| **Topic** | Something on the roadmap that is not sold — a feature, an initiative — and may become a product. A row of `products` the catalogue leaves out. See [topics](#topics-on-the-roadmap-not-in-the-catalogue). |

Everything is **workspace-wide**, with no `project_id` anywhere, and that is the
one scoping decision here worth defending. A budget, a cycle and a KPI carry the
three-state project scope because each of them is *about* some projects; a
catalogue is not. What a company sells is the same fact for everybody in it, and
scoping it would mean a price list that reads differently depending on which
projects you happen to be on — the worst possible property for the document
sales, delivery and finance are meant to be arguing from.

## Money is an integer, and so is every proportion

Amounts are whole numbers of **minor units** and proportions are **basis
points**, both borrowed from the budget rather than restated. `docs/budgets.md`
gives the reasoning; the short version is that `0.1 + 0.2` is not `0.3` and a
catalogue is a column of numbers that gets added up and compared to another
column that was added up differently.

One currency per product, and nothing anywhere converts between two. A catalogue
in two currencies is two totals.

## What a campaign does, and what it has to earn back

The campaign screen showed only what somebody typed: a percentage, a window, a
spend. Not one figure was computed, so "50% off Buchung" never said 64 € becomes
32 €, and nothing anywhere said what that costs.

`promotionReach` answers it **per covered product**, because a campaign covering
four products discounts four different prices and the sum of them is a figure
nobody can act on without a volume mix nothing here records. The discounted price
it reports is that campaign *alone*.

`promotionBreakEven` says when it starts paying. Every sale that would have
happened anyway costs the discount; every sale the campaign *causes* earns what
is left. With `b` the baseline, `u` the expected uplift and `c` the contribution
after the discount:

    spend + b × discount = b × u × c        →        b = spend / (u × c − discount)

Two of its three answers are not numbers, and it returns words for them rather
than 0 and Infinity: a campaign with no spend that earns more per extra sale than
it gives away on the rest pays at **any** volume, and one whose expected uplift
cannot cover the discount pays at **none** — an uplift of zero included, because
a discount nobody expects to sell more is a giveaway and the arithmetic should
say so rather than divide by zero.

**This is the first thing that uses `uplift_bps`, and the distinction is the
point.** `TODO.md` records that a simulation deliberately does not raise its
volumes by the expected uplift: a projection that silently inflates itself by a
number nobody has been held to is the kind of confident wrong figure this
repository is written against. A break-even is the opposite move — it makes the
guess load-bearing *and* visible, and answers "at what point would this have been
worth it", which is a question about the assumption rather than a forecast
dressed as a fact. The sheet names whose number it is.

`stackedPromotions` reports two live campaigns that will both be applied to one
product. `promotedPrice` stacks them — deliberately, deepest discount first, so
two devices reach one answer — and what it cannot do is tell anybody: two 50%
campaigns make a product 25% of list, and the only place that showed was a price
three screens away that looked wrong. Same reporting `overlappingPrices` does one
floor down, for the same reason: the arithmetic is fine, the surprise is not.

## A package is a product

`kind: 'bundle'`, and a `product_parts` row per thing inside it. Not a table of
its own — which is the whole design. A package has an owner, a price,
capabilities, costs and a break-even exactly as a single product does, so every
screen, every total and every tool works on it without knowing which it is
holding.

The alternative was a `bundles` table with a price, a list of members and a
second set of everything. That is the shape where the catalogue total counts a
package and its parts twice, and where somebody has to remember which of the two
reports is the one that does not.

**The form asks which it is**, and for a while it did not. `kind` was written as
`single` on every create and changed only by a button inside the package tab's
empty state — so the one screen that names packages was the one you reached by
opening a tab that said *this is not a package*. Nothing threw and the form
looked complete; the conclusion a person drew was that packages could not be
modelled at all. A product already holding parts cannot go back to single,
because `unitCosts` recurses through them whatever the kind says. `forms.test.ts`
now refuses any field the create call pins on the form's behalf beyond the two
that are bookkeeping.

What the package adds is the comparison: **what it would cost bought part by
part**, against what it actually costs. A package priced *above* its parts is a
real thing — a managed service is worth more than its licences — and it should
be seen on purpose rather than discovered by a customer. A part with no price of
its own is counted and named rather than silently omitted, because a list value
missing a component is a discount figure that is wrong in the flattering
direction.

**A package costs what its parts cost**, and only the unit half of it. Selling one
package hands over `quantity` of each part, so `quantity ×` the part's unit cost
is exactly what it costs to deliver — at any depth, memoised, and cycle-guarded
because a client's mirror can hold a stale ring for the length of one sync.
Without this a bundle of two seminars with no cost rows of its own comes out at a
hundred per cent margin, which is the most confident wrong number the catalogue
could produce.

The fixed half deliberately does *not* roll up. A part's `period` cost is a
monthly bill the business pays once — the platform licence does not cost twice
because a package also references it — and adding it here would count it again in
every total that sums both. Whose delivery a package shares is a question only
the team can answer, so a package carries its own `delivery` rows and nothing is
invented.

A package may not contain itself at any depth. That is the one rule in the write
path here that **refuses** rather than corrects, because every correction
available is a guess at what somebody meant — and the failure mode is a walk
that never terminates, inside a write transaction, on a row a client will retry.

## The billing period belongs to the price

A product does not carry one, and the first real subscription modelled here is
why. The same product is sold **monthly, yearly and two-yearly at once** — those
are three prices, not three products — so a single field on the product was one
answer to a question with several. It shipped as `Product.billing` and it is
gone; `ProductPrice.recurrence` is where the period lives and always was.

That had a consequence worth writing down, because it is the shape of mistake
this whole file is written to avoid. `priceFor` ranked candidates by
`a.amount - b.amount`, and those numbers do not mean the same thing:

| | on the row | per month |
|---|---:|---:|
| Monthly | 4 900 | **4 900** |
| Yearly | 49 000 | **4 083** |

The raw comparison called the monthly price cheaper. Per month it is the dearer
of the two. So a recurring price now ranks by what it costs per month
(`comparableAmount`) and a one-off ranks by itself — and a product carrying both
is **named rather than averaged**: `mixedPeriods` says so and the screens print
the sentence, because a licence with a one-off setup fee has no single figure
that is not an assumption about how long somebody stays.

`priceFor` also takes a `recurrence` now. A screen quoting "per month" and a
customer who has chosen to pay yearly are asking different questions, and
neither is the other's answer.

## A price change is two rows, not an edit

There is no `product_price_versions` table and there should not be one. A page
has versions because its body is **overwritten** — the old text exists only if
something copied it first. A price is never overwritten: raising one closes a
window and opens another, so the old row, with its `valid_to` in the past,
already *is* the historical price, and `priceFor` has always read it that way. A
second table would be a copy of rows that are still there.

`raisePrice` returns the two rows so the client and MCP cannot disagree about
the boundary, and the boundary is the part worth stating: the old window closes
the **day before** the new one opens. Sharing a day would leave both live for
twenty-four hours, which is exactly the mistake the whole thing exists to
prevent — and `overlappingPrices` reports it when it happens anyway, rather than
resolving it, because which of two live prices was meant is not ours to guess.

The change has to land **inside the window the old price already has**, and
`priceChangeRefusal` says so before anything is written. Both ways out of it are
silent. A day on or before its `valid_from` closes the old window before it
opened, and an inverted window matches *no* day — the old amount does not become
history, it disappears, from the history table and from `priceFor` alike. A day
after its `valid_to` is the mirror: the close date moves *later* than the end
somebody already set, quietly reselling a price that had stopped, and the new row
inherits that same past `valid_to` and is born inverted too. Nothing in the
schema forbids `valid_to < valid_from` and nothing downstream reports it, so the
form greys the button out and names the end that is wrong, and `raisePrice`
throws for a caller that asked anyway.

What counts as "the same price over time" is a **lane**: same kind, same billing
period, same threshold, same commitment. A list price and a ten-seat volume price
are two lanes and both live at once; last year's list price and this year's are
one lane, one after the other. It is derived from those fields rather than stored,
because it is a fact about them and would go stale as one of them changed.

**The commitment joined the lane after a real catalogue did not fit.** The first
one modelled here sells a module at three terms at once — 64 € a month with no
commitment, 59 € on a year, 54 € on two — all billed monthly, all list prices,
all for one seat. Those three differ in nothing the lane knew about, so they
landed in one: `overlappingPrices` reported three collisions and `priceHistory`
read 64 → 59 → 54 as a price cut twice. They are three offers standing side by
side.

So `ProductPrice.term_months` sits beside `recurrence`, and for the same reason
the billing period moved off the product before it: the product holds one number
and the catalogue has several. Null means "whatever the product says" and is what
nearly every price means — a price that defers and a price stating the same
figure share a lane, because they are the same offer written two ways. `0` is an
explicit *no commitment* and is not the same as null: one says it, the other
defers. `retentionOf` takes the price's term when there is one, so a cheaper
two-year price is valued over the two years the customer actually signed for.

## Which price applies

Three filters and one preference, in this order:

1. **Kind.** `internal` is never picked unless it is asked for. A transfer price
   is not a discount and must not land in a revenue figure.
2. **Validity.** A window that has closed is not a price. Neither is one that has
   not opened — which is the case somebody enters in October for January and
   would otherwise see applied in October.
3. **Quantity.** Only prices whose `min_quantity` the order reaches.

Of what is left, the **highest `min_quantity`** wins: the most specific volume
tier the order qualifies for. The lowest amount settles a tie, because two tiers
at one threshold is somebody mid-edit and the customer should not pay for that;
the id settles the last one, so two devices holding the rows in different orders
reach the same price rather than a mergeable-looking pair of different ones.

**No applicable price is `null`, never zero.** Everything derived from it is null
as well, and every screen says "not priced". A product nobody has priced and one
priced at nothing look identical as a number and are not the same claim.

## What a cost varies with

`CostCategory` says what a cost *is* — the budget's vocabulary, shared. `basis`
says what it **varies with**, which is the only property that changes the
arithmetic:

| `basis` | Incurred | Examples |
|---|---|---|
| `period` | Every month the product exists | A platform licence, the tooling, a retainer |
| `delivery` | Each time it is delivered, whoever attends | The room, the catering, a speaker's day fee |
| `unit` | Per unit sold | The printed handbook, the payment fee, a licence passed through |

`period` and `delivery` are both fixed. They are separated because a seminar run
four times a year and one run monthly have the same room hire per run and very
different room hire per year, and one number cannot say both.

An external contributor's fee is folded in as a cost of exactly its own basis.
That is the point of them sharing the enum: a speaker on a day fee is a delivery
cost and has to be one *everywhere*, or the margin and the break-even disagree
about the same product. That they are also people — with an organisation, an
address, and a calendar somebody has to check before moving a date — is why they
are a table of their own rather than a cost line named after them.

## Break-even

Contribution per unit is the price less the **unit** costs. Fixed cost over the
horizon is the period costs by month plus the delivery costs by run. Units needed
is the second over the first, rounded up, because half a seat does not cover half
a room.

The horizon is always explicit. A fixed cost only means something against a
length of time — €400 a month is one break-even over a quarter and another over a
year — and a function that quietly picked twelve months would be picking the
answer.

Three ways there is **no** answer, and each is a different sentence on the screen:

- **No price.** Nothing to solve.
- **Contribution at or below zero.** Every unit loses money; no volume fixes it.
  Reported as such rather than as a very large number, which reads as merely
  ambitious.
- **Above capacity.** The arithmetic has an answer and the business cannot
  deliver it: nineteen seats in a room that holds twelve. This is the one a
  spreadsheet never catches, because a spreadsheet does not know about rooms.

## Campaigns

A promotion is not a fourth price with dates. It applies to **sets** — a group,
several products, the whole catalogue — and it carries two figures a price does
not: what running it costs, and what it is expected to do to volume. Without
those a campaign cannot be judged, only announced.

Empty `products` **and** empty `groups` means the whole catalogue, the same rule
an empty `projects` list follows: writing every product into a campaign that
means "everything" would mean keeping that list correct as products are created,
forever, for no gain.

Three kinds, because people mean three different things and converting between
them at entry loses the intent: "20% off" stays 20% when the list price changes,
"€200 off" does not, and "€990 for the summer" is neither — it is a price, and it
is the one a campaign is actually written around. A price never goes below zero:
120% off is somebody mistyping basis points, and a negative price would flow into
a revenue projection as income the business pays out.

Whether a campaign is running today is **derived from the dates**, never stored.
A stored phase is wrong by the next morning and right again by accident, and both
bugs it produces — a campaign that keeps discounting after it ended, and one that
never starts because nobody ran the job — are silent. What cannot be derived is
whether anybody agreed to run it, and that is what `status` says.

Campaigns stack, deepest first: applying them in the order the rows happen to
arrive would give two devices two prices.

## Simulation

`simulate` projects one product forward month by month under one set of
assumptions. Nothing it reads is edited and nothing is written, so it is safe to
put in front of a steering committee and running it twice gives the same answer.

Three things it does that a spreadsheet of the same shape usually does not, each
of them the reason for a wrong number somewhere:

- **Capacity is a ceiling, not a suggestion** — and a ceiling **per delivery**,
  so for a product that is not delivered it is no ceiling at all. `capacity ×
  deliveries` with no deliveries is zero and turned every unit away, silently,
  for exactly the products that have none: a licence, a subscription, anything
  sold rather than run. The form now asks for a capacity only where deliveries
  exist, because a field nobody should fill in is better not shown than shown
  with a warning under it.
- **Acquisition is charged in the month the customer arrives**, not spread. That
  is what makes the cumulative line dip before it climbs, and the dip is the
  entire question somebody is asking.
- **A subscription keeps paying and keeps churning.** One function rather than
  two, because two would drift: a monthly product's revenue compounds and a
  one-off sale's does not, and the difference is `billing`, not a code path.

A campaign's spend lands in the month it starts, or in the first month of the
projection when it started before it. Spreading it would invent a schedule nobody
entered; dropping it would make every campaign free.

## Retention

Three fields and no customer table: `term_months`, `renewal` and `churn_bps`,
plus `acquisition_cost` on the other side of the payback question.

Everything derived from them is an assumption and the screens say so. Nothing in
Kolibri counts customers — the churn is a number somebody types in from the system
that does — and a survival curve would need a customer register this deliberately
does not keep. See [`TODO.md`](../TODO.md).

- **A minimum term is a floor.** Inside it a customer cannot leave, so a churn
  that would have them gone sooner does not get to say so. This was wrong on the
  first subscription modelled here: twelve months' minimum term against 10%
  monthly churn read *"stays 10 months"* — a customer leaving two months before
  a contract they signed. The two disagreeing is still worth seeing, so
  `Retention.cappedByTerm` says which of them is doing the work.
- **Expected months** is `1 / churn` above that floor. Zero churn is
  *unmeasured*, not an immortal customer: it reads as null, and every screen says
  "no churn recorded" rather than rendering an infinity into a lifetime value.
- **A product that does not renew lives exactly as long as its term**, whatever
  its churn says. Churn measures people leaving something they could have stayed
  in; a fixed term that ends is not churn, and running the geometric model over
  it would quietly carry every non-renewing product past its own contract.
- **Lifetime value is net.** The acquisition cost comes off it. "LTV" as a gross
  figure is a number that makes every product look good, and leaving it out here
  would make the payback figure beside it contradict it.
- **The retention curve is geometric decay**, stated rather than implied and
  honest about what it is not: real churn is front-loaded, so this understates
  the early drop and overstates the tail.

## The roadmap

The catalogue says what a product is worth. The roadmap says how ready it is,
what is being done about it, and — the reason it exists — whether the people who
sell it and the people who build it are saying the same thing. It is a screen of
its own (`/roadmap`, in the navigation beside the catalogue and under the same
switch) and a tab on every product, because the people it is for are the ones
who never open a price list: delivery, and sales before a demo.

**Not a second product concept.** The roadmap is the same `products` rows with
five more fields, so a price, a stage and a linked milestone are three facts
about one thing — not two lists somebody has to keep in step.

### The ladder

`stage` is one rung of an ordered ladder, and each rung *means* something to
sales — written down once in `salesGuidance`, so nobody keeps their own version:

| Rung | Means | Demo | Sell |
|---|---|---|---|
| `idea` | Nothing built, nothing promised | no | no |
| `planned` | Decided and scoped, not started | no | no |
| `building` | Being built, not usable | no | no |
| `internal` | Works, but only for us | internally | no |
| `pilot` | Can be put in front of a customer | yes | as a pilot, by agreement |
| `available` | Ready | yes | yes |
| `sunset` | No longer sold to new customers | no | existing customers only |

`internal` and `pilot` are the two a status field never had, and they are where
the arguments are: *it works* is not *you can show it*, and *you can show it* is
not *you can sell it*. `limitations` — what it does not do yet — is the field
that makes a pilot something sales can stand behind, because the edges are
otherwise known only to whoever built it.

**Null is not assessed**, and is not the first rung. Every product that
predates the roadmap has null, and that is the migration: guessing `available`
for everything on offer would put a claim on the screen sales reads that nobody
in delivery ever made. It reads as *ask before promising anything*.

**`stage` is not `status`, and the two may disagree.** `status` says whether the
catalogue *offers* it — a commercial decision; `stage` says how ready it *is* —
a fact about the work. When they disagree the roadmap says so rather than
letting one silently win: a product on offer that is not yet a pilot gets
`offered_not_ready`, and one that is available but still a draft gets
`ready_not_offered`. There is no `retired` rung: a product nobody sells is
`status: retired`, and it leaves the roadmap, which is about what is coming and
what can be sold.

A target is a rung and a day — *pilot by 31 March* — and a day alone aims at
`available`. It is late when the day has passed and the rung has not been
reached, and never otherwise, however old the date.

### Topics: on the roadmap, not in the catalogue

Not everything on a roadmap is a product. "Domain purchase through us" is a
feature, an initiative, something that may be sold one day or may simply become
part of what is sold already — and it still needs a rung, a target, linked work
and an answer to "may sales mention it". That is a **topic**: a row of
`products` with `kind: 'topic'`.

**A row and not a table, for the reason a package is one.** Turning a topic
into a product is then a change of `kind` — the id, the rung, the target, the
linked work and the files are simply still there. A table of its own would have
made it a copy with every link re-made under a new id, and a link's id is
derived from its product's, so a phone that had been away would write the old
links back.

What that costs is one rule, kept in one place each:

- **`catalogue()` reads only `CATALOGUE_KINDS`** — single and bundle — so no
  price list, total, break-even, campaign or simulation ever counts a topic. The
  screens and MCP both read the catalogue through it.
- **The pickers** that offer products to a package, a campaign, a scenario and
  the capability vocabulary leave topics out, and the product form does not
  offer the kind.
- **The write path refuses a commercial half on a topic** (`guardTopic`): a
  price, a cost, a person or a place in a package is a 422 that says to turn it
  into a product first. It is a refusal and not a correction because there is
  nothing to correct it to — and the alternative is a price no screen shows.
- **MCP's product tools refuse a topic by name** (`findProduct`), with the way
  forward, rather than answering "no product": a model told the row is not
  there would make a second one. The roadmap tools, `update_product` and
  `delete_product` take topics.

**Converting is a button on the topic, and the undo is a button on the
product** — offered, and accepted by the server, only while it loses nothing: a
product with no prices, costs, people, parts or scenarios, in no package and
named by no campaign can go back to being a topic. A converted topic arrives in
the catalogue as a draft, unpriced, which is exactly what it is.

On the roadmap a topic stands in the lanes beside the products, marked as one.
The two signals that compare the ladder with the catalogue (`offered_not_ready`,
`ready_not_offered`) say nothing about a topic — an available feature that is
not offered on its own is what a feature *is* — and the signals about the work
apply unchanged.

### Off the roadmap

A product that is done — available, nothing more planned — has nothing left to
say on a roadmap about what is coming, and is still sold. A topic somebody
decided not to do is the same case from the other end. Neither is `archived`,
which is a reader saying "off my screen" and takes it out of the catalogue too,
nor `status: retired`, which says nobody sells it. So a product or a topic can
be **taken off the roadmap with a reason**: done, out of scope, on hold, or
another one, with a note for what the reason cannot say.

- **For everybody to read, for the owner to decide.** The reason is a fact
  about the product, not a reader's preference, and everybody sees it — "done"
  and "out of scope" send a salesperson in opposite directions. Taking a product
  off, changing why, or putting it back is for its owner (`owner_id`) and for
  whoever runs the workspace, and the write path refuses everybody else on every
  door — REST, a sync push, MCP (`guardRoadmapHide`). Moving its rung stays open
  to every member: that is reporting what happened, this is deciding what the
  roadmap is about. A product without an owner is the admins'. A change made
  offline by somebody who may not is refused when the device pushes it, with
  the code `roadmap_hide_forbidden`: the device puts the row back as the server
  has it and lists the refused change under the sync status — by the product's
  name, with the reason in the reader's language (`refusalText`).
- **Not a one-way door.** The roadmap lists what is hidden on request, each with
  its reason, its note, since when, and *Show on the roadmap again* for whoever
  may. Coming back clears the note and the stamp and records when
  (`roadmap_shown_at`); the trail keeps both moves.
- **Told, like a change of rung.** The owner and the watchers hear when it is
  taken off — with the reason, and the note as the body — when a new reason is
  chosen, and when it comes back; not when only the note is reworded, which is
  the reason being explained better rather than a new decision.
- **A word an older build does not know reads as `other`**, on the server and on
  the device (`hiddenOf`): a product somebody took off must not come back on a
  phone because the phone did not know the word they chose.
- It stays in the catalogue with its prices, links, history and its work count,
  and out of the lanes, the timeline and the figures above them. The picker that
  links work to a product still offers it, set apart under its reason: the fix
  for a product that is done is still part of it, and whoever links work to one
  that is out of scope should see that first. Over MCP, `product_roadmap` leaves
  it out unless `include_hidden` asks, and then says why in `hidden`;
  `update_product` with `roadmap_hidden` takes one off and `null` puts it back.

**The rule for what is done.** A workspace can say once how long *available*
lasts before a product counts as done — 30, 60, 90, 180 or 365 days, or never,
which is the default — and an hourly pass on the sweep takes those off with the
reason *done* (`roadmap-rule.ts`, deciding with `dueForAutoHide` in shared). Only
an admin sets it, from the line under the roadmap, with
`PATCH /api/workspaces/:id/roadmap-rule`, or over MCP with `set_roadmap_rule`;
every member reads it under the roadmap, so nobody wonders where a product went.
The device remembers the rule as the server last said it, so the line is still
there offline — out of date at worst, and never acted on by the device; the
server applies it. Setting it applies it at once and says how many it took off.

It can be changed offline too. The decision waits on the device with the moment
it was made (`settingQueue` in `kernel/sync`, which the rule was the first user
of; the standard dashboard is the second) and goes with the next good sync — not on the
browser's `online`, which says nothing about whether the session still works.
The rule keeps `decided_at` and `decided_by`, and the server takes the later
*decision*, not the later arrival: a change made on a train an hour before a
colleague set the rule at a desk is refused as older (`roadmap_rule_newer`),
and the line says it was not taken, beside what stands instead. The sheet says
who set the rule standing, and when.

What it will not do:

- **Guess an age.** `stage_changed_at` arrived a release after `stage`, so a rung
  set in between had no date. At boot `backfillStageStamps` dates each one from
  the HLC of the write that last set the field, which every row keeps in
  `clocks`: the last write *to* the rung rather than the last change of it, so
  it can only be later than the truth — the direction that takes a product off a
  little late rather than early. A stamp is its writer's clock, though, and a
  device's is only as right as the offset it measured, so a stamp from anything
  but the server is read a day later (`DEVICE_MARGIN`): the rule counts whole
  days from thirty up, and a day's delay covers any clock that could still have
  synced. One with no readable stamp keeps no date and is left alone; otherwise
  switching the rule on could empty the lane in one pass.
- **Argue with a person.** One that somebody put back is left alone until its
  rung moves again; a new rung is a new question.
- **Hide anything else.** A pilot that has sat for a year is a problem to look
  at, not one to tidy away; retired, archived and already-hidden products are
  not on the roadmap to begin with.

Its write is the system's and says so: `roadmap_hidden_auto` marks it, the screen
and `hidden.automatic` over MCP say *automatically*, the trail's actor is
`system` rather than whoever switched the rule on, and the owner and watchers are
told the same as when a person does it. That needed one thing the write path did
not have — a system write is normally bookkeeping nobody hears about — so
`WriteOpts.announce` asks for the trail and the listeners explicitly. A person
who changes the reason afterwards makes it theirs, and the mark goes.

### Ways of looking at it

The roadmap is read by people asking different questions of the same rows —
sales wants what can be sold today, delivery what is late, an owner their own,
a meeting what needs somebody to look — so how it is drawn is a choice, and a
choice can be kept. A *view* (`roadmap-view.ts` in shared) is:

- **a layout** — cards under headings, the quarters' timeline, a table, or an
  overview of tiles;
- **a grouping** for the cards and the timeline — by rung (with the sentence
  saying what the rung means for sales), by schedule worst first, by product
  group, by owner, product or topic, target quarter, or none; the timeline keeps
  one scale of quarters for every group, so a column is the same quarter all the
  way down — and **an order**: the roadmap's own, name, target date, progress,
  furthest along, or moved most recently;
- **filters** — product or topic, rungs, schedule, groups, owners, only what the
  reader owns or watches, only what has a signal, and words in the name, code,
  audience or limitations. An empty list is no restriction, never "none";
- **what shows** — detailed or compact cards, which parts of a card, the
  table's columns and their order, the overview's tiles and theirs, and whether
  the figures sit above the roadmap.

Every figure on any of them is a count of products, never a sum of progress
across them; the overview's bars carry their numbers at the end of each bar
and as a table beside, because length is never the only way a number is said.

The last view used is remembered per workspace on the device. A view can be
saved by name as a `roadmapView` row — privately, or for the team — and opened
from a link (`/roadmap?view=…`), which is how "the sales view" becomes one
thing everybody means. Only its owner changes a saved view; a shared one may
also be deleted by whoever runs the workspace (`guardRoadmapView`).

Whoever runs the workspace can make a shared view **everybody's default**
(`PUT /api/workspaces/:id/roadmap-default`, or `save_roadmap_view` with
`make_default`): it is what somebody who has never chosen a view opens on, and
what leaving a saved view returns to. Kept in the workspace's settings rather
than as a flag on the view, so two admins choosing at once leave one answer;
and read through the view every time, so one since made private or deleted is
no default at all. Devices remember it, to open on it offline.

**A private view stays private on the wire.** It still reaches every device in
the workspace — but as a husk, its name and its filters blank for anybody but
its owner (`ownerOnlyUnlessShared` in the registry, applied by `serializeFor`
on every door). Blank rather than absent on purpose: a row the pull stopped
sending would stay on the devices that had it while it was shared, so the same
update that makes a view private is what takes it off them.

What it cannot do is reach a device that is not there. A colleague's phone that
was offline when the view went private still holds it as it was shared — name
and filters — until it next syncs, and nothing a server does reaches a device
it cannot talk to. That is not a gap in this feature but the shape of an
offline mirror: a task moved into a private project, or a page deleted, stays
on that phone for exactly as long. Making a view private narrows who sees what
comes next; it does not take back what was already shared.

**A stored view is read, not trusted.** `readRoadmapView` drops words it does
not know and fills in what is missing, on the server when the row is written and
on every device when it is drawn: a phone running last month's build opens a
view with a column it has never heard of as the nearest view it can draw.

### Linked work

A product is linked to the work that is part of it — projects, modules, cycles,
tasks and pages — by rows in `product_links`. A row per link rather than a
`products` list on the task, the module and the cycle, for three reasons:

- **Many to many.** A shared sprint works on three products; a platform project
  serves all of them.
- **It merges**, row by row, the way every other child of a product does.
- **Nothing that has synced changes shape.** A column added to `tasks` reaches
  no device's copy of a task until that task is next edited (the trap in
  `CLAUDE.md`). A new table has no old rows to be missing it.

The id is derived — `product.kind.subject`, `productLinkId` — so the same link
made on a phone and a laptop while both are offline is one row, and unlinking is
a tombstone on an id the client can compute. The three fields that name a link
do not change: an edit that tries is put back, because the id would otherwise
name something the row no longer points at.

**A link has no visibility of its own.** It is whatever it points at, on every
door: the pull asks the work's own clause (`case 'productLink'`, through the
same `subjectVisibleSql` an attachment uses), REST asks `canSeeSubject`, MCP
filters by the same rule, and the write path refuses a link to work in another
workspace or to work the writer cannot see. Deleting a product takes its links
with it and restoring it brings them back; the work itself is never touched.

### What is counted, and what is not

Progress is **derived, never stored**, for the reason every other figure here
is: a stored percentage is wrong the moment somebody closes a task on a train.
`roadmap` in `@kolibri/shared` counts it on the device and over MCP alike.

- **A task is counted once per product** however many routes lead to it — a
  task in a linked module, inside a linked project, in a linked cycle is one
  piece of work. The items keep their own counts; only the product's total is
  de-duplicated.
- **A milestone is a module or a project with a date.** It is overdue when the
  date has passed and it is not finished — every task done, *or* its status says
  completed or cancelled. A module marked completed with two stragglers open is
  not overdue; calling it so on the screen sales reads would be crying wolf. This
  is the first thing that reads a module's `status`.
- **A cycle is never late.** It is a box of time and is over when its last day
  is; carrying work over is what cycles do.
- **Health** is four words, not a score: `unassessed` (not green — a product
  nobody has put on the ladder cannot be on track), `late`, `at_risk` (a
  milestone overdue, the catalogue offering something not ready, or something
  said to be in development with nothing linked), and `on_track`.
  `ready_not_offered` does not move it: that is money left on the table, not a
  risk to delivery.

**Everybody reads the same bar; only the people who may see the work read its
names.** A link into a private project does not reach a member who is not on it
— not its name, not its id — so the list of linked work, the overdue count and
the next milestone are the work the reader can see. The bar is not. The server
keeps two numbers on every product, `work_total` and `work_done`, over *all* of
its linked work, the private projects included, and the screen reads them
wherever some of the work is out of the reader's sight, with a line saying how
much: "3 of them in projects you cannot see".

That is a count published over rows not everybody may open, and it is a
decision rather than an accident — the one `decision.voters` already makes for
a secret ballot. It is made by somebody who could see the work and chose to
link it to a product the whole workspace reads, and what it publishes is how
much there is and how much is done: never which tasks, never their titles,
never their ids. The `reportScope` rule in MCP — a report leaking a single row
of a private project has leaked it — is about reports a reader asks for; this is
a figure somebody put on a shared product on purpose.

The count is kept by `workCountRules` in `roadmap-world.ts`, which listens to
the writes that can move it: a task changing state or moving between modules,
cycles and projects; a link made or taken away; a module, cycle or project going
to the trash or coming back; a state changing group. It recounts through the
same `roadmap()` the screen runs, with no reader, so "counted once" means the
same on both sides; it writes only when the numbers moved; and it is never
fatal — a count that missed is put right by the next write that touches it and
by `backfillWorkCounts` at every boot.

### Since when, what moved, and who is told

**Since when** is `stage_changed_at`, stamped by the write path whenever the
rung changes — never by a client, whose clock could make every pilot older. It
is on the product, so a card says "since 3 Nov" offline. **What moved** is the
activity log, which records products now: rung, target, kind and status, read
at `/api/products/:id/activity` as the roadmap tab's History, and in the
admin's audit log under the product's name. Text and figures are not in it: a
line for every edited sentence or closed task would bury the one line it is
for.

**Who is told** is whoever pressed Watch on the product or the topic, and its
owner — never the person who made the change, never somebody who has left the
workspace. A notification goes out on a change of rung and on a topic becoming
a product, and on nothing else. It is an important kind, so "only what needs
me" still delivers it. The rule is the products module's own
(`roadmap-notices.ts`), on the `onCommitted` port beside `notify`, rather than
one more per-entity branch inside it.

### From the work's side

A task's sheet and a module's, a cycle's and a project's screen say which
products and topics they are part of, and link or unlink from there — a task
also shows what it is part of through its module, cycle or project, because
most tasks are never linked one by one. The piece is loaded lazily, behind the
switch, so the work screens do not carry the catalogue into the first load.

## Over MCP

The catalogue's tools and the roadmap's seven. Every read answers with the *derived* figures rather than the rows,
because an assistant handed four price rows and eleven cost rows will do the
arithmetic itself and get a different answer from the screen. The arithmetic
lives in `@kolibri/shared` and both sides call it.

| Tool | |
|---|---|
| `list_products` | The catalogue with price, unit cost, margin, break-even and standing |
| `product_status` | One product in full, packages and campaigns included |
| `create_product` | With its list price in the same call |
| `set_product_price` | A list, volume, partner or internal price |
| `add_product_cost` | With the basis that decides where it lands |
| `add_product_contributor` | An external speaker or subcontractor, with their fee |
| `change_product_price` | Raise or cut a price from a day, keeping the old one as history |
| `add_product_part` | Put a product in a package |
| `list_promotions` | With the phase worked out from today |
| `create_promotion` | Refuses a product or group it cannot resolve |
| `simulate_product` | A saved scenario, arguments over it, or both |
| `retention_outlook` | Lifetime value and payback, with what is missing named |
| `product_roadmap` | Every product's rung, what sales may do, the target, the work and how much is done, the next milestone and the signals — counted from what the caller may see |
| `link_product_work` / `unlink_product_work` | Say that a project, module, cycle, task or page is part of a product, or take it back |
| `set_roadmap_rule` | How long *available* lasts before a product counts as done and leaves the roadmap — owners and admins only, applied at once |
| `list_roadmap_views` / `save_roadmap_view` / `delete_roadmap_view` | The saved ways of looking at the roadmap: listed with which is the default, saved or changed (only by their owner; `make_default` by an admin), deleted. `product_roadmap` takes one as `view` and answers in its filters and order, with its groups |

`create_product` and `update_product` take the roadmap's five fields as well —
`stage`, `target_stage`, `target_date`, `audience`, `limitations` — with the
same description on both, because the difference between `status` and `stage`
is the whole design and a caller should not meet two wordings of it.

Every percentage crossing that boundary is a percentage and every one stored is
basis points, converted in one place — the alternative is a tool that takes `5`
and a tool that takes `500` for the same 5% and no way to tell from the schema.

## Where the code is

| | |
|---|---|
| `shared/src/modules/products/product.ts` | Every figure. Pure functions over plain objects, so the server and the browser cannot disagree |
| `server/src/modules/products/rules/products.ts` | Defaults, invariants, the cycle refusal, the link guard, the two cascades |
| `server/src/adapters/mcp/tools/products.ts` | The ten tools |
| `web/src/modules/products/` | The screens, which compute from the local mirror and therefore work offline |
| `server/test/product.test.ts` | The arithmetic, including every case where a plausible answer is the wrong one |
| `server/test/product-api.test.ts` | The switch, the invariants, the cascades and the cycle |
| `shared/src/modules/products/roadmap.ts` | The ladder, what each rung allows, and everything the roadmap counts |
| `server/src/adapters/mcp/tools/roadmap.ts` | `product_roadmap`, `link_product_work`, `unlink_product_work`, `set_roadmap_rule`, `list_roadmap_views`, `save_roadmap_view`, `delete_roadmap_view` |
| `web/src/modules/products/roadmap.tsx`, `product-roadmap.tsx` | The roadmap screen, the product's tab, and the two sheets |
| `web/src/modules/products/topic.tsx` | A topic's screen, its form, and converting in both directions |
| `web/src/modules/products/work-products.tsx` | Which products a task, module, cycle or project is part of, on the work's own screen |
| `server/src/modules/products/roadmap-world.ts` | The roadmap's world on the server, and the shared work count it keeps |
| `server/src/modules/products/roadmap-notices.ts` | Telling watchers a product changed rung |
| `server/test/product-roadmap.test.ts` | What is counted: once per task, milestones, cycles, the signals |
| `server/test/product-roadmap-api.test.ts` | What a link may point at, and who is told about it — on every door |
