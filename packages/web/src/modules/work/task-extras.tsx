/**
 * The buttons a workspace built itself, on a task and over a selection.
 *
 * Read through a port, because they belong to a capability that leans on this
 * one — see `kernel/design-system/extras.ts`. Here is only where they stand:
 * the first few as buttons, the rest behind one, since a project that grows
 * its tenth button should not push the task's title off a phone.
 */
import type { Task } from '@kolibri/shared';
import { useTaskExtras } from '../../kernel/design-system/extras';
import { useCanWrite } from '../../kernel/identity/session';
import { useT } from '../../kernel/i18n/i18n';
import { cn } from '../../kernel/design-system/cn';
import { Button } from '../../kernel/design-system/ui/button';
import { Icon } from '../../kernel/design-system/ui/icon';
import { MenuButton } from '../../kernel/design-system/ui/menu-button';

export function TaskExtras({ tasks, show, className }: { tasks: Task[]; /** How many stand as buttons. */ show: number; className?: string }) {
  const t = useT();
  const canWrite = useCanWrite();
  const extras = useTaskExtras(tasks);
  if (!canWrite || !extras.length) return null;
  // One more than fits is shown rather than hidden behind a button as wide as itself.
  const front = extras.length <= show + 1 ? extras : extras.slice(0, show);
  const rest = extras.slice(front.length);
  // Once for all of them, and in words: a title on the button is nothing a phone can show.
  const later = extras.find((extra) => extra.later)?.later;
  return (
    <div className={cn('flex flex-wrap items-center gap-1.5', className)}>
      {front.map((extra) => (
        <Button
          key={extra.id} variant="secondary" size="sm" onClick={extra.run}
        >
          {extra.icon && <span aria-hidden="true">{extra.icon}</span>} {extra.label}
        </Button>
      ))}
      {rest.length > 0 && (
        <MenuButton
          variant="secondary" size="sm" label={t('task.moreButtons')}
          items={rest.map((extra) => ({ id: extra.id, label: extra.icon ? `${extra.icon} ${extra.label}` : extra.label, onSelect: extra.run }))}
        >
          <Icon name="dots" size={15} />
        </MenuButton>
      )}
      {later && (
        <p role="status" className="m-0 flex basis-full items-start gap-1.5 text-label text-soft">
          <Icon name="offline" size={13} className="mt-0.5 flex-none text-warn" /> <span className="min-w-0">{later}</span>
        </p>
      )}
    </div>
  );
}
