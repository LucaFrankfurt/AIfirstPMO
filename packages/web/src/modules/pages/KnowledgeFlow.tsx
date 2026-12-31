/**
 * What a widget's assistant works from, drawn: the widget, its pages with the
 * pages under them, and its rules.
 *
 * Lists in lists with lines between them, and no drawing library: a screen
 * reader has the same tree, a page is a link, and there is nothing to lay out.
 * On a wide screen the first levels stand beside each other and what is under a
 * page hangs below it; on a narrow one everything hangs (`.flow` in `app.css`).
 * Four columns at most, however deep the wiki goes — the picture is read down,
 * never scrolled sideways.
 */
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { cn } from '../../kernel/design-system/cn';
import { Button } from '../../kernel/design-system/ui/button';
import { Icon } from '../../kernel/design-system/ui/icon';
import { currentLocale, useT } from '../../kernel/i18n/i18n';
import { below, branches, type FlowNode } from './knowledge-flow';

/** How many levels stand beside each other where there is room: the widget, its two halves, what each names. */
const ACROSS = 3;

/**
 * Which branches were open, by chart, for as long as the app is: somebody going
 * through a widget's pages opens one after the other, and each way back led to
 * a chart that had closed again.
 */
const left = new Map<string, Set<string>>();

/** `first`: the branches that stand open when the chart is first opened, and again after "close". `counts`: whether there is anything to count; a chart of 0× says that a hundred pages are useless. */
export function KnowledgeFlow({ id, root, first, days, counts }: { id: string; root: FlowNode; first: string[]; days: number; counts: boolean }) {
  const t = useT();
  const chart = useRef<HTMLUListElement>(null);
  const [open, keep] = useState(() => left.get(id) ?? new Set(first));
  const setOpen = (next: Set<string>) => {
    left.set(id, next);
    keep(next);
  };
  const all = branches([root]);
  const whole = all.every((id) => open.has(id));
  const toggle = (branch: string) => {
    const next = new Set(open);
    if (!next.delete(branch)) next.add(branch);
    setOpen(next);
  };
  return (
    <>
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <p className="m-0 min-w-[200px] flex-1 text-label text-muted">{counts && t('page.flowUsed', { days })}</p>
        {/* The rules come after the pages, and a hundred of those can stand open. */}
        <Button size="sm" variant="ghost" onClick={() => chart.current?.querySelector('[data-flow="rules"]')?.scrollIntoView({ block: 'start' })}>
          {t('page.flowToRules')}
        </Button>
        <Button size="sm" onClick={() => setOpen(new Set(whole ? first : all))}>
          {t(whole ? 'page.flowClose' : 'page.flowOpen')}
        </Button>
      </div>
      <ul className="flow" ref={chart}>
        <Branch node={root} depth={0} open={open} toggle={toggle} counts={counts} />
      </ul>
    </>
  );
}

function Branch({ node, depth, open, toggle, counts }: {
  node: FlowNode; depth: number; open: Set<string>; toggle: (id: string) => void; counts: boolean;
}) {
  const t = useT();
  const locale = currentLocale();
  const shown = node.kids.length > 0 && open.has(node.id);
  const under = below(node);
  return (
    <li className={cn(depth < ACROSS && 'flow-across')}>
      <div data-flow={node.id} className={cn('flow-node', depth === 0 && 'flow-root', depth === 1 && 'flow-half', node.faint && 'flow-faint')}>
        <div className="flex flex-wrap items-baseline gap-x-2">
          {node.text
            ? <p className="m-0 min-w-0 flex-1 whitespace-pre-wrap break-words text-label text-soft">{node.text}</p>
            : node.to
              ? <Link to={node.to} className="-my-0.5 min-w-[70%] flex-1 break-words py-0.5 text-fg">{node.label}</Link>
              : <span className={cn('min-w-[60%] flex-1 break-words', depth < 2 && 'font-semibold')}>{node.label}</span>}
          {node.note && <span className="min-w-0 break-all text-caption text-muted">{node.note}</span>}
          {/* A page that is no longer read may have been a source until it was not. */}
          {counts && node.used !== undefined && (!node.faint || node.used > 0) && (
            <span className={cn('flex-none text-caption tabular-nums', node.used ? 'font-medium text-accent' : 'text-muted')}>{node.used}×</span>
          )}
        </div>
        {node.warn && <p className="m-0 text-caption text-warn">{node.warn}</p>}
        {node.kids.length > 0 && depth > 0 && (
          <button type="button" className="flow-more" aria-expanded={shown} onClick={() => toggle(node.id)}>
            <Icon name={shown ? 'chevronDown' : 'chevronRight'} size={13} />
            {/* The name for who cannot see which box the button is in. */}
            <span className="sr-only">{node.label}: </span>
            <span>
              {/* Under a page there are more pages, and how many matters; under a rule, its words. */}
              {depth > 1 && node.kids.some((kid) => kid.used !== undefined)
                ? t('page.flowBelow', { many: under.nodes.toLocaleString(locale) })
                : t(shown ? 'page.flowHide' : 'page.flowShow')}
              {!shown && under.used > 0 && `, ${t('page.flowSources', { many: under.used.toLocaleString(locale) })}`}
            </span>
            {!shown && under.warned > 0 && <span className="ms-1 text-warn">{t('page.flowWarned', { count: under.warned })}</span>}
          </button>
        )}
      </div>
      {shown && (
        <ul>
          {node.kids.map((kid) => <Branch key={kid.id} node={kid} depth={depth + 1} open={open} toggle={toggle} counts={counts} />)}
        </ul>
      )}
    </li>
  );
}
