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

export function RichText({ source, tableLabel, locale, teamLinks = false, linkAllow }: {
  source: string;
  tableLabel: string;
  locale: string;
  /** A member of the team wrote it: web and email links are drawn. Never for the model's lines. */
  teamLinks?: boolean;
  /** The model wrote it: the addresses the server checked against its pages, and no others, are drawn. */
  linkAllow?: readonly string[];
}) {
  const allow = (linkAllow ?? []).join('\n');
  const html = useMemo(
    () => ({
      __html: renderMarkdown(source, {
        untrusted: true, teamLinks, linkAllow: allow ? allow.split('\n') : undefined, breaks: true, chartTableLabel: tableLabel, locale,
      }),
    }),
    [source, tableLabel, locale, teamLinks, allow],
  );
  return <div className="md" dangerouslySetInnerHTML={html} />;
}
