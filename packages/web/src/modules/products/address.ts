/**
 * Where a row of `products` opens: a topic at its own address under the
 * roadmap, a product on its roadmap tab in the catalogue.
 *
 * On its own so the small piece other screens load — the chips on a task, a
 * module, a cycle or a project saying which product they are part of — can
 * link without bringing the whole roadmap screen with it. The navigation marks
 * whichever section the address is in, and a topic is not a product.
 */
import { isTopic, type Product } from '@kolibri/shared';

export const roadmapHref = (product: Pick<Product, 'id' | 'kind'>): string =>
  (isTopic(product) ? `/roadmap/${product.id}` : `/products/${product.id}?tab=roadmap`);
