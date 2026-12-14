/**
 * A roadmap topic: something on the roadmap that is not a product — a
 * feature, an initiative, "Domainkauf über uns" — and may become one.
 *
 * It is a row of `products` with `kind: 'topic'` (see `CATALOGUE_KINDS` for why
 * a row and not a table), so the roadmap tab, the links and the files are the
 * product's own components, unchanged. What this file adds is the part that is
 * different: a topic has no prices, costs or packages to show, a form that
 * asks only what a topic is, and the one move that matters — turning it into a
 * product, which is a change of `kind` and keeps everything else where it is.
 */
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { isTopic, orderKey, type Product } from '@kolibri/shared';
import { ProductRoadmap } from './product-roadmap';
import { Header, Trail } from '../../kernel/design-system/chrome';
import { Attachments } from '../../kernel/files/Attachments';
import { Button } from '../../kernel/design-system/ui/button';
import { Chip } from '../../kernel/design-system/ui/chip';
import { Icon } from '../../kernel/design-system/ui/icon';
import { Input, Textarea, formField } from '../../kernel/design-system/ui/field';
import { Sheet, useConfirm, useDirty } from '../../kernel/design-system/ui/sheet';
import { useToast } from '../../kernel/design-system/ui/toast';
import { pageBody } from '../../kernel/design-system/ui/page';
import { useSaveChanges } from '../../kernel/design-system/row-form';
import { useCanWrite } from '../../kernel/identity/session';
import { useT } from '../../kernel/i18n/i18n';
import { create, remove, update } from '../../kernel/sync/mutations';
import { list, useQuery } from '../../kernel/sync/store';

/** A topic's own screen, where a product's would be. */
export function TopicDetail({ product }: { product: Product }) {
  const t = useT();
  const navigate = useNavigate();
  const toast = useToast();
  const canWrite = useCanWrite();
  const { confirm, dialog } = useConfirm();
  const [editing, setEditing] = useState(false);

  const convert = async () => {
    if (!(await confirm(t('roadmap.convertHint', { name: product.name }), t('roadmap.convert')))) return;
    // A change of kind and nothing else: the id, the rung, the target, the
    // links and the files are all still this row's. It arrives in the
    // catalogue as a draft, which it already is.
    update('product', product.id, { kind: 'single' });
    toast(t('roadmap.converted', { name: product.name }));
    navigate(`/products/${product.id}`);
  };
  const discard = async () => {
    if (!(await confirm(t('roadmap.deleteTopicHint', { name: product.name })))) return;
    remove('product', product.id);
    toast(t('roadmap.topicDeleted'));
    navigate('/roadmap');
  };

  return (
    <>
      <Header title={product.name}><Chip>{t('roadmap.topic')}</Chip></Header>
      {/* Out to the roadmap rather than to the catalogue: the catalogue does
          not list a topic, and a trail to a list the thing is not on is a
          trail to a dead end. */}
      <div className="px-3 pt-3 sm:px-6">
        <Trail parts={[{ to: '/roadmap', label: t('roadmap.title'), icon: <Icon name="roadmap" size={13} /> }]} />
      </div>
      <div className={pageBody}>
        <div className="grid gap-3.5">
          <p className="text-label text-muted">{t('roadmap.topicHint')}</p>
          {product.description && <p className="whitespace-pre-wrap text-body">{product.description}</p>}
          <ProductRoadmap
            product={product}
            actions={canWrite && (
              <>
                <Button variant="primary" onClick={convert}>{t('roadmap.convert')}</Button>
                <Button onClick={() => setEditing(true)}>{t('roadmap.editTopic')}</Button>
                <Button variant="danger" onClick={discard}>{t('action.delete')}</Button>
              </>
            )}
          />
          {/* The sketch, the customer's request, the competitor's page: what a
              topic is argued from before anybody prices it. */}
          <Attachments on={{ kind: 'product', id: product.id }} />
        </div>
      </div>
      {editing && <TopicForm topic={product} onClose={() => setEditing(false)} />}
      {dialog}
    </>
  );
}

/**
 * Making a topic, and changing one: a name and what it is about. Nothing else.
 *
 * Where it stands is the roadmap sheet's business, and it opens there next —
 * a topic is made to be put on the ladder, and asking both at once would make
 * this the long form the product one is.
 */
export function TopicForm({ topic, onClose }: { topic?: Product; onClose: () => void }) {
  const t = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const saveChanges = useSaveChanges('product', topic);
  const [form, setForm] = useState({ name: topic?.name ?? '', description: topic?.description ?? '' });
  const dirty = useDirty(form);

  return (
    <Sheet
      title={topic ? t('roadmap.editTopic') : t('roadmap.newTopic')}
      onClose={onClose}
      dirty={dirty}
      footer={(
        <Button
          variant="primary"
          disabled={!form.name.trim()}
          onClick={() => {
            const patch = { name: form.name.trim(), description: form.description.trim() || null };
            if (topic) {
              saveChanges(patch);
            } else {
              // `kind` is what this form is for, and `status` is the draft the
              // catalogue would give it on the day it becomes a product.
              const id = create('product', { ...patch, kind: 'topic', status: 'draft', archived: 0, sort_order: orderKey() });
              navigate(`/roadmap/${id}`);
            }
            toast(t('roadmap.topicSaved'));
            onClose();
          }}
        >
          {t('action.save')}
        </Button>
      )}
    >
      <p className="text-label text-muted">{t('roadmap.topicHint')}</p>
      <div className={formField}>
        <label htmlFor="tp-name">{t('common.name')}</label>
        <Input id="tp-name" value={form.name} autoFocus placeholder={t('roadmap.topicNamePlaceholder')}
          onChange={(event) => setForm({ ...form, name: event.target.value })} />
      </div>
      <div className={formField}>
        <label htmlFor="tp-desc">{t('roadmap.topicDescription')}</label>
        <Textarea id="tp-desc" rows={4} value={form.description}
          onChange={(event) => setForm({ ...form, description: event.target.value })} />
      </div>
    </Sheet>
  );
}

/**
 * Whether a product can go back to being a topic without losing anything.
 *
 * The same list the write path refuses on (`guardTopic` in the server's
 * product rules), asked of the mirror so the button is only offered where the
 * server will take it. The server asks again; this only spares somebody a
 * button that would be refused.
 */
export function useBareProduct(product: Product): boolean {
  return useQuery(() => {
    if (isTopic(product)) return false;
    const id = product.id;
    return !list('productPrice', (row) => row.product_id === id).length
      && !list('productCost', (row) => row.product_id === id).length
      && !list('productContributor', (row) => row.product_id === id).length
      && !list('productPart', (row) => row.product_id === id || row.part_id === id).length
      && !list('productScenario', (row) => row.product_id === id).length
      && !list('promotion', (row) => (row.products ?? []).includes(id)).length;
  }, [product.id, product.kind]);
}

/** The undo of a conversion, offered only while it is one. */
export function BackToTopic({ product }: { product: Product }) {
  const t = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const canWrite = useCanWrite();
  const bare = useBareProduct(product);
  const { confirm, dialog } = useConfirm();
  if (!canWrite || !bare) return null;
  return (
    <>
      <Button
        onClick={async () => {
          if (!(await confirm(t('roadmap.toTopicHint', { name: product.name }), t('roadmap.toTopic')))) return;
          update('product', product.id, { kind: 'topic' });
          toast(t('roadmap.toTopicDone', { name: product.name }));
          navigate(`/roadmap/${product.id}`);
        }}
      >
        {t('roadmap.toTopic')}
      </Button>
      {dialog}
    </>
  );
}
