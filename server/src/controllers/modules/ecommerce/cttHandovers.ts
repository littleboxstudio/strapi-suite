import type { Core } from '@strapi/strapi';
import { PLUGIN_ID } from '../../../config';
import { MAX_HANDOVER_SHIPMENTS } from '../../../services/modules/ecommerce/cttHandovers';
import { handleDomainError } from './errors';
import { sendPdf } from './pdf';
import { asObject, fail, optionalString, toInt } from './validation';

const MSG = 'Invalid handover';
/** Admin UI locale codes (`pt`, `en`, `pt-BR`, …). */
const MAX_LOCALE = 16;
const LABELS = { invalid: MSG, notFound: 'Handover not found', withCode: true };

/**
 * "Expedição CTT" (spec 7.3): the pending CTT shipments, closing them at a CTT store, scheduling a
 * pickup, the previous handovers and their certificates. The service refuses everything but
 * `status` while the CTT Expresso integration is off (`CARRIER_NOT_CONFIGURED`).
 */
const EcommerceCttHandoverController = ({ strapi }: { strapi: Core.Strapi }) => {
  const handovers = (): any => strapi.plugin(PLUGIN_ID).service('EcommerceCttHandoverService');
  const actorOf = (ctx: any): string => `user:${ctx.state?.user?.id}`;

  const run = async (ctx: any, fn: () => Promise<unknown>) => {
    try {
      ctx.body = await fn();
    } catch (err) {
      return handleDomainError(ctx, err, LABELS);
    }
  };

  const withId = (ctx: any, fn: (id: number) => Promise<unknown>) => {
    const id = toInt(ctx.params?.id);
    if (!Number.isInteger(id) || id < 1) return ctx.badRequest('Invalid id');
    return run(ctx, () => fn(id));
  };

  /** `shipmentIds`: 1–500 positive integers. */
  const shipmentIdsOf = (v: unknown): number[] => {
    if (!Array.isArray(v) || v.length < 1) return fail(MSG, 'shipmentIds', 'required');
    if (v.length > MAX_HANDOVER_SHIPMENTS) return fail(MSG, 'shipmentIds', 'too_long');
    return v.map((id, i) =>
      typeof id === 'number' && Number.isInteger(id) && id > 0 ? id : fail(MSG, `shipmentIds.${i}`, 'invalid')
    );
  };

  /** The pickup form; the service checks the values (date, period, sizes). */
  const pickupOf = (b: Record<string, unknown>) => ({
    date: optionalString(MSG, 'date', b.date, 10) ?? '',
    period: optionalString(MSG, 'period', b.period, 10) ?? '',
    contactName: optionalString(MSG, 'contactName', b.contactName, 60) ?? '',
    phone: optionalString(MSG, 'phone', b.phone, 20) ?? '',
    email: optionalString(MSG, 'email', b.email, 200) ?? '',
    heightCm: b.heightCm,
    lengthCm: b.lengthCm,
    widthCm: b.widthCm,
  });

  return {
    /** GET /status → `{ active }`: whether the page is offered (the admin menu asks it). */
    status: (ctx: any) => run(ctx, async () => ({ active: !!(await handovers().isActive()) })),

    /** GET /pending?locale= → `{ shipments, contact }`. */
    pending: (ctx: any) =>
      run(ctx, () => {
        const raw = ctx.query?.locale;
        const locale = typeof raw === 'string' && raw.trim() && raw.length <= MAX_LOCALE ? raw.trim() : undefined;
        return handovers().listPending(locale);
      }),

    /** GET /?page=&pageSize= → previous handovers, newest first. */
    list: (ctx: any) =>
      run(ctx, () =>
        handovers().list({
          page: toInt(String(ctx.query?.page ?? '1')) || 1,
          pageSize: toInt(String(ctx.query?.pageSize ?? '20')) || 20,
        })
      ),

    /** POST /close `{ shipmentIds }`: CloseShipment, for a drop-off at a CTT store. */
    close: (ctx: any) =>
      run(ctx, async () => {
        const b = asObject(ctx.request?.body);
        return handovers().closeAtStore(shipmentIdsOf(b.shipmentIds), actorOf(ctx));
      }),

    /** POST /pickup `{ shipmentIds, date, period, contactName, phone, email, heightCm, lengthCm, widthCm }`. */
    pickup: (ctx: any) =>
      run(ctx, async () => {
        const b = asObject(ctx.request?.body);
        return handovers().requestPickup(shipmentIdsOf(b.shipmentIds), pickupOf(b), actorOf(ctx));
      }),

    /** GET /unresolved → handovers to resolve (UNCERTAIN, stale IN_PROGRESS). */
    unresolved: (ctx: any) => run(ctx, () => handovers().listUnresolved()),

    /** POST /:id/confirm: the admin saw it closed on the CTT portal → DONE. */
    confirm: (ctx: any) => withId(ctx, (id) => handovers().confirm(id, actorOf(ctx))),

    /** POST /:id/release: nothing was closed at CTT → the shipments are pending again. */
    release: (ctx: any) => withId(ctx, (id) => handovers().release(id, actorOf(ctx))),

    /**
     * GET /:id/certificate?document= → a certificate PDF of the handover (private, not cached): the
     * given document (one of its `certificateIds`), else the first.
     */
    certificate: async (ctx: any) => {
      const id = toInt(ctx.params?.id);
      if (!Number.isInteger(id) || id < 1) return ctx.badRequest('Invalid id');
      const raw = ctx.query?.document;
      const documentId = raw === undefined || raw === '' ? undefined : toInt(String(raw));
      if (documentId !== undefined && (!Number.isInteger(documentId) || documentId < 1)) {
        return ctx.badRequest('Invalid document');
      }
      try {
        sendPdf(ctx, await handovers().certificate(id, documentId));
      } catch (err) {
        return handleDomainError(ctx, err, LABELS);
      }
    },
  };
};

export default EcommerceCttHandoverController;
