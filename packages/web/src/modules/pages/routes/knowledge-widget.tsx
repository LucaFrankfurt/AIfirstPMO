/**
 * One support widget: which pages its assistant reads and which rules it
 * answers by, as a picture to be opened branch by branch.
 *
 * Under the knowledge base rather than under Settings, where the pages and the
 * rules are set: the question it answers — why did it say that, and where does
 * it have that from — is asked about pages, by whoever keeps them.
 */
import { Link, useNavigate, useParams } from 'react-router-dom';
import { KNOWLEDGE_PAGE_CHARS, type Widget } from '@kolibri/shared';
import { Header, Trail } from '../../../kernel/design-system/chrome';
import { Button } from '../../../kernel/design-system/ui/button';
import { Empty } from '../../../kernel/design-system/ui/empty';
import { Icon } from '../../../kernel/design-system/ui/icon';
import { pageBody } from '../../../kernel/design-system/ui/page';
import { SectionHeading } from '../../../kernel/design-system/ui/section';
import { currentLocale, useT, type Translate } from '../../../kernel/i18n/i18n';
import { useFeature, useRunsWorkspace, useSession } from '../../../kernel/identity/session';
import { byId, useQuery } from '../../../kernel/sync/store';
import { KnowledgeFlow } from '../KnowledgeFlow';
import { openAtFirst, pageFlow, type FlowNode, type ReachedPage } from '../knowledge-flow';
import { useWidgetKnowledge, type KnowledgeByWidget, type WidgetKnowledge } from '../widget-knowledge';
import { assistantOf, rulesOf } from '../widget-rules';

/** How many pages with something amiss are named above the picture. In it, all of them are marked. */
const ODD = 8;

/** Why a page is not read, or not all of it; nothing where it is read as it stands. */
function warning(page: ReachedPage, t: Translate): string | undefined {
  if (page.skipped) return t(`page.skip_${page.skipped}`);
  if (!page.chars) return t('page.skip_empty');
  return page.chars > page.chars_read ? t('page.skip_cut', { count: KNOWLEDGE_PAGE_CHARS.toLocaleString(currentLocale()) }) : undefined;
}

export function KnowledgeWidget() {
  const t = useT();
  const navigate = useNavigate();
  const { id = '' } = useParams();
  const { workspaceId } = useSession();
  const runs = useRunsWorkspace();
  const support = useFeature('support');
  const widget = useQuery(() => byId('widget', id), [id]);
  const { read, failed } = useWidgetKnowledge(workspaceId);
  const here = widget && widget.workspace_id === workspaceId ? widget : null;
  const name = here?.name || t('widgets.unnamed');

  return (
    <>
      <Header title={here ? name : t('page.publicKnowledge')}>
        {here && runs && (
          <Button variant="secondary" size="sm" onClick={() => navigate('/settings?tab=widgets')}>
            <Icon name="settings" size={14} /> <span className="hide-sm">{t('page.widgetSettings')}</span>
          </Button>
        )}
      </Header>
      <div className={pageBody}>
        <Trail
          parts={[
            { to: '/pages', label: t('page.listTitle'), icon: <Icon name="page" size={13} /> },
            { to: '/pages/knowledge', label: t('page.publicKnowledge') },
          ]}
        />
        {!runs
          ? <p className="text-muted">{t('widgets.adminsOnly')}</p>
          : !support
            ? <Empty icon="chat" title={t('support.off')} hint={t('support.offHint')} />
            : !here
              ? <Gone />
              : failed
                ? <p className="text-muted">{t('page.widgetsOffline')}</p>
                : read && <Known widget={here} read={read} name={name} />}
      </div>
    </>
  );
}

/** Deleted, in another workspace, or in a project that is closed to this person: from here it is all the same. */
function Gone() {
  const t = useT();
  const navigate = useNavigate();
  return (
    <Empty
      icon="chat" title={t('widgets.gone')}
      action={<Button variant="primary" onClick={() => navigate('/pages/knowledge')}>{t('page.publicKnowledge')}</Button>}
    />
  );
}

/** What the assistant does with these pages, in a sentence or two, and what stands in its way. */
function how(widget: Widget, mine: WidgetKnowledge, read: KnowledgeByWidget, t: Translate): string {
  const assistant = assistantOf(widget);
  if (assistant === 'off') return `${t('page.widgetOff')} ${t('page.widgetWould')}`;
  if (!read.model) return `${t('widgets.assistantNeeds')} ${t('page.widgetWould')}`;
  const count = mine.pages.filter((page) => !page.skipped).length;
  return [
    ...(widget.enabled ? [] : [t('page.widgetPaused')]),
    t(assistant === 'suggest' ? 'page.widgetSuggests' : 'page.widgetAnswersFirst'),
    !count ? t('page.widgetReadsNone')
      : mine.mode === 'chosen' ? t('page.widgetReadsChosen', { count, most: read.pages_a_question })
        : t('page.widgetReadsWhole', { count }),
    // A draft is not kept, so how many there were is not known.
    assistant === 'suggest' ? t('page.widgetDrafts') : t('page.widgetAnswers', { count: mine.answers, days: read.days }),
  ].join(' ');
}

function Known({ widget, read, name }: { widget: Widget; read: KnowledgeByWidget; name: string }) {
  const t = useT();
  const locale = currentLocale();
  const mine = read.widgets.find((one) => one.widget_id === widget.id);
  if (!mine) return <Gone />;
  const readable = mine.pages.filter((page) => !page.skipped).length;
  const title = (page: ReachedPage) => (page.title === null ? t('page.closedPage') : page.title || t('common.untitled'));
  const odd = mine.pages.flatMap((page) => {
    const why = warning(page, t);
    return why ? [{ page, why }] : [];
  });
  const openable = (page: ReachedPage) => (page.skipped === 'deleted' || page.title === null ? undefined : `/pages/${page.id}`);
  const rules = rulesOf(widget, t, locale);
  const pages = pageFlow(mine.pages, (page) => ({ label: title(page), to: openable(page), warn: warning(page, t), faint: !!page.skipped || !page.chars }));
  const root: FlowNode = {
    id: 'widget', label: name,
    kids: [
      { id: 'pages', label: t('page.flowPages'), note: readable < mine.pages.length ? t('page.flowOf', { read: readable, all: mine.pages.length }) : readable.toLocaleString(locale), kids: pages },
      { id: 'rules', label: t('page.flowRules'), kids: rules },
    ],
  };
  return (
    <>
      <p className="mt-0 text-body text-muted">{how(widget, mine, read, t)}</p>
      {mine.pages.length >= read.pages_max && <p className="mt-0 text-label text-warn">{t('page.widgetFull', { count: read.pages_max })}</p>}
      {odd.length > 0 && (
        <section className="mb-4">
          <SectionHeading tight>{t('page.widgetOdd')}</SectionHeading>
          <ul className="m-0 list-none p-0 text-label">
            {odd.slice(0, ODD).map(({ page, why }) => (
              <li key={page.id} className="flex flex-wrap items-baseline gap-x-2">
                {openable(page) ? <Link to={openable(page)!} className="py-[3px]">{title(page)}</Link> : <span>{title(page)}</span>}
                <span className="text-warn">{why}</span>
              </li>
            ))}
            {odd.length > ODD && <li className="text-muted">{t('page.widgetOddMore', { count: odd.length - ODD })}</li>}
          </ul>
        </section>
      )}
      <KnowledgeFlow key={widget.id} id={widget.id} root={root} counts={mine.answers > 0} first={['widget', 'pages', 'rules', ...openAtFirst(pages)]} days={read.days} />
    </>
  );
}
