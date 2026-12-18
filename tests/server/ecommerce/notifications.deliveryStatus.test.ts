import { describe, it, expect, vi, beforeEach } from 'vitest';

const resend = vi.hoisted(() => ({ sendWithResend: vi.fn() }));
vi.mock('../../../server/src/services/modules/ecommerce/providers/email/resendSender', async (importOriginal) => {
  const actual: any = await importOriginal();
  return { ...actual, sendWithResend: resend.sendWithResend };
});

import { __resetEventHandlersForTests } from '../../../server/src/services/modules/ecommerce/events';
import { UIDS, setupCommerce, type Commerce } from './helpers/commerceSetup';
import { toShippingCountries } from './helpers/shippingCountries';
import { buildTemplateData, templateForEvent } from '../../../server/src/services/modules/ecommerce/notificationData';
import { renderTemplate, validateTemplate } from '../../../server/src/services/modules/ecommerce/email/templateEngine';
import { DEFAULT_TEMPLATES, defaultTemplate } from '../../../server/src/services/modules/ecommerce/email/defaults';
import { getSampleData, EMAIL_TEMPLATE_TYPES } from '../../../server/src/services/modules/ecommerce/email/catalog';
import { deliveryStateText } from '../../../server/src/services/modules/ecommerce/email/deliveryStateTexts';
import { NOTIFIED_DELIVERY_STATES } from '../../../server/src/services/modules/ecommerce/domain/deliveryStates';

beforeEach(() => {
  __resetEventHandlersForTests();
  resend.sendWithResend.mockReset();
  resend.sendWithResend.mockResolvedValue({ id: 'msg_1' });
});

const actor = 'user:1';
const address = {
  firstName: 'Ana',
  lastName: 'Silva',
  line1: 'Rua A 1',
  postalCode: '1000-001',
  city: 'Lisboa',
  country: 'PT',
  nif: '123456789',
};

function setup() {
  const c = setupCommerce({ resendActive: true });
  c.bus.subscribe('*', (e) => c.notifications.handle(e));
  c.services.EcommerceSettingsService.getStoreSettings = async () => ({
    shippingCountries: toShippingCountries(['PT']),
    storefrontUrl: 'https://shop.example/',
    timezone: 'Europe/Lisbon',
  });
  c.tables[UIDS.variant].find((v) => v.id === 10).stock = 50;
  return { c, ships: c.services.EcommerceShipmentService };
}

const shipped = async (c: Commerce, ships: any, locale: string) => {
  const order = await c.orders.create(
    {
      customer: { firstName: 'Ana', lastName: 'Silva', email: 'ana@example.pt' },
      shippingAddress: address,
      billingAddress: address,
      locale,
      lines: [{ variantId: 10, quantity: 1 }],
      shipping: { providerId: 'manual', serviceId: 'express' },
    },
    { actor, source: 'admin' }
  );
  await c.payments.addManualPayment(order.id, { amount: 2500, idempotencyKey: `pay-${order.id}` }, actor);
  const lineId = c.tables[UIDS.orderLine].find((l) => l.order === order.id).id as number;
  const s = await ships.create(
    order.id,
    {
      lines: [{ orderLineId: lineId, quantity: 1 }],
      method: { mode: 'MANUAL', carrierName: 'Carrier X', trackingCode: 'TRK-1', trackingUrl: 'https://track.example/TRK-1' },
      notifyCustomer: true,
      idempotencyKey: 's1',
    },
    actor
  );
  resend.sendWithResend.mockClear();
  c.tables[UIDS.notification].length = 0;
  return { orderId: order.id as number, shipmentId: s.id as number };
};

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const ev = (code: string, status: string, min: number, extra: Record<string, unknown> = {}) => ({
  code,
  description: code,
  occurredAt: ago(min),
  delivered: false,
  status,
  ...extra,
});

const notifs = (c: Commerce) => c.tables[UIDS.notification];

describe('deliveryStateText', () => {
  it('has a title and a description for every notified state in en and pt', () => {
    for (const s of NOTIFIED_DELIVERY_STATES) {
      for (const locale of ['en', 'pt']) {
        const t = deliveryStateText(s, locale, null);
        expect(t.title, `${s}:${locale}`).toBeTruthy();
        expect(t.description, `${s}:${locale}`).toBeTruthy();
      }
    }
    expect(deliveryStateText('OUT_FOR_DELIVERY', 'pt-PT', null).title).toBe('Em distribuição');
    expect(deliveryStateText('OUT_FOR_DELIVERY', 'en', null).title).toBe('Out for delivery');
    expect(deliveryStateText('OUT_FOR_DELIVERY', 'fr', null).title).toBe('Out for delivery');
  });

  it('appends the reason in Portuguese only (carrier reasons are Portuguese text)', () => {
    expect(deliveryStateText('FAILED_ATTEMPT', 'pt', 'Ausente').description).toMatch(/Motivo: Ausente\.$/);
    expect(deliveryStateText('FAILED_ATTEMPT', 'en', 'Ausente').description).not.toContain('Ausente');
    expect(deliveryStateText('ON_HOLD', 'pt', '  ').description).not.toContain('Motivo');
  });

  it('carries no carrier wording', () => {
    for (const s of NOTIFIED_DELIVERY_STATES) {
      for (const locale of ['en', 'pt']) {
        const { title, description } = deliveryStateText(s, locale, null);
        expect(`${title} ${description}`).not.toMatch(/CTT|DPD/);
      }
    }
  });
});

describe('templateForEvent: SHIPMENT_STATUS_CHANGED', () => {
  const e = (status: string) => ({ type: 'SHIPMENT_STATUS_CHANGED' as const, payload: { shipmentId: 1, status, reason: null } });
  it('maps every notified state to DELIVERY_STATUS_UPDATED and never DELIVERED or an unknown state', () => {
    for (const s of NOTIFIED_DELIVERY_STATES) expect(templateForEvent(e(s))).toBe('DELIVERY_STATUS_UPDATED');
    expect(templateForEvent(e('DELIVERED'))).toBeNull();
    expect(templateForEvent(e('PRE_ADVISED'))).toBeNull();
    expect(templateForEvent(e('BOGUS'))).toBeNull();
  });
});

describe('DELIVERY_STATUS_UPDATED e-mail', () => {
  it('OUT_FOR_DELIVERY in pt: statusTitle "Em distribuição" and the pt subject', async () => {
    const { c, ships } = setup();
    const { orderId, shipmentId } = await shipped(c, ships, 'pt');
    await ships.applyTrackingEvents(shipmentId, [ev('EMZ', 'OUT_FOR_DELIVERY', 10)]);

    expect(notifs(c)).toHaveLength(1);
    const [row] = notifs(c);
    expect(row).toMatchObject({ order: orderId, type: 'DELIVERY_STATUS_UPDATED', status: 'SENT', locale: 'pt' });
    expect(row.payload.delivery.statusTitle).toBe('Em distribuição');
    expect(row.payload.delivery.statusDescription).toBeTruthy();
    expect(row.payload.shipment).toMatchObject({
      carrier: 'Carrier X',
      trackingCode: 'TRK-1',
      trackingUrl: 'https://track.example/TRK-1',
    });
    expect(row.payload.shipment.items).toHaveLength(1);
    expect(resend.sendWithResend).toHaveBeenCalledTimes(1);

    const tpl = defaultTemplate('DELIVERY_STATUS_UPDATED', 'pt');
    const subject = renderTemplate(tpl.subject, row.payload);
    expect(subject).toContain('Em distribuição');
    expect(subject).toContain(String(row.payload.order.reference));
    const html = renderTemplate(tpl.html, row.payload);
    expect(html).toContain('Em distribuição');
    expect(html).toContain('TRK-1');
  });

  it('FAILED_ATTEMPT with a reason: the description contains it', async () => {
    const { c, ships } = setup();
    const { shipmentId } = await shipped(c, ships, 'pt');
    await ships.applyTrackingEvents(shipmentId, [ev('EMH', 'FAILED_ATTEMPT', 10, { reasonCode: '11', reason: 'Ausente' })]);
    const [row] = notifs(c);
    expect(row.type).toBe('DELIVERY_STATUS_UPDATED');
    expect(row.payload.delivery.statusDescription).toContain('Ausente');
  });

  it('the same state twice sends one e-mail', async () => {
    const { c, ships } = setup();
    const { shipmentId } = await shipped(c, ships, 'en');
    await ships.applyTrackingEvents(shipmentId, [ev('EMZ', 'OUT_FOR_DELIVERY', 30)]);
    await ships.applyTrackingEvents(shipmentId, [ev('EMZ', 'OUT_FOR_DELIVERY', 30), ev('EMZ', 'OUT_FOR_DELIVERY', 10)]);
    expect(notifs(c).filter((n) => n.type === 'DELIVERY_STATUS_UPDATED')).toHaveLength(1);
    expect(notifs(c)[0].payload.delivery.statusTitle).toBe('Out for delivery');
  });

  it.each(['ARCHIVED', 'CANCELLED'])('an %s order gets no e-mail', async (status) => {
    const { c, ships } = setup();
    const { orderId, shipmentId } = await shipped(c, ships, 'pt');
    c.tables[UIDS.order].find((o) => o.id === orderId).orderStatus = status;
    await ships.applyTrackingEvents(shipmentId, [ev('EMZ', 'OUT_FOR_DELIVERY', 10)]);
    // The state change itself is still recorded and announced; only the e-mail is held back.
    expect(c.events.filter((e) => e.type === 'SHIPMENT_STATUS_CHANGED')).toHaveLength(1);
    expect(resend.sendWithResend).not.toHaveBeenCalled();
    expect(notifs(c)).toHaveLength(1);
    expect(notifs(c)[0]).toMatchObject({ type: 'DELIVERY_STATUS_UPDATED', status: 'SKIPPED', error: 'ORDER_NOT_OPEN' });
  });
});

describe('DELIVERY_STATUS_UPDATED defaults', () => {
  it('is a catalog type with en and pt defaults that validate and render the sample', () => {
    expect(EMAIL_TEMPLATE_TYPES).toContain('DELIVERY_STATUS_UPDATED');
    const data = getSampleData('DELIVERY_STATUS_UPDATED');
    const pt = defaultTemplate('DELIVERY_STATUS_UPDATED', 'pt');
    expect(pt).not.toBe(DEFAULT_TEMPLATES.DELIVERY_STATUS_UPDATED);
    for (const t of [DEFAULT_TEMPLATES.DELIVERY_STATUS_UPDATED, pt]) {
      expect(validateTemplate('DELIVERY_STATUS_UPDATED', t.subject, t.html)).toEqual([]);
      expect(renderTemplate(t.subject, data)).not.toContain('{{');
      const html = renderTemplate(t.html, data);
      expect(html).not.toContain('{{');
      expect(html).not.toMatch(/\/admin|\/api\/|littlebox-strapi-suite/);
      // Carrier-agnostic: no carrier named in the template itself.
      expect(`${t.subject}${t.html}`).not.toMatch(/CTT|DPD/);
    }
  });

  it('buildTemplateData fills the description from the payload state and reason', () => {
    const data = buildTemplateData('DELIVERY_STATUS_UPDATED', {
      order: { reference: 1042, locale: 'en', createdAt: '2026-11-11T10:00:00.000Z', customer: {} } as any,
      store: { timezone: 'Europe/Lisbon' } as any,
      event: { id: 'e', type: 'SHIPMENT_STATUS_CHANGED', occurredAt: '', payload: { shipmentId: 1, status: 'AVAILABLE_FOR_PICKUP', reason: null } },
      extra: { shipment: { id: 1, carrierName: 'X', trackingCode: 'T', trackingUrl: '', items: { lines: [] } } },
    });
    const text = deliveryStateText('AVAILABLE_FOR_PICKUP', 'en', null);
    expect(data.delivery).toEqual({ statusTitle: text.title, statusDescription: text.description });
    expect(data.shipment).toEqual({ items: [], carrier: 'X', trackingCode: 'T', trackingUrl: '' });
  });
});
