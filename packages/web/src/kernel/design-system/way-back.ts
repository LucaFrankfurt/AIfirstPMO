/**
 * Where the keyboard goes when a dialog is put away.
 *
 * Radix hands the focus back to a `Dialog.Trigger` and to nothing else, and no
 * sheet here has one: they are rendered when they should be open. So whoever
 * closed one from the keyboard was at the top of the page again, however far
 * down the list they had come from.
 *
 * What opened it is remembered instead. For a row of a menu that is the button
 * the menu belongs to, because the row is gone by the time anybody comes back.
 */
export function openerNow(): HTMLElement | null {
  let at = document.activeElement as HTMLElement | null;
  for (let menu = at?.closest('[role="menu"]'); menu; menu = at?.closest('[role="menu"]')) {
    at = document.getElementById(menu.getAttribute('aria-labelledby') ?? '');
  }
  return at && at !== document.body ? at : null;
}

/** Give it back, where it is still there. Says whether it was. */
export function goBackTo(opener: HTMLElement | null): boolean {
  if (!opener?.isConnected) return false;
  opener.focus({ preventScroll: true });
  return true;
}
