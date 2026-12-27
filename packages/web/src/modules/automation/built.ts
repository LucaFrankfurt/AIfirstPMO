/**
 * What this workspace built itself, by name: rules, buttons and templates, for
 * the search palette.
 *
 * A button is there twice while a task is open or some are ticked: to be
 * pressed on those, which is what somebody means who types its name there, and
 * to be changed.
 *
 * Somebody who may not change one still finds it. Looking for a rule by name
 * is usually asking what it does, and the list in the settings says that.
 */
import { definitionOf, type Task } from '@kolibri/shared';
import { list } from '../../kernel/sync/store';
import { askToPress, openRule, openTemplate } from './host-events';
import type { Owned } from './may-edit';
import { buttonsFor } from './press';

export interface Built {
  id: string;
  name: string;
  /** The project it belongs to, or null for every project. */
  project: string | null;
  /** The emoji somebody gave it. */
  icon: string | null;
  what: 'rule' | 'button' | 'template';
  /** Opens it to be changed; null for whoever may not, or whose app cannot read it. */
  open: (() => void) | null;
}

export function builtIn(workspaceId: string, mayEdit: (row: Owned) => boolean): Built[] {
  return [
    ...list('automation', (row) => row.workspace_id === workspaceId).map((rule): Built => {
      const definition = definitionOf(rule);
      return {
        id: rule.id, name: rule.name, project: rule.project_id ?? null, what: definition?.when.on === 'button' ? 'button' : 'rule',
        icon: (definition?.when.on === 'button' && definition.when.icon) || null,
        open: definition && mayEdit(rule) ? () => openRule({ ruleId: rule.id }) : null,
      };
    }),
    ...list('template', (row) => row.workspace_id === workspaceId && !row.archived).map((template): Built => ({
      id: template.id, name: template.name, project: template.project_id ?? null, what: 'template', icon: template.icon ?? null,
      open: mayEdit(template) ? () => openTemplate(template.id) : null,
    })),
  ];
}

/** The buttons these tasks offer together, each ready to be pressed on all of them. */
export const pressable = (tasks: Task[]): { id: string; name: string; icon: string | null; press: () => void }[] =>
  buttonsFor(tasks).map(({ rule, definition }) => ({
    id: rule.id, name: rule.name, icon: (definition.when.on === 'button' && definition.when.icon) || null, press: () => askToPress(rule, tasks),
  }));
