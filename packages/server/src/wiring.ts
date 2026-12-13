/**
 * What is hung off the write path, in one list.
 *
 * `repo.ts` offers `onWrite` and knows nothing about who takes it up; this is
 * the other half — the single place that says which parts of the product react
 * to a row changing: the rules engine, the eight domains' entity rules, and the
 * two effects that leave the process.
 *
 * The last two are the reason `repo.ts` has a second hook. `onWrite` runs
 * inline because what a rule writes must land in the same transaction;
 * `onCommitted` runs after the commit because a notification has reached a
 * phone and a webhook has reached somebody else's server, and a rollback calls
 * back neither. Both used to be called from `afterWrite` by name, which is how
 * a write path came to hold notification copy and webhook payloads.
 *
 * Every entry point that can write calls this. There are two — the server and
 * the seed script — and they are named in `entryPoints` below so a third one
 * has something to be measured against. It is idempotent, so calling it twice
 * (a test that boots the server and also seeds) is not a bug.
 */
import { backfillEnvironments, backfillPageStatuses, backfillPageTypes, backfillTaskTemplateIds } from './kernel/write-path/bootstrap.ts';
import { untiePageOrder } from './modules/pages/order.ts';
import { installSettling } from './modules/automation/clock.ts';
import { installSame } from './modules/automation/same.ts';
import { installRules } from './modules/automation/engine.ts';
import { hearMoment } from './modules/automation/moments.ts';
import { onMoment } from './kernel/write-path/moments.ts';
import { installGone } from './modules/automation/save.ts';
import { idleRules, ruleRules } from './modules/automation/rules/automation.ts';
import { upgradeRules } from './modules/automation/upgrade.ts';
import { backfillTaskStamps } from './modules/work/stamps.ts';
import { restampTasks } from './modules/work/restamp.ts';
import { installNotifications } from './modules/notifications/effects.ts';
import { installTestingEffects } from './modules/testing/effects.ts';
import { installWebhookEvents } from './adapters/webhooks/effects.ts';
import { sendMoment } from './adapters/webhooks/moments.ts';
import { installRuleSending } from './adapters/webhooks/rule-send.ts';
import { onRestored } from './modules/operations/rehydrate.ts';
import { installBackends } from './backends.ts';
import { installPushDelivery } from './adapters/push/delivery.ts';
import { installTelegramDelivery } from './adapters/telegram/delivery.ts';
import { installAiProviders } from './adapters/ai/providers.ts';
import { installAiChores } from './adapters/ai/chores.ts';
import { installImapFetcher } from './adapters/imap/fetcher.ts';
import { installMailCorpus } from './modules/mail/corpus.ts';
import { installMailRecall } from './modules/mail/poll.ts';
import { installMailAuthProviders } from './adapters/oauth/mailbox.ts';
import { installTelegramChores } from './adapters/telegram/chores.ts';
import { installWebhookChores } from './adapters/webhooks/chores.ts';
import { onEntity } from './kernel/write-path/repo.ts';
import { tx } from './kernel/platform/db/index.ts';
import { onSettingsChange } from './kernel/platform/settings.ts';
import { releaseSenderSuppressions, startMailWorker, stopMailWorker } from './adapters/mail/mail.ts';
import { reloadTelegram } from './adapters/telegram/telegram.ts';
import { budgetRules } from './modules/budgets/rules/budgets.ts';
import { productRules } from './modules/products/rules/products.ts';
import { byPlaceRules } from './kernel/sync/by-place.ts';
import { byRoleRules } from './kernel/sync/by-role.ts';
import { dashboardRules } from './kernel/identity/dashboard.ts';
import { backfillWorkCounts, workCountRules } from './modules/products/roadmap-world.ts';
import { installRoadmapNotices } from './modules/products/roadmap-notices.ts';
import { backfillStageStamps, hideWhatIsDone } from './modules/products/roadmap-rule.ts';
import { onSweep } from './modules/automation/scheduler.ts';
import { kpiRules } from './modules/kpis/rules/kpis.ts';
import { weighKpis } from './modules/kpis/standing.ts';
import { weighBudgets } from './modules/budgets/standing.ts';
import { decisionRules } from './modules/decisions/rules/decisions.ts';
import { closeWhatIsDue } from './modules/decisions/standing.ts';
import { meetingRules } from './modules/meetings/rules/meetings.ts';
import { incidentRules } from './modules/incidents/rules/incidents.ts';
import { artboardRules } from './modules/pages/rules/artboards.ts';
import { landscapeRules } from './modules/infrastructure/rules/infrastructure.ts';
import { rateRules } from './modules/time/rules/rates.ts';
import { workRules } from './modules/work/rules/work.ts';
import { testingRules } from './modules/testing/rules/testing.ts';
import { pageRules } from './modules/pages/rules/pages.ts';
import { chatRules } from './modules/chat/rules/chat.ts';
import { peopleRules } from './modules/planning/rules/people.ts';
import { planningRules } from './modules/planning/rules/planning.ts';
import { labelRules } from './modules/planning/rules/labels.ts';
import { mailRules } from './modules/mail/rules/mail.ts';
import { secretRules } from './modules/secrets/rules/secrets.ts';
import { environmentRules } from './modules/secrets/rules/environments.ts';
import { installReportRecall } from './adapters/share/report.ts';
import { shareRules } from './adapters/share/rules/share.ts';
import { webhookRules } from './adapters/webhooks/rules/webhooks.ts';
import { resendHookAddresses } from './adapters/webhooks/resend.ts';
import { installSupportRecall, supportRules } from './modules/support/rules/support.ts';
import { sealWidgetSecrets } from './modules/support/support.ts';
import { installSupportMail } from './adapters/widget/mail.ts';
import { installSupportChores } from './adapters/widget/chores.ts';

let installed = false;

/**
 * The entry points that must call `installEffects`, for `wiring.test.ts` to
 * check against. A binary that writes rows without wiring the effects up would
 * behave differently from the server for reasons nobody could see in the diff.
 */
export const entryPoints = ['src/index.ts', 'src/seed.ts'] as const;

export function installEffects(): void {
  if (installed) return;
  installed = true;
  installRules();
  installGone();
  installSettling();
  installSame();
  // What the other areas say happened, to the rules that wait for it and to the
  // receivers that asked to hear.
  onMoment(hearMoment);
  onMoment(sendMoment);
  // And said again by the three that anybody can set off, for a rule at its limit.
  installReportRecall();
  installSupportRecall();
  installMailRecall();
  installNotifications();
  // A product changing rung tells its watchers — the products module's own rule on the same port.
  installRoadmapNotices();
  installTestingEffects();
  installWebhookEvents();
  installRuleSending();
  // The half every binary needs, including the ones that never write.
  installBackends();
  installPushDelivery();
  installTelegramDelivery();
  installAiProviders();
  installAiChores();
  installImapFetcher();
  installMailCorpus();
  installMailAuthProviders();
  installTelegramChores();
  installWebhookChores();
  installSupportMail();
  installSupportChores();
  // The roadmap's rule for what is done, on the hourly sweep. Here rather than
  // in the products module: the sweep is the scheduler's port, and one
  // capability filling another's is a direct import wearing a costume.
  onSweep({ name: 'taken off the roadmap', run: (now) => hideWhatIsDone(now) });
  // Days go by whether or not anybody measures, and a line that climbs is
  // crossed by standing still. The areas' own questions, on the sweep for the
  // same reason as the one above.
  onSweep({ name: 'KPIs that turned', run: (now) => weighKpis(now) });
  onSweep({ name: 'budgets that turned', run: (now) => weighBudgets(now) });
  onSweep({ name: 'votes that ended', run: (now) => closeWhatIsDue(now) });
  // The two things started at boot on the strength of a setting, told when one
  // changes — a write in Settings → Server, or a restore replacing them all.
  onSettingsChange(() => { stopMailWorker(); startMailWorker(); });
  onSettingsChange(reloadTelegram);
  // The order within an entity is the order they were branches in. Across
  // entities it cannot matter — one write is one entity. See `repo.onEntity`.
  for (const rule of [
    workRules, testingRules, pageRules, chatRules, planningRules, peopleRules, labelRules,
    budgetRules, productRules, workCountRules, rateRules, kpiRules, landscapeRules,
    mailRules, secretRules, environmentRules, decisionRules, meetingRules, incidentRules, artboardRules,
    shareRules, webhookRules, supportRules, dashboardRules, ruleRules, idleRules, byRoleRules, byPlaceRules,
  ]) onEntity(rule);

  // Not effects, and here because this is the one thing every entry point that
  // can write already calls exactly once.
  bringUpToDate();
  onRestored(bringUpToDate);
}

/**
 * What a database written by an older version is given, at a start and again
 * for the rows a restore brings in — one list, so that the second cannot miss
 * what the first was taught.
 *
 * A workspace made before environments or page statuses existed gets the same
 * rows a new one is seeded with; one that already has any is left alone. Every
 * step asks the rows and not the instance whether it is needed, so running all
 * of them again changes nothing. In one transaction: a start that is cut short
 * has done none of it, and the next one begins again.
 */
function bringUpToDate(): void {
  tx(() => {
    backfillEnvironments();
    backfillPageStatuses();
    backfillPageTypes();
    // Each product's count over all its linked work — for links made before the
    // server kept one, and as the net under `workCountRules`. Writes only what moved.
    backfillWorkCounts();
    // A date for the rungs set before the server kept one, from the stamp of the
    // write that set them — so "since when" and the roadmap's rule can read it.
    backfillStageStamps();
    // Record template_id on tasks created by older automation runs so Testing
    // recognises feedback/review tickets consistently.
    backfillTaskTemplateIds();
    // When each task came to its column and was last touched, for the ones from
    // before that was kept — before the rules, whose log it reads one thing from.
    backfillTaskStamps();
    // And for the ones moved or edited while an older version was back for a while.
    restampTasks();
    upgradeRules();
    // Pages that were given the column's default key instead of a place; see `order.ts`.
    untiePageOrder();
    // A widget's signing key, stored as typed before keys were sealed.
    sealWidgetSecrets();
    // Hooks whose whole address is still on members' devices, from before only
    // administrators were sent it.
    resendHookAddresses();
    // Addresses put on the suppression list for a wrong password or key, before
    // a failure said whose it was — and a password an old SMTP error carried.
    releaseSenderSuppressions();
  });
}
