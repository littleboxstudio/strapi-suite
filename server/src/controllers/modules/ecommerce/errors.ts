import {
  EcommerceBillingError,
  EcommerceCarrierError,
  EcommerceEmailError,
  EcommerceNotFoundError,
  EcommercePaymentError,
  EcommerceSecretError,
  EcommerceValidationError,
} from '../../../services/modules/ecommerce/errors';

/** Validation codes that mean "the request clashes with current state": HTTP 409. */
export const CONFLICT_CODES = [
  'IDEMPOTENCY_KEY_CONFLICT',
  'STORE_CREDIT_CONFLICT',
  'QUANTITY_EXCEEDS_PENDING',
  'QUANTITY_EXCEEDS_RETURNABLE',
  'ALREADY_DELIVERED',
  'PAYMENT_NOT_INVOICEABLE',
  'SHIPMENT_PENDING',
  'SHIPMENT_UNCERTAIN',
  'SHIPMENT_HAS_RETURNS',
  'ORDER_CHANGED',
  'SHIPMENT_STATE_CHANGED',
  'PROMOTION_UNAVAILABLE',
  'STORE_CREDIT_INSUFFICIENT',
  'TOTAL_CHANGED',
  'PROMOTION_IN_USE',
  'PROMOTION_VERSION_CONFLICT',
  'COUNTRY_IN_USE',
  'ZONE_IN_USE',
  'STOREFRONT_TOKEN_EXISTS',
  'PRODUCT_IN_ORDERS',
  'IMAGES_CHANGED',
  'SHIPPING_METHOD_IN_ORDERS',
  'OPERATION_ID_CONFLICT',
  'ORDER_NOT_EDITABLE',
  'ORDER_HAS_SHIPMENTS',
  'REVIEW_FLAG_NOT_DISMISSABLE',
  'PROMOTIONS_NOT_COMBINABLE',
  'PROMOTION_GIFT_SHIPPED',
  'DISCOUNT_NOT_REMOVABLE',
  'PROMOTION_INVOICED',
  'PROMOTION_SHIPPED',
  'INVOICE_EXCESS_UNRESOLVED',
  'QUANTITY_EXCEEDS_UNINVOICED',
  'SHIPPING_LINE_NOT_INVOICEABLE',
  'LINE_ALREADY_INVOICED',
  'DISCOUNT_NOT_INVOICEABLE',
  'QUANTITY_EXCEEDS_CREDITABLE',
  'SHIPPING_NOT_CREDITABLE',
  'CREDIT_NOTE_IN_PROGRESS',
  'REFUND_CREDITED_INVOICE',
  // Refunds of invoiced value (plan 15)
  'REFUND_HAS_CREDIT_NOTE',
  'REFUND_NOT_CREDITABLE',
  'CREDIT_TOTAL_DIFFERS',
  'CREDIT_EXCEEDS_INVOICE',
  'REFUND_NOT_REMOVABLE',
  'STORE_CREDIT_USED',
  'UNITS_REFUND_CREDITED',
  // INVOICED refunds built from invoiced elements (plan 15, Task 7)
  'REFUND_AMOUNT_DIFFERS',
  'REFUND_ITEMS_INVALID',
  'REFUND_ELEMENTS_UNAVAILABLE',
  // Product organization: categories, tags
  'CATEGORY_HAS_CHILDREN',
  'IN_USE_BY_COLLECTIONS',
  'NAME_TAKEN',
  'CATEGORY_CYCLE',
  'CATEGORY_TOO_DEEP',
  // Collections
  'COLLECTION_IS_AUTOMATED',
];

/**
 * Maps e-commerce domain errors to HTTP responses; rethrows anything else.
 * Messages never include secrets or provider responses.
 */
export const handleDomainError = (
  ctx: any,
  err: unknown,
  labels: { invalid: string; notFound: string; withCode?: boolean }
) => {
  if (err instanceof EcommerceValidationError) {
    const codes = err.errors
      .map((e) => (e && typeof (e as any).code === 'string' ? ((e as any).code as string) : undefined))
      .filter((c): c is string => !!c);
    const conflict = codes.find((c) => CONFLICT_CODES.includes(c));
    const code = conflict ?? codes[0];
    if (conflict) {
      ctx.status = 409;
      ctx.body = {
        data: null,
        error: {
          status: 409,
          name: 'ConflictError',
          message: labels.invalid,
          details: { code: conflict, errors: err.errors },
        },
      };
      return;
    }
    return ctx.badRequest(
      labels.invalid,
      labels.withCode && code ? { code, errors: err.errors } : { errors: err.errors }
    );
  }
  if (err instanceof EcommerceCarrierError) {
    // `details`: what the admin needs to fix it (CTT's error messages, the products without
    // customs data). Never credentials or XML.
    const details = Array.isArray(err.details) && err.details.length ? { details: err.details } : {};
    return ctx.badRequest(err.message, { code: err.code, ...details });
  }
  if (err instanceof EcommercePaymentError || err instanceof EcommerceBillingError) {
    return ctx.badRequest(err.message, { code: err.code });
  }
  if (err instanceof EcommerceNotFoundError) {
    return ctx.notFound(labels.notFound);
  }
  if (err instanceof EcommerceSecretError || err instanceof EcommerceEmailError) {
    return ctx.badRequest(err.message, { code: err.code });
  }
  throw err;
};
