/** The workspace's own buttons, handed to the places that show them. See `kernel/design-system/extras.ts`. */
import { RULE_VERSION, worksOffline } from '@kolibri/shared';
import { provideExtras } from '../../kernel/design-system/extras';
import { currentLocale, translate } from '../../kernel/i18n/i18n';
import { connected } from '../../kernel/sync/sync';
import { askToPress, openRule, showRuns } from './host-events';
import { buttonsFor } from './press';

export function installRuleExtras(): void {
  const t = (key: Parameters<typeof translate>[1]) => translate(currentLocale(), key);
  provideExtras({
    forTasks: (tasks) => buttonsFor(tasks).map(({ rule, definition }) => ({
      id: rule.id,
      label: rule.name,
      icon: definition.when.on === 'button' ? definition.when.icon : undefined,
      run: () => askToPress(rule, tasks),
      // Said beside the button and before it is pressed: part of what it does needs the server.
      ...(!connected() && !worksOffline(definition) ? { later: t('rule.press.offline') } : {}),
    })),
    // The log is the members': the server would refuse a guest what is offered here.
    about: (task, canWrite) => (canWrite ? [{ id: 'rule-runs', label: t('rule.log.onTask'), run: () => showRuns(task) }] : []),
    forColumn: (state) => [
      {
        id: 'rule-entered', label: t('rule.column.entered'),
        run: () => openRule({ seed: { project_id: state.project_id, definition: { v: RULE_VERSION, when: { on: 'entered', states: [state.id] }, if: [], then: [], options: {} } } }),
      },
      {
        id: 'rule-waiting', label: t('rule.column.waiting'),
        run: () => openRule({ seed: { project_id: state.project_id, definition: { v: RULE_VERSION, when: { on: 'waiting', states: [state.id], days: 3 }, if: [], then: [], options: {} } } }),
      },
    ],
  });
}
