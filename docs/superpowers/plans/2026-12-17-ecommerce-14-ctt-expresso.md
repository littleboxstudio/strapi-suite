# CTT Expresso Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the `NOT_IMPLEMENTED` CTT Expresso stub with a working carrier module.
- Six services, priced by manual tables.
- Shipments with the A4 guide.
- Manual daily handover: store drop-off or pickup request, with the acceptance certificate.
- Hourly tracking with normalised delivery states and one generic status e-mail.
- CTT Points in the checkout.
- Customs data for extra-EU shipments.
- A backoffice generator of the validation examples CTT asks for.

**Architecture:**
- `ctt-expresso` stays a carrier provider. Its config holds `services` (six services: active, name, tax, CTT product code, rates per market/zone), saved through dedicated settings methods, mirroring DPD.
- A hand-written SOAP layer (`providers/carriers/ctt/`) builds envelopes with ordered elements and reads responses with a small tag tree. There is no new dependency.
- Everything CTT-specific lives in module-owned content types and services, never on the order or the shipment:
  - stored documents;
  - the pickup-point copy;
  - handovers (close / pickup);
  - the module's admin page.
- `shipping.ts`, `settings.ts`, `shipments.ts`, `orders.ts`, `orderEditing.ts` and `domain/pickupPoints.ts` get CTT branches parallel to the DPD ones. The DPD paths do not change.

**Tech Stack:** Strapi 5 plugin (TypeScript server, React admin with `@strapi/design-system` v2), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-17-ctt-expresso-design.md` (binding, Portuguese). "spec §N" means a section of that file.

## Global Constraints

- **No `git commit` and no `git push`.** The user validates everything first. Work on `main` of `strapi/suite`. Never touch `.yalc/` or `yalc.lock`.
- DPD Portugal, Manual shipping and Store pickup behave exactly as today. Their existing tests pass unchanged.
- The CTT module is isolated: its pickup points, handovers, documents, jobs and pages are its own. Disabling it hides its page and endpoints (`PICKUP_NOT_AVAILABLE` / `CARRIER_NOT_CONFIGURED`), and nothing in the order or shipment refers to CTT handover state (spec §1 anti-goals).
- Every value is configured in the backoffice: no environment variables, no credentials or URLs in code other than the sandbox default base URL `https://cttexpressows.qa.ctt.pt/CTTEWSPoolHTTPS/`.
- `authenticationId` and `userId` are `secret` fields (encrypted and masked).
- Never log credentials, names, addresses, phones, e-mails or XML. Log an error code plus order/shipment id or object count.
- Tests never call CTT. HTTP goes through `timedFetch` mocks or injected functions. The validation generator (Task 11) is the only code that calls CTT on purpose, and only from the admin button.
- No new npm dependency (XML and zip are written by hand).
- Admin texts exist in `admin/src/core/translations/en.json` and `pt.json` (Portuguese with correct accents), under `littlebox-strapi-suite.ecommerce.…`.
- Checks: `npx tsc -p server/tsconfig.json --noEmit`, `npx tsc -p admin/tsconfig.json --noEmit`, `npx tsc -p tests/tsconfig.json --noEmit`, `npx vitest run`.
- Error codes are exactly:
  - `CTT_REQUEST_FAILED`
  - `CTT_SHIPMENT_CLOSED`
  - `CUSTOMS_DATA_MISSING`
  - `PICKUP_POINT_REQUIRED`
  - `PICKUP_POINT_INVALID`
  - `PICKUP_NOT_AVAILABLE`
  - `PICKUP_POINTS_UNAVAILABLE`
  - `INVALID_POSTAL_CODE`
  - `CTT_POINTS_SYNC_FAILED`
  - `NO_ACTIVE_SERVICE`
  - `CARRIER_RETRY_UNSAFE`
  - `CTT_SANDBOX_ONLY` (the validation generator with a non-sandbox URL)
  - `CTT_NOTHING_TO_HAND_OVER` (close/pickup with no pending shipment selected)
- Validation proofs (the generator's zip content) go to `~/Downloads/comprovantes-ctt/`, never inside the plugin or a repository.

## Rulings

1. **Service ids and defaults** (`domain/cttServices.ts`):

   | Id | Product | Delivery | Names (en / pt) |
   |---|---|---|---|
   | `EM_2_DIAS` | `EMSF057.01` | home | "In 2 Days" / "Em 2 Dias" |
   | `PARA_AMANHA` | `EMSF056.01` | home | "Next Day" / "Para Amanhã" |
   | `EM_2_DIAS_PONTO` | `EMSF057.01` | point | "In 2 Days – CTT Point" / "Em 2 Dias – Ponto CTT" |
   | `PARA_AMANHA_PONTO` | `EMSF056.01` | point | "Next Day – CTT Point" / "Para Amanhã – Ponto CTT" |
   | `EMS_ECONOMY` | `ENCF008.02` | abroad | "EMS Economy" |
   | `EMS_INTERNACIONAL` | `EMSF001.02` | abroad | "EMS International" / "EMS Internacional" |

   - Every service: `active: false`, `tax: 23`, `rates: {}`.
   - `CttService = { active; name: Record<string,string>; tax; productCode: string; rates: ShippingRates }`.
   - The point services accept only `PT` rates (as `dpdServiceCountries` does for PICKUP).
2. **Activation** (as DPD Ruling 5): saving services with none active sets the integration inactive. Activating with none active fails with path `services`, code `NO_ACTIVE_SERVICE`.
3. **Definition fields** (labels `ecommerce.settings.providers.ctt-expresso.fields.<key>`):
   - `baseUrl`: string, required, default the sandbox URL.
   - `authenticationId`, `userId`: secret, required.
   - `clientId`, `contractId`: string, required.
   - `distributionChannel`: number, default 99.
   - `senderName`, `senderContact`, `senderAddress`, `senderPostalCode`, `senderCity`, `senderPhone`, `senderEmail`: string, required.
   - `senderMobile`, `atCode`: string, optional.
   - `pointTypes`: string, default `"8,9,3,4"`. The admin renders it as checkboxes: Loja 8, Posto 9, Payshop 3, Cacifo 4.
   - `exportType`: select `Permanent` | `TemporaryPassiveImprovement` | `TemporaryExhibition`, default `Permanent`.
   - `upuCode`: select `Goods` | `Gift` | `Samples` | `Documents` | `Others`, default `Goods`.
   - `nonDeliveryCase`: select `GiveBack` | `ToAbandon`, default `GiveBack`.
   - The `countries` field is removed.
4. **SOAP layer** (`providers/carriers/ctt/soap.ts`):
   - `el(name, children | text)` builds nodes; the serializer writes children **in the order given**. Builders sort each type's fields alphabetically by local name, exactly as the XSD (spec §2).
   - Text is XML-escaped. An undefined or empty value omits the element.
   - Endpoints: `baseUrl` (trailing `/` ensured) + `CTTShipmentProviderWS.svc` | `EventosWS.svc` | `RecolhasWS.svc` | `Referenciasws.svc`.
   - SOAPAction: `http://tempuri.org/ICTTShipmentProviderWS/<Op>`, `IEventosWS`, `IRecolhasWS`, `IReferenciasWS`.
   - The response reader `parseXml(text): XmlNode` (`{ name: localName, attrs, children, text }`), plus helpers `child(n, name)`, `children(n, name)` and `text(n, name)`. Namespace prefixes are dropped; entities `&amp; &lt; &gt; &quot; &apos; &#N; &#xN;` are decoded.
   - Network failure or timeout → `EcommerceCarrierError('CTT_REQUEST_FAILED', …, { uncertain: true })` for writes (Create, Close, Pickup), plain `CTT_REQUEST_FAILED` for reads. HTTP ≠ 200 → `CTT_REQUEST_FAILED`.
   - `Status=Failure` → `CTT_REQUEST_FAILED` with `details: ErrorsList[].Message` (shown in the admin, never logged).
5. **Shipment payload** (`ctt/shipmentPayload.ts`, pure):
   - `ClientReference` = `LB-SHP-<id>` (cut to 21).
   - Weight: grams, integer, min 1. `Quantity` = parcels (1–99, default 1).
   - Cuts: `Name`/`ContactName` 60, `Address` 100, `City`/`PTZipCodeLocation`/`NonPTZipCodeLocation` 50, `Observations` 50, `Phone`/`MobilePhone` 20 (E.164: digits with a leading `+`; 9 PT digits get `+351`), `Email` 200, customs `Detail` 50.
   - PT postal code `NNNN-NNN` → `PTZipCode4` = int of the first 4, `PTZipCode3` = int of the last 3. Otherwise `NonPTZipCode` (10) and `NonPTZipCodeLocation`.
   - Home `EM_2_DIAS`/`PARA_AMANHA` add `MultipleHomeDelivery { AttemptsNumber 1, InNonDeliveryCase PostOfficeNotiffied }`.
   - Point services add `DeliveryPoint { Code, Name, Type }`, with `Type` = `ParcelLocker` when the PuP ID starts with `4`, else `PostOffice`. Point receivers use the point's address, postal code and city with `ContactName` = point name, and `Name`, phones and e-mail from the customer.
   - Abroad adds `ExportType`, `UPUCode` and `DeclaredValue` (euros, 2 decimals, value of the shipped lines).
   - Extra-EU also adds `CustomsData`: one item per shipped line with `Currency` EUR, `Detail`, `HarmonizedCode`, `ItemNumber` (1…), `OriginCountry`, `Quantity`, `Value`, `Weight` in kg with 3 decimals; totals; `NonDeliveryCase`. Optional XSD fields are left out until the sandbox asks for them.
   - Intra/extra: `EU_COUNTRIES` (27 ISO-2 codes, `PT` excluded as domestic) in `domain/euCountries.ts`.
6. **Documents** (content type `ltb-st-module-ecommerce-ctt-document`):
   - Fields: `kind` (`GUIDE` | `CERTIFICATE`), `filename`, `content` (longtext, Base64), `shipment` (integer id, nullable), `handover` (relation, nullable).
   - Private: no route returns `content` except the label/certificate download.
   - The shipment's `labelRef` = `ctt-doc:<documentId>`.
   - `getLabel` reads it. The filename is `ctt-<object>.pdf`.
7. **Shipment metadata** (written by the CTT adapter result, generic `metadata` JSON):
   - Fields: `{ ctt: { firstObject, lastObject, productCode } }`.
   - `externalId` = `trackingCode` = `FirstObject`.
   - `trackingUrl` = `https://appserver.ctt.pt/CustomerArea/PublicArea_Detail?ObjectCodeInput=<code>&SearchInput=<code>`.
   - `CarrierShipmentResult` gains optional `metadata?: Record<string, unknown>`, merged into the shipment's metadata by `shipments.ts`.
   - `deduplicatesByReference: false`.
8. **Cancel:**
   - The CTT adapter has no `cancelShipment`, so the existing local cancel and the "cancel on the portal" notice apply.
   - New guard: a CTT shipment that is in a handover cannot be cancelled → `CTT_SHIPMENT_CLOSED`. The guard is a call `cttHandovers().isHandedOver(shipmentId)` inside a `providerId === 'ctt-expresso'` branch.
9. **Pickup points copy** (content type `ltb-st-module-ecommerce-ctt-pickup-point`):
   - Fields: `pupId` (unique), `type` (first digit), `name`, `street`, `postalCode`, `city`, `latitude`, `longitude` (decimal), `openingHours` (json `{day 1..7, from, to}[]`), `vacations` (json `{from,to}[]`), `syncedAt`.
   - The sync replaces all rows in one transaction. A failed sync or one with 0 points keeps the old rows and returns `CTT_POINTS_SYNC_FAILED`.
   - Hours come from the `<Day>_x0020_Opening_x0020_time_x0020_1/2` columns. Empty → closed.
10. **Point search** (`cttPickupPoints.ts`, service `EcommerceCttPickupPointService`):
    - `search({ postalCode })` validates `^\d{4}-?\d{3}$` (`INVALID_POSTAL_CODE`).
    - It requires the module active with a point service active and a PT rate (`PICKUP_NOT_AVAILABLE`), and rows present (`PICKUP_POINTS_UNAVAILABLE`).
    - Candidates: configured types, not on vacation today (Lisbon).
    - Ranking: same CP4 first (by name). Then by haversine distance from the centroid of the same-CP4 points, or, with none, from the centroid of the CP4 numerically nearest that has points. Up to 10.
    - Response point: `{ id: pupId, name, address: street, address2: null, postalCode, city, country: 'PT', type: 'STORE'|'POST'|'PAYSHOP'|'LOCKER', openingHours }`.
    - `findPoint(id)` reads the row (any postal code).
11. **Pickup kind:**
    - `domain/pickupPoints.ts` gains `isCttPoint(providerId, serviceId)` (`ctt-expresso` + `EM_2_DIAS_PONTO` | `PARA_AMANHA_PONTO`).
    - `isPickupMethod` and `samePickupKind` include it (a CTT point is its own kind).
    - Point lookups branch on it: `orders.resolvePickup`, `orderEditing.searchPoint`, the storefront checkout, and the shipment request (`pickupPoint` for CTT as for DPD).
    - The admin picker takes `providerId` and calls `/ctt/pickup-points` for CTT.
12. **Handovers** (content type `ltb-st-module-ecommerce-ctt-handover`):
    - Fields: `kind` (`STORE` | `PICKUP`), `shipmentIds` (json number[]), `objectCodes` (json string[]), `pickupId`, `pickupDate`, `pickupPeriod`, `proposedDate`, `actor`, `createdAt`; documents via Ruling 6.
    - Pending = ACTIVE CTT shipments with `externalId` whose id is in no handover.
    - Close: one `Shipment2Close` per shipment `{ FirstObjectCode, LastObjectCode, SubProductCode }`. Only the first certificate of the response is stored (CTT returns original + duplicate).
    - Pickup (`NewOfferPickUp`, contextualised), in XSD order:
      - `BiggerObjectHeight/Lenght/Width` (cm);
      - `ClientData { ClientID, ContactName, ContractID, Email, Phone, RequestedBy }`;
      - `ClientRef` `LB-PCK-<handover id>`;
      - `Date` `yyyy-MM-dd`;
      - `HeavierObjectWeight` (g);
      - `PickUpPeriod`: none for the whole day, or `EMSE036.01.60` 08–10 … `EMSE040.01.60` 19–22;
      - `PickupAddress` from the sender fields;
      - `ShipmentList` object codes;
      - `TotalObjects` 0, `TotalWeight` 0, `TransportDocument` 0.
    - The handover row is written **after** CTT answers Success. On an uncertain answer no row is written and the admin is told to check the portal (`CARRIER_RETRY_UNSAFE`).
13. **Tracking:**
    - `CarrierTrackingEvent` gains optional `status?: DeliveryState`, `reasonCode?: string`, `situationCode?: string`, `location?: string`.
    - `type DeliveryState = 'PRE_ADVISED'|'IN_TRANSIT'|'ON_HOLD'|'OUT_FOR_DELIVERY'|'AVAILABLE_FOR_PICKUP'|'FAILED_ATTEMPT'|'DELIVERED'|'RETURNED'` (in `domain/deliveryStates.ts`).
    - The shipment gets `deliveryState` (string, nullable) and `deliveryStateAt` (datetime).
    - `refreshTracking` sets them from the latest event (by `occurredAt`) that has a `status`. When the state changes to one of `IN_TRANSIT` (only if never notified before), `OUT_FOR_DELIVERY`, `AVAILABLE_FOR_PICKUP`, `FAILED_ATTEMPT`, `ON_HOLD` or `RETURNED`, it emits `SHIPMENT_STATUS_CHANGED { shipmentId, status, reason }` once per (shipment, status). The dedup is `shipment-event` uniqueKey `shp:<id>:state:<status>`.
    - `RETURNED` never marks delivered.
    - CTT mapping (spec §8.2) lives in `ctt/events.ts`, with `EMH_REASONS`, a `SITUATIONS` table, and an `EDF_REASONS` table holding only the codes that have a single meaning in the xlsx.
    - Dates `dd-MM-yyyy HH:mm:ss` are Europe/Lisbon and are converted to UTC ISO.
    - Invalid events (`_Valido` = `0`) are skipped.
14. **Tracking job:** `ctt/jobs.ts` `startCttJobs(strapi)` runs:
    - every hour, the tracking sweep (job name `ctt-tracking`): batches of 99 objects of ACTIVE CTT shipments with `externalId`, `deliveryStatus` ≠ DELIVERED, `deliveryState` ≠ RETURNED, `createdAt` ≥ now − 60 days. It goes through `refreshTracking` logic per shipment, with one carrier call per batch.
    - every day at 08:00 Europe/Lisbon, the points sync (job name `ctt-points`), only when a point service is active.

    Both are recorded in the cron-run log like `retentionSweep`, skip when the module is inactive, are started in `bootstrap.ts` and are stopped in `destroy.ts`.
15. **Status e-mail:**
    - New template type `DELIVERY_STATUS_UPDATED`, mapped from `SHIPMENT_STATUS_CHANGED`.
    - Variables: the order and shipment ones of `TRACKING_UPDATED`, plus `delivery.statusTitle` and `delivery.statusDescription`.
    - Titles and descriptions per state and locale live in `email/deliveryStateTexts.ts` (en + pt). The reason text, when present, is appended to the description.
    - Default template in `email/defaults/deliveryStatusUpdated.ts`, following `trackingUpdated.ts`.
    - Not sent for ARCHIVED or CANCELLED orders.
16. **Customs on products:**
    - The product content type gets `hsCode` (string, nullable) and `originCountry` (string(2), nullable).
    - Validation: `hsCode` is 6–10 digits; `originCountry` is a known ISO-2 country.
    - The admin product page gets an "Alfândega / Customs" section.
    - The CTT adapter receives the values through `CarrierShipmentRequest.items[].customs?: { hsCode: string | null; originCountry: string | null }`, filled by `shipments.ts` from the product.
    - Extra-EU with any item missing either value → `CUSTOMS_DATA_MISSING` with `details: [{ productId, name }]`.
17. **Validation generator** (`ctt/validationExamples.ts`):
    - Refused unless `baseUrl` host ends with `.qa.ctt.pt` → `CTT_SANDBOX_ONLY`.
    - Runs, with fictitious data and the configured sender and credentials, each flow:
      - Create for EM_2_DIAS home, EM_2_DIAS point, PARA_AMANHA home, PARA_AMANHA point;
      - Create for EMS_ECONOMY to DE and to CH, and for EMS_INTERNACIONAL to DE and to US;
      - Close of all created objects;
      - NewOfferPickUp with one extra created object;
      - GetEventosObjectos_V3 of the created objects;
      - ObterTodosPontosEntrega.
    - It records each request/response pair. Values of `AuthenticationID`/`UserID`/`ID` are masked to `********`. Base64 documents are kept (CTT wants them).
    - Returns a zip, written by a minimal STORE-method writer (`ctt/zip.ts`, CRC-32), with folders `01-em-2-dias-morada/request.xml`, `…/response.xml`, and so on, plus `README.txt` listing the object codes.
    - It never touches orders or shipments.
    - Route `POST /ecommerce/settings/carriers/ctt-expresso/validation-examples` (manage permission).

## Review Focus

1. A CTT order whose service was later switched off still ships (`carrierFor(..., { forShipment: true })` accepts an inactive `ctt-expresso` with credentials), and the service is no longer quoted. Test in Task 1.
2. Element order: a CreateShipment envelope whose receiver fields arrive in arbitrary object order is still serialised alphabetically. Test in Task 2.
3. A shipment already closed (in a handover) cannot be cancelled. A pending one can, with the portal notice. Test in Task 6.
4. The same shipment cannot be in two handovers: a second close or pickup including it fails `CTT_NOTHING_TO_HAND_OVER` if none of the selected ids is still pending, and only pending ones are sent otherwise. Test in Task 6.
5. A tracking refresh that sees EMZ twice, or EMH after EMH, sends the status e-mail only once per state, and EMM after EMI does not undo DELIVERED. Test in Task 7.

---

### Task 1: CTT services, settings and quoting

**Files:**
- Create: `server/src/services/modules/ecommerce/domain/cttServices.ts`
- Modify:
  - `providers/definitions/ctt-expresso.ts` (Ruling 3 fields; `testConnection` stays a stub until Task 4);
  - `settings.ts` (`getCttServices`, `saveCttServices`, the activation rule, `MARKET_IN_USE` for CTT rates, runtime view `services`), the admin settings controller, and `routes/ecommerce/admin-settings.ts` (`GET`/`PUT /carriers/ctt-expresso/services`);
  - `shipping.ts` (CTT branches in `carrierCountries`, `carrierRates`, `servedCountries`, `servesDestination`, and `carrierFor` `forShipment` with `hasCttCredentials`);
  - `shipments.ts` (service validation and `carrierName` from the CTT service names, as the DPD lines 870–1000 do);
  - `providers/carriers/cttExpresso.ts` (`quote` from the rates, as `dpdPortugal.ts` does; points services set `requiresPickupPoint: true`);
  - `shippingZonesMigration.ts` only if CTT rates need the same migration (check it).
- Test: `tests/server/ecommerce/domain/cttServices.test.ts`, `tests/server/ecommerce/providers/cttExpresso.settings.test.ts`, `tests/server/ecommerce/providers/cttExpresso.quote.test.ts`

**Interfaces:**
- Produces:
  - `CTT_EXPRESSO_ID = 'ctt-expresso'`;
  - `type CttServiceId`, `CTT_SERVICE_IDS`, `CTT_POINT_SERVICE_IDS`, `CTT_SERVICE_DEFAULTS`;
  - `readCttServices(raw: unknown): CttServices`;
  - `normalizeCttServices(input, countries, errors): CttServices`;
  - `cttServedCountries(services, countries): string[]`;
  - `isCttPointService(id: string): boolean`;
  - `hasCttCredentials(rt): boolean`.

- [ ] **Step 1: Failing tests.**
  - Defaults per Ruling 1.
  - Point service rates for `ES` → the manual-rates `invalid_country` code.
  - Saving with none active → integration inactive.
  - Activating with none active → `NO_ACTIVE_SERVICE`.
  - GET never returns the secrets.
  - Quote: EM_2_DIAS + PARA_AMANHA_PONTO active with PT rates → two options, the point one with `requiresPickupPoint`.
  - Weight over the last bracket → no option.
  - Removing a market used by a CTT rate → `MARKET_IN_USE` naming CTT Expresso.
  - `carrierFor('ctt-expresso', { forShipment: true })` works while inactive with credentials (Review Focus 1).
- [ ] **Step 2: Run; they fail.** `npx vitest run tests/server/ecommerce/domain/cttServices.test.ts tests/server/ecommerce/providers/cttExpresso.settings.test.ts tests/server/ecommerce/providers/cttExpresso.quote.test.ts`
- [ ] **Step 3: Implement** per Rulings 1–3, mirroring `dpdServices.ts` and the DPD branches.
- [ ] **Step 4: All checks pass.**
- [ ] **Step 5: No commit.**

### Task 2: SOAP layer and shipment payload

**Files:**
- Create: `providers/carriers/ctt/soap.ts`, `ctt/xml.ts` (parser + helpers), `ctt/shipmentPayload.ts`, `domain/euCountries.ts`
- Test: `tests/server/ecommerce/providers/ctt.soap.test.ts`, `ctt.payload.test.ts`. Fixtures: trimmed copies of the CTT sample responses in `tests/server/ecommerce/providers/fixtures/ctt/`, with the Base64 replaced by a short valid PDF Base64 and the credentials replaced by zero GUIDs.

**Interfaces:**
- `soap.ts`:
  - `type XmlEl = { name: string; children?: XmlEl[]; text?: string | number | boolean | null }`;
  - `envelope(ns: Record<string,string>, body: XmlEl): string`;
  - `cttCall(rt: ProviderRuntime, svc: 'shipment'|'events'|'pickups'|'refs', op: string, body: XmlEl, opts: { timeoutMs: number; write: boolean }): Promise<XmlNode>` (returns the `<op>Result` node);
  - `readStatus(result: XmlNode): void` (throws per Ruling 4).
- `xml.ts`: `parseXml(text: string): XmlNode`, `child`, `children`, `text`.
- `shipmentPayload.ts`:
  - `buildCreateShipment(input: CttShipmentInput, auth: CttAuth): XmlEl`;
  - `buildCloseShipment(list: { first: string; last: string; product: string }[], auth): XmlEl`;
  - `readCreateShipment(result: XmlNode): { firstObject: string; lastObject: string; guide: { filename: string; base64: string } | null }`;
  - `readCloseShipment(result): { certificate: { filename; base64 } | null }`.
- `CttShipmentInput = { serviceId: CttServiceId; productCode; reference; weightGrams; parcels; sender: CttParty; receiver: CttParty; point?: { id; name }; abroad?: { exportType; upuCode; declaredValueCents; customs?: { items: CttCustomsItem[]; nonDeliveryCase } } }`.

- [ ] **Step 1: Failing tests.**
  - The PT receiver `3200-999` → `PTZipCode4` 3200, `PTZipCode3` 999.
  - A `DE` receiver → `NonPTZipCode`.
  - A 120-char address is cut to 100.
  - Phone `912345678` → `+351912345678`.
  - Elements of `ReceiverData` come out alphabetically even when the builder receives them out of order (Review Focus 2).
  - Home Para Amanhã has `MultipleHomeDelivery` with `PostOfficeNotiffied` and no `DeliveryPoint`.
  - Point with PuP `4000005` → `ParcelLocker`; with `8810363` → `PostOffice`.
  - CH with customs → one item per line, weight `0.250` kg, `NonDeliveryCase` `GiveBack`.
  - `readCreateShipment` on the Para Amanhã fixture → `DA016349385PT` and the guide `OIB.pdf`.
  - A `Status=Failure` fixture → `CTT_REQUEST_FAILED` with the CTT messages in `details`.
  - `parseXml` decodes `&amp;` and `&#231;`.
- [ ] **Step 2–4:** run (fail), implement per Rulings 4–5, checks pass.
- [ ] **Step 5: No commit.**

### Task 3: Shipments, guide storage, customs fields, cancel rule

**Files:**
- Create: content type `content-types/modules/ecommerce/ctt-document/` (registered in `content-types/index.ts` and `config/index.ts` uids), `services/modules/ecommerce/cttDocuments.ts` (`save`, `read`)
- Modify:
  - `cttExpresso.ts` (`createShipment`, `getLabel`, `deduplicatesByReference: false`, no `cancelShipment`);
  - `carriers/types.ts` (`metadata?` on the result; `items[].customs?`);
  - `shipments.ts`: merge `metadata`; CTT `pickupPoint` in the request (Ruling 11); `items[].customs` from products; the cancel guard (Ruling 8, guarded by a call into the handover service, which Task 6 implements; until then a stub returning false);
  - product schema (`hsCode`, `originCountry`) and its validation in `products.ts`;
  - admin `ProductEditPage.tsx` (Customs section);
  - translations.
- Test: `tests/server/ecommerce/shipments.ctt.test.ts`, `tests/server/ecommerce/products.customs.test.ts`

**Interfaces:**
- `cttDocuments.save({ kind, filename, base64, shipmentId?, handoverId? }): Promise<number>`; `read(id): Promise<{ filename: string; content: Buffer } | null>`.

- [ ] **Step 1: Failing tests.**
  - Shipping an EM_2_DIAS order → the shipment is ACTIVE with tracking `DA…PT`, the URL, `labelAvailable`, `labelRef` `ctt-doc:<n>`, and metadata `ctt.productCode` `EMSF057.01`.
  - `getLabel` returns the stored PDF bytes.
  - A timeout → UNCERTAIN, and retry is refused with `CARRIER_RETRY_UNSAFE`.
  - Extra-EU with a product without `hsCode` → `CUSTOMS_DATA_MISSING` naming the product; no shipment is created at CTT.
  - The product saves `hsCode` `61091000` and `originCountry` `PT`; `hsCode` `12ab` → invalid.
  - DPD shipment tests stay green.
- [ ] **Step 2–4:** run, implement per Rulings 5–8 and 16, checks pass.
- [ ] **Step 5: No commit.**

### Task 4: Pickup point copy, search, endpoints, connection test

**Files:**
- Create: content type `ctt-pickup-point`; `services/modules/ecommerce/cttPickupPoints.ts` (`sync`, `search`, `findPoint`, `count`); `ctt/pointsPayload.ts` (DataSet reader)
- Modify:
  - routes: storefront `GET /shipping/ctt/pickup-points`; admin `GET /ctt/pickup-points` (orders manage); admin `POST /carriers/ctt-expresso/pickup-points/sync` (settings manage);
  - controllers;
  - `definitions/ctt-expresso.ts` `testConnection` (`ObterDadosPontosEntrega` `CODIGOPOSTAL:1000`, 10 s; an `Erros` entry or a SOAP fault → `INVALID_CREDENTIALS`, transport → `UNREACHABLE`);
  - `docs/ecommerce/storefront-api.md`.
- Test: `tests/server/ecommerce/cttPickupPoints.test.ts` (fixture: a 5-row DataSet cut from the sandbox response saved at `/private/tmp/claude-501/s/666675603056/scratchpad/refs/todos.xml`)

**Interfaces:** Rulings 9–10. `searchPoints(postalCode): Promise<CttPickupPoint[]>`; `findPoint(id): Promise<PickupPointInput | null>`.

- [ ] **Step 1: Failing tests.**
  - The DataSet reader maps hours (`00:00–23:59` → one interval per day).
  - The sync keeps old rows when CTT returns 0.
  - Search `3200-999` returns the Lousã point first.
  - A CP4 without points returns the nearest by distance.
  - Type filter `8` excludes lockers.
  - Module inactive → `PICKUP_NOT_AVAILABLE`.
  - No rows → `PICKUP_POINTS_UNAVAILABLE`.
  - `12` → `INVALID_POSTAL_CODE`.
- [ ] **Step 2–4:** run, implement, checks pass.
- [ ] **Step 5: No commit.**

### Task 5: CTT points in checkout, orders and order editing

**Files:**
- Modify:
  - `domain/pickupPoints.ts` (`isCttPoint`, `isPickupMethod`, `samePickupKind`, `nextPickupPoint` kind check);
  - `orders.ts` `resolvePickup`;
  - `orderEditing.ts` `searchPoint`;
  - `storefrontCheckout.ts` (the point check before the transaction);
  - admin `PickupPointPicker.tsx` and its gateway/usecase (take `providerId`; CTT → `/ctt/pickup-points`);
  - translations.
- Test: `tests/server/ecommerce/storefront.cttPointCheckout.test.ts`, `tests/server/ecommerce/orders.editCttPoint.test.ts`

- [ ] **Step 1: Failing tests.**
  - Checkout with PARA_AMANHA_PONTO and no id → `PICKUP_POINT_REQUIRED`, with no order, stock or promotion consumed.
  - An unknown id → `PICKUP_POINT_INVALID`.
  - A valid id → delivery address = point, billing = customer, `pickupPoint` stored.
  - Changing from a DPD Pickup point to a CTT point method requires a new point (different kind).
  - DPD Pickup checkout tests stay green.
- [ ] **Step 2–4:** run, implement per Ruling 11, checks pass.
- [ ] **Step 5: No commit.**

### Task 6: Handovers (close / pickup) and the "Expedição CTT" page

**Files:**
- Create:
  - content type `ctt-handover`;
  - `services/modules/ecommerce/cttHandovers.ts` (`listPending`, `closeAtStore(ids, actor)`, `requestPickup(ids, input, actor)`, `list`, `isHandedOver(shipmentId)`, `certificate(handoverId)`);
  - `ctt/pickupPayload.ts`;
  - routes and controller under `/ecommerce/ctt/handovers` (orders manage);
  - admin page `admin/src/ecommerce/pages/ctt/CttHandoverPage.tsx` with gateway/usecases, a menu entry only when the module is active, and translations.
- Test: `tests/server/ecommerce/cttHandovers.test.ts`, `tests/server/ecommerce/providers/ctt.pickupPayload.test.ts`

**Interfaces:** Ruling 12. `requestPickup` input: `{ date: 'yyyy-MM-dd'; period: 'ALL_DAY'|'08-10'|'10-13'|'13-16'|'16-19'|'19-22'; contactName; phone; email; heightCm; lengthCm; widthCm; heaviestGrams }`. The page pre-fills the sizes from the variants and the contact from the sender.

- [ ] **Step 1: Failing tests.**
  - Pending excludes shipments in a handover and cancelled ones.
  - Close sends one `Shipment2Close` per shipment, with `SubProductCode` from `metadata.ctt.productCode`, and stores one certificate.
  - Pickup XML order and `PickUpPeriod` `EMSE037.01.60` for `10-13`.
  - `NewPickUpDate` is stored as `proposedDate`.
  - Review Focus 3: cancel of a handed-over shipment → `CTT_SHIPMENT_CLOSED`.
  - Review Focus 4: ids of which none are pending → `CTT_NOTHING_TO_HAND_OVER`; a mixed selection sends only the pending ones.
  - A CTT failure writes no handover.
- [ ] **Step 2–4:** run, implement, checks pass. Browser check: open the page in the local Strapi (no submit).
- [ ] **Step 5: No commit.**

### Task 7: Tracking with delivery states

**Files:**
- Create: `domain/deliveryStates.ts`, `ctt/events.ts` (mapping and reason/situation tables), `ctt/trackingPayload.ts`
- Modify:
  - `carriers/types.ts` (Ruling 13 fields);
  - shipment schema (`deliveryState`, `deliveryStateAt`);
  - shipment-event schema (optional `reasonCode`, `situationCode`, `location`);
  - `shipments.ts` (`refreshTracking`: store the new fields, update the state, emit `SHIPMENT_STATUS_CHANGED`; extract `applyTrackingEvents(shipmentId, events)` for the job);
  - `events.ts` (new type);
  - `cttExpresso.ts` (`track`, plus `trackMany(objects: string[], rt, opts): Promise<Map<string, CarrierTrackingEvent[]>>`, CTT-only);
  - admin shipment view: show the state label;
  - translations.
- Test: `tests/server/ecommerce/providers/ctt.tracking.test.ts` (fixture: `TT_request_response.xml`), `tests/server/ecommerce/shipments.deliveryState.test.ts`

- [ ] **Step 1: Failing tests.**
  - The fixture gives EMO PRE_ADVISED, EMB IN_TRANSIT, EMZ OUT_FOR_DELIVERY and EMI DELIVERED, with dates `09-05-2024 14:29:00` Lisbon → `2024-05-09T13:29:00.000Z`.
  - EMH with reason 11 → FAILED_ATTEMPT with the reason "Ausente".
  - `_Valido` 0 is skipped.
  - Review Focus 5: EMZ twice → one `SHIPMENT_STATUS_CHANGED`. EMM after EMI keeps DELIVERED and sets RETURNED without un-delivering.
- [ ] **Step 2–4:** run, implement, checks pass.
- [ ] **Step 5: No commit.**

### Task 8: Hourly tracking job and daily points job

**Files:** Create `providers/carriers/ctt/jobs.ts` (Ruling 14). Modify `bootstrap.ts`, `destroy.ts`. Test: `tests/server/ecommerce/cttJobs.test.ts` (fake timers).

- [ ] **Step 1: Failing tests.**
  - 150 eligible shipments → 2 carrier calls (99 + 51).
  - Module inactive → no call and no cron row.
  - Shipments older than 60 days or DELIVERED are skipped.
  - The points job runs at 08:00 Lisbon only with a point service active.
  - Each run writes a cron-run row with results.
- [ ] **Step 2–4:** run, implement, checks pass.
- [ ] **Step 5: No commit.**

### Task 9: Delivery status e-mail

**Files:** Modify `email/catalog.ts` (type and variables), `email/defaults/index.ts` + create `deliveryStatusUpdated.ts`, create `email/deliveryStateTexts.ts`, modify `notificationData.ts` and `notifications.ts` (mapping and data), admin email template list labels and translations. Test: `tests/server/ecommerce/notifications.deliveryStatus.test.ts`.

- [ ] **Step 1: Failing tests.**
  - `SHIPMENT_STATUS_CHANGED` OUT_FOR_DELIVERY in `pt` → subject/variables with `delivery.statusTitle` "Em distribuição".
  - FAILED_ATTEMPT with a reason → the description contains it.
  - An ARCHIVED order → no e-mail.
  - The template catalog test lists `DELIVERY_STATUS_UPDATED`.
- [ ] **Step 2–4:** run, implement per Ruling 15, checks pass.
- [ ] **Step 5: No commit.**

### Task 10: CTT settings screen

**Files:**
- Create: `admin/src/ecommerce/components/settings/CttServicesSection.tsx`, `CttServiceModal.tsx`, `admin/src/ecommerce/utils/cttServicesForm.ts`, usecases `fetchCttServices`/`saveCttServices`/`syncCttPoints`/`generateCttValidation`
- Modify: `IntegrationsSection.tsx` / `IntegrationCard.tsx` (CTT card: fields, services, a "Update points" button with the last sync date and count, a "Generate validation examples" button with a sandbox-only note); translations
- Test: `tests/admin/ecommerce/cttServices.test.ts`

- [ ] **Step 1: Failing tests** for `cttServicesForm.ts`: form ↔ `CttServices` round trip, the product code required, the point services only offering PT.
- [ ] **Step 2–4:** run, implement (reuse `MarketRatesEditor`, `MethodNameTaxFields`, `BracketRows`), checks pass. Browser check: Settings → Shipping → CTT Expresso renders; cancel without saving.
- [ ] **Step 5: No commit.**

### Task 11: Validation examples generator

**Files:** Create `ctt/zip.ts`, `ctt/validationExamples.ts`. Modify routes and controller. Test: `tests/server/ecommerce/providers/ctt.validation.test.ts`, `ctt.zip.test.ts`.

- [ ] **Step 1: Failing tests.**
  - A production URL → `CTT_SANDBOX_ONLY`, with no call.
  - With mocked CTT: the zip has the flow folders of Ruling 17 in order, every `request.xml` has `********` instead of the GUIDs, and no order or shipment rows are created.
  - The zip opens: test the local header signature `PK\x03\x04`, CRC-32 of `"abc"` = `0x352441c2`, and the central directory count.
- [ ] **Step 2–4:** run, implement per Ruling 17, checks pass.
- [ ] **Step 5: No commit.**

### Task 12: Sandbox run, proofs and docs

- [ ] Build the plugin and run the local Strapi (`backend-base`). Configure CTT Expresso with the sandbox values from the CTT PDF **in the backoffice** (the user may prefer to type them; ask before entering them).
- [ ] Test connection → ok. Update points → ~1600 points.
- [ ] In the backoffice, generate the validation examples. Unzip into `~/Downloads/comprovantes-ctt/`.
- [ ] Spot-check that each folder's response has `Status` Success. Open one guide PDF and one certificate.
- [ ] Update `docs/ecommerce/storefront-api.md` (CTT points endpoint, the point services, the error codes) and add a pointer paragraph in `2026-11-11-ecommerce-design.md` §7 to the CTT spec.
- [ ] Full checks. **No commit.** Report to the user with the list of files changed.
