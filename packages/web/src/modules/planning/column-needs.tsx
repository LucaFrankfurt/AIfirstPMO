/**
 * What a column asks of a task before it comes in, folded away.
 *
 * Most columns ask for nothing, and six boxes under each of seven columns would
 * make the settings about this. So it is one line that says what is asked, and
 * opens when somebody wants to change it.
 */
import { useState } from 'react';
import { COLUMN_NEEDS, needsOf, NEEDS_MODES, refuses, type State } from '@kolibri/shared';
import { cn } from '../../kernel/design-system/cn';
import { Select, formField } from '../../kernel/design-system/ui/field';
import { Icon } from '../../kernel/design-system/ui/icon';
import { useI18n, type TranslationKey } from '../../kernel/i18n/i18n';
import { update } from '../../kernel/sync/mutations';
import { sayNeeds } from './needs';

export function ColumnNeeds({ state, disabled, start }: {
  state: State;
  /** Not theirs to say: the project's lead and the administrators decide. */
  disabled: boolean;
  /** Whether new tasks land here. */
  start: boolean;
}) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const needs = needsOf(state);
  const id = `st-needs-${state.id}`;
  const said = !needs.length ? t('state.needsNothing')
    : t(refuses(state) ? 'state.needsOnlyWith' : 'state.needsSays', { what: sayNeeds(needs, t, locale) });
  return (
    <div className="mt-1.5 text-label">
      <button
        type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
        className="flex w-full items-start gap-1.5 rounded-sm border-none bg-transparent p-1 text-start text-label text-soft hover:bg-hover"
      >
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={13} className="mt-0.5 flex-none" />
        <span className="min-w-0">{t('state.needs')} <span className={cn(needs.length ? 'text-fg' : 'text-muted')}>{said}</span></span>
      </button>
      {open && (
        <div id={id} className="mt-1 ps-6">
          <div role="group" aria-label={t('state.needs')} className="grid gap-x-4 gap-y-1 min-[560px]:grid-cols-2">
            {COLUMN_NEEDS.map((need) => (
              <label key={need} className="flex items-center gap-2 py-0.5">
                <input
                  type="checkbox" checked={needs.includes(need)} disabled={disabled} aria-describedby={disabled ? 's-roles-why' : undefined}
                  onChange={(event) => update('state', state.id, {
                    needs: event.target.checked ? COLUMN_NEEDS.filter((one) => one === need || needs.includes(one)) : needs.filter((one) => one !== need),
                  })}
                />
                {t(`need.${need}` as TranslationKey)}
              </label>
            ))}
          </div>
          {needs.length > 0 && (
            <div className={cn(formField, 'mt-2 max-w-sm')}>
              <label htmlFor={`${id}-mode`}>{t('state.needsMode')}</label>
              <Select
                id={`${id}-mode`} value={refuses(state) ? 'refuse' : 'warn'} disabled={disabled}
                onChange={(event) => update('state', state.id, { needs_mode: event.target.value })}
              >
                {NEEDS_MODES.map((mode) => <option key={mode} value={mode}>{t(mode === 'refuse' ? 'state.needsRefuse' : 'state.needsWarn')}</option>)}
              </Select>
            </div>
          )}
          {start && needs.length > 0 && <p className="m-0 mt-1.5 text-muted">{t('state.needsStart')}</p>}
        </div>
      )}
    </div>
  );
}
