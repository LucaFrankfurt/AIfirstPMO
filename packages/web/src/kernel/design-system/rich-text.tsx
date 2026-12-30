/**
 * A support line as the team or the assistant wrote it: tables, charts and
 * emphasis drawn, nothing fetched, and a link to click only where a member of
 * the team wrote it (`teamLinks`) or the server checked it (`linkAllow`).
 *
 * The visitor's window and the team's inbox both draw these, and both used to
 * show every line as plain text. Tables and charts are what the support chat
 * was asked to show; images and links are what a stranger's words — or a
 * model's answer to them — must not bring, which is the renderer's `untrusted`
 * rule. Line breaks are kept, as they always were in a chat.
 *
 * Here, beside the thread, because the widget's page draws it too and must not
 * import the pages module and its editor to do it.
 */
import { useMemo } from 'react';
import { renderMarkdown } from '@kolibri/shared';

export function RichText({ source, tableLabel, copyLabel, copiedLabel, locale, teamLinks = false, linkAllow, onAppLink }: {
  source: string;
  tableLabel: string;
  /** The button under a text to be used elsewhere, before and after it was pressed. Left out while the text is still being written. */
  copyLabel?: string;
  copiedLabel: string;
  locale: string;
  /** A member of the team wrote it: web and email links are drawn. Never for the model's lines. */
  teamLinks?: boolean;
  /** The model wrote it: the addresses the server checked against its pages, and no others, are drawn. */
  linkAllow?: readonly string[];
  /**
   * Where the host page may be sent to a screen of its own app: a checked
   * `app:` link is a button, and this is told its path. Left out, it is words.
   */
  onAppLink?: (path: string) => void;
}) {
  const allow = (linkAllow ?? []).join('\n');
  const appLinks = !!onAppLink;
  const html = useMemo(
    () => ({
      __html: renderMarkdown(source, {
        untrusted: true, teamLinks, linkAllow: allow ? allow.split('\n') : undefined, appLinks, breaks: true, chartTableLabel: tableLabel, copyLabel, locale,
      }),
    }),
    [source, tableLabel, copyLabel, locale, teamLinks, allow, appLinks],
  );
  return (
    <div
      className="md"
      onClick={(event) => {
        const button = (event.target as HTMLElement).closest<HTMLElement>('[data-app-path], [data-copy]');
        if (button?.dataset.appPath) onAppLink?.(button.dataset.appPath);
        else if (button?.previousElementSibling) {
          void navigator.clipboard?.writeText(button.previousElementSibling.textContent ?? '')
            .then(() => { button.textContent = copiedLabel; }).catch(() => undefined);
        }
      }}
      dangerouslySetInnerHTML={html}
    />
  );
}
