/**
 * Which products and topics a piece of work is part of — said on the work.
 *
 * The roadmap links work to a product from the product's side; this is the
 * other side, on a task's sheet and on a module's, a cycle's and a project's
 * screen. Somebody closing a task should be able to see that it is what the
 * "Buchung" pilot is waiting for, and somebody planning a module should be able
 * to say which product it is for without leaving the module to find the
 * product first.
 *
 * Small on purpose, and loaded lazily by the screens that show it, behind the
 * products switch: it reaches only the kernel and the shared rules, so the work
 * screens do not carry the roadmap — or the catalogue — into the first load of
 * a workspace that has products switched off. The reason `ProjectKpis` is
 * fetched rather than imported, applied here.
 *
 * What it shows is what this device holds, which is what this person may see:
 * a link to a product reaches whoever may see the work, and the product is the
 * whole workspace's. The server asks again on every write.
 */
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  hiddenOf, isTopic, onRoadmap, productLinkId, type Product, type ProductLinkKind, type Task,
} from '@kolibri/shared';
import { roadmapHref } from './address';
import { useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { byId, list, useQuery } from '../../kernel/sync/store';
import { create, remove } from '../../kernel/sync/mutations';
import { useCanWrite } from '../../kernel/identity/session';
import { Button } from '../../kernel/design-system/ui/button';
import { Chip } from '../../kernel/design-system/ui/chip';
import { Icon } from '../../kernel/design-system/ui/icon';
import { Input, formField } from '../../kernel/design-system/ui/field';
import { Sheet } from '../../kernel/design-system/ui/sheet';
import { useToast } from '../../kernel/design-system/ui/toast';
import { cn } from '../../kernel/design-system/cn';

/**
 * The products a piece of work is linked to, and — for a task — the ones it is
 * part of through its module, its cycle or its project.
 *
 * The second half is what makes this worth showing on a task at all: most
 * tasks are never linked one by one, they are in a module somebody linked, and
 * a task sheet that said "part of nothing" about them would be wrong in the
 * direction that makes people link the same work twice.
 */
export function WorkProducts({ kind, id, task, className }: {
  kind: ProductLinkKind;
  id: string;
  /** The task itself, when `kind` is one, to read what it inherits. */
  task?: Pick<Task, 'module_id' | 'cycle_id' | 'project_id'>;
  className?: string;
}) {
  const t = useT();
  const toast = useToast();
  const canWrite = useCanWrite();
  const [picking, setPicking] = useState(false);

  const direct = useQuery(() => list('productLink', (row) => row.subject_kind === kind && row.subject_id === id)
    .map((row) => byId('product', row.product_id))
    .filter((product): product is Product => !!product), [kind, id]);

  const inherited = useQuery(() => {
    if (kind !== 'task' || !task) return [];
    const mine = new Set(direct.map((product) => product.id));
    const out = new Map<string, { product: Product; via: ProductLinkKind }>();
    for (const [via, subject] of [['module', task.module_id], ['cycle', task.cycle_id], ['project', task.project_id]] as const) {
      if (!subject) continue;
      for (const row of list('productLink', (link) => link.subject_kind === via && link.subject_id === subject)) {
        const product = byId('product', row.product_id);
        if (product && !mine.has(product.id) && !out.has(product.id)) out.set(product.id, { product, via });
      }
    }
    return [...out.values()];
  }, [kind, id, task?.module_id, task?.cycle_id, task?.project_id, direct]);

  if (!direct.length && !inherited.length && !canWrite) return null;

  return (
    <div className={cn('flex flex-wrap items-center gap-1.5', className)}>
      <span className="text-label text-muted">{t('roadmap.partOf')}</span>
      {direct.map((product) => (
        <Chip key={product.id}>
          <Link className="inline-flex min-h-6 items-center text-fg hover:text-accent" to={roadmapHref(product)}>{product.name}</Link>
          {isTopic(product) && <span className="text-muted">· {t('roadmap.topic')}</span>}
          {canWrite && (
            <button
              type="button"
              className="inline-flex size-6 items-center justify-center rounded-xs text-muted hover:bg-active hover:text-fg"
              aria-label={t('roadmap.unlinkFrom', { name: product.name })}
              onClick={() => {
                remove('productLink', productLinkId(product.id, kind, id));
                toast(t('roadmap.removedFrom', { name: product.name }));
              }}
            >
              <Icon name="close" size={12} />
            </button>
          )}
        </Chip>
      ))}
      {inherited.map(({ product, via }) => (
        <Chip key={product.id} title={t(`roadmap.via.${via}` as TranslationKey)}>
          <Link className="inline-flex min-h-6 items-center text-fg hover:text-accent" to={roadmapHref(product)}>{product.name}</Link>
          <span className="text-muted">· {t(`roadmap.via.${via}` as TranslationKey)}</span>
        </Chip>
      ))}
      {canWrite && (
        <Button size="sm" variant="ghost" onClick={() => setPicking(true)}>
          <Icon name="plus" size={13} /> {t('roadmap.addToProduct')}
        </Button>
      )}
      {picking && (
        <ProductPicker
          taken={new Set(direct.map((product) => product.id))}
          onPick={(product) => {
            create('productLink', { product_id: product.id, subject_kind: kind, subject_id: id }, productLinkId(product.id, kind, id));
            toast(t('roadmap.addedTo', { name: product.name }));
            setPicking(false);
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </div>
  );
}

/**
 * Products and topics, searchable, with what is already linked left out — and
 * the ones taken off the roadmap set apart below, each with its reason.
 *
 * Offered at all because "done" is not "finished with": the bug fix for a
 * product that left the roadmap as done is still part of it, and a picker that
 * hid it sent people to the product's own tab to link it from there. Set apart
 * because "out of scope" is the opposite case, and whoever links work to one
 * should see that before they do. Retired and archived products stay out: the
 * catalogue has said nobody sells them, and the roadmap is not where that is
 * argued with.
 */
function ProductPicker({ taken, onPick, onClose }: {
  taken: Set<string>;
  onPick: (product: Product) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [query, setQuery] = useState('');
  const products = useQuery(() => list('product', (row) => !row.deleted_at && !Number(row.archived) && row.status !== 'retired'), []);
  const [shown, hidden] = useMemo(() => {
    const wanted = query.trim().toLowerCase();
    const found = products
      .filter((product) => !taken.has(product.id))
      .filter((product) => !wanted || product.name.toLowerCase().includes(wanted) || (product.code ?? '').toLowerCase().includes(wanted))
      .sort((a, b) => a.name.localeCompare(b.name));
    return [found.filter((product) => onRoadmap(product)), found.filter((product) => !onRoadmap(product))];
  }, [products, taken, query]);

  const row = (product: Product) => {
    const why = hiddenOf(product);
    return (
      <li key={product.id}>
        <button
          type="button"
          className="flex w-full items-center gap-2 rounded-sm px-2 py-2 text-start hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
          onClick={() => onPick(product)}
        >
          <Icon name="plus" size={13} />
          <span className="min-w-0 flex-1 truncate text-body">{product.name}</span>
          {isTopic(product) && <span className="text-caption text-muted">{t('roadmap.topic')}</span>}
          {why && <span className="text-caption text-muted">{t(`roadmap.hidden.${why.reason}` as TranslationKey)}</span>}
        </button>
      </li>
    );
  };

  return (
    <Sheet title={t('roadmap.addToProductTitle')} onClose={onClose}>
      <div className={formField}>
        <label htmlFor="wp-search">{t('roadmap.linkSearch')}</label>
        <Input id="wp-search" value={query} autoFocus onChange={(event) => setQuery(event.target.value)} />
      </div>
      {!shown.length && !hidden.length && <p className="text-label text-muted">{t('roadmap.noProducts')}</p>}
      <ul className="grid gap-1">{shown.map(row)}</ul>
      {hidden.length > 0 && (
        <section aria-label={t('roadmap.hiddenTitle')} className="grid gap-1">
          <h3 className="px-2 text-label font-semibold text-muted">{t('roadmap.hiddenTitle')}</h3>
          <ul className="grid gap-1">{hidden.map(row)}</ul>
        </section>
      )}
    </Sheet>
  );
}
