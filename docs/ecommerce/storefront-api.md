# Storefront API: BFF contract

The e-commerce module exposes a storefront API for **one** consumer: the storefront's
backend-for-frontend (BFF), a server you run next to the shop's website. This document is the
contract between that BFF and Strapi.

Base path: `/api/littlebox-strapi-suite/ecommerce/storefront`. Every route answers `404 Not Found`
while the e-commerce module is off (checked before the BFF token, see `ecommerceModuleGate`).

## 1. Server to server only

**The browser never calls this API.** The BFF token never reaches the browser, no CORS is
configured for these routes, and the storefront's origins must **not** be added to
`strapi::cors`. The browser talks to the BFF; the BFF talks to Strapi.

## 2. The BFF token

The e-commerce module creates and manages the BFF token itself.

1. In the e-commerce *Settings → API*, click **Generate token**. Strapi creates an API token
   named `Littlebox storefront BFF <date>`: type **Custom**, **no permissions**, unlimited
   duration. Its description says it is managed by the e-commerce module; do not edit or delete
   it in *Settings → API Tokens*.
2. Copy the token from the dialog right away: the e-commerce settings show it **once**. Put it in
   the BFF environment (for example `STRAPI_STOREFRONT_TOKEN`) and send it as
   `Authorization: Bearer <token>`. (Admins with access to Strapi's *Settings → API Tokens* can
   still view it there when Strapi has an encryption key configured.)

Settings → API then shows the token's name, creation date and last use (updated at most once an
hour while the BFF calls the API), never its value.

Only that token passes the `check-storefront-token` policy. Any other token is refused with
`403`, including the *read-only* token that the other modules (menus, pages…) accept, an admin
token, an expired token, or any token while none is configured. The token id is not part of the
generic store settings: only *Generate token* and *Regenerate* change it.

**Rotating it**: click **Regenerate** and confirm. A new token is created, becomes the BFF token,
and the previous one is deleted, so it **stops working at once**. Copy the new token and deploy
the BFF with it straight away: until then the storefront API answers `403`. If creating the new
token fails, nothing changes and the current token keeps working.

## 3. Headers

| Header | When | Value |
|---|---|---|
| `Authorization` | always | `Bearer <BFF token>` |
| `X-Checkout-Session` | routes marked **S**; optional on `POST /checkout/session` | the session token |
| `Idempotency-Key` | `POST /orders` | 8–100 characters `[A-Za-z0-9_:-]`, one per checkout attempt |
| `X-Storefront-Client-IP` | always | the browser's IP (see below) |

### `X-Storefront-Client-IP`

- The BFF **always overwrites** this header with the IP of the browser it is serving: a single
  IPv4 or IPv6 address. It **never forwards** a value the browser sent.
- Strapi **ignores `X-Forwarded-For`** (and every other proxy header) for rate limiting: any
  client can forge them.
- A missing or invalid value (a list, a zone id, text) is treated as missing. Without it, only
  the per-session and per-e-mail limits apply (the BFF's own IP is never used as a key, so one
  client cannot throttle the whole shop). The exception is `POST /checkout/session`, which then
  counts in **one shared bucket for the whole shop** (20 per hour): a BFF that forgets the
  header cannot create unlimited sessions, but its customers will soon get `429`.
- IPv4-mapped IPv6 (`::ffff:203.0.113.7`) counts as the IPv4; any other IPv6 address counts by
  its `/64` prefix.

## 4. The session and the BFF cookie

`POST /checkout/session` returns the session token **once** (`201 { token, expiresAt }`).
Strapi only keeps its hash. The session lives `checkoutSessionTtlHours` from its creation
(Settings; never extended). **Call it only when the BFF has no valid session** (no cookie, or
an answer `401 SESSION_INVALID`): each new session counts against `session.create` (20 per hour
per client IP). Sent with a valid current token in `X-Checkout-Session`, it answers
`200 { token: null, expiresAt, reused: true }` (keep the token you have) without counting.

The BFF keeps the token in its own cookie: `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`.
Never in `localStorage` or anything script-readable.

**CSRF is the BFF's job.** `SameSite=Lax` is not enough: every BFF operation that changes data
(cart, codes, e-mail verification, order, payment) must check an anti-CSRF token or the
`Origin` header.

A missing, malformed, unknown or expired session gives `401 SESSION_INVALID` (they are never
distinguished). Open a new session and rebuild the cart. An expired session is emptied when it
is next used, and deleted (or kept, marked expired, when it has orders) opportunistically after
a 1-hour grace; nothing ever cancels an order.

## 5. Routes

**S** = `X-Checkout-Session` required. *Rule* = rate-limit rule (section 7).

| Method | Path | S | Rule | Body / answer |
|---|---|---|---|---|
| GET | `/products?page=&pageSize=&search=&sort=&category=&collection=&tag=&locale=` | | `catalog` | `{ results, pagination }` (see *Catalogue* below) |
| GET | `/products/:slug?locale=` | | `catalog` | `PublicProduct` |
| GET | `/categories?locale=` | | `catalog` | `PublicCategory[]` (the active tree) |
| GET | `/categories/:slug?locale=` | | `catalog` | `PublicCategoryDetail` |
| GET | `/collections?page=&pageSize=&locale=` | | `catalog` | `{ results: PublicCollection[], pagination }` |
| GET | `/collections/:slug?locale=` | | `catalog` | `PublicCollection` |
| GET | `/shipping/countries?locale=` | | `catalog` | `{ countries: { code, name, shipping }[], currency }`: the active shipping countries named in the locale (empty → default) and sorted by name; `shipping` = an active method may serve the country; `currency` = the store currency (ISO 4217). Zones never appear |
| POST | `/checkout/session` | optional | `session.create` | `201 { token, expiresAt }` or `200 { token: null, expiresAt, reused: true }` |
| GET | `/cart` | S | `cart.quote` | the stored cart |
| POST | `/cart/quote` | S | `cart.quote` | cart (0–100 lines; empty → empty quote) → `PublicQuote` |
| GET | `/shipping/pickup-points?postalCode=&country=` | S | `cart.quote` | → `{ points: PickupPoint[] }` (see *Pickup points* below) |
| GET | `/shipping/ctt/pickup-points?postalCode=` | S | `cart.quote` | → `{ points: CttPickupPoint[] }` (see *CTT points* below) |
| POST | `/discounts/apply` | S | `discount.apply` | cart + `{ code }` → `{ code, status, message, applied, quote }` |
| POST | `/store-credit/check` | S | `storeCredit.check` | `{ code, email }` → `{ balance, expiresAt }` |
| POST | `/checkout/email-verification` | S | `email.send` | `{ email, locale }` → `202 { expiresAt }` |
| POST | `/checkout/email-verification/confirm` | S | `email.confirm` | `{ email, code }` → `{ verified: true }` |
| POST | `/orders` | S | `order.create` | order + `Idempotency-Key` → `201 { publicId, reference, total, due, paymentStatus }` |
| POST | `/orders/:publicId/payment` | S | `order.read` | → `{ url, expiresAt, amount, reused }` |
| GET | `/orders/:publicId/status` | S | `order.read` | `PublicOrderStatus` |

Cart body: `{ lines: [{ variantId, quantity }], locale?, email?, promotionCodes?, giftChoices?,
destination?: { country, postalCode? }, shippingMethod?: { providerId, serviceId } }`.

Order body: `{ customer: { firstName, lastName, email, phone? }, shippingAddress,
billingAddress?, locale?, lines (1–100), shippingMethod, promotionCodes?, giftChoices?,
expectedTotal, storeCreditCode?, notes?, pickupPointId?, pickupPostalCode? }`
(`pickupPointId` ≤ 64 characters, `pickupPostalCode` ≤ 20: see *Pickup at checkout*). Addresses: `firstName`, `lastName`, `company?`,
`nif?`, `line1`, `line2?`, `postalCode`, `city`, `country`, `phone?`.

Input rules: `quantity` and `variantId` are integers, `quantity` in `[1, 1000]`; at most 5
promotion codes of ≤ 40 characters and 10 gift choices (each a variant id or a list of 1–20 variant
ids, see *Gifts* below); `email` ≤ 254; store-credit `code` ≤ 64;
`country` is `^[A-Z]{2}$`; `postalCode` ≤ 20; `notes` ≤ 1000; `locale` must be a configured
locale (empty → default); `:publicId` is a UUID. **Unknown fields are ignored**: prices,
discounts, statuses, stock or `emailVerified` sent by the BFF never reach the services. Money is
integer cents in the store currency, VAT included.

Shipping destinations: the store ships to its **shipping countries** (Settings → Shipping →
Shipping zones), each optionally split into catalog **zones** (e.g. Madeira and the Azores of
Portugal). A manual method, a DPD service or store pickup prices each country with a base rate
(weight brackets) and, per configured zone, inherits it, uses a specific rate or is unavailable; a
carrier (e.g. CTT) lists the countries it serves. The order weight is the sum of each variant's
weight times its quantity; a method is offered only when that weight does not exceed the upper limit
of its last bracket for the rate that applies (a last bracket with no limit always covers it).

- A country that is not an active shipping country: `POST /cart/quote` with a `shippingMethod` →
  `400` with `invalid_country` on `shipping.country`; `POST /orders` → `400` with
  `invalid_country` on `shippingAddress.country`. A `destination` alone (no method yet) is not an
  error: `shippingOptions` is `[]`.
- Zones are never sent nor shown: the customer picks a country and types the address. The server
  finds the zone from the postal code. When some method depends on the zone and the postal code is
  missing or not valid for the country, those methods are left out and the quote's `shippingHint`
  is `POSTAL_CODE_REQUIRED` or `POSTAL_CODE_INVALID` (else `null`): ask for the postal code.
- A shipping country that no method serves, or whose methods cannot take the cart weight (above the
  last bracket): `shippingOptions: []` (the store does not ship there). Not an error; a quote or an
  order with a method that does not serve that destination fails with `400 SHIPPING_UNAVAILABLE` on
  `shipping`.

Public answers never carry internal ids of orders, customers or payments (an order is its
`publicId`), internal promotion names, the code of an automatic promotion, snapshots, stock
counts, costs, audit or history, nor any backoffice URL.

### Catalogue

**Product list filters** (`GET /products`), combined with AND (and with `search`):

| Param | Value | Matches |
|---|---|---|
| `category` | category slug | products of that category **and its whole subtree** (any depth) |
| `collection` | collection slug | the collection's members |
| `tag` | comma-separated tag ids (at most 50) | products with **any** of them |

- `category` / `collection` are looked up in the request `locale`, then in the default locale (an
  `en` slug works on a `pt` request). An unknown slug, an inactive collection, or a
  category that is inactive **or under an inactive ancestor** → `404 NOT_FOUND`.
- Tags have no slug: use the ids the product answers carry. Unknown ids simply give an
  empty list. A malformed `tag` (not positive integers, empty items) → `400` with `invalid` on
  `tag`; a repeated `category` or `collection` → `400 invalid`.
- `sort`: `newest` (default), `oldest`, `name_asc`, `name_desc`, `price_asc` (lowest active-variant
  price), `price_desc` (highest), `best_selling` (units sold in the last 90 days in paid orders,
  returns and gifts excluded), `manual` (the catalog order the admin sets in the product list, by drag and drop or *Move to position*:
  the global product order, whatever the `category` / `collection` filters; products never ordered
  come last, oldest first). Ties by newest (`manual`: by oldest). With `collection` and no `sort`,
  the collection's own order applies (manual collections: the admin's order of the collection).
  Any other value → `400` with `invalid_sort` on `sort`.

**Answers.** `PublicProductListItem`: `{ id, slug, name, shortDescription, image, priceMin,
priceMax, compareAtPriceMin, currency, available, category, tags }`.
`PublicProduct` has the same organization fields and `compareAtPriceMin`, and each variant has
`compareAtPrice`.

- `compareAtPrice` (variant): the "was" price in cents, only when **above** the variant's price,
  else `null`. `compareAtPriceMin`: the `compareAtPrice` of the lowest-priced active variant (the
  first by position on a tie), else `null`.
- `category`: `{ id, name, slug, path: [{ id, name, slug }] } | null` — `path` runs from the root
  to the category itself. `null` without a category, or when it or an ancestor is inactive.
- `tags`: `[{ id, name }]` by name. Names in the request
  locale, else the default locale.

**Categories.** `PublicCategory`: `{ id, name, slug, parentId, position, children }`
(`children` by `position`). `GET /categories` answers the
active roots: an inactive category hides its whole subtree. `PublicCategoryDetail` (`GET
/categories/:slug`): the same fields without `children`, plus `description`, `seoTitle`,
`seoDescription` (`null` when empty) and `path` (breadcrumb, root first, the category last). Name,
slug and texts are in the request locale, else the default locale.

**Collections.** `PublicCollection`: `{ id, title, slug, description, seoTitle,
seoDescription }`. `GET /collections` answers the active collections by title (paginated like the
products: `pageSize` 1–50, default 24). Never exposed: the collection's type (manual /
automated), its conditions, match mode or sort order.

### Pickup points

`GET /shipping/pickup-points?postalCode=NNNN-NNN&country=PT` lists the DPD pickup points near a
postal code, for a shipping option with `requiresPickupPoint: true` (DPD Pickup). `country` is
optional and must be `PT`; `postalCode` is `NNNN-NNN` or `NNNNNNN`.

```json
{ "points": [{ "id": "PT12345", "name": "Loja X", "address": "Rua A 1", "address2": null,
  "postalCode": "1000-001", "city": "Lisboa", "country": "PT",
  "openingHours": [{ "day": 1, "from": "09:00", "to": "19:00" }] }] }
```

`day` is 1 to 7 (DPD's day number); a day can have several intervals. The answer is already
normalized (the BFF never sees DPD's format). No point near the code is `points: []`, not an error.
Answers are cached in memory per postal code for 10 minutes.

| Status | `details.code` | When |
|---|---|---|
| 400 | `INVALID_POSTAL_CODE` | `postalCode` missing, or neither `NNNN-NNN` nor `NNNNNNN` |
| 400 | `PICKUP_NOT_AVAILABLE` | DPD Portugal or its Pickup service is inactive, the country is not `PT`, or the Pickup service has no rate for the postal code (Portugal's base, or its zone's) |
| 502 | `PICKUP_SEARCH_FAILED` | DPD failed or did not answer in time: retry |

Shipping options (`shippingOptions`, `selectedShipping`) carry `requiresPickupPoint: true` only
for DPD Pickup, Store pickup and the CTT Point services; the field is absent on every other option.

Store pickup options (`providerId: "store-pickup"`, `serviceId: "STORE"`) also carry
`pickupPoints`: the shop's stores in the address's country and zone, each
`{ id, name, address, address2, postalCode, city, country }` (up to 100, no opening hours). The
rule for the storefront: if the option has `pickupPoints`, show that list; if its `providerId` is
`ctt-expresso`, search `/shipping/ctt/pickup-points` (*CTT points* below); otherwise search
`/shipping/pickup-points` (DPD). The field is absent on every other option.

### CTT points

`GET /shipping/ctt/pickup-points?postalCode=NNNN-NNN` lists CTT Expresso points (CTT stores, CTT
posts, Payshop agents and CTT24H lockers) for the CTT Point services (`providerId: "ctt-expresso"`,
`serviceId` `EM_2_DIAS_PONTO` or `PARA_AMANHA_PONTO`). It is the CTT module's own endpoint: DPD's
`/shipping/pickup-points` never returns CTT points, and this one never returns DPD's. Same token,
session and `cart.quote` limit as the other storefront routes. `postalCode` is `NNNN-NNN` or
`NNNNNNN` (Portugal only).

```json
{ "points": [{ "id": "8810363", "name": "Loja CTT Lousã", "address": "PRAÇA CANDIDO DOS REIS Nº 5",
  "address2": null, "postalCode": "3200-999", "city": "Lousã", "country": "PT", "type": "STORE",
  "openingHours": [{ "day": 1, "from": "09:00", "to": "12:30" }, { "day": 1, "from": "14:00", "to": "18:00" }] }] }
```

- `type`: `STORE` (Loja CTT), `POST` (Posto CTT), `PAYSHOP` (Payshop agent) or `LOCKER` (CTT24H
  locker); the shop chooses which types it offers.
- `day` is 1 (Monday) to 7 (Sunday), up to two intervals a day; a day without one is closed.
  A locker open all day has `00:00`–`23:59`.
- The answer comes from the shop's daily copy of CTT's list (no CTT call per search): up to 10
  points, those of the same 4-digit postal code first (by name), then the nearest. Points on
  vacation today are left out. No point of the offered types is `points: []`.

| Status | `details.code` | When |
|---|---|---|
| 400 | `INVALID_POSTAL_CODE` | `postalCode` missing, or neither `NNNN-NNN` nor `NNNNNNN` |
| 400 | `PICKUP_NOT_AVAILABLE` | CTT Expresso is inactive, neither CTT Point service is active, or none has a rate for the postal code (Portugal's base, or its zone's) |
| 502 | `PICKUP_POINTS_UNAVAILABLE` | the shop has no copy of the CTT points yet: retry later |

The CTT services come in the `shippingOptions` of `POST /cart/quote` like any other carrier
(`providerId: "ctt-expresso"`, priced from the shop's own rate tables: quoting never calls CTT).
The two point services, `EM_2_DIAS_PONTO` and `PARA_AMANHA_PONTO`, carry `requiresPickupPoint: true`
and are offered only for Portugal; the other CTT services (`EM_2_DIAS`, `PARA_AMANHA`,
`EMS_ECONOMY`, `EMS_INTERNACIONAL`) deliver to the address and never carry it. The storefront shows
the point search for the selected point service, and sends the chosen `id` as `pickupPointId` in
`POST /orders` (see *Pickup at checkout*).

### Pickup at checkout

With a `shippingMethod` that requires a pickup point, `POST /orders` needs `pickupPointId`, the
`id` of a point from the search above. The server confirms it by searching **`pickupPostalCode`**
(the postal code the customer searched by), or, when it is absent, the `shippingAddress` postal
code; the 10-minute cache usually answers without a new DPD call. Send `pickupPostalCode`
whenever the customer searched by a code other than their own (always for an address outside
Portugal). With any other method, `pickupPointId` and `pickupPostalCode` are ignored.

Store pickup takes `pickupPointId` from the option's `pickupPoints` list (the store `id`);
`pickupPostalCode` is ignored.

The CTT Point services (`ctt-expresso`, `EM_2_DIAS_PONTO` / `PARA_AMANHA_PONTO`) take
`pickupPointId` from `/shipping/ctt/pickup-points` (the PuP ID). The server confirms it against the
shop's copy of the CTT points, with no CTT call: the point must be of a type the shop offers and
not on vacation today, else `PICKUP_POINT_INVALID`. `pickupPostalCode` is ignored, and a DPD point
id is never a CTT point.

The order then stores:

- **delivery address** = the point: `company` = point name, `line1`/`line2`/`postalCode`/`city`/
  `country` of the point, with `firstName`, `lastName` and `phone` of the sent `shippingAddress`
  (DPD uses them to notify the customer). The shipping price is that of the point's zone (from its
  postal code): quote with the point's postal code as `destination` so `expectedTotal` matches;
- **billing address** = the sent `billingAddress`, or else the sent `shippingAddress` (the
  customer's, never the point's).

The customer's own address is kept by the backoffice only; no storefront answer returns it.
Every refusal below happens before anything is written: no order, stock, promotion or store
credit is used.

| Status | `details.code` | `errors[].path` | When |
|---|---|---|---|
| 400 | `PICKUP_POINT_REQUIRED` | `pickupPointId` | a pickup method without `pickupPointId` |
| 400 | `PICKUP_POINT_INVALID` | `pickupPointId` | the search by that postal code does not return the id |
| 400 | `INVALID_POSTAL_CODE` | `pickupPostalCode`, or `shippingAddress.postalCode` | the searched code is not a Portuguese postal code |
| 400 | `PICKUP_NOT_AVAILABLE` | `shipping` | Pickup is not available for that postal code |
| 502 | `PICKUP_SEARCH_FAILED` | — | DPD Pickup only: DPD failed or did not answer in time: retry (never accepted unconfirmed) |

For the CTT Point services the codes are `PICKUP_POINT_REQUIRED` and `PICKUP_POINT_INVALID` (the id is not in the shop's copy, is of a type the shop does not offer, or is on vacation today); there is no `PICKUP_SEARCH_FAILED`, as no CTT call is made.

### Images

`PublicImage.url` is the URL stored by the upload provider, without a host prefix. With a
cloud provider it is absolute. With Strapi's local provider it is a relative `/uploads/...` path:
**the BFF serves it** (proxy or rewrite to Strapi's `/uploads`), since the browser never talks
to Strapi.

**Order and cover.** `images` (the product's, and each variant's) come in the order the admin
set in the gallery (drag and drop). Each `PublicImage` has `cover: boolean`: exactly one image of
a non-empty gallery is `true`. A gallery's first upload is its cover until the admin marks another
one; deleting the cover makes the first image the cover; reordering never changes it. The cover is
not moved to the front: show the gallery in the given order and use the cover for
thumbnails. The product list's `image` is the product's cover (else the first active variant's),
and cart and order lines (`imageUrl`) use the variant's cover, else the product's.

**Store logo in e-mails.** The store logo (Settings → General) is a PNG kept by the same upload
provider. E-mails never point at Strapi: with the local provider they use
`<storefrontUrl>/uploads/...`, so the BFF must serve `/uploads` publicly (as for the product
images above). Without a storefront URL the e-mails show the store name instead of the logo.

### Gifts (Buy X Get Y)

A "Buy X get a gift" promotion adds its gift **by itself**: the BFF never puts the gift in the cart
(a gift variant sent as a cart line is an ordinary purchase, charged in full).

- **Gift lines.** When the promotion applies, the quote's `lines` include a line with
  `isGift: true`, already discounted (`unitDiscount` = `unitPrice` for a free gift, `total: 0`)
  and `promotionIds` naming the promotion. It has no quantity or remove control: it follows the
  cart (buy fewer and it is gone at the next quote).
- **`giftOptions`**: one entry per applied promotion with a gift:
  ```
  { promotionId, benefitIndex,
    quantity,            // units per gift
    repetitions,         // how many gifts it gives (e.g. buy 4, "buy 2 get 1" → 2)
    selected,            // the variant of each gift, first to last (`repetitions` entries)
    selectedVariantId,   // = selected[0], kept for compatibility
    variants: [{ variantId, sku, name, option, imageUrl, available }] }
  ```
  `variants` are the variants the promotion offers (as set in the admin); `option` is the variant
  name (e.g. "White"); `available` says whether it has stock for a gift (the cart's own units of
  that variant are already taken out). A variant deleted from the catalogue is left out.
- **Choosing.** By default each gift is the first variant with stock, in the promotion's order.
  To choose, send `giftChoices` in the next `POST /cart/quote` (it is stored in the session cart
  and read back by `GET /cart`), in `POST /discounts/apply` and in `POST /orders`:
  `{ "<promotionId>": variantId }` uses that variant for every gift; `{ "<promotionId>":
  [variantId, …] }` chooses each gift (first, second, …). A missing position, a variant the
  promotion does not offer, an inactive one or one without stock is replaced by the default,
  so `selected` always shows what the customer gets. Show a choice per gift (image + `option`,
  disabled when `available` is false) only when `variants` has more than one entry.
- **Out of stock.** When the cart meets the promotion but none of its gift variants has stock,
  no gift line or `giftOptions` entry is given and the promotion is listed in
  `unavailableGifts: [{ promotionId, name, code }]` (`name` in the quote's language, `code` for a
  code promotion), so the customer can be told "the gift is out of stock". A promotion with other
  benefits (e.g. also 10% off) still applies them. A code in this situation has the status
  `GIFT_UNAVAILABLE`.

**What the server checks.** Every quote, `discounts/apply` and `POST /orders` prices the cart
again from the catalogue and the stored promotions: only `variantId` and `quantity` of the lines
are read (prices, discounts, totals, `isGift` sent by the BFF are ignored, see *Input rules*), and
a gift choice is only a wish, used when the variant is one the promotion offers, active, with
stock, and the promotion applies to this cart. `POST /orders` compares the result with
`expectedTotal` (`409 TOTAL_CHANGED` when it differs) and stores the gift from its own pricing.
Its stock is taken in the same transaction as the order, refused with `400 INSUFFICIENT_STOCK` on
`lines.<i>.quantity` (on `lines` for a gift-only variant) when a concurrent order took the last
units: stock never goes below zero.

## 6. Checkout flow

1. **Session**: `POST /checkout/session`; store the token in the BFF cookie.
2. **Quote**: `POST /cart/quote` with the cart on every change (the cart is saved first, then
   priced; `GET /cart` reads it back). Codes go through `POST /discounts/apply`. A code whose
   status is `AWAITING_SHIPPING` (a shipping promotion without a delivery method) is kept in the
   cart and re-evaluated once a shipping method is chosen. Gifts: see *Gifts* below.
3. **E-mail verification, when asked**: a code with status `EMAIL_NOT_VERIFIED` (promotion
   with an e-mail condition or a per-customer limit) needs the customer's e-mail verified on
   this session: `POST /checkout/email-verification` sends a 6-digit code valid 10 minutes;
   `POST /checkout/email-verification/confirm` checks it (5 attempts; after that
   `429 VERIFICATION_LOCKED` until the code expires). Without a verified e-mail, per-customer
   limits are never evaluated, so the API never tells whether an e-mail already bought.
4. **Order**: `POST /orders` with the `expectedTotal` the customer saw (required) and a fresh
   `Idempotency-Key`. A different total → `409 TOTAL_CHANGED` (re-quote and show it). Retrying
   with the same key in the same session returns the same order (no double charge, no double
   stock or promotion use); the same key from another session creates that session's own
   order. A retry **after the session expired** gets `401 SESSION_INVALID`, not the stored
   order (the order still exists; the customer has its payment link and success page).
5. **Payment**: `POST /orders/:publicId/payment` returns a Stripe Checkout URL (the amount always
   comes from the order); redirect the browser there.
6. **Success page**: Stripe returns to `<storefrontUrl><success path>?order=<publicId>` (the success and cancel paths are set in Settings → Payments → Stripe, as plain paths without a query or fragment; defaults `/checkout/success` and `/checkout/cancel`, also used when a path is left blank).
   **The success page does not prove payment**: read
   `GET /orders/:publicId/status` (`paymentResult`: `PAID`, `PROCESSING` for e.g. Multibanco
   awaiting confirmation, `UNPAID`, `CANCELLED`).

An order of another session and an unknown `publicId` give the same `404 ORDER_NOT_FOUND`.
There is no "view your order" link by e-mail in this version: the status is readable only from
the session that created the order.

### Store credit at checkout

A store credit (`storeCreditCode` on the order, checked with `POST /store-credit/check`) does
**not** need a verified e-mail: its 12-character code (60 bits) is the secret and is bound to the
credit's e-mail, and both routes are rate limited. A credit of another e-mail answers
`STORE_CREDIT_NOT_FOUND`, like an unknown code.

## 7. Rate limits

Fixed windows, per rule and dimension; a request counts in every dimension it has (session,
client IP when the header is valid, e-mail for the verification routes, only with a valid
session). A request is counted only when every dimension allows it: one refused by any limit
spends nothing in the others.

| Rule | Per session | Per client IP | Per e-mail |
|---|---|---|---|
| `session.create` | | 20 / 60 min, new sessions only (shared bucket without the IP header) | |
| `catalog` | | 600 / 1 min | |
| `cart.quote` | 120 / 10 min | 600 / 10 min | |
| `discount.apply` | 20 / 10 min | 60 / 60 min | |
| `storeCredit.check` | 10 / 10 min | 30 / 60 min | |
| `email.send` | 3 / 15 min | 10 / 60 min | 5 / 60 min |
| `email.confirm` | 10 / 15 min | 30 / 60 min | 5 / 60 min |
| `order.create` | 5 / 10 min | 20 / 60 min | |
| `order.read` | 120 / 10 min | | |

Over a limit: `429` with `Retry-After` (seconds) and `details: { code: 'RATE_LIMITED',
retryAfter }`.

**The counters live in memory: they are valid only with a single Strapi instance.** With
several instances (or after a restart) each one counts on its own.

## 8. Errors

Strapi's error format: `{ data: null, error: { status, name, message, details: { code,
errors? } } }`. `errors` is a list of `{ path, code, detail? }`.

| Status | `details.code` | Meaning |
|---|---|---|
| 400 | first field code (`required`, `invalid`, `invalid_locale`, `invalid_idempotency_key`, `VERIFICATION_CODE_INVALID`, `STORE_CREDIT_NOT_FOUND`, …) | invalid request |
| 400 | `INVALID_POSTAL_CODE`, `PICKUP_NOT_AVAILABLE` | pickup point search: see *Pickup points* and *CTT points* (section 5) |
| 400 | `PICKUP_POINT_REQUIRED`, `PICKUP_POINT_INVALID` | pickup order (DPD Pickup, Store pickup, CTT Point): see *Pickup at checkout* (section 5) |
| 400 | `PROMOTION_CODE_INVALID` | an entered code cannot be used: `errors[i] = { path: 'promotionCodes.<i>', detail: <public status> }` |
| 401 | `SESSION_INVALID` | missing, unknown or expired session |
| 403 | — | wrong BFF token |
| 404 | — | the e-commerce module is off (every route) |
| 404 | `ORDER_NOT_FOUND` | order of another session or unknown |
| 404 | `NOT_FOUND` | unknown product; unknown or inactive category (or under an inactive ancestor) or collection, also as a `/products` filter |
| 409 | `TOTAL_CHANGED` | the total changed: re-quote (`detail` = new total) |
| 409 | `PROMOTION_UNAVAILABLE` | an entered code reached its usage limit meanwhile (`promotionCodes.<i>`), or an automatic promotion became unavailable (`promotions`, without its code): re-quote |
| 409 | `STORE_CREDIT_INSUFFICIENT`, `STORE_CREDIT_CONFLICT` | the credit changed meanwhile |
| 409 | `NOTHING_DUE`, `PAYMENT_PENDING` | nothing to pay / a payment awaits confirmation |
| 409 | `VERIFICATION_CONFLICT`, `IDEMPOTENCY_KEY_CONFLICT`, … | concurrent change: retry |
| 429 | `RATE_LIMITED` | see section 7 (`Retry-After`) |
| 429 | `VERIFICATION_LOCKED` | too many wrong codes (`Retry-After` until the code expires) |
| 502 | `STRIPE_UNREACHABLE`, `STRIPE_REQUEST_FAILED`, `EMAIL_SEND_FAILED`, carrier codes (`PICKUP_SEARCH_FAILED` for DPD, `PICKUP_POINTS_UNAVAILABLE` for CTT points, …) | a provider failed: retry later |
| 503 | `STRIPE_NOT_CONFIGURED`, `STOREFRONT_URL_MISSING`, `EMAIL_NOT_CONFIGURED` | the shop is not configured for this |
| 500 | — | unexpected error (no details) |

Public code statuses (`status` in quotes and `discounts/apply`, `detail` of
`PROMOTION_CODE_INVALID`): `APPLIED`, `NOT_FOUND`, `NOT_ELIGIBLE`, `EMAIL_NOT_VERIFIED`,
`EXPIRED`, `USAGE_LIMIT_REACHED`, `CONDITIONS_NOT_MET`, `CONFLICT`, `NO_BENEFIT`,
`AWAITING_SHIPPING`, `GIFT_UNAVAILABLE` (its gift is out of stock; the order is not refused). A code that is deactivated or not yet started answers `NOT_FOUND`; a code
the e-mail already used up, or that is restricted to other customers (matched by their current
e-mail), answers `NOT_ELIGIBLE`.

Security events (`SESSION_INVALID`, `ORDER_ACCESS_DENIED`, `RATE_LIMITED`,
`VERIFICATION_LOCKED`) go to Strapi's log as warnings with the rule name only: no tokens, IPs or
e-mails.
