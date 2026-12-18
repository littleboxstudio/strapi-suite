import sanitizeHtml from 'sanitize-html';
import { validateOptions, type OptionInput } from './productOptions';
import { isCountry } from './shippingCountries';

export type VariantInput = {
  id?: number;
  sku: string;
  price: number;
  tax: number;
  /** Initial stock of a new variant; ignored for existing ones (stock moves via the ledger). */
  stock: number;
  /** Signed manual adjustment for an existing variant; 0 or absent means none. */
  stockAdjustment?: number;
  /** Client-minted idempotency key for `stockAdjustment` (one per confirmed adjustment). */
  stockAdjustmentKey?: string;
  /**
   * The stock the admin saw when setting the new value. With `stockAdjustment`, the save is refused
   * (`STOCK_CHANGED`) if the stock moved since (e.g. an order), so the typed value is never missed.
   */
  stockExpected?: number;
  weight: number;
  width: number;
  height: number;
  depth: number;
  active: boolean;
  /** The "was" price in cents, shown struck through; when set it must be above `price`. */
  compareAtPrice?: number | null;
  /**
   * The variant's text per locale. Only read for a product without `options` in the payload (legacy
   * clients); with `options`, the text is composed from the variant's values.
   */
  translations?: Record<string, { option: string }>;
  /** One value key per option, in option order (see `OptionInput.values[].key`). */
  optionValueKeys?: string[];
};

export type ProductInput = {
  active: boolean;
  translations: Record<
    string,
    { name: string; slug?: string; shortDescription?: string; description: string }
  >;
  variants: VariantInput[];
  /**
   * The product's options and values. Omitted = a client that does not know options (accepted only
   * while the product has none); present (even empty) = variants are combinations of these values.
   */
  options?: OptionInput[];
  // Organization fields: omitted = unchanged on update (empty on create); null clears.
  categoryId?: number | null;
  tagIds?: number[];
  /** Reused by name key or created; merged with `tagIds`. */
  tagNames?: string[];
  /** The full set of MANUAL collections the product belongs to (automated ones are computed). */
  collectionIds?: number[];
  /**
   * Customs data (spec 10), generic and optional: the HS code (6–10 digits) and the ISO-2 country of
   * origin. Omitted = unchanged on update (null on create); null or blank clears.
   */
  hsCode?: string | null;
  originCountry?: string | null;
};

/** `string` attributes are varchar(255). */
export const MAX_STRING_LENGTH = 255;

export type FieldError = {
  path: string;
  code:
    | 'required'
    | 'min_variants'
    | 'duplicate_sku'
    | 'invalid_number'
    | 'out_of_range'
    | 'VARIANT_IN_ORDERS'
    | 'PRODUCT_IN_ORDERS'
    | 'STOCK_CHANGED'
    | 'compare_at_not_above_price'
    | 'too_long'
    | 'duplicate_option'
    | 'duplicate_value'
    | 'min_values'
    | 'incomplete_combination'
    | 'duplicate_combination'
    | 'single_variant'
    | 'too_many_variants'
    | 'options_required'
    | 'unknown'
    | 'automated_collection'
    | 'too_many'
    | 'invalid';
};

export function slugify(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function resolveUniqueSlug(base: string, taken: string[]): string {
  if (!taken.includes(base)) return base;
  let n = 2;
  while (taken.includes(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

export function sanitizeDescription(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: ['p', 'br', 'strong', 'em', 'u'],
    allowedAttributes: {},
    transformTags: { b: 'strong', i: 'em' },
  });
}

export const isBlank = (v: unknown): boolean => typeof v !== 'string' || v.trim() === '';

/** True when the HTML has no visible text (`<p></p>`, `<p><br></p>`, whitespace, `&nbsp;`). */
export function isBlankHtml(html: unknown): boolean {
  if (typeof html !== 'string') return true;
  const text = sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} });
  return text.replace(/&nbsp;|&#160;|\u00a0/g, ' ').trim() === '';
}

/** A non-default product translation with no name and no other content (nothing to store). */
export function isEmptyProductTranslation(
  t: { name?: string; shortDescription?: string; description?: string } | undefined
): boolean {
  return isBlank(t?.name) && isBlank(t?.shortDescription) && isBlankHtml(t?.description);
}

/**
 * The stored HS code: digits only (spaces and dots, as in `6109.10.00`, are dropped), 6 to 10 of
 * them. Absent or blank → null; anything else → false (invalid).
 */
export function normalizeHsCode(value: unknown): string | null | false {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return false;
  const code = value.replace(/[\s.]/g, '');
  if (code === '') return null;
  return /^\d{6,10}$/.test(code) ? code : false;
}

/** The stored country of origin: a known ISO-2 code, upper-cased. Absent or blank → null; else false. */
export function normalizeOriginCountry(value: unknown): string | null | false {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return false;
  const country = value.trim().toUpperCase();
  if (country === '') return null;
  return isCountry(country) ? country : false;
}

/** Errors of the customs fields present in `input` (`hsCode`, `originCountry`: `invalid`). */
export function validateCustomsFields(input: Pick<ProductInput, 'hsCode' | 'originCountry'>): FieldError[] {
  const errors: FieldError[] = [];
  if (input.hsCode !== undefined && normalizeHsCode(input.hsCode) === false) {
    errors.push({ path: 'hsCode', code: 'invalid' });
  }
  if (input.originCountry !== undefined && normalizeOriginCountry(input.originCountry) === false) {
    errors.push({ path: 'originCountry', code: 'invalid' });
  }
  return errors;
}

export function validateProductInput(input: ProductInput, defaultLocale: string): FieldError[] {
  const errors: FieldError[] = [];

  const main = input.translations?.[defaultLocale];
  if (isBlank(main?.name)) {
    errors.push({ path: `translations.${defaultLocale}.name`, code: 'required' });
  }
  if (isBlankHtml(main?.description)) {
    errors.push({ path: `translations.${defaultLocale}.description`, code: 'required' });
  }
  for (const [locale, t] of Object.entries(input.translations ?? {})) {
    if (locale === defaultLocale) continue;
    if (isBlank(t?.name) && !isEmptyProductTranslation(t)) {
      errors.push({ path: `translations.${locale}.name`, code: 'required' });
    }
  }

  errors.push(...validateOrganizationFields(input));
  errors.push(...validateCustomsFields(input));

  const variants = input.variants ?? [];
  if (variants.length === 0) {
    errors.push({ path: 'variants', code: 'min_variants' });
  }
  const withOptions = Array.isArray(input.options);
  if (withOptions) errors.push(...validateOptions(input.options as OptionInput[], variants, defaultLocale));

  const seenSkus = new Set<string>();
  variants.forEach((v, i) => {
    const base = `variants.${i}`;

    if (isBlank(v.sku)) {
      errors.push({ path: `${base}.sku`, code: 'required' });
    } else {
      const sku = v.sku.trim();
      if (seenSkus.has(sku)) errors.push({ path: `${base}.sku`, code: 'duplicate_sku' });
      seenSkus.add(sku);
    }

    if (!withOptions && isBlank(v.translations?.[defaultLocale]?.option)) {
      errors.push({ path: `${base}.translations.${defaultLocale}.option`, code: 'required' });
    }

    const num = (field: 'price' | 'tax' | 'stock' | 'weight' | 'width' | 'height' | 'depth') => {
      const value = v[field];
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        errors.push({ path: `${base}.${field}`, code: 'invalid_number' });
        return;
      }
      if ((field === 'stock' || field === 'price') && !Number.isInteger(value)) {
        errors.push({ path: `${base}.${field}`, code: 'invalid_number' });
        return;
      }
      if (field === 'stock') return; // stock may be negative (orders can oversell)
      const max = field === 'tax' ? 100 : Infinity;
      if (value < 0 || value > max) {
        errors.push({ path: `${base}.${field}`, code: 'out_of_range' });
      }
    };
    (['price', 'tax', 'stock', 'weight', 'width', 'height', 'depth'] as const).forEach(num);

    if (v.compareAtPrice !== undefined && v.compareAtPrice !== null) {
      const cap = v.compareAtPrice;
      if (typeof cap !== 'number' || !Number.isInteger(cap)) {
        errors.push({ path: `${base}.compareAtPrice`, code: 'invalid_number' });
      } else if (cap < 0) {
        errors.push({ path: `${base}.compareAtPrice`, code: 'out_of_range' });
      } else if (typeof v.price === 'number' && Number.isFinite(v.price) && cap <= v.price) {
        errors.push({ path: `${base}.compareAtPrice`, code: 'compare_at_not_above_price' });
      }
    }

    if (
      v.stockAdjustment !== undefined &&
      v.stockAdjustment !== null &&
      !(typeof v.stockAdjustment === 'number' && Number.isInteger(v.stockAdjustment))
    ) {
      errors.push({ path: `${base}.stockAdjustment`, code: 'invalid_number' });
    }
    if (
      v.stockExpected !== undefined &&
      v.stockExpected !== null &&
      !(typeof v.stockExpected === 'number' && Number.isInteger(v.stockExpected))
    ) {
      errors.push({ path: `${base}.stock`, code: 'invalid_number' });
    }
  });

  return errors;
}

const MAX_ORGANIZATION_LIST = 100;

const isPositiveInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;

/** Shape checks of category, tags and collections (existence is checked by the service). */
function validateOrganizationFields(input: ProductInput): FieldError[] {
  const errors: FieldError[] = [];
  const tooLong = (value: unknown) => typeof value === 'string' && value.trim().length > MAX_STRING_LENGTH;

  const categoryId = input.categoryId;
  if (categoryId !== undefined && categoryId !== null && !isPositiveInt(categoryId)) {
    errors.push({ path: 'categoryId', code: 'unknown' });
  }
  for (const field of ['tagIds', 'collectionIds'] as const) {
    const value = input[field];
    if (value === undefined || value === null) continue;
    if (!Array.isArray(value)) {
      errors.push({ path: field, code: 'unknown' });
      continue;
    }
    if (value.length > MAX_ORGANIZATION_LIST) {
      errors.push({ path: field, code: 'too_many' });
      continue;
    }
    value.forEach((id, i) => {
      if (!isPositiveInt(id)) errors.push({ path: `${field}.${i}`, code: 'unknown' });
    });
  }
  if (input.tagNames !== undefined && input.tagNames !== null) {
    if (!Array.isArray(input.tagNames)) errors.push({ path: 'tagNames', code: 'required' });
    else if (input.tagNames.length > MAX_ORGANIZATION_LIST) errors.push({ path: 'tagNames', code: 'too_many' });
    else
      input.tagNames.forEach((name, i) => {
        if (tooLong(name)) errors.push({ path: `tagNames.${i}`, code: 'too_long' });
      });
  }
  return errors;
}
