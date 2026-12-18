/**
 * Duplicating a product: the copy is a new, inactive product named "<name> (copy)" in every locale,
 * with the same texts, organization (category, tags, manual collections), options and variants.
 * Variants get new SKUs ("-COPY", "-COPY-2"…) and no stock: stock is physical, never copied.
 */
import type { ProductInput } from './catalog';
import { MAX_STRING_LENGTH } from './catalog';

export const COPY_SUFFIX = ' (copy)';
const SKU_SUFFIX = '-COPY';

/** What `duplicateProductInput` reads: the shape of the product detail the admin gets. */
export type DuplicableProduct = {
  translations: Record<string, { name: string; shortDescription?: string; description: string }>;
  categoryId: number | null;
  tags: { id: number }[];
  collections: { id: number; type: string }[];
  options: {
    key: string;
    translations: Record<string, { name: string }>;
    values: { key: string; translations: Record<string, { label: string }> }[];
  }[];
  variants: (ProductInput['variants'][number] & { optionValueKeys?: string[] })[];
  hsCode?: string | null;
  originCountry?: string | null;
};

/** `text` + `suffix`, `text` cut so the whole fits in a varchar(255). */
const withSuffix = (text: string, suffix: string) =>
  text.slice(0, MAX_STRING_LENGTH - suffix.length) + suffix;

/** The copy's SKU: `<sku>-COPY`, then `-COPY-2`, `-COPY-3`… while taken (`taken` is upper-case). */
export function copySku(sku: string, taken: Set<string>): string {
  const first = withSuffix(sku, SKU_SUFFIX);
  if (!taken.has(first.toUpperCase())) return first;
  for (let n = 2; ; n += 1) {
    const candidate = withSuffix(sku, `${SKU_SUFFIX}-${n}`);
    if (!taken.has(candidate.toUpperCase())) return candidate;
  }
}

/** The save payload that creates the copy of `product`; `takenSkus` are the SKUs in use (upper-case). */
export function duplicateProductInput(product: DuplicableProduct, takenSkus: Set<string>): ProductInput {
  const translations: ProductInput['translations'] = {};
  for (const [locale, t] of Object.entries(product.translations ?? {})) {
    if (!t?.name) continue;
    translations[locale] = {
      name: withSuffix(t.name, COPY_SUFFIX),
      shortDescription: t.shortDescription ?? '',
      description: t.description ?? '',
    };
  }

  const keyOf = new Map<string, string>();
  const options = (product.options ?? []).map((option, i) => ({
    key: `copy-${i}`,
    translations: option.translations,
    values: option.values.map((value, j) => {
      const key = `copy-${i}-${j}`;
      keyOf.set(value.key, key);
      return { key, translations: value.translations };
    }),
  }));

  const taken = new Set(takenSkus);
  const variants = (product.variants ?? []).map((v) => {
    const sku = copySku(v.sku, taken);
    taken.add(sku.toUpperCase());
    return {
      sku,
      price: v.price,
      compareAtPrice: v.compareAtPrice ?? null,
      tax: v.tax,
      stock: 0,
      weight: v.weight,
      width: v.width,
      height: v.height,
      depth: v.depth,
      active: v.active,
      ...(v.translations ? { translations: v.translations } : {}),
      // A key of no option (corrupt data) is dropped: the save would refuse it.
      optionValueKeys: (v.optionValueKeys ?? []).flatMap((key) => keyOf.get(key) ?? []),
    };
  });

  return {
    active: false,
    translations,
    options,
    variants,
    categoryId: product.categoryId ?? null,
    hsCode: product.hsCode ?? null,
    originCountry: product.originCountry ?? null,
    tagIds: (product.tags ?? []).map((t) => t.id),
    collectionIds: (product.collections ?? []).filter((c) => c.type === 'MANUAL').map((c) => c.id),
  };
}
