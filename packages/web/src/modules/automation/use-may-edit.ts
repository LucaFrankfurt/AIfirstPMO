/**
 * `mayEdit` for whoever is signed in.
 *
 * A file of its own because the search palette asks too, and the palette is in
 * the first load: it should not bring the list, the log and the history along.
 */
import { useCallback } from 'react';
import { useCanWrite, useMe, useRunsWorkspace } from '../../kernel/identity/session';
import { mayEdit, type Owned } from './may-edit';

export function useMayEdit(): (row: Owned) => boolean {
  const me = useMe();
  const admin = useRunsWorkspace();
  const canWrite = useCanWrite();
  return useCallback((row) => mayEdit({ me, admin, canWrite }, row), [canWrite, admin, me]);
}
