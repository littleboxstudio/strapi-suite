# Product options and variant combinations — design

Status: draft for the owner's approval (2026-11-28). Not committed: the owner tests first.

## Intent

Today a variant carries one free-text "option" per locale ("S", "M", "Black"). That works when a product
varies on one thing, but not when it varies on several at once (size × colour × material): the text has
no structure, the storefront cannot draw one selector per option, and the admin has no way to keep the
combinations consistent.

The owner wants, inside the product (they are product information):

- to define the product's **options** (Size, Colour, Material…) and each option's **values** (S, M, L /
  Black, Green…);
- each **variant** to be one **combination** of values (M · Black);
- **not every combination** has to exist: M · Black can be sold while M · Green is not;
- a button that **generates the variants** for the missing combinations, which the user then edits one by
  one (price, SKU, stock…).

## Owner's decisions

1. Options and values are defined **in the product** (no shared option library).
2. Variants are **optional per combination**: the user picks which combinations exist.
3. A **"Generate variants"** action creates the missing combinations; the user edits them afterwards.
4. Removing a value (or anything else) whose variants were **already ordered is refused**, naming the
   variants, exactly like deleting an ordered variant is refused today (`VARIANT_IN_ORDERS`).
5. Approach **A** (below): structured tables for options and values with per-locale translation rows,
   variants linked to their values, and the variant's existing option text **composed automatically**.

## Approaches considered

- **A. Option and value tables, translated like the rest of the e-commerce (chosen).** New content types
  for the product's options and their values, each with translation rows per locale; a variant links to
  its values. The existing `variant-translation.option` text is filled automatically per locale ("M /
  Black"), so the storefront, cart, orders, invoices, e-mails and the duplication keep working unchanged.
  Most work (tables + migration), but the data is structured, the storefront gets reliable selectors, AI
  translation and duplication follow the existing pattern, and "value in use" is a plain query.
- **B. JSON on the product and on the variant.** Fewer tables, faster, but translations live inside the
  JSON (outside the translation/duplication pattern) and "value in use" and unique combinations are only
  enforced in code.
- **C. Admin form only.** Options exist only in the form and produce today's free text. The storefront
  gets no structure and reopening a product would have to guess the options from the text. Rejected.

## Goals

1. **Product options.** A product has 0..N options, ordered. Each option has a name per locale and 1..M
   ordered values, each value with a label per locale. Name and label are required in the default locale
   (like the product name); other locales may be blank and fall back to the default locale. In the form an
   option may be empty while the user builds it, but saving an option without values is refused (my call).
2. **Variants as combinations.** When a product has options, every variant has exactly one value of each
   option. Two variants of the same product can never have the same combination. When a product has no
   options, it has exactly one variant, with no combination and no option text. A product with options needs
   at least one variant to be saved, as today (my call: the user presses Generate or adds one first).
3. **Composed option text.** For every variant and every locale, `variant-translation.option` is written
   by the server as the variant's value labels in option order joined by `" / "` (e.g. `M / Black`), each
   label in that locale or, when blank, in the default locale. It is never typed by the user any more. A
   variant with no options has no option text (null / no row). Rows are written for the default locale and
   for every locale in which at least one of the product's option names or value labels is translated
   (my call); other locales fall back to the default text, as the storefront already does. A
   `translations.option` sent by a client for a variant is ignored (my call); the composed text wins.
4. **Generate variants.** In the product form, a button creates a draft variant for every combination
   that has no variant yet. Existing variants are untouched. Generated drafts are editable before saving.
5. **Editing options on a product with variants.**
   - Renaming an option or a value updates the composed text of the affected variants (all locales).
     Orders keep their snapshot (unchanged behaviour).
   - Adding a value to an option creates nothing by itself (use Generate, or add a variant).
   - Removing a value removes the variants that use it, after a confirmation in the form; refused on save
     if any of those variants is in an order (decision 4), naming them.
   - Adding an option to a product that already has variants assigns the new option's **first value** to
     every existing variant (my call, the common e-commerce behaviour), so combinations stay complete.
   - Removing an option is allowed only when it has a **single value** (my call): otherwise variants would
     collapse into duplicate combinations. The form explains it ("remove the other values first").
   - Reordering options or values changes the composed text order / selector order.
6. **Storefront.** The product detail also returns the options and, per variant, its values, so a
   frontend can draw one selector per option and find the variant of a selection. Only values used by at
   least one active variant are returned (my call): a value whose variants are all deactivated (for
   example because they were ordered and can't be removed) disappears from the selectors. Existing fields stay
   (`option` keeps the composed text), so current frontends keep working.
7. **Existing data.** Products created before this change are migrated (see Migration).
8. **AI translation and duplication.** "Translate with AI" in the product form translates option names
   and value labels (not the composed text). Duplicate content translates option names and value labels
   and the composed texts follow.

## Non-goals

- A shared library of options across products (owner: options belong to the product).
- Per-value images or swatch colours (variant images already exist).
- Changing cart, order, shipment, return, invoice, refund, promotion or collection logic: they keep using
  variant ids and the order-line text snapshot.
- Updating the published documentation (the owner updates it after validating).
- Committing anything (the owner tests first).

## Anti-goals

- Breaking existing orders, invoices or e-mails: order lines keep their stored option text.
- Breaking current storefront consumers: `option` keeps its meaning (the variant's label text).
- Losing an existing variant's text in the migration.

## Data model

New content types (plugin, `ltb-st-module-ecommerce-` prefix, like the others):

- **product-option**: `product` (manyToOne), `position` (integer), `values` (oneToMany),
  `translations` (oneToMany).
- **product-option-translation**: `option` (manyToOne), `locale` (required), `name` (string, required).
- **product-option-value**: `option` (manyToOne), `position` (integer), `translations` (oneToMany),
  `variants` (manyToMany, inverse of the variant side).
- **product-option-value-translation**: `value` (manyToOne), `locale` (required), `label` (string,
  required).
- **variant**: new `optionValues` (manyToMany to product-option-value).
- **variant-translation.option**: becomes not required (null for a product without options).

Uniqueness of a combination is enforced in the service (the values of a variant, sorted, form its key).
A unique (option, locale) / (value, locale) on translation rows follows the existing pattern (find then
update, as variant translations do today).

## Admin

Product edit page, above the variants table, a new **Options** section (sketch):

```
Options                                              [+ Add option]
┌───────────────────────────────────────────────────────────────┐
│ Size        [S ×] [M ×] [L ×] [+ value]          ↑ ↓  Remove │
│ Colour      [Black ×] [Green ×] [+ value]        ↑ ↓  Remove │
└───────────────────────────────────────────────────────────────┘
Variants                         [Generate variants] [+ Add variant]
 img │ Size │ Colour │ SKU │ Price │ Tax │ Stock │ Active │
```

- Names and labels follow the page's locale switcher (as the product name does); the default locale is
  required.
- The variants table shows one column per option instead of the single "Option" column.
- The variant modal replaces the "Option" text input by one select per option; a combination already used
  by another variant is refused in the modal.
- **Generate variants** adds drafts for the missing combinations (my calls): SKU suggested as the product
  slug plus the value labels, upper-case, hyphenated and made unique within the product
  (`T-SHIRT-M-BLACK`), editable; price, tax and dimensions copied from the first existing variant (0 /
  the store's default tax when there is none); stock 0; active.
- **Limit (owner's decision): at most 2000 variants per product, no limit on the number of options.**
  - As the user adds options and values, the section shows the **total number of combinations**.
  - When the total is above 2000, an orange notice (#43311a, white text, the plugin's existing notice)
    says only 2000 variants can exist. It never blocks adding more options or values: the user may not
    sell every combination.
  - "Generate variants" creates only the **first 2000 combinations** (in option / value order, counting
    the variants that already exist), skipping combinations that already have a variant.
  - When the product has 2000 variants, "Add variant" (and "Generate variants") is disabled.
  - The server refuses a save with more than 2000 variants.
- With up to 2000 rows the variants table is paginated (my call, e.g. 50 per page) so the page stays
  responsive.
- Removing a value asks for confirmation listing the variants that will be removed.
- "Translate with AI" sends option names and value labels (with their field limits).

## Server

- Product input/validation: `options: [{ id?, translations: { [locale]: { name } }, values: [{ id?,
  translations: { [locale]: { label } } }] }]`, and per variant `optionValues` referencing values by id or,
  for new values, by their position in the payload (left to the builder: a client key such as `key`).
- Validation: default-locale name/label required; unique value labels within an option (default locale,
  case-insensitive) and unique option names within a product; each variant has exactly one value of each
  option; combinations unique; with no options exactly one variant; at most 2000 variants.
- Save keeps today's full-replacement rules (variants missing from the payload are removed, refused when
  ordered) and adds: options/values upsert and removal, variant ↔ value links, and the composed text
  written for every locale after the save.
- Storefront `getProduct`: adds `options: [{ id, name, values: [{ id, label }] }]` (request locale with
  default-locale fallback, ordered) and per variant `optionValueIds: number[]` (my call: ids, so a
  frontend maps a selection to a variant). `option` stays.
- Admin product `get` returns options and each variant's value ids.

## Migration

At boot, once (idempotent: only products whose variants have no value links and no options):

- A product with exactly **one** variant whose default-locale option text is empty → no options.
- Otherwise the product gets one option named **"Option"** in every locale (my call; renamable), and one
  value per distinct default-locale text (trimmed, case-insensitive), with the per-locale labels taken
  from each variant's existing translations. Each variant links to its value. Composed texts equal the
  previous texts, so nothing visible changes.
- Two variants of one product with the same text get the same value; that product then has a duplicate
  combination, which the form shows as an error to fix on the next save (my call: the migration never
  invents values). The other locales' labels of that value come from the first of those variants.
- The option name is "Opção" for Portuguese locales (`pt`, `pt-*`) and "Option" for every other locale
  (my call).
- A variant of a multi-variant product with a blank default-locale text (possible only in data saved
  before the current validation) takes its text from another locale when there is one, else the label
  "Default" (my call).

## Constraints

- Strapi 5 db queries (the e-commerce module's style); MySQL and SQLite; no `deleteMany` mixing a relation
  with a column (use `deleteMatching`, see `server/src/utils/deleteMatching.ts`).
- en and pt copy; design-system v2; notices in #43311a with white text.
- Existing tests keep passing; new behaviour covered by tests.
- Single tenant; the e-commerce module off by default; routes 404 while off.

## Left to the builder

- How new options/values are referenced in the payload before they have ids.
- Component split of the admin section; drag vs arrows for reordering.
- Exact storefront field names beyond `options` / `optionValueIds`.
- How the duplicate-content run counts option/value items in its summary.
