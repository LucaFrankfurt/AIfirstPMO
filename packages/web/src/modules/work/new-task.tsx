/**
 * The ways to a new task that stand in a screen's header.
 *
 * Both ask the shell by event rather than opening a form of their own: the
 * shell holds the one quick-add sheet, and `c` opens the same one.
 */
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useCanWrite } from '../../kernel/identity/session';
import { useT } from '../../kernel/i18n/i18n';
import { Button } from '../../kernel/design-system/ui/button';
import { Icon } from '../../kernel/design-system/ui/icon';

/**
 * From a screen of its own as well: a project's page and a sprint's each drew a
 * sheet, and it went with the page when the project was closed to whoever was
 * writing in it. `cycleId` is the sprint the task goes into.
 */
export const askNewTask = (cycleId?: string): void => { window.dispatchEvent(new CustomEvent('kolibri:new-task', { detail: cycleId })); };

/**
 * Search and a new task, on a phone, in the header of the screens somebody
 * starts from: the day and each area's list.
 *
 * They were two of the bottom bar's six buttons. The bar is the five areas now,
 * and these two are things to do rather than places to be. A screen with its
 * own "new" button does not get this as well: two plus signs in one row, making
 * different things, is the two hamburgers again.
 */
export function PhoneTools({ children }: { children?: ReactNode }) {
  const t = useT();
  const canWrite = useCanWrite();
  const button = 'phone-tool grid size-9 flex-none place-items-center rounded-sm border-none bg-transparent text-fg hover:bg-hover';
  return (
    <span className="phone-only flex items-center gap-0.5">
      <Link to="/search" className={button} aria-label={t('nav.search')} title={t('nav.search')}><Icon name="search" size={20} /></Link>
      {canWrite && (
        <button type="button" className={button} aria-label={t('nav.newTask')} title={t('nav.newTask')}
          onClick={() => askNewTask()}>
          <Icon name="plus" size={21} />
        </button>
      )}
      {children}
    </span>
  );
}

/** The one filled button a working screen has: a new task, from the app's own form. */
export function NewTaskButton() {
  const t = useT();
  const canWrite = useCanWrite();
  if (!canWrite) return null;
  return (
    <Button
      variant="primary" className="from-tablet" title={`${t('nav.newTask')} · C`}
      onClick={() => askNewTask()}
    >
      <Icon name="plus" size={16} /> {t('nav.newTask')}
    </Button>
  );
}
