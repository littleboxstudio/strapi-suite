import type { FieldError } from './domain/catalog';

/** A field-level validation problem. `code` is a stable identifier the admin translates. */
export type ValidationIssue = FieldError | { path: string; code: string; detail?: string };

export class EcommerceValidationError extends Error {
  name = 'EcommerceValidationError';

  constructor(
    message: string,
    public errors: ValidationIssue[]
  ) {
    super(message);
  }
}

export class EcommerceNotFoundError extends Error {
  name = 'EcommerceNotFoundError';
}

export class EcommerceSecretError extends Error {
  name = 'EcommerceSecretError';

  constructor(public code: 'ENCRYPTION_KEY_MISSING' | 'SECRET_UNREADABLE') {
    super(code);
  }
}

/** E-mail delivery problem. The message never contains secrets or provider responses. */
export class EcommerceEmailError extends Error {
  name = 'EcommerceEmailError';

  constructor(
    public code: 'EMAIL_NOT_CONFIGURED' | 'EMAIL_SEND_FAILED',
    message: string = code
  ) {
    super(message);
  }
}

/** Payment-provider problem. The message never contains secrets, URLs or provider response bodies. */
export class EcommercePaymentError extends Error {
  name = 'EcommercePaymentError';

  constructor(
    public code:
      | 'STRIPE_NOT_CONFIGURED'
      | 'STRIPE_REQUEST_FAILED'
      | 'STRIPE_UNREACHABLE'
      | 'NOTHING_DUE'
      | 'STOREFRONT_URL_MISSING'
      /** A Stripe payment (e.g. Multibanco) awaits confirmation: no new link meanwhile. */
      | 'PAYMENT_PENDING'
      /** A Stripe session does not match the stored session or payment (id or amount). */
      | 'STRIPE_SESSION_MISMATCH'
      /** Missing/invalid `Stripe-Signature`, or no webhook secret configured. */
      | 'WEBHOOK_SIGNATURE_INVALID'
      /** Correctly signed, but not a Stripe event (no `id`/`type`). */
      | 'WEBHOOK_PAYLOAD_INVALID',
    message: string = code,
    /** Stripe's `error.type` (e.g. `idempotency_error`), never its message. */
    public stripeErrorType?: string,
    /** The HTTP status of Stripe's answer, when Stripe answered. */
    public httpStatus?: number
  ) {
    super(message);
  }
}

/** Carrier problem. The message never contains secrets, URLs or carrier response bodies. */
export class EcommerceCarrierError extends Error {
  name = 'EcommerceCarrierError';

  constructor(
    public code:
      | 'CARRIER_NOT_CONFIGURED'
      | 'NOT_IMPLEMENTED'
      | 'NOT_SUPPORTED'
      | 'CARRIER_REQUEST_FAILED'
      | 'CARRIER_UNREACHABLE'
      | 'TIMEOUT'
      | 'INVALID_QUOTE'
      | 'DPD_AUTH_FAILED'
      | 'DPD_BLOCKED'
      | 'DPD_SHIPMENT_FAILED'
      | 'PICKUP_SEARCH_FAILED'
      | 'PICKUP_POINT_REQUIRED'
      /** CTT Expresso: no answer, HTTP ≠ 200, or `Status=Failure` (CTT's messages in `details`). */
      | 'CTT_REQUEST_FAILED'
      /** CTT point service without the point's address, postal code and city. */
      | 'PICKUP_POINT_INVALID'
      /** A Portuguese address whose postal code is not NNNN-NNN. */
      | 'INVALID_POSTAL_CODE'
      /** Extra-EU shipment with a product without HS code or origin (`details`: `{ productId, name }[]`). */
      | 'CUSTOMS_DATA_MISSING'
      /** A CTT shipment already handed over (closed / picked up) cannot be cancelled. */
      | 'CTT_SHIPMENT_CLOSED'
      /** A CTT pickup with a multi-parcel shipment (`details`: `{ shipmentId, objectCode, lastObjectCode }[]`). */
      | 'CTT_MULTI_PARCEL_PICKUP'
      /** The CTT points copy could not be refreshed (no answer, `Erros`, or 0 points): the old copy stays. */
      | 'CTT_POINTS_SYNC_FAILED'
      /** There is no CTT points copy to search (never synced). */
      | 'PICKUP_POINTS_UNAVAILABLE'
      /** The validation generator refuses a base URL that is not the sandbox (`*.qa.ctt.pt`). */
      | 'CTT_SANDBOX_ONLY',
    message: string = code,
    /** True when the carrier may have processed the request (the outcome is unknown). */
    public uncertain: boolean = false,
    /** Carrier messages for the admin (e.g. CTT's `ErrorsList[].Message`). Never logged. */
    public details?: unknown[]
  ) {
    super(message);
  }
}

/** Billing-provider problem. The message never contains secrets, URLs or provider response bodies. */
export class EcommerceBillingError extends Error {
  name = 'EcommerceBillingError';

  constructor(
    public code:
      | 'BILLING_NOT_CONFIGURED'
      | 'BILLING_PROVIDER_AMBIGUOUS'
      | 'BILLING_AUTH_FAILED'
      | 'BILLING_REQUEST_FAILED'
      | 'BILLING_UNREACHABLE'
      | 'BILLING_CONFIG_MISSING'
      | 'BILLING_TAX_NOT_FOUND'
      | 'BILLING_EXEMPTION_REASON_MISSING'
      | 'BILLING_CURRENCY_UNSUPPORTED'
      | 'NOT_SUPPORTED'
      | 'INVOICE_PDF_UNAVAILABLE',
    message: string = code,
    /** True when the provider may have processed the request (the outcome is unknown). */
    public uncertain: boolean = false
  ) {
    super(message);
  }
}

/** Too many concurrent requests for a costly operation; the caller may retry after `retryAfterSec`. */
export class EcommerceRateLimitError extends Error {
  name = 'EcommerceRateLimitError';

  constructor(public retryAfterSec: number = 1) {
    super('RATE_LIMITED');
  }
}

/** Customer accounts cannot work because the password pepper is not configured. */
export class EcommerceAccountsUnavailableError extends Error {
  name = 'EcommerceAccountsUnavailableError';

  constructor() {
    super('ACCOUNTS_UNAVAILABLE');
  }
}

/** A customer-account flow refused the request; `code` and `status` are the storefront contract. */
export class EcommerceAccountError extends Error {
  name = 'EcommerceAccountError';

  constructor(
    public code:
      | 'INVALID_CREDENTIALS'
      | 'EMAIL_NOT_VERIFIED'
      | 'TOKEN_INVALID'
      | 'EMAIL_IN_USE'
      | 'CUSTOMER_BLOCKED'
      | 'WEAK_PASSWORD'
      | 'ACCOUNTS_DISABLED'
      | 'LOGIN_REQUIRED'
      | 'CUSTOMER_SESSION_INVALID'
      | 'EMAIL_VERIFICATION_REQUIRED',
    public status: number,
    public extra?: Record<string, unknown>
  ) {
    super(code);
  }
}
