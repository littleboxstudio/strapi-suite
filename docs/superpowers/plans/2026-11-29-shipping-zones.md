# Shipping Countries and Zones Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace store "markets" (ISO countries + `PT-ISL`) with shipping countries and catalog zones, priced per method as base rate + per-zone Inherit / Specific / Unavailable, resolved from the postal code on the server.

**Architecture:** A static zone catalog + pure resolver in `domain/geo/`; one rates model (`ShippingRates`) and one rate selector in `domain/shippingRates.ts` shared by manual methods, DPD services and store pickup; settings store `shippingCountries`; a bootstrap migration converts old data; the admin gets a "Shipping zones" card/modal and a shared country/zone rates editor.

**Tech Stack:** Strapi 5 plugin (TypeScript), React admin with @strapi/design-system v2, vitest with the fake db.

**Spec:** `docs/superpowers/specs/2026-11-29-shipping-zones-design.md`

## Global Constraints

- Work on `main`. **Never commit** (suite or backend-base); the owner commits.
- No "market" concept left in admin, API or docs (`marketOf`, `ISLANDS_MARKET`, `isMarketCode`, `MARKET_IN_USE`, `GET /markets`, `storefrontMarkets` are removed or renamed).
- Countries are ISO 3166-1 alpha-2; zones are catalog region ids (`PT-MADEIRA`…); the admin can never create a zone.
- Price `0` is a valid rate; money in integer cents; brackets keep today's `WeightBracket` validation.
- Within a catalog country, every valid postal code matches exactly one region.
- Migration must reproduce today's availability and prices exactly, and be idempotent.
- Readers of stored rates accept the old shape (`Record<market, WeightBracket[]>`).
- Admin copy in en and pt (pt with correct accents); field names in English.
- Full suite (`npx vitest run`), `tsc --noEmit -p server|admin|tests` green at the end of every task.

## Review Focus

1. A country with zones configured but a method with no zone entries (all inherit, base set): must quote without needing a postal code — test in Task 2 (`selectRate` NO_ZONES-independent) and Task 5.
2. A store that only had `PT-ISL` (no `PT`): after migration mainland PT addresses get no method, islands keep their prices — test in Task 4.
3. Postal codes typed loosely (`9000 001`, `9000001`, lower-case UK `bt1 1aa`, ZIP+4 `94103-1234`): normalized and resolved — test in Task 1.
4. A stored rate entry for a zone the admin later removed from the country (stale data): ignored when quoting, never crashes — test in Task 2 (`readShippingRates` drops nothing; `selectRate` ignores zones not configured).
5. Inactive country: no quote, not in `/shipping/countries`, refused for a new order, but existing orders still ship — test in Task 5.

---

### Task 1: Zone catalog and resolver

**Files:**
- Create: `server/src/services/modules/ecommerce/domain/geo/catalog.ts`, `server/src/services/modules/ecommerce/domain/geo/resolve.ts`
- Test: `tests/server/ecommerce/domain/geo.test.ts`

**Interfaces:**
- Produces:
  - `GEO_CATALOG_VERSION: string` (`'2026-11-29'`)
  - `type GeoRegion = { id: string; country: string; subdivision: string | null; names: { en: string; pt: string } }`
  - `catalogCountry(code: string): { code: string; hasPostalCodes: boolean; regions: GeoRegion[] } | null` (null = no zones in catalog)
  - `catalogRegion(id: string): GeoRegion | null`
  - `regionsOf(country: string): GeoRegion[]` (`[]` when none)
  - `normalizePostalCode(country: string, raw: string | null | undefined): string | null` (null when empty)
  - `resolveAddress(input: { countryCode: string; postalCode?: string | null }): GeoResolution` with
    `GeoResolution = { countryCode: string; postalCode: string | null; regionId: string | null; subdivisionCode: string | null; status: 'RESOLVED' | 'NO_ZONES' | 'MISSING_POSTAL_CODE' | 'INVALID_POSTAL_CODE' }`

Rules data lives in `catalog.ts` as structured tables (no per-country `if` chains): per country `{ pattern, normalize, key }` and regions `{ id, subdivision, names, match: { prefixes } | { ranges } | { rest: true } }`. Countries and zones per the spec table (PT, ES, IT, FR, GB, US with 50 states + DC + PR, VI, GU, AS, MP from USPS 3-digit prefixes). PT: Madeira 90–93 (`PT-30`), Azores 95–99 (`PT-20`), Continental rest. File header states sources (libaddressinput formats, USPS prefixes, national operators).

- [ ] **Step 1: Write the failing tests** — `geo.test.ts`:
  - `resolveAddress({ countryCode: 'PT', postalCode: '9000-001' })` → `{ regionId: 'PT-MADEIRA', subdivisionCode: 'PT-30', status: 'RESOLVED', postalCode: '9000-001' }`; `'9500-123'` → `PT-AZORES`/`PT-20`; `'1000-001'` → `PT-CONTINENTAL`.
  - Loose input: `'9000 001'`, `'9000001'` → `'9000-001'` resolved Madeira; `'90001'` → `INVALID_POSTAL_CODE`; `''`/`null` → `MISSING_POSTAL_CODE`.
  - ES `'07001'` → `ES-BALEARES`, `'35001'`/`'38001'` → `ES-CANARIAS`, `'51001'` → `ES-CEUTA`, `'52001'` → `ES-MELILLA`, `'28001'` → `ES-PENINSULA`.
  - IT `'90100'` → `IT-SICILIA`, `'09100'` → `IT-SARDEGNA`, `'00100'` → `IT-CONTINENTAL`. FR `'20000'` → `FR-CORSE`, `'75001'` → `FR-METROPOLITAN`.
  - GB `'bt1 1aa'` → normalized `'BT1 1AA'`, `GB-NORTHERN-IRELAND`; `'SW1A 1AA'` → `GB-GREAT-BRITAIN`.
  - US `'94103-1234'` → `US-CA`; `'10001'` → `US-NY`; `'00901'` → `US-PR`; `'99501'` → `US-AK`.
  - Country without catalog zones (`'DE'`, `'AO'`) → `status: 'NO_ZONES'`, `regionId: null`, whatever the postal code.
  - Partition invariant: for every catalog country, sample every 2-/3-digit prefix space (PT `0000-000`…`9999-999` by first two digits; ES/IT/FR `00`–`99`; US `000`–`999`; GB a list of outward codes) and assert each valid code matches exactly one region (`rest` counted only when no other matches).
  - Ids unique; every region `country` matches its table; `names.en` and `names.pt` non-empty.
- [ ] **Step 2: Run** `npx vitest run tests/server/ecommerce/domain/geo.test.ts` — Expected: FAIL (modules missing).
- [ ] **Step 3: Implement** `catalog.ts` and `resolve.ts` with the interfaces above.
- [ ] **Step 4: Run** the same test — Expected: PASS.

### Task 2: Shipping rates model and rate selection

**Files:**
- Modify: `server/src/services/modules/ecommerce/domain/shippingRates.ts` (replace `MarketRates`, `normalizeMarketRates`, `readMarketRates`)
- Create: `server/src/services/modules/ecommerce/domain/shippingCountries.ts`
- Test: `tests/server/ecommerce/domain/shippingRates.test.ts` (rewrite the market parts), `tests/server/ecommerce/domain/shippingCountries.test.ts`

**Interfaces:**
- Consumes: Task 1 (`catalogCountry`, `catalogRegion`, `resolveAddress`).
- Produces (in `shippingCountries.ts`):
  - `type ShippingCountry = { country: string; active: boolean; zones: string[] }`
  - `DEFAULT_SHIPPING_COUNTRIES: ShippingCountry[] = [{ country: 'PT', active: true, zones: [] }]`
  - `normalizeShippingCountries(input: unknown, errors: RateError[]): ShippingCountry[]` — codes `invalid_country`, `invalid_zone`, `duplicate`, `required` (empty list), paths `shippingCountries.<i>[.zones.<j>]`.
  - `readShippingCountries(stored: unknown): ShippingCountry[]` (lenient).
  - `type ShippingDestination = { country: string; postalCode: string | null; active: boolean; known: boolean /* a shipping country */; zones: string[]; resolution: GeoResolution; effectiveZone: string | null }`
  - `shippingDestination(countries: ShippingCountry[], country: string, postalCode?: string | null): ShippingDestination` (effectiveZone = resolved region when it is in `zones`, else null).
- Produces (in `shippingRates.ts`):
  - `type ZoneRate = { mode: 'CUSTOM'; brackets: WeightBracket[] } | { mode: 'OFF' }`
  - `type CountryRates = { base: WeightBracket[] | null; zones: Record<string, ZoneRate> }`
  - `type ShippingRates = Record<string, CountryRates>`
  - `normalizeShippingRates(input: unknown, countries: ShippingCountry[], errors: RateError[]): ShippingRates` — paths `rates.<CC>.base.<i>.upTo|price`, `rates.<CC>.zones.<ZONE>.<i>...`; codes `invalid_country` (not a shipping country), `invalid_zone` (not configured for that country), `required` (country with `base: null` and no `CUSTOM` zone; `CUSTOM` without brackets).
  - `readShippingRates(stored: unknown): ShippingRates` — accepts the new shape, and the old one: `[brackets]` → `{ base, zones: {} }`; old `'PT-ISL'` key → `PT.zones['PT-MADEIRA'|'PT-AZORES'] = CUSTOM` (PT entry created with `base: null` if absent).
  - `type RateChoice = { ok: true; price: number; zoneRate: 'BASE' | string } | { ok: false; reason: 'COUNTRY' | 'NO_RATE' | 'ZONE_OFF' | 'POSTAL_CODE_REQUIRED' | 'POSTAL_CODE_INVALID' | 'NO_BRACKET' }`
  - `dependsOnZone(rates: CountryRates | undefined, configuredZones: string[]): boolean`
  - `selectRate(rates: ShippingRates, dest: ShippingDestination, grams: number): RateChoice` — spec rules 1–7 in order.
  - `ratesUseCountry(rates: ShippingRates, country: string): boolean`, `ratesUseZone(rates: ShippingRates, country: string, zone: string): boolean`
  - `hasAnyRate(rates: ShippingRates, country: string): boolean` (base or a CUSTOM zone).
  - `orderWeightGrams`, `priceForWeight`, `WeightBracket` unchanged.

- [ ] **Step 1: Write the failing tests** (`selectRate` table, each a named `it`):
  - A: PT zones `[]`, rates `{ PT: { base: [{upTo:null,price:590}], zones:{} } }`, postal `''` → `{ ok, price: 590, zoneRate: 'BASE' }`.
  - B: zones `['PT-MADEIRA','PT-AZORES']`, Madeira `CUSTOM 990`, postal `9000-001` → 990 / `'PT-MADEIRA'`.
  - C: same, mainland `1000-001` → base 590 `'BASE'`; Azores not set → base.
  - D: Azores `OFF`, postal `9500-001` → `{ ok:false, reason:'ZONE_OFF' }`.
  - E: `base: null`, Madeira CUSTOM → mainland `NO_RATE`, Madeira 990.
  - F: zones configured + Madeira CUSTOM, postal `''` → `POSTAL_CODE_REQUIRED`; `'9000'` → `POSTAL_CODE_INVALID`; but a method with base and **no** zone entries + `''` → base (Review Focus 1).
  - G: Madeira CUSTOM brackets `[{upTo:1,price:990}]`, 2 kg → `NO_BRACKET` (no base fallback).
  - Price 0 base → `{ ok, price: 0 }`.
  - `PT-CONTINENTAL` configured and CUSTOM 390 → mainland 390 `'PT-CONTINENTAL'`.
  - Stale zone (rates have `PT-MADEIRA` CUSTOM, country zones `[]`) → base, ignored (Review Focus 4).
  - Inactive or unknown country → `COUNTRY`.
  - `normalizeShippingRates`: rejects unknown country/zone, `CUSTOM` w/o brackets, `{ base:null, zones:{} }` (`required`), accepts `OFF`; bracket errors keep old codes.
  - `readShippingRates`: old `{ PT:[b], 'PT-ISL':[c] }` → `{ PT:{ base:[b], zones:{ 'PT-MADEIRA':{mode:'CUSTOM',brackets:[c]}, 'PT-AZORES':{…} } } }`; new shape round-trips; garbage → `{}`.
  - `shippingCountries.test.ts`: normalize (`invalid_country` for `'XX'`/`'PT-ISL'`, `invalid_zone` for `'ES-CANARIAS'` under PT, `duplicate`, `required`), destination effective zone (Madeira configured → `'PT-MADEIRA'`; not configured → null).
- [ ] **Step 2: Run** `npx vitest run tests/server/ecommerce/domain/shippingRates.test.ts tests/server/ecommerce/domain/shippingCountries.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** the interfaces; delete `MarketRates` helpers once their callers move (Tasks 3, 5); keep compiling by doing it in this task's last step if callers still exist — remove `domain/markets.ts` only in Task 5.
- [ ] **Step 4: Run** — Expected: PASS.

### Task 3: Settings (countries, methods, DPD, store pickup, CTT)

**Files:**
- Modify: `server/src/services/modules/ecommerce/settings.ts`, `domain/dpdServices.ts`, `domain/storePickup.ts`, `providers/registry.ts`, `providers/definitions/ctt-expresso.ts`
- Test: `tests/server/ecommerce/settings.test.ts`, `tests/server/ecommerce/domain/dpdServices.test.ts`, `tests/server/ecommerce/domain/storePickup.test.ts`, `tests/server/ecommerce/providers/storePickup.settings.test.ts`, `tests/server/ecommerce/providers/dpdPortugal.settings.test.ts`

**Interfaces:**
- Consumes: Task 2.
- Produces:
  - `StoreSettings.shippingCountries: ShippingCountry[]` (replaces `markets`; default `DEFAULT_SHIPPING_COUNTRIES`); `updateStoreSettings({ shippingCountries })` validated by `normalizeShippingCountries`.
  - Refusals (nothing saved): removing a country used (`ratesUseCountry` on any manual method / DPD service / store pickup, store pickup stores in it, CTT `countries`) → `{ path: 'shippingCountries', code: 'COUNTRY_IN_USE', detail: <name> }`; removing a zone with `ratesUseZone` → `ZONE_IN_USE`. Deactivating is allowed.
  - `ManualMethod.rates: ShippingRates`; create/update validate with `normalizeShippingRates`.
  - `DpdService.rates: ShippingRates`; PICKUP accepts only `PT`.
  - `StorePickupConfig = { name; tax; rates: ShippingRates; stores: Record<country, PickupStore[]> }`; old per-market stores read into per-country (PT-ISL → PT). `STORE_MARKET_MISMATCH` removed. `servedStores(config, dest: ShippingDestination, countries: ShippingCountry[]): PickupStore[]` — stores of `dest.country` whose own `shippingDestination(...).effectiveZone === dest.effectiveZone`.
  - `findStore(country: string, id: string)` (was market).
  - Provider field type `'markets'` → `'countries'`; CTT field key `countries` (registry validation: ISO countries that are shipping countries; reads old `markets` value, mapping `PT-ISL` → `PT`).
  - `getStoreSettings` no longer returns `markets`.
- [ ] **Step 1: Write the failing tests**: default `shippingCountries`; save `[{PT,active:true,zones:['PT-MADEIRA']}]`; invalid zone refused; `COUNTRY_IN_USE` naming the manual method / `'CTT Expresso'` / `'DPD Portugal'` / store pickup; `ZONE_IN_USE` when a method has Madeira CUSTOM; deactivate a used country succeeds; manual method with new rates saved and read back; old-shape method row read as new shape; store pickup stores keyed by country, a Madeira store served only to Madeira when Madeira is configured, served to all PT when not; DPD PICKUP rates for `ES` refused.
- [ ] **Step 2: Run** these files — Expected: FAIL.
- [ ] **Step 3: Implement.** Replace the old `markets` validation and in-use scan in `updateStoreSettings` by the new ones.
- [ ] **Step 4: Run** — Expected: PASS (other suites may still fail until Task 5; that is expected only for files Task 5 owns).

### Task 4: Migration

**Files:**
- Create: `server/src/services/modules/ecommerce/shippingZonesMigration.ts`
- Modify: `server/src/bootstrap.ts` (call after `migrateProductOptions`, same pattern)
- Test: `tests/server/ecommerce/shippingZonesMigration.test.ts`

**Interfaces:**
- Consumes: Tasks 2–3 types.
- Produces: `migrateShippingZones(strapi): Promise<{ migrated: boolean }>`.

Algorithm (spec "Migration" + decisions 2, 8): runs when the `markets` store-setting row exists or any rates row is old-shaped. Writes `shippingCountries` (order kept; `PT-ISL` → PT zones `['PT-MADEIRA','PT-AZORES']`, PT added active if missing), rewrites manual methods / DPD services / store pickup rates and stores, CTT `markets` → `countries`, deletes the `markets` row. Per method and country: store had PT and PT-ISL → `base = old.PT ?? null`, island zones `CUSTOM` with `old['PT-ISL']` or `OFF`; store had only PT-ISL → `base: null`; other countries `{ base: old[c], zones: {} }`.

- [ ] **Step 1: Write the failing tests**: (a) markets `['PT','ES']`, method `{PT:[a],ES:[b]}` → countries PT/ES no zones, rates base only; (b) markets `['PT','PT-ISL']`, method A `{PT:[a],'PT-ISL':[c]}` → Madeira/Azores CUSTOM c; method B `{PT:[a]}` → islands OFF; method C `{'PT-ISL':[c]}` → base null + islands CUSTOM; (c) markets `['PT-ISL']` only → PT active with island zones, every method base null (Review Focus 2); (d) DPD services and store pickup rates/stores converted (PT-ISL stores merged into PT); CTT `markets:['PT','PT-ISL']` → `countries:['PT']`; (e) second run → `{ migrated:false }`, tables unchanged; (f) quote equivalence: for each case, `selectRate` after migration gives the same availability/price as the old per-market lookup for mainland `1000-001`, Madeira `9000-001`, Azores `9500-001`.
- [ ] **Step 2: Run** `npx vitest run tests/server/ecommerce/shippingZonesMigration.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** and wire into bootstrap.
- [ ] **Step 4: Run** — Expected: PASS.

### Task 5: Quotes, pickup points, orders, shipments, order editing

**Files:**
- Modify: `shipping.ts`, `providers/carriers/types.ts`, `providers/carriers/dpdPortugal.ts`, `providers/carriers/storePickup.ts`, `pickupPoints.ts`, `domain/pickupPoints.ts`, `orders.ts`, `orderPricing.ts`, `orderEditing.ts`, `shipments.ts`; delete `domain/markets.ts` (move `isCountry` to `domain/geo/catalog.ts` or `shippingCountries.ts`).
- Test: `tests/server/ecommerce/shipping.test.ts`, `shippingRates.test.ts`, `shipments.storePickup.test.ts`, `shipments.dpd.test.ts`, `orders.create.test.ts`, `orders.editShipping.test.ts`, `orders.editPickup.test.ts`, `pickupPoints.test.ts`, `providers/dpdPortugal.quote.test.ts`, `providers/storePickup.quote.test.ts`, plus any suite still referencing markets.

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces:
  - `ShippingQuoteRequest` loses `market`/`storeMarkets`, gains `destination: ShippingDestination` (filled by `quote`) and `countries: ShippingCountry[]`.
  - `quote(req)` → `{ options, failures, hint: 'POSTAL_CODE_REQUIRED' | 'POSTAL_CODE_INVALID' | null }` (hint set when at least one active method was dropped for that reason).
  - Adapters price with `selectRate(service.rates, req.destination, grams)`.
  - `shippableCountries(): Promise<string[]>` (active countries with `hasAnyRate` on an active manual method / DPD service / store pickup with a served store, or CTT `countries`), replacing `shippableMarkets`; `storefrontCountries(locale): Promise<{ countries: { code; name; shipping }[]; currency: string }>` replacing `storefrontMarkets`.
  - Orders: `validateInput` countries = active shipping countries (`invalid_country` otherwise); the created order's `shippingMethod` snapshot adds `country`, `regionId`, `zoneRate`.
  - Order editing/shipments use `shippingDestination` of the order's delivery address against current countries.
- [ ] **Step 1: Write/adjust failing tests**: quotes for mainland/Madeira/Azores with two manual methods resolving independently (spec examples: CTT Standard base 5,90, Continental 3,90, Madeira 9,90, Azores 12,90; DHL base 9,90, Madeira 19,90, Azores OFF); postal missing → hint `POSTAL_CODE_REQUIRED` and only non-zone methods listed; inactive country → no options and `invalid_country` on order create while an existing order still ships (Review Focus 5); store pickup Madeira store only for Madeira; DPD pickup points on a Madeira postcode use Madeira rate; order snapshot `{ country:'PT', regionId:'PT-MADEIRA', zoneRate:'PT-MADEIRA' }`; snapshot unchanged after rates change.
- [ ] **Step 2: Run** the listed files — Expected: FAIL.
- [ ] **Step 3: Implement**; remove every `marketOf`/`markets` use (`grep -rn "marketOf\|\.markets\b\|PT-ISL" server/src` → only migration/readers).
- [ ] **Step 4: Run** `npx vitest run tests/server` and `npx tsc --noEmit -p server/tsconfig.json` — Expected: all PASS.

### Task 6: Storefront API

**Files:**
- Modify: `server/src/routes/ecommerce/content-api-storefront.ts`, `server/src/controllers/modules/ecommerce/storefront.ts`, `domain/storefront/publicViews.ts`, `storefrontCheckout.ts`, `docs/ecommerce/storefront-api.md`
- Test: `tests/server/ecommerce/storefrontRoutes.test.ts`, `storefrontController.test.ts`, `domain/storefront/publicViews.test.ts`, `storefrontCheckout.test.ts`

**Interfaces:**
- Consumes: Task 5 (`storefrontCountries`, quote `hint`).
- Produces: `GET /ecommerce/storefront/shipping/countries` → handler `listShippingCountries` (rate rule `catalog`, `400` for an unknown locale) replacing `/markets`/`listMarkets`; `PublicQuote.shippingHint: 'POSTAL_CODE_REQUIRED' | 'POSTAL_CODE_INVALID' | null`.
- [ ] **Step 1: Tests**: route list has `/shipping/countries` and not `/markets` (count unchanged 35/42); controller answers `{ countries, currency }`; quote with zone-dependent methods and no postal code has `shippingHint: 'POSTAL_CODE_REQUIRED'`; with a postal code `null`.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement**; update `docs/ecommerce/storefront-api.md`.
- [ ] **Step 4: Run** the storefront suites — Expected: PASS.

### Task 7: Admin — zones card/modal, General cleanup, types, gateway

**Files:**
- Create: `admin/src/ecommerce/components/settings/ShippingZonesSection.tsx`, `ShippingZonesModal.tsx`, `admin/src/ecommerce/utils/shippingZones.ts` (catalog mirror + form helpers)
- Modify: `pages/settings/ShippingSettings.tsx` (card at the top), `pages/settings/GeneralSettings.tsx` (remove Markets card), `utils/settingsForm.ts` (drop markets), `settingsTypes.ts`, `components/settings/MarketsTable.tsx`/`MarketPicker.tsx`/`FillMarketsModal.tsx`/`utils/markets.ts` (delete or reuse as country picker), translations en/pt
- Test: `tests/admin/ecommerce/shippingZones.test.ts`, `settingsForm.test.ts`, `markets.test.ts` (remove/replace)

**Interfaces:**
- Consumes: Task 3 API (`PUT /store { shippingCountries }`, errors `COUNTRY_IN_USE`, `ZONE_IN_USE`, `invalid_zone`).
- Produces (`utils/shippingZones.ts`):
  - `ZONE_CATALOG: Record<string, { id: string; names: { en: string; pt: string } }[]>` — mirror of the server catalog ids/names (test asserts equality with the server `regionsOf` for every catalog country).
  - `zoneName(id: string, locale: string): string`
  - `addCountry(list, code)`, `removeCountry(list, code)`, `setCountryActive(list, code, active)`, `addZone(list, code, zone)`, `removeZone(list, code, zone)`, `availableZones(list, code): { id; name }[]`
  - `inUseNames(errors): { countries: string[]; zones: string[] }`
- UI: card title "Shipping zones" / "Zonas de entrega", description, button "Configure". Modal: country select + "Add"; per country row: name, active `Switch`, "Remove"; under it zones ("Whole territory" when none) each with remove, plus "Add zone" select of `availableZones` (hidden when the country has no catalog zones). Save → `PUT /store`; errors shown under the country/zone with method names.
- [ ] **Step 1: Tests** for the helpers (immutability, ordering, no duplicate zones, `availableZones` excludes added ones, catalog mirror equals server catalog).
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** helpers, components, page changes, translations.
- [ ] **Step 4: Run** `npx vitest run tests/admin` and `npx tsc --noEmit -p admin/tsconfig.json` — Expected: PASS.

### Task 8: Admin — country/zone rates editor in method modals

**Files:**
- Create: `admin/src/ecommerce/components/settings/CountryRatesEditor.tsx`, `admin/src/ecommerce/utils/ratesDraft.ts`
- Modify: `ManualMethodModal.tsx`, `DpdServiceModal.tsx`, `StorePickupModal.tsx`, `StorePickupSection.tsx`, `IntegrationConfigModal.tsx` (`countries` field), `ManualMethodsTable.tsx` (countries column), `utils/manualMethodForm.ts`, `utils/dpdServicesForm.ts`, `utils/storePickupForm.ts`; remove `MarketRatesEditor.tsx` once unused
- Test: `tests/admin/ecommerce/ratesDraft.test.ts`, existing `integrationForm`, `storePickupForm`, `dpdServices` tests updated

**Interfaces:**
- Consumes: Tasks 3 and 7.
- Produces (`utils/ratesDraft.ts`):
  - `type ZoneDraft = { mode: 'INHERIT' | 'CUSTOM' | 'OFF'; brackets: BracketDraft[] }`
  - `type CountryDraft = { hasBase: boolean; base: BracketDraft[]; zones: Record<string, ZoneDraft> }`
  - `type RatesDraft = { countries: string[]; byCountry: Record<string, CountryDraft> }`
  - `ratesToDraft(rates: ShippingRates, countries: ShippingCountry[], uiLocale: string): RatesDraft`
  - `draftToRates(draft: RatesDraft): ShippingRates | errors` (INHERIT omitted; OFF → `{mode:'OFF'}`; `hasBase:false` → `base:null`)
  - `validateRatesDraft(draft): Record<string, string>` with server paths.
- UI per country: "Base rate" bracket rows + "No base rate" checkbox; per configured zone a three-option `SegmentedControl`/radio "Inherit / Specific / Unavailable" with bracket rows when Specific. Keep "Fill all countries / Apply to all" acting on base rates.
- [ ] **Step 1: Tests**: round-trip draft↔rates (INHERIT omitted, OFF kept, price 0 kept as `'0,00'`→0), `hasBase:false` without CUSTOM → `required` error, zones not configured are dropped from the draft.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** and wire into the three modals; store pickup stores grouped by country.
- [ ] **Step 4: Run** full suite + all three `tsc` + `npm run build` — Expected: PASS.

### Task 9: Live check

- [ ] In backend-base (yalc link, `rm -rf node_modules/.strapi/vite`, restart): migration ran (Settings → Shipping shows the card; PT with Madeira/Azores if the store had PT-ISL); edit zones; edit a manual method with base + Madeira specific + Azores unavailable; `POST /cart/quote` via the storefront token for mainland/Madeira/Azores and empty postal code shows the expected options/hint. Report results; nothing committed.
