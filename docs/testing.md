# Testing Management

QA and UAT workflows inside Kolibri, built so both dedicated QA engineers and non-technical
business reviewers see *what changed in plain language*, *where to test it*, and *what to check*
without reading implementation jargon or raw commit diffs.

Off by default per workspace; switched on under **Settings → Workspace → Testing**
(`features.testing`). Works alongside **AI assistance** (`features.ai`), GitHub webhooks, and MCP
tools.

## The `/testing` queue

A project decides which board columns represent Testing using `states.is_testing`. If a project has
not set explicit flags under **Testing columns**, Kolibri auto-detects states named *In Review*,
*QA*, or *Testing* (`isTestingState`). Clicking any Testing column flag transitions the project to
explicit flags so teams can customize freely.

The `/testing` route splits into four tabs scoped by project and (project-qualified) cycle filters:

| Tab | What it shows |
|---|---|
| **Ready to test** | Tasks currently sitting in a Testing column (excluding feedback wrapper tickets). |
| **My queue** | Testing-column tasks assigned directly to you or linked to an open feedback ticket assigned to you. |
| **Failed / Rework** | Open tasks whose latest test run verdict is `failed`. |
| **Passed** | Tasks whose latest recorded test run verdict is `passed`. |

On desktop (`lg` and above), the left queue column and the focused runner pane scroll independently
while the header, summary stats, and tabs stay pinned. On narrow mobile screens, tapping a ticket
navigates to `/testing/:id` with a top-bar close (`×`) button and `< Testing` trail back to the list.

### Assigning a tester on transition to Testing

Moving a non-feedback task into a Testing column — whether by dragging on the board, changing status
in the task detail `StatePicker`, or bulk-updating via `SelectionBar` — opens a confirmation sheet
(`ReviewAssignHost`) allowing the actor to **re-assign the ticket to a tester** or **keep the
current assignee(s)** before applying the state change.

## Testing Brief & AI drafting

Each testable ticket holds an optional `test_briefs` record written in plain user-facing language:

- **What changed** (`summary`)
- **Where to test** (`where_to_test`)
- **Preconditions** (`preconditions`)
- **Test steps** (`steps`, each trackable live as `Pass` / `Fail` / `Skip` with optional notes)
- **Risks & edge cases** (`risks`)
- **Questions for developer** (`open_questions`, with a one-click *Ask developer in comment* button)

Briefs carry a `source_kind`:

1. **`mcp`** — authored directly by a coding agent via `upsert_test_brief` with full codebase and
   diff context.
2. **`ai`** — generated via `POST /api/tasks/:id/test-brief/draft` or automatically on transition
   into a Testing column (`maybeAutoDraftBrief` in `modules/testing/effects.ts`). Auto-drafting
   reserves against the 50/day workspace budget upfront (enforced even on bulk moves), skips saving
   if an `mcp` or `human` brief is written while the AI request is in flight, and UI cards display a
   subtle neutral **AI** chip next to the **Testing Brief** title when AI-generated.
3. **`human`** — written or refined manually in the inline brief editor.

**Staleness.** Every brief stores a content-based `source_fingerprint` computed from the task
title, description, subtask titles, and the head SHAs / states of linked `code_refs` (ignoring
status moves, reassignments, or label tweaks). Whenever the ticket text, subtasks, or linked PR
moves forward, Kolibri flags the brief as outdated (`Outdated`) so reviewers know to refresh or
double-check steps.

**Relationship with Spec review.** *Spec review* (`TaskReviewPanel`, action *Check ticket clarity*)
clarifies scope and acceptance criteria while a task is in Backlog, Todo, or In Progress. Once a
ticket moves into a Testing column or is Done/Cancelled, Spec review hides automatically so the
**Testing** section takes over cleanly.

## State-aware verdict flow

`TestingRunner` adapts its bottom verdict bar and header round counter to the ticket's live state:

- **Actively in Testing.** Displays the Environment dropdown (`Preview`, `Staging`, `Production`,
  `Local`), single-row **Ask developer**, **Report issue**, and **Approve & Done** actions.
  - Clicking **Approve & Done** records a `passed` test run and moves the source ticket to
    **Done** by default. When open linked feedback tickets exist, Kolibri prompts whether to also
    auto-close those feedback tickets (adding a reference comment pointing to the test round and
    environment) or approve the source ticket alone.
  - Clicking **Report issue** opens the failure notes and attachment drawer; submitting records a
    `failed` run, posts a structured failure comment on the task, closes the tester's open feedback
    ticket (if any), and returns the source ticket to **In Progress**.
  - If a task already passed in the current Testing cycle (for example if a column rule prevented
    moving earlier), clicking **Move to Done** finishes moving it to **Done** (and prompts to close
    any remaining open feedback tickets).
- **Done / Cancelled.** Hides **Approve & Done** and displays an **Approved & Done** summary banner
  with round number, environment, tester, and timestamp. **Ask developer** and **Report issue** (with
  environment selection inside the regression drawer) remain available so regressions can reopen the
  ticket cleanly back to development.
- **In Development / Not in Testing.** Replaces verdict buttons with a status banner naming the
  current state (`In <state> — waiting for developer to return to Testing.`), **Ask developer**, and a
  **Move to \<Testing column\>** button when the tester intentionally wants to pull it forward.

On the backend, `POST /api/tasks/:id/test-runs/:runId/complete` and the MCP `record_test_run` tool
enforce duplicate-approval protection: recording a fresh `passed` run against a ticket already in a
`completed` or `cancelled` state returns `409 Conflict` (HTTP) / an error (MCP), while `failed` runs
remain allowed to report regressions. Retrying `complete` with a finished `runId` is idempotent and
returns the saved run without re-moving the task or re-closing feedback tickets.

## Feedback ticket coordination

Testing Management works cleanly both with and without Kolibri's seeded automation rule
(*Ask for feedback when a task enters review*):

- Templates with `kind === 'feedback'` stamp `tasks.template_id` on creation (with schema backfill
  from `automation_runs` for historical tickets).
- Linked feedback tickets are excluded from the main `/testing` queue and never trigger auto-AI
  briefs of their own. Instead, `describeTaskForTesting` folds their review checklist criteria into
  the parent brief prompt, and the parent runner displays an interactive **Feedback reviews** card
  with expandable checklists, **Sign off** / **Reopen**, **Claim**, inline **Note** posting, and
  **+ Request review** (`POST /api/templates/:id/apply` with `source_task_id`).
- Opening a feedback ticket directly links back to and launches testing against its source ticket.
- When open linked feedback tickets exist on **Approve & Done**, the tester is prompted whether to
  auto-close them as well (with a comment referencing the test round, environment, and source
  ticket) while moving the parent task to `Done` by default (`close_all_feedback_tickets` closes all
  linked feedback tickets regardless of assignee).

## Inside the ticket (`TaskTestingCard`)

Inside `TaskDetail`, **Testing** sits as a flat section alongside *Description*:

- Top row keeps just the section title (`Testing` or clickable `Feedback review for <id>`) on the left
  and **Open in Testing** / **Test \<id\>** on the right.
- Directly below the headline sits a row of clickable status indicators toggling inline panels: brief
  readiness (expanding *Questions for developer* when present, otherwise linking to `/testing/:id`),
  latest test round (expanding recent run history and notes), and linked feedback count (expanding
  clickable reviewer rows that open each feedback ticket directly).
- Below the indicators appear clickable Preview / PR / CI chips (`CodeRefChips`), an inline red
  callout whenever the latest run failed with notes, the plain summary, **Where to test**, and a
  collapsible **Test steps** checklist.

## GitHub Tier 1 inbound webhooks

Incoming webhooks (`POST /api/hooks/:token`) authenticate by the unguessable URL token (if
`x-hub-signature-256` is sent and mismatches, a warning is logged rather than rejecting existing
hooks with `400`) and process:

- `pull_request` — extracts task identifiers (e.g. `WEB-42`) from branch name, PR title, and PR body,
  and upserts `code_refs` (`state`: `draft` / `open` / `merged` / `closed`, PR URL, `head_sha`).
- `pull_request_review` — updates `review_state` (`approved`, `changes_requested`, `commented`).
- `check_suite` / `workflow_run` / `status` — records results per check source in `code_ref_checks`
  for `head_sha` and aggregates worst status (`failure` > `pending` > `success`) onto `ci_status`
  and `ci_url`.
- `deployment_status` — matches by `head_sha` or branch and attaches `preview_url` + `deploy_env`.

## Preview feedback widget integration (`@kolibri-day/feedback`)

When a task has a `preview_url`, links rendered in `CodeRefChips` append
`?kolibri_task=<task_id>&kolibri_env=preview`. Apps embedding `@kolibri-day/feedback` can call
`readTestingContextFromUrl()` in the browser (persisted with a 2-hour TTL in `sessionStorage` and
cleared automatically after submit) and attach `testing` (`FeedbackTestingTarget`, carrying
`taskId`, optional `environment`, and optional `stepId` — never verdict or state-move authority)
when the user opts in. `KolibriFeedbackTarget` then records a `failed` run scoped strictly to the
configured workspace/project (leaving `move_task` off unless `testingMoveTask: true`, and falling
back to creating a normal feedback task on `403`/`404`) and uploads any captured screenshot to the
task, surfacing it under **Screenshots & evidence** inside the runner.

## Surfaces & configuration

| Surface | Endpoint / Tool | Notes |
|---|---|---|
| HTTP | `POST /api/tasks/:id/test-brief/draft` | Generate or refresh AI testing brief (`testing` + `ai` workspace features) |
| HTTP | `POST /api/tasks/:id/test-runs/:runId/complete` | Record `passed` / `failed` / `blocked`; idempotent per `runId`; `409` if already Done on `passed` |
| HTTP | `POST /api/templates/:id/apply` | Optional `source_task_id` creates and links a manual feedback review ticket |
| MCP | `list_testing_queue`, `get_test_brief`, `list_test_runs` | Read queue items, briefs, code refs, run history, and linked feedback |
| MCP | `upsert_test_brief`, `record_test_run` | Author `mcp` briefs from codebase context and submit runs |
| Env | `KOLIBRI_AI_TESTING_MODEL` | Optional model override for testing brief generation (defaults to `KOLIBRI_AI_MODEL`) |
