/**
 * What is hung off the sync engine, in one list.
 *
 * The client's half of `server/src/wiring.ts`, and it exists for the same
 * reason: `sync.ts` offers `onStream` and knows nothing about who takes it up,
 * so something has to say who does. A list that grows inside an entry point is
 * a list nobody reads.
 *
 * It is idempotent, and `wiring.test.ts` checks that the entry point calls it —
 * because a build that renders the app without installing these would look
 * perfectly fine and quietly show nobody as online.
 */
import { installNativeFiles } from './adapters/native/files';
import { installAppPush } from './adapters/push/app';
import { currentLocale, translate } from './kernel/i18n/i18n';
import { installPresence } from './modules/chat/presence';
import { installGuideHint } from './modules/guide/hint';
import { installRoadmapRuleQueue } from './modules/products/rule-queue';
import { installDashboardStandardQueue } from './kernel/dashboard/standard';
import { installRuleExtras } from './modules/automation/install-extras';
import { installRuleUses } from './modules/automation/install-uses';
import { installWorkTiles } from './modules/work/install-tiles';
import { installRoadmapTiles } from './modules/products/install-tiles';
import { installBudgetTiles } from './modules/budgets/install-tiles';
import { installKpiTiles } from './modules/kpis/install-tiles';
import { installIncidentTiles } from './modules/incidents/install-tiles';
import { installDecisionTiles } from './modules/decisions/install-tiles';
import { installMeetingTiles } from './modules/meetings/install-tiles';

let installed = false;

export function installEffects(): void {
  if (installed) return;
  installed = true;
  installPresence();
  installGuideHint();
  // A roadmap rule, or a standard dashboard, changed offline goes with the next
  // good sync. See `kernel/sync/setting-queue.ts`.
  installRoadmapRuleQueue();
  installDashboardStandardQueue();
  // What each area can show on the dashboard. The kernel draws the tiles and
  // knows none of the areas; they say what they have. See `kernel/dashboard/tiles.ts`.
  installWorkTiles();
  installRoadmapTiles();
  installBudgetTiles();
  installKpiTiles();
  installIncidentTiles();
  installDecisionTiles();
  installMeetingTiles();
  // Buttons a workspace built itself, on tasks, selections and columns.
  installRuleExtras();
  // Which rules a column, a label or a template would take with it.
  installRuleUses();
  installNativeFiles();
  // The channel's name is read when it is made, in whatever language is current then.
  installAppPush(() => translate(currentLocale(), 'push.channel'));
}
