import type { FieldError } from '../types';
import { slugify } from './slug';
import type { FormOption, FormVariant, ProductForm } from './productForm';

/** The most variants a product may have (no limit on the number of options). Same as the server. */
export const MAX_VARIANTS = 2000;

/** Names, labels and the composed text are varchar(255) on the server. */
export const MAX_OPTION_TEXT = 255;

/** The tax of a generated variant when the product has no variant to copy from. */
const DEFAULT_TAX = 23;

const isBlank = (value: unknown) => typeof value !== 'string' || value.trim() === '';
const nameKey = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();

/** The key identifying a combination: its value keys in option order. */
export const combinationKey = (keys: string[]) => keys.join('|');

/** How many combinations the options make (no options = the single variant). */
export function countCombinations(options: FormOption[]): number {
  return options.reduce((total, option) => total * option.values.length, 1);
}

/**
 * Combinations without a variant, in option / value order (the first option varies slowest), at
 * most `limit`. Walks the combinations lazily, so a huge product never builds them all.
 */
export function missingCombinations(
  options: FormOption[],
  variants: FormVariant[],
  limit: number
): string[][] {
  const out: string[][] = [];
  if (limit <= 0 || options.length === 0 || options.some((o) => o.values.length === 0)) return out;
  const taken = new Set(variants.map((v) => combinationKey(v.optionValueKeys ?? [])));
  const index = options.map(() => 0);
  for (;;) {
    const keys = options.map((option, i) => option.values[index[i]].key);
    if (!taken.has(combinationKey(keys))) {
      out.push(keys);
      if (out.length >= limit) return out;
    }
    let pos = options.length - 1;
    while (pos >= 0) {
      index[pos] += 1;
      if (index[pos] < options[pos].values.length) break;
      index[pos] = 0;
      pos -= 1;
    }
    if (pos < 0) return out;
  }
}

/** Upper-case SKU from the product name and the labels; "-2", "-3"… when taken. */
export function suggestSku(productName: string, labels: string[], taken: Set<string>): string {
  const base = slugify([productName, ...labels].join(' ')).toUpperCase() || 'SKU';
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

/** The label of a value in a locale, the default-locale label when blank. */
function labelOf(option: FormOption | undefined, key: string, locale: string, defaultLocale: string) {
  const value = option?.values.find((v) => v.key === key);
  if (!value) return '';
  const own = value.translations[locale]?.label;
  return (!isBlank(own) ? own : value.translations[defaultLocale]?.label ?? '').trim();
}

/** The variant's text as the server composes it ("M / Black"). */
export function variantLabel(
  form: ProductForm,
  variant: FormVariant,
  locale: string,
  defaultLocale: string
): string {
  return (variant.optionValueKeys ?? [])
    .map((key, i) => labelOf(form.options[i], key, locale, defaultLocale))
    .filter(Boolean)
    .join(' / ');
}

/**
 * The form's variants plus drafts for the missing combinations, up to 2000 variants in all. A draft
 * copies the first variant's prices, tax and dimensions (none: price 0, tax 23), starts with stock
 * 0 and gets a suggested SKU.
 */
export function generateVariants(
  form: ProductForm,
  defaultLocale: string,
  newKey: () => string
): FormVariant[] {
  const room = MAX_VARIANTS - form.variants.length;
  const missing = missingCombinations(form.options, form.variants, room);
  if (!missing.length) return form.variants;
  const first = form.variants[0];
  const productName = form.translations[defaultLocale]?.name ?? '';
  const taken = new Set(form.variants.map((v) => v.sku.trim().toUpperCase()));
  const drafts: FormVariant[] = missing.map((keys) => {
    const labels = keys.map((key, i) => labelOf(form.options[i], key, defaultLocale, defaultLocale));
    const sku = suggestSku(productName, labels, taken);
    taken.add(sku);
    return {
      key: newKey(),
      images: [],
      sku,
      price: first?.price ?? 0,
      compareAtPrice: first?.compareAtPrice ?? null,
      tax: first?.tax ?? DEFAULT_TAX,
      stock: 0,
      weight: first?.weight ?? 0,
      width: first?.width ?? 0,
      height: first?.height ?? 0,
      depth: first?.depth ?? 0,
      active: true,
      optionValueKeys: keys,
    };
  });
  return [...form.variants, ...drafts];
}

/** Adds an option; existing variants take its first value, so their combinations stay complete. */
export function addOption(form: ProductForm, option: FormOption): ProductForm {
  const first = option.values[0]?.key;
  return {
    ...form,
    options: [...form.options, option],
    variants: form.variants.map((v) => ({
      ...v,
      optionValueKeys: [...(v.optionValueKeys ?? []), ...(first ? [first] : [])],
    })),
  };
}

/** An option can be removed only with at most one value (more would leave duplicate combinations). */
export function canRemoveOption(option: FormOption): boolean {
  return option.values.length <= 1;
}

/** Removes an option (see `canRemoveOption`) and its value from every variant. */
export function removeOption(form: ProductForm, optionIndex: number): ProductForm {
  return {
    ...form,
    options: form.options.filter((_, i) => i !== optionIndex),
    variants: form.variants.map((v) => ({
      ...v,
      optionValueKeys: (v.optionValueKeys ?? []).filter((_, i) => i !== optionIndex),
    })),
  };
}

/** Removes a value and the variants that use it (returned, for the confirmation). */
export function removeValue(
  form: ProductForm,
  optionIndex: number,
  valueKey: string
): { form: ProductForm; removedVariants: FormVariant[] } {
  const uses = (v: FormVariant) => v.optionValueKeys?.[optionIndex] === valueKey;
  return {
    form: {
      ...form,
      options: form.options.map((o, i) =>
        i === optionIndex ? { ...o, values: o.values.filter((v) => v.key !== valueKey) } : o
      ),
      variants: form.variants.filter((v) => !uses(v)),
    },
    removedVariants: form.variants.filter(uses),
  };
}

/** The variants that use a value. */
export function variantsUsing(form: ProductForm, optionIndex: number, valueKey: string): FormVariant[] {
  return form.variants.filter((v) => v.optionValueKeys?.[optionIndex] === valueKey);
}

/** Client-side mirror of the server's option rules (same paths and codes). */
export function validateFormOptions(form: ProductForm, defaultLocale: string): FieldError[] {
  const errors: FieldError[] = [];
  const tooLong = (texts: Record<string, any>, field: 'name' | 'label', base: string) => {
    for (const [locale, t] of Object.entries(texts ?? {})) {
      const text = t?.[field];
      if (typeof text === 'string' && text.trim().length > MAX_OPTION_TEXT) {
        errors.push({ path: `${base}.translations.${locale}.${field}`, code: 'too_long' });
      }
    }
  };
  const names = new Set<string>();
  form.options.forEach((option, i) => {
    tooLong(option.translations, 'name', `options.${i}`);
    option.values.forEach((value, j) => tooLong(value.translations, 'label', `options.${i}.values.${j}`));
    const name = option.translations[defaultLocale]?.name;
    const namePath = `options.${i}.translations.${defaultLocale}.name`;
    if (isBlank(name)) errors.push({ path: namePath, code: 'required' });
    else {
      if (names.has(nameKey(name))) errors.push({ path: namePath, code: 'duplicate_option' });
      names.add(nameKey(name));
    }
    if (option.values.length === 0) errors.push({ path: `options.${i}.values`, code: 'min_values' });
    const labels = new Set<string>();
    option.values.forEach((value, j) => {
      const label = value.translations[defaultLocale]?.label;
      const labelPath = `options.${i}.values.${j}.translations.${defaultLocale}.label`;
      if (isBlank(label)) return void errors.push({ path: labelPath, code: 'required' });
      if (labels.has(nameKey(label))) errors.push({ path: labelPath, code: 'duplicate_value' });
      labels.add(nameKey(label));
    });
  });

  if (form.variants.length > MAX_VARIANTS) {
    errors.push({ path: 'variants', code: 'too_many_variants' });
    return errors;
  }
  if (form.options.length === 0) {
    if (form.variants.length > 1) errors.push({ path: 'variants', code: 'single_variant' });
    return errors;
  }
  const valueSets = form.options.map((o) => new Set(o.values.map((v) => v.key)));
  const locales = new Set<string>([defaultLocale]);
  for (const o of form.options) {
    for (const [l, t] of Object.entries(o.translations)) if (!isBlank(t?.name)) locales.add(l);
    for (const v of o.values) for (const [l, t] of Object.entries(v.translations)) if (!isBlank(t?.label)) locales.add(l);
  }
  const seen = new Set<string>();
  form.variants.forEach((variant, n) => {
    const keys = variant.optionValueKeys;
    const path = `variants.${n}.optionValueKeys`;
    const complete =
      Array.isArray(keys) &&
      keys.length === form.options.length &&
      keys.every((key, i) => valueSets[i].has(key));
    if (!complete) return void errors.push({ path, code: 'incomplete_combination' });
    const combination = combinationKey(keys as string[]);
    if (seen.has(combination)) errors.push({ path, code: 'duplicate_combination' });
    seen.add(combination);
    // The composed text is stored in a varchar(255) too, in every translated locale.
    if ([...locales].some((locale) => variantLabel(form, variant, locale, defaultLocale).length > MAX_OPTION_TEXT)) {
      errors.push({ path, code: 'too_long' });
    }
  });
  return errors;
}

/** The page (from 1) of the first variant row with an error, or null when no row has one. */
export function firstErrorPage(errors: Record<string, unknown>, pageSize: number): number | null {
  const rows = Object.keys(errors)
    .map((path) => /^variants\.(\d+)(\.|$)/.exec(path))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => Number(m[1]));
  if (!rows.length) return null;
  return Math.floor(Math.min(...rows) / pageSize) + 1;
}

/** The list with the item at `from` moved to `to` (the dragged row takes the hovered row's place). */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const next = [...list];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/**
 * Applies the option modal: a new option (`index` null) is added, its first value given to the
 * existing variants; an edited one replaces the old, and the variants of its deleted values go.
 */
export function applyOptionEdit(
  form: ProductForm,
  index: number | null,
  option: FormOption
): { form: ProductForm; removedVariants: FormVariant[] } {
  if (index === null) return { form: addOption(form, option), removedVariants: [] };
  const kept = new Set(option.values.map((v) => v.key));
  const gone = (v: FormVariant) => {
    const key = v.optionValueKeys?.[index];
    return key !== undefined && key !== '' && !kept.has(key);
  };
  return {
    form: {
      ...form,
      options: form.options.map((o, i) => (i === index ? option : o)),
      variants: form.variants.filter((v) => !gone(v)),
    },
    removedVariants: form.variants.filter(gone),
  };
}

/**
 * Removes an option and its value from every variant; variants left with the same combination as
 * an earlier one are removed (returned, for the confirmation). Without options one variant stays.
 */
export function removeOptionWithVariants(
  form: ProductForm,
  optionIndex: number
): { form: ProductForm; removedVariants: FormVariant[] } {
  const next = removeOption(form, optionIndex);
  const seen = new Set<string>();
  const kept: FormVariant[] = [];
  const removedVariants: FormVariant[] = [];
  next.variants.forEach((v, i) => {
    const key = combinationKey(v.optionValueKeys ?? []);
    if (seen.has(key)) removedVariants.push(form.variants[i]);
    else {
      seen.add(key);
      kept.push(v);
    }
  });
  return { form: { ...next, variants: kept }, removedVariants };
}

/** An option cannot be removed once one of its values, or a variant it would remove, was ordered. */
export function optionRemovalBlocked(form: ProductForm, optionIndex: number): boolean {
  const option = form.options[optionIndex];
  if (!option) return false;
  if (option.values.some((v) => v.deletable === false)) return true;
  return removeOptionWithVariants(form, optionIndex).removedVariants.some((v) => v.deletable === false);
}

/** The modal's option without the new value rows left blank in every locale. */
export function cleanOptionDraft(option: FormOption): FormOption {
  return {
    ...option,
    values: option.values.filter(
      (v) => v.id !== undefined || v.key.startsWith('id-') ||
        Object.values(v.translations ?? {}).some((t) => !isBlank(t?.label))
    ),
  };
}

/**
 * The modal's errors (paths `name`, `values`, `values.<j>`): a name and labels in the default
 * locale, a name unique among the other options, unique labels, at least one value, 255 characters.
 */
export function validateOptionDraft(
  option: FormOption,
  others: FormOption[],
  defaultLocale: string
): Record<string, FieldError['code']> {
  const errors: Record<string, FieldError['code']> = {};
  const name = option.translations[defaultLocale]?.name;
  const longText = (texts: Record<string, any>, field: 'name' | 'label') =>
    Object.values(texts ?? {}).some((t) => typeof t?.[field] === 'string' && t[field].trim().length > MAX_OPTION_TEXT);
  if (isBlank(name)) errors.name = 'required';
  else if (others.some((o) => !isBlank(o.translations[defaultLocale]?.name) &&
    nameKey(o.translations[defaultLocale].name) === nameKey(name))) errors.name = 'duplicate_option';
  else if (longText(option.translations, 'name')) errors.name = 'too_long';
  if (option.values.length === 0) errors.values = 'min_values';
  const labels = new Set<string>();
  option.values.forEach((value, j) => {
    const label = value.translations[defaultLocale]?.label;
    if (isBlank(label)) errors[`values.${j}`] = 'required';
    else if (labels.has(nameKey(label))) errors[`values.${j}`] = 'duplicate_value';
    else if (longText(value.translations, 'label')) errors[`values.${j}`] = 'too_long';
    if (!isBlank(label)) labels.add(nameKey(label));
  });
  return errors;
}
