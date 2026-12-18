import type { Core } from '@strapi/strapi';
import { PLUGIN_ID } from '../../../config';
import { EcommerceAccountError, EcommerceValidationError } from '../../../services/modules/ecommerce/errors';
import { handleDomainError as handleSharedDomainError } from './errors';
import { MAX_KEY, asObject, fail, optionalString, promotionFields, requiredString } from './validation';

const EcommerceOrderController = ({ strapi }: { strapi: Core.Strapi }) => {
  const orders = (): any => strapi.plugin(PLUGIN_ID).service('EcommerceOrderService');
  const payments = (): any => strapi.plugin(PLUGIN_ID).service('EcommercePaymentService');
  const promotions = (): any => strapi.plugin(PLUGIN_ID).service('EcommercePromotionService');
  const pickup = (): any => strapi.plugin(PLUGIN_ID).service('EcommercePickupPointService');
  const cttPickup = (): any => strapi.plugin(PLUGIN_ID).service('EcommerceCttPickupPointService');
  const methodSuggestions = (): any =>
    strapi.plugin(PLUGIN_ID).service('EcommercePaymentMethodSuggestionService');
  const actorOf = (ctx: any): string => `user:${ctx.state?.user?.id}`;
  const body = (ctx: any) => ctx.request?.body ?? {};
  const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

  const handleDomainError = (ctx: any, err: unknown, withCode = false) => {
    // A blocked customer's e-mail is a validation problem of the order form (Task 7's guard).
    if (err instanceof EcommerceAccountError && err.code === 'CUSTOMER_BLOCKED') {
      err = new EcommerceValidationError('Invalid order', [{ path: 'customer.email', code: 'customer_blocked' }]);
    }
    return handleSharedDomainError(ctx, err, {
      invalid: 'Invalid order',
      notFound: 'Order not found',
      withCode,
    });
  };

  /** `withCode`: validation errors also carry the first code as `details.code`. */
  const respond = async (
    ctx: any,
    fn: () => Promise<unknown>,
    status?: number,
    withCode = false
  ) => {
    try {
      const result = await fn();
      if (status) ctx.status = status;
      ctx.body = result;
    } catch (err) {
      return handleDomainError(ctx, err, withCode);
    }
  };

  /** Validates `:id` (NaN → 400) before running `fn`. */
  const withId = (
    ctx: any,
    fn: (id: number) => Promise<unknown>,
    status?: number,
    withCode = false
  ) => {
    const id = Number(ctx.params?.id);
    if (!Number.isInteger(id) || id < 1) return ctx.badRequest('Invalid id');
    return respond(ctx, () => fn(id), status, withCode);
  };

  return {
    /** Reuses the products locales endpoint so both serve the same payload. */
    getLocales: (ctx: any) => {
      const products: any = strapi.plugin(PLUGIN_ID).controller('EcommerceProductController');
      return products.getLocales(ctx);
    },

    async list(ctx: any) {
      const { page, search, orderStatus, paymentStatus, fulfillmentStatus } = ctx.query || {};
      return respond(ctx, () =>
        orders().list({
          page: Number(page) || 1,
          search: str(search),
          orderStatus: str(orderStatus),
          paymentStatus: str(paymentStatus),
          fulfillmentStatus: str(fulfillmentStatus),
        })
      );
    },

    get: (ctx: any) => withId(ctx, (id) => orders().get(id)),

    async create(ctx: any) {
      const input = body(ctx);
      if (typeof input.idempotencyKey !== 'string' || !input.idempotencyKey.trim()) {
        return ctx.badRequest('idempotencyKey is required');
      }
      return respond(
        ctx,
        () => {
          // promotionCodes / expectedTotal / giftChoices are checked here, the rest by the service.
          const promo = promotionFields('Invalid order', asObject(input));
          // Store credit at creation is storefront-only: the admin adds it as a payment.
          const { storeCreditCode: _storefrontOnly, ...admin } = input;
          return orders().create({ ...admin, ...promo }, { actor: actorOf(ctx), source: 'admin' });
        },
        201,
        true
      );
    },

    /** Prices a cart with promotions and gifts. Writes nothing: no reservation, no stock. */
    quote: (ctx: any) =>
      respond(
        ctx,
        () => {
          const input = body(ctx);
          const promo = promotionFields('Invalid order', asObject(input));
          // Admin only: manual discounts (spec 4.1), promotionIds and shippingLines (Create order).
          return orders().quote({ ...input, ...promo }, { manualDiscounts: true, admin: true });
        },
        undefined,
        true
      ),

    /**
     * POST /orders/applicable-promotions: the automatic promotions a cart gets (Create order's
     * Apply discount), with their amounts. Writes nothing.
     */
    applicablePromotions: (ctx: any) =>
      respond(
        ctx,
        () => {
          const input = body(ctx);
          const promo = promotionFields('Invalid order', asObject(input));
          return orders().applicablePromotions({ ...input, ...promo });
        },
        undefined,
        true
      ),

    /** GET /promotion-codes/search?q=: running promotion codes matching `q` (no customer data). */
    promotionCodeSearch: (ctx: any) => {
      const { q } = ctx.query || {};
      return respond(ctx, () => promotions().searchCodes(str(q) ?? ''));
    },

    shippingQuote: (ctx: any) => {
      const { country, postalCode, lines, locale, subtotal } = body(ctx);
      // Admin only: gift lines and the order quote's subtotal (Create order).
      return respond(ctx, () =>
        orders().quoteForLines({ country, postalCode, lines, locale, subtotal }, { fromQuote: true })
      );
    },

    variantSearch: (ctx: any) => {
      const { q, locale } = ctx.query || {};
      return respond(ctx, () => orders().searchVariants(str(q) ?? '', str(locale)));
    },

    /** GET /pickup-points?postalCode=: DPD pickup points near a PT postal code → `{ points }`. */
    pickupPoints: (ctx: any) => {
      const { postalCode } = ctx.query || {};
      return respond(
        ctx,
        async () => ({ points: await pickup().search({ postalCode: str(postalCode) ?? '' }) }),
        undefined,
        true
      );
    },

    /** GET /ctt/pickup-points?postalCode=: CTT points from the module's copy → `{ points }` (spec 5.3). */
    cttPickupPoints: (ctx: any) => {
      const { postalCode } = ctx.query || {};
      return respond(
        ctx,
        async () => ({ points: await cttPickup().search({ postalCode: str(postalCode) ?? '' }) }),
        undefined,
        true
      );
    },

    addPayment: (ctx: any) =>
      withId(
        ctx,
        (id) => {
          const { amount, reference, methodLabel, idempotencyKey } = body(ctx);
          // Required: it is the payment method on the invoice (Moloni).
          requiredString('Invalid payment', 'methodLabel', methodLabel, 255);
          return payments().addManualPayment(
            id,
            { amount, reference, methodLabel, idempotencyKey },
            actorOf(ctx)
          );
        },
        201
      ),

    sendPaymentInstructions: (ctx: any) =>
      withId(ctx, (id) => {
        const msg = 'Invalid payment instructions';
        const b = asObject(body(ctx));
        if (b.mode === 'STRIPE') {
          return payments().sendPaymentInstructions(id, { mode: 'STRIPE' }, actorOf(ctx));
        }
        if (b.mode !== 'MANUAL') return fail(msg, 'mode', 'invalid');
        const instructions = requiredString(msg, 'instructions', b.instructions, 5000);
        const methodLabel = optionalString(msg, 'methodLabel', b.methodLabel);
        return payments().sendPaymentInstructions(
          id,
          { mode: 'MANUAL', instructions, ...(methodLabel ? { methodLabel } : {}) },
          actorOf(ctx)
        );
      }, undefined, true),

    addStoreCreditPayment: (ctx: any) =>
      withId(
        ctx,
        (id) => {
          const msg = 'Invalid payment';
          const b = asObject(body(ctx));
          return payments().addStoreCreditPayment(
            id,
            {
              code: requiredString(msg, 'code', b.code, 64),
              idempotencyKey: requiredString(msg, 'idempotencyKey', b.idempotencyKey, MAX_KEY),
            },
            actorOf(ctx)
          );
        },
        201,
        true
      ),

    /** GET /payment-methods/suggestions → `{ names }`: manual method texts for Add payment. */
    paymentMethodSuggestions: (ctx: any) => respond(ctx, () => methodSuggestions().list()),

    /** DELETE /payment-methods/suggestions/:key: hides that method (idempotent). */
    removePaymentMethodSuggestion: (ctx: any) => {
      const key = str(ctx.params?.key);
      if (!key || !key.trim()) return ctx.badRequest('Invalid key');
      return respond(ctx, () => methodSuggestions().remove(key));
    },

    cancel: (ctx: any) => withId(ctx, (id) => orders().cancel(id, actorOf(ctx))),
    archive: (ctx: any) => withId(ctx, (id) => orders().archive(id, actorOf(ctx))),
  };
};

export default EcommerceOrderController;
