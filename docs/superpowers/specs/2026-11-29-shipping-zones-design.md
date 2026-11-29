# Shipping countries and zones — design

Status: approved by the owner (2026-11-29). Work on `main`; nothing is committed until the owner says so.

## Intent

The store's "markets" (ISO countries plus the special `PT-ISL`, Portugal - Islands) mix two things: where the
store ships and how the islands are priced. The owner wants that replaced by **shipping countries and zones**:

- the admin picks the **countries** the store ships to, and optionally **zones** of a country (Madeira,
  Azores, Canary Islands, a US state…) taken from a **catalog the plugin ships**; nobody invents a zone;
- every shipping method prices a country with a **base rate** and, per configured zone, **inherits** it,
  uses a **specific** rate, or is **unavailable** there;
- the customer only ever picks a **country** and types a normal address; the server finds the zone from
  the postal code, without paid or external services.

Simple for the admin, invisible to the customer. The owner's full requirements text (Portuguese) is the
reference for behaviour; this document records how it maps onto this plugin.

## Owner's decisions

1. **No "markets" concept** anywhere (admin, API, docs). Countries and zones only decide shipping
   availability, conditions and prices.
2. **Option 1 for the data:** a curated zone catalog inside the plugin (postal-code rules per zone). No
   GeoNames import, no locality cross-check in this phase.
3. **Admin location:** Settings → Shipping, at the top, a card "Shipping zones" (title, description, a
   "Configure" button, no on/off switch) that opens a modal. Markets leave Settings → General.
4. **Storage:** the existing JSON rate structures are extended (no new `ShippingRate` table).
5. **Removing** a country or zone still used by a shipping method is **refused**, naming the methods (as
   `MARKET_IN_USE` does today).
6. **Migration keeps every store's behaviour** (`PT-ISL` becomes the Madeira and Azores zones of PT).
7. Single tenant: "isolation between stores" means "belongs to this install".

## Approaches considered

- **A. Extend the JSON rates (chosen).** Manual methods, DPD Portugal services and store pickup already
  store `Record<market, WeightBracket[]>`. They become `Record<country, CountryRates>` (below). One
  normalizer/reader, one pricing function, one admin editor shared by the three.
- **B. New `ShippingCountry` / `ShippingZone` / `ShippingRate` tables.** Closer to the requirements text,
  but three new content types, joins in every quote, a much bigger migration and no behaviour gained in a
  single-tenant plugin. Rejected.
- **C. GeoNames postal database.** Wider coverage and locality checks, but hundreds of MB, an importer and
  an update job. Deferred (owner's option 2).

## Zone catalog (`domain/geo/`)

Static data in the plugin, versioned with it (`GEO_CATALOG_VERSION`). Never editable through the API.

```ts
type GeoRegion = {
  id: string;                    // stable, e.g. 'PT-MADEIRA', 'ES-CANARIAS', 'US-CA'
  country: string;               // ISO 3166-1 alpha-2
  subdivision: string | null;    // ISO 3166-2 when one matches (PT-30), else null
  names: { en: string; pt: string };
  match: PostalRule;             // how a normalized postal code falls in it
};
type PostalRule =
  | { prefixes: string[] }                       // '9' + digits, 'BT'
  | { ranges: [string, string][] }               // inclusive, compared on a fixed-length key
  | { rest: true };                              // everything of the country no other region matches
type GeoCountry = {
  code: string;
  postal: { pattern: RegExp; normalize: (raw: string) => string; key: (n: string) => string } | null;
  regions: GeoRegion[];          // a partition of the country: never overlapping
};
```

First version (others: no zones, whole territory only):

| Country | Zones (ids) | Postal rule |
|---|---|---|
| PT | `PT-CONTINENTAL` (rest), `PT-MADEIRA` (90–94, Porto Santo included), `PT-AZORES` (95–99) | `NNNN-NNN`, first 2 digits |
| ES | `ES-PENINSULA` (rest), `ES-BALEARES` (07), `ES-CANARIAS` (35, 38), `ES-CEUTA` (51), `ES-MELILLA` (52) | 5 digits, first 2 |
| IT | `IT-CONTINENTAL` (rest), `IT-SICILIA` (90–98), `IT-SARDEGNA` (07–09) | 5 digits, first 2 |
| FR | `FR-METROPOLITAN` (rest), `FR-CORSE` (20) | 5 digits, first 2 |
| GB | `GB-GREAT-BRITAIN` (rest), `GB-NORTHERN-IRELAND` (`BT`) | UK pattern, outward letters |
| US | 50 states, DC, PR, VI, GU, AS, MP (`US-<ISO>`) | ZIP 5 (+4), first 3 digits by range |

Exact prefix/range tables are the builder's to fill from public ZIP/postal prefix references (USPS
three-digit ZIP prefixes; national postal operators). Overseas territories that have their own ISO code
(e.g. GG, JE, IM, GP, RE) are separate countries, not zones.

**Invariant (tested):** within a country, every valid postal code matches **exactly one** region (the
`rest` region takes what the others do not). This makes overlaps (requirement H) impossible by
construction, so no priority rules are needed.

Data sources and licences: postal formats follow Google libaddressinput (Apache 2.0); country names come
from `Intl.DisplayNames` (CLDR, already used); zone names are written in the catalog in en and pt. The
catalog file states its sources.

## Geographic resolver (`domain/geo/resolve.ts`)

Pure function, no I/O:

```ts
resolveAddress({ countryCode, postalCode }): {
  countryCode: string;
  postalCode: string | null;          // normalized
  regionId: string | null;
  subdivisionCode: string | null;
  status: 'RESOLVED' | 'NO_ZONES' | 'MISSING_POSTAL_CODE' | 'INVALID_POSTAL_CODE';
}
```

- A country without catalog zones → `NO_ZONES` (never needs a postal code for zones).
- Postal code normalized (upper case, spaces/dashes per country), validated against the country pattern;
  a well-formed code is not proof it exists (documented).
- Ambiguity cannot happen with partitioning rules; the type keeps room for it in a later phase
  (`AMBIGUOUS`), not produced now.

## Store data

### Setting `shippingCountries` (replaces `markets`)

```ts
type ShippingCountry = { country: string; active: boolean; zones: string[] /* catalog region ids */ };
```

Order = admin order. A country with `zones: []` is "whole territory". An inactive country keeps its
configuration but is not offered in the storefront, cannot be quoted and cannot be the destination of a
new order; existing orders are untouched.

Validation: ISO country, unique; zones must be catalog regions **of that country**, unique. Errors:
`invalid_country`, `invalid_zone`, `duplicate`, `COUNTRY_IN_USE` / `ZONE_IN_USE` (detail = method or
provider name).

### Rates (manual methods, DPD services, store pickup)

```ts
type WeightBracket = { upTo: number | null; price: number };     // unchanged; price 0 is a valid rate
type ZoneRate = { mode: 'CUSTOM'; brackets: WeightBracket[] } | { mode: 'OFF' };
type CountryRates = { base: WeightBracket[] | null; zones: Record<string /* region id */, ZoneRate> };
type ShippingRates = Record<string /* country */, CountryRates>;
```

- A zone **absent** from `zones` inherits the base. `base: null` = the method serves only the zones with
  a `CUSTOM` rate (requirement E).
- Keys must be shipping countries of the store; zone keys must be configured zones of that country.
- `readShippingRates` also reads the **old** shape (`Record<market, brackets>`), so nothing breaks before
  the migration runs.

### Store pickup stores

`stores: Record<country, PickupStore[]>` (was per market). A store is offered to an address when both
resolve to the same **effective zone** (below). This keeps today's behaviour (island stores for island
customers) after the migration.

### CTT

Its `markets` field becomes `countries` (type `countries`): the countries it serves. CTT quoting is not
implemented yet; zones do not apply to it.

## Pricing rules (`domain/shippingRates.ts`)

For one method, one destination (country, postal code) and the cart weight:

1. Country not a shipping country, or inactive → unavailable.
2. `CountryRates` missing for the country → unavailable.
3. The **effective zone** = the resolved region if it is one of the country's configured zones, else
   `null` ("rest of the country").
4. The method **depends on the zone** when the country has configured zones and any of them is set for
   the method (`CUSTOM` or `OFF`) or `base` is `null`. Only then is the address resolved (requirement
   "resolve only when relevant").
5. Depends on the zone and the postal code is missing/invalid → unavailable, and the quote reports why
   (below). Never falls back to the base (requirement F).
6. Effective zone with `OFF` → unavailable (D). With `CUSTOM` → its brackets (B). Else the base (A, C);
   `base: null` → unavailable (E).
7. Weight brackets of the chosen rate decide the price; no fitting bracket → unavailable, never a cheaper
   fallback (G).

Every method is resolved independently.

## Storefront API

- `GET /markets` is replaced by **`GET /shipping/countries?locale=`** →
  `{ countries: { code, name, shipping }[], currency }`: active shipping countries, named in the locale,
  `shipping` = at least one active method could serve it. No zones in the answer (the customer never sees
  them).
- `POST /cart/quote` keeps its shape. When a method was left out because the postal code is missing or
  invalid for a country with zone-dependent methods, the quote answers
  `shippingHint: 'POSTAL_CODE_REQUIRED' | 'POSTAL_CODE_INVALID' | null` so the checkout can ask for the
  address field (never for a zone).
- Orders: `POST /orders` re-resolves on the server (the client never sends zones or prices).

## Orders

The order's `shippingMethod` snapshot gains `country`, `regionId` (resolved, or null) and `zoneRate`
(`'BASE'` or the region id whose rate applied). Price, tax and currency are already stored. Later setting
changes never touch existing orders. Order editing and shipments that today call `marketOf` use the
effective zone instead; old orders without the new snapshot fields keep working (derived from the address).

## Migration (one idempotent migration in `server/src/migrations`, plus readers tolerant of the old shape)

- `markets` → `shippingCountries`: every country of `markets` becomes `{ country, active: true, zones: [] }`
  in the same order. If `PT-ISL` is in `markets`: PT gets `zones: ['PT-MADEIRA', 'PT-AZORES']` (PT is added
  if only `PT-ISL` was there, with `base: null` rates — it served only the islands).
- Rates of every manual method, DPD service and store pickup: `rates[c]` → `{ base: rates[c], zones: {} }`;
  `rates['PT-ISL']` → both island zones `CUSTOM` with those brackets; a method without `PT-ISL` rates while
  the store had `PT-ISL` → both island zones `OFF` (today it was unavailable there).
- Store pickup stores: `stores['PT-ISL']` merge into `stores.PT`.
- CTT `config.markets` → `config.countries` (`PT-ISL` → `PT`).
- `markets` key removed after writing `shippingCountries`. Running it twice changes nothing.

## Admin

- **Settings → General:** the Markets card is removed.
- **Settings → Shipping, top:** card "Shipping zones" — title, one-line description, "Configure". The modal
  lists the countries (add from a country select, active toggle, remove) and under each country its zones
  ("Whole territory" when none; "Add zone" opens a select of that country's catalog regions not yet added;
  remove per zone). Save validates on the server; `COUNTRY_IN_USE` / `ZONE_IN_USE` name the methods.
- **Method modals** (manual method, DPD service, store pickup): per shipping country, "Base rate" (weight
  brackets, or "No base rate") and, per configured zone, a three-way choice **Inherit / Specific /
  Unavailable**, brackets shown for Specific. The existing "Fill all / Apply to all" helpers keep working
  on base rates.
- Store pickup: stores grouped by country.
- Orders, create order, order editing: country selects use active shipping countries.

## Errors and codes

New/renamed: `invalid_zone`, `COUNTRY_IN_USE`, `ZONE_IN_USE` (settings); `MARKET_IN_USE` and
`isMarketCode` disappear. Quote `shippingHint` as above. Admin translations en/pt for all.

## Testing

Unit: catalog partition invariant per country (sampled codes), normalizers/patterns, resolver statuses,
rate rules A–H (including price 0, `base: null`, `OFF`, inherit, invalid postal code), readers of old and
new shapes, migration (idempotent, PT-ISL cases), settings validation and in-use refusals. Service: quotes
for PT mainland/Madeira/Azores, a method only for one zone, per-method independence, inactive country,
order snapshot, re-quote on address change, storefront `/shipping/countries`. Existing suites must stay
green (requirement 27).

## Out of scope (this phase)

GeoNames import, locality ↔ postal-code consistency checks, `AMBIGUOUS` results, carriers' own zone
pricing, delivery-time per zone (not supported today), countries without catalog zones getting zones.

## Decisions after the builder check (designer's calls)

1. **"Rest" regions are configurable zones.** `PT-CONTINENTAL`, `ES-PENINSULA`, `IT-CONTINENTAL`,
   `FR-METROPOLITAN`, `GB-GREAT-BRITAIN` can be added like any other (the owner's example prices "Portugal
   Continental" at 3,90 €). The effective zone of an address is its resolved region when that region is
   configured, else `null` (the base applies).
2. **Migration per method, per country.** Store had `PT` and `PT-ISL`: `base = rates.PT ?? null`; each
   island zone `CUSTOM` with `rates['PT-ISL']` when present, else `OFF`. Store had only `PT-ISL`: PT is added
   (active, island zones) and every method gets `base: null`. This reproduces today's availability exactly.
3. **Store pickup stores** belong to a country. A store's zone is resolved from its own postal code; an
   empty or unresolvable postal code means "rest of the country" (`null`). The save-time
   `STORE_MARKET_MISMATCH` check is dropped. Stores are matched at quote time: offered when the store's
   effective zone equals the address's.
4. **"In use":** a country is in use when any manual method, DPD service or store pickup has a
   `CountryRates` entry for it, store pickup has stores in it, or CTT lists it. A zone is in use when any of
   those has a `ZoneRate` for it. Deactivating a country in use is allowed.
5. **DPD pickup points and shipments** use the same effective-zone pricing as quotes (the shared rate
   function); nothing stays market-based.
6. **`GET /markets` is removed** (hard replace by `GET /shipping/countries`, documented in the frontend
   guides). `shipping: true` = the country is active and at least one active method has a base rate or a
   `CUSTOM` zone rate for it (potentially available).
7. **Old orders** without the new snapshot fields resolve against the current settings when edited or
   shipped; new orders carry the snapshot.
8. **Migration** follows the existing `*Migration.ts` + bootstrap pattern and runs when the old `markets`
   key or old-shape rates are found (idempotent).
9. **Owner's scenarios** covered by the pricing rules: A no zones → base; B zone `CUSTOM`; C zone not set →
   base; D zone `OFF` → unavailable; E `base: null` → only `CUSTOM` zones; F zone-dependent + missing/invalid
   postal code → unavailable + `shippingHint`; G conditions never fall back to a cheaper rate; H no overlaps
   by construction.

## Builder's calls

Exact postal prefix tables, component layout inside the modals, translation wording, how the migration is
registered (follow the existing ecommerce migrations), and the order of quote options are left to the
builder within the rules above.
