/**
 * Adding a column: its name, and what work in it is.
 *
 * The board and the settings page each had an "add" that asked for a name — or
 * for nothing at all — and wrote `unstarted`. So "Rejected" and "Deferred" were
 * columns of open work: what somebody dragged there went on being overdue, went
 * on standing in My work, and the field that said otherwise was one page away
 * under the label "State". One form for both, because two that asked different
 * questions is how the answer went missing.
 *
 * The question arrives answered, from the name (`guessColumnGroup`), and follows
 * the name until somebody picks — so adding "Review" is still a word and Enter.
 *
 * It stays open after adding. Three columns in a row is the ordinary case the
 * first time somebody sets a board up.
 */
import { useState } from 'react';
import { COLUMN_GROUPS, guessColumnGroup, orderKey, type ColumnGroup, type State } from '@kolibri/shared';
import { Button } from '../../kernel/design-system/ui/button';
import { Input, Label, Select } from '../../kernel/design-system/ui/field';
import { groupKey, useT } from '../../kernel/i18n/i18n';
import { create } from '../../kernel/sync/mutations';

export function NewColumn({ projectId, states, onClose }: {
  projectId: string;
  /** The project's columns in order: the new one goes behind the last. */
  states: State[];
  onClose: () => void;
}) {
  const t = useT();
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<ColumnGroup | null>(null);
  const group = picked ?? guessColumnGroup(name);
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!name.trim()) return;
        create('state', {
          project_id: projectId,
          name: name.trim(),
          group_key: group,
          color: '#64748b',
          sort_order: orderKey(states[states.length - 1]?.sort_order ?? null, null),
        });
        setName('');
        setPicked(null);
      }}
    >
      <Input
        autoFocus
        aria-label={t('project.newColumnPrompt')}
        placeholder={t('project.newColumnPrompt')}
        value={name}
        onChange={(event) => setName(event.target.value)}
        // On the name and not on the form: in the list beside it, Escape is how
        // that list is closed.
        onKeyDown={(event) => { if (event.key === 'Escape') onClose(); }}
      />
      <Label label={t('project.columnHolds')}>
        <Select value={group} onChange={(event) => setPicked(event.target.value as ColumnGroup)}>
          {COLUMN_GROUPS.map((one) => <option key={one} value={one}>{t(groupKey(one))}</option>)}
        </Select>
      </Label>
      {/* Enter submits, and so does this. A form whose only way out is the Enter
          key is one nobody finds on a phone — and the source check in
          `forms.test.ts` says so before a person has to. */}
      <div className="flex items-center gap-1.5">
        <Button type="submit" size="sm" variant="primary" disabled={!name.trim()}>{t('action.add')}</Button>
        <Button size="sm" variant="ghost" onClick={onClose}>{t('action.cancel')}</Button>
      </div>
    </form>
  );
}
