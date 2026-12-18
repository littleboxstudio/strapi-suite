import type { Address } from './orders';
import { EcommerceValidationError } from '../errors';
import { MAX_PICKUP_POINT_ID_LENGTH } from './storefront/limits';
import { STORE_ID_RE, STORE_PICKUP_ID, STORE_PICKUP_SERVICE_ID } from './storePickup';
import { shippingDestination, type ShippingCountry, type ShippingDestination } from './shippingCountries';
import { readShippingLines } from './shippingLines';
import { CTT_EXPRESSO_ID, isCttPointService } from './cttServices';

/**
 * The kind of a point that is not recognised by its id alone (Ruling 11): CTT points carry
 * `kind: 'CTT'`. Points stored before CTT (DPD points, stores) have no kind.
 */
export type PickupPointKind = 'CTT';

/** A pickup point as the pickup service returns it (spec 5.1); `openingHours` is not stored. */
export type PickupPointInput = {
  id: string;
  name: string;
  address: string;
  address2: string | null;
  postalCode: string;
  city: string;
  country: string;
  /** CTT points only (Ruling 11); DPD points and stores have none. */
  kind?: PickupPointKind;
};

/**
 * The pickup point stored on the order (Ruling 9). `customerAddress` is the delivery address the
 * customer sent, kept so it can be restored when the order leaves Pickup (spec 5.2, 5.3). It is
 * an admin-only field: storefront views never include it.
 */
export type OrderPickupPoint = {
  id: string;
  name: string;
  address: string;
  address2: string | null;
  postalCode: string;
  city: string;
  country: string;
  /** CTT points only (Ruling 11): a CTT PuP ID is told apart from a DPD id by this, not by its shape. */
  kind?: PickupPointKind;
  customerAddress: Address;
};

/** The DPD service whose shipping options require a pickup point (Ruling 7). */
export const PICKUP_PROVIDER_ID = 'dpd-portugal';
export const PICKUP_SERVICE_ID = 'PICKUP';

/** Whether a shipping method is DPD Pickup (a DPD pickup point, searched at DPD). */
export const isDpdPickup = (providerId: unknown, serviceId: unknown): boolean =>
  providerId === PICKUP_PROVIDER_ID && serviceId === PICKUP_SERVICE_ID;

/** Whether a shipping method is Store pickup (one of the shop's stores, from the config). */
export const isStorePickup = (providerId: unknown, serviceId: unknown): boolean =>
  providerId === STORE_PICKUP_ID && serviceId === STORE_PICKUP_SERVICE_ID;

/** Whether a shipping method is a CTT point service (a CTT point from the module's copy, Ruling 11). */
export const isCttPoint = (providerId: unknown, serviceId: unknown): boolean =>
  providerId === CTT_EXPRESSO_ID && typeof serviceId === 'string' && isCttPointService(serviceId);

/**
 * Whether a shipping method delivers to a stored point (store pickup ruling 2): DPD Pickup, Store
 * pickup or a CTT point service. What is specific to each (search, carrier request) uses the
 * functions above.
 */
export const isPickupMethod = (providerId: unknown, serviceId: unknown): boolean =>
  isDpdPickup(providerId, serviceId) || isStorePickup(providerId, serviceId) || isCttPoint(providerId, serviceId);

type MethodLike = { providerId?: unknown; serviceId?: unknown } | null | undefined;

/** The kind of point a method takes; null for a method without a point. */
const methodPointKind = (m: MethodLike): 'DPD' | 'STORE' | 'CTT' | null =>
  isDpdPickup(m?.providerId, m?.serviceId)
    ? 'DPD'
    : isStorePickup(m?.providerId, m?.serviceId)
      ? 'STORE'
      : isCttPoint(m?.providerId, m?.serviceId)
        ? 'CTT'
        : null;

/**
 * The kind of a stored point: CTT by its `kind`, a store by its id, else DPD (every point stored
 * before CTT that is not a store).
 */
const storedPointKind = (p: { id?: unknown; kind?: unknown }): 'DPD' | 'STORE' | 'CTT' =>
  p.kind === 'CTT' ? 'CTT' : isStorePointId(p.id) ? 'STORE' : 'DPD';

/**
 * Whether two methods take the same kind of point (both DPD Pickup, both Store pickup or both
 * CTT point services): only then can a stored point be kept when the order's method changes.
 */
export const samePickupKind = (a: MethodLike, b: MethodLike): boolean => {
  const kind = methodPointKind(a);
  return kind !== null && kind === methodPointKind(b);
};

/**
 * Spec 5.2: the delivery address becomes the point's (company = point name; address, postal
 * code, city and country of the point), with the customer's name and phone (DPD uses them to
 * notify the customer). The customer's address is kept on the stored point.
 */
export const applyPickupPoint = (
  customerAddress: Address,
  point: PickupPointInput
): { shippingAddress: Address; pickupPoint: OrderPickupPoint } => {
  const shippingAddress: Address = {
    firstName: customerAddress.firstName,
    lastName: customerAddress.lastName,
    ...(customerAddress.phone ? { phone: customerAddress.phone } : {}),
    company: point.name,
    line1: point.address,
    ...(point.address2 ? { line2: point.address2 } : {}),
    postalCode: point.postalCode,
    city: point.city,
    country: point.country,
  };
  return {
    shippingAddress,
    pickupPoint: {
      id: point.id,
      name: point.name,
      address: point.address,
      address2: point.address2 ?? null,
      postalCode: point.postalCode,
      city: point.city,
      country: point.country,
      ...(point.kind ? { kind: point.kind } : {}),
      customerAddress: { ...customerAddress },
    },
  };
};

/** The pickup point stored on an order, or null. */
export const readPickupPoint = (order: unknown): OrderPickupPoint | null => {
  const p = (order as { pickupPoint?: unknown } | null)?.pickupPoint;
  return p && typeof p === 'object' && !Array.isArray(p) ? (p as OrderPickupPoint) : null;
};

/** The customer's own delivery address: the one kept on the order's point, else the stored one. */
export const customerAddressOf = (order: unknown): Address | null =>
  readPickupPoint(order)?.customerAddress ??
  ((order as { shippingAddress?: Address | null } | null)?.shippingAddress ?? null);

/**
 * The point the order's next shipment goes to, when its method is a pickup one: the latest point
 * kept on a shipping line (charged once the order had shipments), else the order's own point (kept
 * in step with its method until the first shipment). Null otherwise.
 */
export const nextPickupPoint = (order: any): OrderPickupPoint | null => {
  // The order's method is kept in step with its current shipping line by order editing.
  const method = (order?.shippingMethod ?? null) as { providerId?: unknown; serviceId?: unknown } | null;
  if (!method || !isPickupMethod(method.providerId, method.serviceId)) return null;
  // The latest line of any origin with a point of this kind (a recalculation line keeps the point
  // of the charges it replaced). Writing the order's own point clears the lines' points.
  const line = [...readShippingLines(order)]
    .sort((a, b) => b.id - a.id)
    .find((l) => l.pickupPoint && samePickupKind(l, method));
  if (line?.pickupPoint) {
    const customer = customerAddressOf(order);
    if (!customer) return null;
    // A line keeps public fields only; its CTT point gets its kind back from the method.
    const kind = methodPointKind(method) === 'CTT' ? { kind: 'CTT' as const } : {};
    return { ...line.pickupPoint, ...kind, customerAddress: customer };
  }
  // The order's own point, only of the method's kind (it may be of another kind once shipped).
  const own = readPickupPoint(order);
  return own && storedPointKind(own) === methodPointKind(method) ? own : null;
};

/** Whether a point id is a store's (`st_` + 10 characters, made by the store pickup settings). */
export const isStorePointId = (id: unknown): boolean => typeof id === 'string' && STORE_ID_RE.test(id);

/**
 * The customer's own address as shipping sees it (country, effective zone). Store pickup is quoted,
 * validated and swapped for it (store pickup spec 5), never for a DPD point or store the order points to.
 */
export const customerDestinationOf = (order: unknown, countries: readonly ShippingCountry[]): ShippingDestination => {
  const a = customerAddressOf(order);
  return shippingDestination(countries, String(a?.country ?? '').toUpperCase(), a?.postalCode);
};

/** The point as the order history shows it. */
export const pointSummary = (p: OrderPickupPoint | null) => (p ? { id: p.id, name: p.name } : null);

/**
 * The `ADDRESS_CHANGED` history entry of a delivery change (a new or removed point): order editing
 * and the store swap at Ship write the same entry.
 */
export const deliveryChangeEntry = (
  order: { shippingAddress?: unknown; pickupPoint?: unknown },
  change: { shippingAddress: Address; pickupPoint: OrderPickupPoint | null }
) => ({
  type: 'ADDRESS_CHANGED' as const,
  description: change.pickupPoint
    ? `Shipping address changed: pickup point ${change.pickupPoint.id}`
    : 'Shipping address changed: pickup point removed',
  previousValue: {
    shippingAddress: (order.shippingAddress as Address | undefined) ?? null,
    pickupPoint: pointSummary(readPickupPoint(order)),
  },
  newValue: {
    shippingAddress: change.shippingAddress,
    pickupPoint: pointSummary(change.pickupPoint),
  },
});

/** The pickup point a request names (`pickupPointId`, optional `pickupPostalCode`). */
export type PickupSelection = { pickupPointId?: unknown; pickupPostalCode?: unknown };

const cleanText = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Whether `input` names a pickup point (a non-blank `pickupPointId`). */
export const hasPickupPointId = (input: PickupSelection | null | undefined): boolean =>
  cleanText(input?.pickupPointId) !== '';

/**
 * Confirms the point `input` names with the pickup search (spec 5.2, 5.3), before any write.
 * The search uses `pickupPostalCode`, else `fallbackPostalCode`.
 * - id missing or blank → `PICKUP_POINT_REQUIRED`; not a string → `invalid`; too long or not
 *   returned by the search → `PICKUP_POINT_INVALID` (all on `pickupPointId`);
 * - the search's `INVALID_POSTAL_CODE` → on `pickupPostalCode` (or `fallbackPostalCodePath`),
 *   its other validation codes (`PICKUP_NOT_AVAILABLE`) → on `shipping`;
 * - a failed search (`PICKUP_SEARCH_FAILED`, a carrier error) is rethrown as is.
 */
export const findPickupPoint = async <P extends PickupPointInput>(
  findPoint: (postalCode: string, id: string) => Promise<P | null>,
  input: PickupSelection,
  fallbackPostalCode: string,
  fallbackPostalCodePath: string
): Promise<P> => {
  const refuse = (path: string, code: string) =>
    new EcommerceValidationError('Invalid pickup point', [{ path, code }]);
  const rawId = input?.pickupPointId;
  if (rawId !== undefined && rawId !== null && typeof rawId !== 'string') {
    throw refuse('pickupPointId', 'invalid');
  }
  const id = cleanText(rawId);
  if (!id) throw refuse('pickupPointId', 'PICKUP_POINT_REQUIRED');
  if (id.length > MAX_PICKUP_POINT_ID_LENGTH) throw refuse('pickupPointId', 'PICKUP_POINT_INVALID');
  const rawCode = input?.pickupPostalCode;
  if (rawCode !== undefined && rawCode !== null && typeof rawCode !== 'string') {
    throw refuse('pickupPostalCode', 'invalid');
  }
  const pickupPostalCode = cleanText(rawCode);
  const postalCodePath = pickupPostalCode ? 'pickupPostalCode' : fallbackPostalCodePath;
  let point: P | null;
  try {
    point = await findPoint(pickupPostalCode || fallbackPostalCode, id);
  } catch (err) {
    // The search's own paths (`postalCode`, `country`) are moved to the request's.
    if (err instanceof EcommerceValidationError) {
      throw new EcommerceValidationError(
        err.message,
        err.errors.map((e) =>
          e.code === 'INVALID_POSTAL_CODE'
            ? { path: postalCodePath, code: e.code }
            : { path: 'shipping', code: e.code }
        )
      );
    }
    throw err; // PICKUP_SEARCH_FAILED (EcommerceCarrierError)
  }
  if (!point) throw refuse('pickupPointId', 'PICKUP_POINT_INVALID');
  return point;
};

/**
 * Confirms the CTT point `input` names (Ruling 11) against the module's local copy, as offered
 * (configured types, not on vacation, integration present): no call to CTT. The id rules and
 * codes are `findPickupPoint`'s; `pickupPostalCode` plays no part (a point is found by its id).
 * The point comes back with `kind: 'CTT'`, so a stored CTT point is never taken for a DPD one.
 */
export const findCttPickupPoint = async (
  ctt: { findPoint(id: string, opts?: { offered?: boolean }): Promise<PickupPointInput | null> },
  input: PickupSelection | null | undefined
): Promise<PickupPointInput> => {
  const point = await findPickupPoint(
    async (_postalCode, id) => ctt.findPoint(id, { offered: true }),
    { pickupPointId: input?.pickupPointId },
    '',
    'pickupPostalCode'
  );
  return { ...point, kind: 'CTT' };
};
