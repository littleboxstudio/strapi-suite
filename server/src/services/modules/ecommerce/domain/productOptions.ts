/**
 * Product options and variant combinations: a product defines options (Size, Colour…) with values
 * (S, M / Black…), each translated; every variant is one combination of values (one per option).
 * The variant's option text is composed from its values, never typed.
 */
import type { FieldError } from './catalog';

/** The most variants a product may have (no limit on the number of options). */
export const MAX_VARIANTS = 2000;

export type OptionValueInput = {
  /** Client key: `id-<id>` for a saved value, any unique string for a new one. */
  key: string;
  id?: number;
  translations: Record<string, { label: string }>;
};

export type OptionInput = {
  /** Client key: `id-<id>` for a saved option, any unique string for a new one. */
  key: string;
  id?: number;
  translations: Record<string, { name: string }>;
  values: OptionValueInput[];
};

/** Names, labels and the composed text are `string` columns: varchar(255). */
export const MAX_OPTION_TEXT = 255;

/** The joint of the labels in a variant's option text. */
export const OPTION_TEXT_SEPARATOR = ' / ';

const isBlank = (value: unknown) => typeof value !== 'string' || value.trim() === '';

/** Case- and spacing-insensitive comparison key of a name or label. */
const nameKey = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();

/** The key identifying a combination: its value keys in option order. */
export function combinationKey(valueKeys: string[]): string {
  return valueKeys.join('|');
}

/**
 * A variant's option text in `locale`: each value's label (`labels[i]` maps locale → label, in
 * option order), the default-locale label when blank, joined by " / ".
 */
export function composeOptionText(
  labels: Record<string, string>[],
  locale: string,
  defaultLocale: string
): string {
  return labels
    .map((byLocale) => {
      const own = byLocale?.[locale];
      return (!isBlank(own) ? own : byLocale?.[defaultLocale] ?? '').trim();
    })
    .filter((label) => label !== '')
    .join(OPTION_TEXT_SEPARATOR);
}

/** The locales that get a variant text row: the default one plus every translated one. */
export function textLocales(options: OptionInput[], defaultLocale: string): string[] {
  const locales = new Set<string>([defaultLocale]);
  for (const option of options ?? []) {
    for (const [locale, t] of Object.entries(option.translations ?? {})) {
      if (!isBlank(t?.name)) locales.add(locale);
    }
    for (const value of option.values ?? []) {
      for (const [locale, t] of Object.entries(value.translations ?? {})) {
        if (!isBlank(t?.label)) locales.add(locale);
      }
    }
  }
  return [...locales];
}

/**
 * Options, values and the variants' combinations: names and labels in the default locale, unique
 * names (per product) and labels (per option), at least one value per option, one value of each
 * option per variant, unique combinations, a single variant without options, at most 2000 variants.
 */
export function validateOptions(
  options: OptionInput[],
  variants: { optionValueKeys?: string[] }[],
  defaultLocale: string
): FieldError[] {
  const errors: FieldError[] = [];
  const list = options ?? [];

  const tooLong = (texts: Record<string, any> | undefined, field: 'name' | 'label', base: string) => {
    for (const [locale, t] of Object.entries(texts ?? {})) {
      const text = t?.[field];
      if (typeof text === 'string' && text.trim().length > MAX_OPTION_TEXT) {
        errors.push({ path: `${base}.translations.${locale}.${field}`, code: 'too_long' });
      }
    }
  };

  const names = new Set<string>();
  list.forEach((option, i) => {
    tooLong(option.translations, 'name', `options.${i}`);
    (option.values ?? []).forEach((value, j) => tooLong(value.translations, 'label', `options.${i}.values.${j}`));
    const name = option.translations?.[defaultLocale]?.name;
    const namePath = `options.${i}.translations.${defaultLocale}.name`;
    if (isBlank(name)) {
      errors.push({ path: namePath, code: 'required' });
    } else {
      const key = nameKey(name);
      if (names.has(key)) errors.push({ path: namePath, code: 'duplicate_option' });
      names.add(key);
    }

    const values = option.values ?? [];
    if (values.length === 0) errors.push({ path: `options.${i}.values`, code: 'min_values' });
    const labels = new Set<string>();
    values.forEach((value, j) => {
      const label = value.translations?.[defaultLocale]?.label;
      const labelPath = `options.${i}.values.${j}.translations.${defaultLocale}.label`;
      if (isBlank(label)) {
        errors.push({ path: labelPath, code: 'required' });
        return;
      }
      const key = nameKey(label);
      if (labels.has(key)) errors.push({ path: labelPath, code: 'duplicate_value' });
      labels.add(key);
    });
  });

  const rows = variants ?? [];
  if (rows.length > MAX_VARIANTS) {
    errors.push({ path: 'variants', code: 'too_many_variants' });
    return errors;
  }
  if (list.length === 0) {
    if (rows.length > 1) errors.push({ path: 'variants', code: 'single_variant' });
    return errors;
  }

  const valueSets = list.map((option) => new Set((option.values ?? []).map((v) => v.key)));
  const labelsOf = new Map<string, Record<string, string>>();
  for (const option of list) {
    for (const value of option.values ?? []) {
      labelsOf.set(
        value.key,
        Object.fromEntries(Object.entries(value.translations ?? {}).map(([l, t]) => [l, t?.label ?? '']))
      );
    }
  }
  const locales = textLocales(list, defaultLocale);
  const seen = new Set<string>();
  rows.forEach((variant, n) => {
    const keys = variant?.optionValueKeys;
    const path = `variants.${n}.optionValueKeys`;
    const complete =
      Array.isArray(keys) &&
      keys.length === list.length &&
      keys.every((key, i) => typeof key === 'string' && valueSets[i].has(key));
    if (!complete) {
      errors.push({ path, code: 'incomplete_combination' });
      return;
    }
    const combination = combinationKey(keys as string[]);
    if (seen.has(combination)) errors.push({ path, code: 'duplicate_combination' });
    seen.add(combination);
    // The composed text goes into a varchar(255) too.
    const labels = (keys as string[]).map((key) => labelsOf.get(key) ?? {});
    if (locales.some((locale) => composeOptionText(labels, locale, defaultLocale).length > MAX_OPTION_TEXT)) {
      errors.push({ path, code: 'too_long' });
    }
  });
  return errors;
}
