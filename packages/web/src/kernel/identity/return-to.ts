/**
 * Where a sign-in goes once it has worked.
 *
 * A server-rendered page can send somebody to the sign-in screen and ask to be
 * returned — the OAuth consent screen does, because a connector's popup has no
 * session yet. Both ways in have to honour that. Only the password form did:
 * the single sign-on button always asked the provider to come back to `/`, so
 * connecting Claude through it landed in the app instead of on the consent
 * screen, and the popup that was waiting for an answer never got one. With
 * `KOLIBRI_OIDC_ONLY` on that button is the only way in, so connecting a
 * connector from a browser with no session took a second attempt every time.
 *
 * Only `/oauth/` is honoured, the same rule for both, because those are the
 * pages outside the app; anything else is the app's own router's business.
 * The server checks the path again before redirecting (`samePath` in
 * `oidc.ts`), so this is not the open-redirect defence — it is just not asking
 * for what would be refused.
 */

/** The page outside the app that this sign-in was asked to return to, if any. */
export function returnPath(search: string): string | null {
  const next = new URLSearchParams(search).get('next');
  return next?.startsWith('/oauth/') ? next : null;
}

/** Where the provider's round trip starts, carrying where it should end. */
export function ssoStartHref(search: string, invite?: string): string {
  const back = returnPath(search) ?? (invite ? `/invite/${invite}` : '/');
  return `/api/auth/oidc/start?next=${encodeURIComponent(back)}`;
}
