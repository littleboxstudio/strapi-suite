# Product options and variant combinations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Products define translated options and values; each variant is one combination of values; the variant's option text is composed by the server; the admin edits options, generates combinations (max 2000 variants) and the storefront exposes options for selectors.

**Architecture:** Four new plugin content types (option, option translation, value, value translation) and a variant ↔ value manyToMany. Pure rules live in a server domain module (validation, combination keys, composed text) mirrored by an admin util (counting, generation, SKU suggestion). `products.ts` save/get, `storefrontCatalog.getProduct`, the duplicate-content e-commerce items and the product AI translate learn the new shape; a boot migration converts existing products.

**Tech Stack:** Strapi 5 plugin (TypeScript, `strapi.db.query`), React + @strapi/design-system v2 admin, vitest.

**Spec:** `docs/superpowers/specs/2026-11-28-product-options-design.md`

## Global Constraints

- **Never `git commit`** in the suite or in backend-base: the owner tests first. No task has a commit step.
- backend-base is linked to `../suite/.yalc/@littlebox/strapi-suite` (watch:link running): validate live there; restart backend-base after schema changes.
- At most **2000 variants per product**; no limit on the number of options. Orange notice = `NOTICE_BACKGROUND` (#43311a) / `NOTICE_TEXT` (white) from `admin/src/ecommerce/components/orders/NoticeBar`.
- Composed text: value labels in option order joined by `" / "`, each label in the locale or, when blank, the default locale.
- A removed value/variant that is in any order is refused (`VARIANT_IN_ORDERS`), as today.
- en and pt copy for every new admin string (`admin/src/core/translations/{en,pt}.json`, prefix `littlebox-strapi-suite.`).
- Never `deleteMany` mixing a relation with a column: use `deleteMatching` (`server/src/utils/deleteMatching.ts`).
- Field limits: names/labels are `string` (255) and go through `fieldMaxLength` for AI translation.
- Existing tests keep passing; `npx tsc` clean for server, admin and tests.

## Rulings (plan-level decisions)

- **Payload references.** Every option and value in the payload carries a client `key: string` (saved ones: `id-<id>`, new ones any unique string) and optional `id`. A variant carries `optionValueKeys: string[]`, one value key per option, in option order.
- **Legacy payloads.** `input.options === undefined` means a client that does not know options: accepted only while the product has no stored options, and then today's text behaviour (`translations.option`) is kept. With stored options it is refused (`options_required` on path `options`). When `options` is present (possibly `[]`), variant `translations.option` is ignored and the text is composed.
- **Execution:** native (executing-plans), because there are no commits to review per task; one whole-change review at the end.

## Review Focus

1. Adding an option to a product with saved variants → every existing variant gets the option's first value; save succeeds (Task 5 test `adding an option assigns its first value to existing variants`).
2. Removing a value used by an ordered variant → save refused with `VARIANT_IN_ORDERS`, nothing deleted (Task 4 test `removing a value whose variant was ordered is refused`).
3. Renaming a value → composed texts of its variants updated in every written locale; old order lines unchanged (Task 4 test `renaming a value recomposes the variant texts`).
4. Generate with existing variants and > 2000 combinations → only missing combinations, total capped at 2000 (Task 6 test `generate fills up to 2000 counting existing variants`).
5. Migration run twice → second run changes nothing (Task 8 test `migration is idempotent`).

---

### Task 1: Content types

**Files:**
- Create: `server/src/content-types/modules/ecommerce/product-option/{schema.json,index.ts}`, `product-option-translation/…`, `product-option-value/…`, `product-option-value-translation/…`
- Modify: `server/src/content-types/modules/ecommerce/product/schema.json` (add `options` oneToMany mappedBy `product`), `variant/schema.json` (add `optionValues` manyToMany inversedBy `variants`), `variant-translation/schema.json` (`option.required` → false), `server/src/content-types/index.ts`, `server/src/config/index.ts` (types + uids `productOption`, `productOptionTranslation`, `productOptionValue`, `productOptionValueTranslation`)
- Test: `tests/server/ecommerce/productOptionsContentTypes.test.ts`

**Interfaces:**
- Produces: uids `config.uuid.modules.ecommerce.productOption | productOptionTranslation | productOptionValue | productOptionValueTranslation`; collection names `ltb_st_module_ecommerce_product_options`, `…_product_option_translations`, `…_product_option_values`, `…_product_option_value_translations`.
- Attributes: option `{ product (manyToOne, inversedBy options), position integer default 0, values (oneToMany mappedBy option), translations (oneToMany mappedBy option) }`; option translation `{ option (manyToOne), locale string required, name string required }`; value `{ option (manyToOne inversedBy values), position integer default 0, translations (oneToMany mappedBy value), variants (manyToMany mappedBy optionValues) }`; value translation `{ value (manyToOne), locale string required, label string required }`. All with the same `pluginOptions` as `variant-translation` (hidden, not localized), `draftAndPublish: false`.

- [ ] **Step 1:** Test (pattern of `organizationContentTypes.test.ts`): each new uid is registered with those attributes and targets; `variant.optionValues` targets the value uid; `variant-translation.option.required` is not true. Also make `schemaDuplicateKeys.test.ts` / `schemaIndexes.test.ts` still pass.
- [ ] **Step 2:** Run `npx vitest run tests/server/ecommerce/productOptionsContentTypes.test.ts` → FAIL.
- [ ] **Step 3:** Add the schemas, registration and config uids.
- [ ] **Step 4:** Run the test and `tests/server/ecommerce` → PASS; `npx tsc -p server/tsconfig.json --noEmit` clean.

### Task 2: Server domain rules

**Files:**
- Create: `server/src/services/modules/ecommerce/domain/productOptions.ts`
- Modify: `server/src/services/modules/ecommerce/domain/catalog.ts` (types + `validateProductInput`)
- Test: `tests/server/ecommerce/domain/productOptions.test.ts`, extend `tests/server/ecommerce/domain/catalog.test.ts`

**Interfaces:**
- Produces in `productOptions.ts`:
  - `export const MAX_VARIANTS = 2000;`
  - `export type OptionValueInput = { key: string; id?: number; translations: Record<string, { label: string }> }`
  - `export type OptionInput = { key: string; id?: number; translations: Record<string, { name: string }>; values: OptionValueInput[] }`
  - `export function combinationKey(valueKeys: string[]): string` — keys joined by `|` in option order.
  - `export function composeOptionText(labels: Record<string, string>[], locale: string, defaultLocale: string): string` — `labels[i]` is a value's locale → label map; blank → default locale label; joined `" / "`.
  - `export function textLocales(options: OptionInput[], defaultLocale: string): string[]` — default locale plus every locale with a non-blank name or label.
  - `export function validateOptions(options: OptionInput[], variants: { optionValueKeys?: string[] }[], defaultLocale: string): FieldError[]`.
- In `catalog.ts`: `ProductInput.options?: OptionInput[]`; `VariantInput.optionValueKeys?: string[]`; `VariantInput.translations` becomes optional; `FieldError.code` adds `'duplicate_option' | 'duplicate_value' | 'min_values' | 'incomplete_combination' | 'duplicate_combination' | 'single_variant' | 'too_many_variants' | 'options_required'`. `validateProductInput` calls `validateOptions` when `input.options !== undefined` and then skips the variant `option` required check; it keeps the check when `options` is undefined.

Error paths and codes (exact):
- `options.<i>.translations.<default>.name` required; `options.<i>.values.<j>.translations.<default>.label` required.
- `options.<i>.translations.<default>.name` `duplicate_option` (case-insensitive, trimmed, default locale); `options.<i>.values.<j>.translations.<default>.label` `duplicate_value` within the option.
- `options.<i>.values` `min_values` when an option has 0 values.
- `variants.<n>.optionValueKeys` `incomplete_combination` when length ≠ options length or a key isn't a value of the option at that index.
- `variants.<n>.optionValueKeys` `duplicate_combination` for the 2nd+ variant with the same key.
- `variants` `single_variant` when there are no options and more than one variant.
- `variants` `too_many_variants` when more than `MAX_VARIANTS`.

- [ ] **Step 1:** Tests: `composeOptionText` (`[{en:'M',pt:'M'},{en:'Black',pt:''}]`, `pt`, `en` → `'M / Black'`); `combinationKey(['a','b'])` → `'a|b'`; `textLocales`; each error code above with its exact path; a valid 2×2 product with 3 variants returns `[]`; `validateProductInput` with `options: []` and a variant without `translations` passes; with `options` undefined the old `required` option error remains.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `tests/server/ecommerce/domain` → PASS.

### Task 3: Admin product read model and storefront

**Files:**
- Modify: `server/src/services/modules/ecommerce/products.ts` (`get`), `server/src/services/modules/ecommerce/storefrontCatalog.ts` (`getProduct`, `PublicProduct`, `PublicVariant`)
- Test: extend `tests/server/ecommerce/products.test.ts`, `tests/server/ecommerce/storefrontCatalog.test.ts`

**Interfaces:**
- `ProductDetail.options: (OptionInput & { id: number; values: (OptionValueInput & { id: number; deletable: boolean })[] })[]` ordered by position; keys `id-<id>`; a value is `deletable` when none of its variants is in an order.
- `ProductDetail.variants[].optionValueKeys: string[]` (option order).
- `PublicProduct.options: { id: number; name: string; values: { id: number; label: string }[] }[]` — request locale with default fallback; only values used by at least one active variant; options without such values omitted.
- `PublicVariant.optionValueIds: number[]` (option order). `option` unchanged.

- [ ] **Step 1:** Tests: `get` returns options/values/keys and `deletable:false` for a value whose variant is ordered; storefront returns `options` in pt with en fallback, hides a value whose only variant is inactive, and each variant's `optionValueIds`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement (populate `options.translations`, `options.values.translations`, `variants.optionValues`). **Step 4:** Run → PASS.

### Task 4: Saving options, links and composed texts

**Files:**
- Modify: `server/src/services/modules/ecommerce/products.ts` (`save`)
- Test: `tests/server/ecommerce/productOptions.test.ts`

**Interfaces:**
- Consumes Task 2 types/rules and Task 1 uids.
- Behaviour in `save`, inside the existing transaction, when `input.options !== undefined`:
  1. Upsert options (position = index) and their translations (blank non-default name → `deleteMatching`), values (position = index) and their translations; map payload key → stored id.
  2. Remove stored options/values absent from the payload (and their translation rows) **after** the variant removal step, so the existing `VARIANT_IN_ORDERS` refusal runs first.
  3. Set each variant's `optionValues` to the mapped ids (`connect`/`set` via `update` data `optionValues: ids`).
  4. Write the composed text: for each variant, for each locale of `textLocales`, upsert `variant-translation.option`; delete rows of other locales; with no options delete all the variant's text rows.
- When `options === undefined` and the product has stored options → `EcommerceValidationError` `[{ path: 'options', code: 'options_required' }]`.

- [ ] **Step 1:** Tests (fake db of `tests/server/ecommerce/helpers`): create 2 options × 2 values + 3 variants → rows and links exist and texts `M / Black` (en) and `M / Preto` (pt); `renaming a value recomposes the variant texts`; `removing a value whose variant was ordered is refused` (order line on that variant, payload drops value and variant → `VARIANT_IN_ORDERS`, rows intact); removing an unused value deletes it and its translations; legacy payload without `options` on a product without options keeps working; legacy payload on a product with options → `options_required`; `options: []` with one variant writes no text row.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run `tests/server/ecommerce` → PASS; server tsc clean.

### Task 5: Admin form model

**Files:**
- Create: `admin/src/ecommerce/utils/productOptions.ts`
- Modify: `admin/src/ecommerce/types.ts`, `admin/src/ecommerce/utils/productForm.ts`, `admin/src/ecommerce/utils/variantDraft.ts`
- Test: `tests/admin/ecommerce/productOptions.test.ts`, extend `productForm.test.ts`, `variantDraft.test.ts`

**Interfaces:**
- `types.ts`: mirror `OptionInput`, `OptionValueInput`, `ProductInput.options`, `VariantInput.optionValueKeys`, the new error codes, `ProductDetail.options` (values with `deletable`).
- `productForm.ts`: `ProductForm.options: FormOption[]` where `FormOption = OptionInput` and values carry `deletable?: boolean`; `FormVariant.optionValueKeys: string[]`; `productFormFromDetail`, `buildProductInput` (always sends `options`, strips `deletable`), `validateProductForm` (adds the Task 2 checks client-side).
- `productOptions.ts`:
  - `export const MAX_VARIANTS = 2000;`
  - `countCombinations(options: FormOption[]): number` (product of value counts; 0 options → 1).
  - `combinationsInOrder(options): string[][]` — lexicographic by option then value order (generator/iterator acceptable to avoid huge arrays; must stop after `limit`).
  - `missingCombinations(options, variants, limit: number): string[][]` — skips existing keys, at most `limit`.
  - `generateVariants(form: ProductForm, defaultLocale: string, newKey: () => string): FormVariant[]` — appends drafts for missing combinations until `variants.length === MAX_VARIANTS`; price/compareAtPrice/tax/dimensions copied from the first variant (none → price 0, tax 23, dimensions 0); stock 0; active; SKU = `suggestSku(...)`.
  - `suggestSku(productName: string, labels: string[], taken: Set<string>): string` — `slugify` name + labels, upper-case, `-`-joined; `-2`, `-3`… when taken.
  - `addOption(form, option): ProductForm` — existing variants get `option.values[0].key` appended.
  - `canRemoveOption(option): boolean` — `values.length <= 1`.
  - `removeValue(form, optionIndex, valueKey): { form: ProductForm; removedVariants: FormVariant[] }`.
  - `variantLabel(form, variant, locale, defaultLocale): string` — composed text for the UI.

- [ ] **Step 1:** Tests: counts (2×3×4 = 24; no options → 1); `generate fills up to 2000 counting existing variants` (options 50×50, 10 existing → 1990 new, total 2000, none duplicated); copy of price/tax from first variant; SKU `T-SHIRT-M-BLACK`, then `-2` on clash; `adding an option assigns its first value to existing variants`; `canRemoveOption`; `removeValue` returns the variants using the value; `buildProductInput` shape; form round-trip from a detail.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run `tests/admin/ecommerce` → PASS; admin tsc clean.

### Task 6: Admin UI

**Files:**
- Create: `admin/src/ecommerce/components/products/ProductOptionsSection.tsx`
- Modify: `admin/src/ecommerce/components/VariantsTable.tsx` (one column per option, pagination 50/page, "Generate variants" button, Add disabled at 2000), `admin/src/ecommerce/components/VariantModal.tsx` (one `SingleSelect` per option replacing the Option inputs when the product has options; refuses a combination used by another variant with `duplicate_combination`), `admin/src/ecommerce/pages/ProductEditPage.tsx` (section above Variants, wiring, confirm modal for value removal listing variants, AI request), translations en/pt.

**Interfaces:**
- `ProductOptionsSection` props: `{ options: FormOption[]; locale: string; defaultLocale: string; errors: ErrorMap; variantCount: number; onChange(options: FormOption[]): void; onAddOption(option: FormOption): void; onRemoveValue(optionIndex: number, valueKey: string): void }`.
- Shows "N combinations" (`ecommerce.product.options.combinations`) and, above 2000, the orange notice `ecommerce.product.options.tooMany` ("{count} combinations: only the first 2000 can become variants."). Never blocks editing.
- Option rows: name input (active locale), value chips with remove, "+ value" input (Enter adds), ↑ ↓ reorder, Remove (disabled with tooltip `ecommerce.product.options.removeOptionHint` when the option has more than one value).
- Strings (en / pt): section title "Options" / "Opções"; "Add option" / "Adicionar opção"; "Option name" / "Nome da opção"; "Add value" / "Adicionar valor"; "Generate variants" / "Gerar variantes"; "{count} combinations" / "{count} combinações"; limit notice; remove-value confirm title/body listing variants; error codes `duplicate_option`, `duplicate_value`, `min_values`, `incomplete_combination`, `duplicate_combination`, `single_variant`, `too_many_variants`, `options_required`.

- [ ] **Step 1:** Admin tsc clean; `tests/admin` pass.
- [ ] **Step 2:** Live check in backend-base (Chrome): add Size (S, M, L) and Colour (Black, Green) to a product, generate (6 variants), edit one, save, reload — values and texts persist; remove "Green" (confirm lists 3 variants) and save; the counter and orange notice appear when typing values beyond 2000 combinations; Add/Generate disabled at 2000 (verify with the count logic, not by saving 2000).

### Task 7: AI translate and duplicate content

**Files:**
- Modify: `admin/src/ecommerce/utils/productForm.ts` (`buildTranslationRequest`, `applyTranslations`: keys `options.<i>.name`, `options.<i>.values.<j>.label`; variant `option` keys no longer sent when the product has options), `server/src/controllers/modules/ecommerce/products.ts` (limits for those keys from the option/value translation schemas), `server/src/services/modules/duplicate/ecommerce.ts` (+ counts, admin summary labels en/pt)
- Test: extend `tests/admin/ecommerce/productForm.test.ts`, `tests/server/ecommerce/productController.test.ts`, `tests/server/duplicate/runner.test.ts`

**Interfaces:**
- Duplicate: two new kinds before `variants`: `optionNames` (translation uid `productOptionTranslation`, rel `option`, fields `['name']`) and `optionValues` (`productOptionValueTranslation`, rel `value`, fields `['label']`). `EcommerceCounts` gains `optionNames`, `optionValues`; summary rows "Option names" / "Nomes de opções", "Option values" / "Valores de opções". The `variants` kind, for a variant whose product has options, writes the text composed from the target-locale labels (Task 2 `composeOptionText`) instead of translating.

- [ ] **Step 1:** Tests for the request keys, the controller limits (`options.0.name`: 255), and a duplication where option/value labels are translated and the variant text is composed in the target locale.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full `npx vitest run` → PASS; three tsc clean.

### Task 8: Boot migration of existing products

**Files:**
- Create: `server/src/services/modules/ecommerce/productOptionsMigration.ts`
- Modify: `server/src/bootstrap.ts` (call next to the other e-commerce migrations, same guard)
- Test: `tests/server/ecommerce/productOptionsMigration.test.ts`

**Interfaces:**
- `export async function migrateProductOptions(strapi: Core.Strapi): Promise<{ migrated: number }>` — products with no options; single variant with blank default text → nothing; else one option named "Opção" (`pt`, `pt-*`) / "Option" (others) for every configured locale, one value per distinct default-locale text (trimmed, case-insensitive; blank → text from another locale, else "Default"), other locales' labels from the first variant of that value; links; composed texts equal the previous texts.

- [ ] **Step 1:** Tests: two-variant product migrated with labels per locale and links; duplicated texts share one value; single blank variant untouched; `migration is idempotent`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.

### Task 9: Whole-change review, live validation and test data

- [ ] **Step 1:** Full suite + three tsc. Dispatch one reviewer (most capable model) on `git diff` of the working tree; fix confirmed findings.
- [ ] **Step 2:** Restart backend-base (schema changed); confirm the migration ran on its MySQL data and orders still open in the admin.
- [ ] **Step 3 (owner's request):** Give the existing test products realistic invented options/values (e.g. Size and Colour), keeping every existing variant (ordered ones included) by assigning each a value combination, via a one-off script in the scratchpad that calls `EcommerceProductService.save` through a loaded Strapi instance of backend-base. Verify that existing test orders still open and show their lines.
- [ ] **Step 4:** Report to the owner (pt): what changed, how to test, nothing committed.
