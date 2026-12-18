/**
 * Normalised delivery states (spec 8.2, Ruling 13). Generic: any carrier adapter may set
 * `CarrierTrackingEvent.status` to one of them; the shipment keeps the latest as `deliveryState`.
 * `deliveryStatus` (IN_TRANSIT / DELIVERED) stays the delivery confirmation; `RETURNED` never
 * marks a shipment delivered. Pure.
 */
export const DELIVERY_STATES = [
  'PRE_ADVISED',
  'IN_TRANSIT',
  'ON_HOLD',
  'OUT_FOR_DELIVERY',
  'AVAILABLE_FOR_PICKUP',
  'FAILED_ATTEMPT',
  'DELIVERED',
  'RETURNED',
] as const;

export type DeliveryState = (typeof DELIVERY_STATES)[number];

export const isDeliveryState = (v: unknown): v is DeliveryState =>
  typeof v === 'string' && (DELIVERY_STATES as readonly string[]).includes(v);

/**
 * States that tell the customer (`SHIPMENT_STATUS_CHANGED`, spec 9), once per shipment and state:
 * IN_TRANSIT therefore only the first time. DELIVERED keeps its own e-mail.
 */
export const NOTIFIED_DELIVERY_STATES: readonly DeliveryState[] = [
  'IN_TRANSIT',
  'OUT_FOR_DELIVERY',
  'AVAILABLE_FOR_PICKUP',
  'FAILED_ATTEMPT',
  'ON_HOLD',
  'RETURNED',
];

export const notifiesDeliveryState = (s: DeliveryState): boolean => NOTIFIED_DELIVERY_STATES.includes(s);

/** The shipment-event dedup key of a notified state (one per shipment and state). */
export const deliveryStateKey = (shipmentId: number, state: DeliveryState): string =>
  `shp:${shipmentId}:state:${state}`;

/**
 * The latest event (by `occurredAt`, ISO) carrying a known state; on equal times the later one in
 * the list (carriers list events in their own order). Null when none has a state.
 */
export function latestDeliveryState<T extends { status?: unknown; occurredAt: string }>(
  events: readonly T[]
): (T & { status: DeliveryState }) | null {
  let best: (T & { status: DeliveryState }) | null = null;
  for (const e of events) {
    if (!isDeliveryState(e.status)) continue;
    if (!best || e.occurredAt >= best.occurredAt) best = e as T & { status: DeliveryState };
  }
  return best;
}
