import type { Core } from '@strapi/strapi';
import { PLUGIN_ID, type LtbConfigs } from '../../../config';

/** The name of the option given to products created before options existed. */
const optionNameFor = (locale: string) => (locale === 'pt' || locale.startsWith('pt-') ? 'Opção' : 'Option');

/** The label of a variant whose texts are all blank (only in data saved before the validation). */
const FALLBACK_LABEL = 'Default';

const textKey = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Gives every product created before options existed one option ("Option" / "Opção") whose values
 * are its variants' texts, so the texts (and therefore orders, invoices and e-mails) do not change.
 * A single variant with no text stays without options. Idempotent: a product with options is left
 * alone.
 */
export async function migrateProductOptions(strapi: Core.Strapi): Promise<{ migrated: number }> {
  const config: LtbConfigs = strapi.config.get(`plugin::${PLUGIN_ID}`);
  const u = config.uuid.modules.ecommerce;
  if (!u.productOption) return { migrated: 0 };
  const i18n = strapi.plugin('i18n').service('locales');
  const defaultLocale: string = await i18n.getDefaultLocale();
  const locales: string[] = ((await i18n.find()) ?? []).map((l: any) => l.code);
  if (!locales.includes(defaultLocale)) locales.unshift(defaultLocale);

  const products: any[] = await strapi.db.query(u.product).findMany({
    populate: { options: true, variants: { populate: { translations: true } } },
    orderBy: [{ id: 'asc' }],
  });

  let migrated = 0;
  for (const product of products) {
    if ((product.options ?? []).length) continue;
    const variants: any[] = [...(product.variants ?? [])].sort(
      (a, b) => (a.position ?? 0) - (b.position ?? 0) || a.id - b.id
    );
    if (!variants.length) continue;
    const textsOf = (variant: any): Record<string, string> =>
      Object.fromEntries(
        (variant.translations ?? [])
          .filter((t: any) => typeof t.option === 'string' && t.option.trim())
          .map((t: any) => [t.locale, t.option.trim()])
      );
    if (variants.length === 1 && !textsOf(variants[0])[defaultLocale]) continue;

    // One value per distinct default-locale text; its other labels come from its first variant.
    const values: { key: string; labels: Record<string, string>; variantIds: number[] }[] = [];
    for (const variant of variants) {
      const texts = textsOf(variant);
      const main = texts[defaultLocale] ?? Object.values(texts)[0] ?? FALLBACK_LABEL;
      const key = textKey(main);
      let value = values.find((v) => v.key === key);
      if (!value) {
        value = { key, labels: { ...texts, [defaultLocale]: main }, variantIds: [] };
        values.push(value);
      }
      value.variantIds.push(variant.id);
    }

    await strapi.db.transaction(async () => {
      const option = await strapi.db
        .query(u.productOption)
        .create({ data: { product: product.id, position: 0 } });
      for (const locale of locales) {
        await strapi.db
          .query(u.productOptionTranslation)
          .create({ data: { option: option.id, locale, name: optionNameFor(locale) } });
      }
      for (let i = 0; i < values.length; i += 1) {
        const value = values[i];
        const row = await strapi.db
          .query(u.productOptionValue)
          .create({ data: { option: option.id, position: i } });
        for (const [locale, label] of Object.entries(value.labels)) {
          await strapi.db
            .query(u.productOptionValueTranslation)
            .create({ data: { value: row.id, locale, label } });
        }
        for (const variantId of value.variantIds) {
          await strapi.db
            .query(u.variant)
            .update({ where: { id: variantId }, data: { optionValues: { set: [row.id] } } });
        }
      }
    });
    migrated += 1;
  }
  return { migrated };
}
