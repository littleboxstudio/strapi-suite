import { MAX_MONEY_CENTS, formatAmountInput, formatCents, parseMoneyToCents } from './money';
import type {
  CreateRefundInput,
  FieldError,
  NotificationView,
  RefundLimits,
  RefundMethod,
  RefundPreview,
  RefundScope,
  StoreCredit,
} from '../orderTypes';
import {
  isZeroValueElement,
  refundCreditItems,
  refundElementsFit,
  refundElementsTotal,
  selectionKey,
  type InvoiceLineLookup,
  type RefundCreditSelection,
} from './refundCreditNote';

/** Refund reasons offered by the refund modal (stored as the code; translated on display). */
export const REFUND_REASONS = [
  'CANCELLATION',
  'PRODUCT_REMOVED',
  'QUANTITY_REDUCED',
  'UNAVAILABLE',
  'RETURN',
  'OTHER',
] as const;
export type RefundReason = (typeof REFUND_REASONS)[number];

export const REFUND_METHODS: RefundMethod[] = ['MANUAL_TRANSFER', 'STORE_CREDIT', 'STRIPE'];

/** Mirrors the server limits (references/labels 255, free text 5000). */
export const MAX_SHORT_TEXT = 255;
export const MAX_LONG_TEXT = 5000;
export const STORE_CREDIT_VALIDITY_MONTHS = 12;

const pad = (n: number) => String(n).padStart(2, '0');
const toDateInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** `now` + `months` as a local `YYYY-MM-DD` (clamped to the month's last day: 31 Jan + 1 → 28 Feb). */
export function addMonthsDate(now: Date, months = STORE_CREDIT_VALIDITY_MONTHS): string {
  const target = new Date(now.getFullYear(), now.getMonth() + months, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(now.getDate(), lastDay));
  return toDateInput(target);
}

/** A `YYYY-MM-DD` date input as the ISO instant of the end of that local day; null when invalid. */
export function dateInputToIso(value: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
  const date = new Date(y, mo, d, 23, 59, 59, 999);
  if (date.getFullYear() !== y || date.getMonth() !== mo || date.getDate() !== d) return null;
  return date.toISOString();
}

/** A future expiry date, or the `invalid_date` error. */
function futureDate(value: string, now: Date): string | null {
  const iso = dateInputToIso(value);
  return iso && Date.parse(iso) > now.getTime() ? iso : null;
}

const tooLong = (value: string, max: number) => value.trim().length > max;

// ---------------------------------------------------------------------------
// Refund
// ---------------------------------------------------------------------------

export type RefundForm = {
  /** EXCESS (money paid above the total) or INVOICED (invoiced value, lowers the total). */
  scope: RefundScope;
  /** EXCESS: decimal text in the admin's locale (INVOICED: unused, the amount is Σ `selection`). */
  amount: string;
  /** INVOICED: the units chosen per invoiced element (`selectionKey`); the amount is their value. */
  selection: RefundCreditSelection;
  /** INVOICED (2026-12-17): units chosen per order line no invoice holds (valued by the quote). */
  lines: Record<number, number>;
  /** INVOICED (2026-12-17): the shipping lines not invoiced chosen (whole). */
  shipping: number[];
  reason: RefundReason | '';
  description: string;
  method: RefundMethod;
  /** MANUAL_TRANSFER: transfer reference. */
  reference: string;
  /** STORE_CREDIT: `YYYY-MM-DD`. */
  expiresAt: string;
  /** STORE_CREDIT. */
  conditions: string;
};

export type RefundDraft = Omit<CreateRefundInput, 'idempotencyKey'>;

/**
 * Prefill of a refund opened from another action. Reason RETURN ("Refund now" after a return, the
 * "return to refund" notice): the returned units no refund gives back yet are preselected.
 */
export type RefundInitial = { reason: RefundReason; amount?: number };

/** The chosen units not invoiced, in line order (quantity > 0 only). */
export function chosenLines(form: Pick<RefundForm, 'lines'>): { orderLineId: number; quantity: number }[] {
  return Object.entries(form.lines ?? {})
    .map(([id, quantity]) => ({ orderLineId: Number(id), quantity: Number(quantity) }))
    .filter((l) => l.quantity > 0);
}

/** The chosen shipping lines not invoiced, valued whole as the preview offers them. */
export function chosenShipping(form: Pick<RefundForm, 'shipping'>, preview: RefundPreview) {
  const offered = preview.uninvoicedElements?.shipping ?? [];
  return offered.filter((s) => (form.shipping ?? []).includes(s.shippingLineId));
}

/** Something not invoiced may be refunded (2026-12-17): units of lines no invoice holds or shipping. */
export function hasUninvoicedElements(preview: RefundPreview): boolean {
  const u = preview.uninvoicedElements;
  return !!u && (u.lines.length > 0 || u.shipping.length > 0);
}

/**
 * The returned units no refund gives back yet, chosen: units of lines no invoice holds first, then
 * units of the invoices' elements of that line (in their order), each within what is left.
 */
export function returnedSelection(preview: RefundPreview): Pick<RefundForm, 'selection' | 'lines'> {
  const selection: RefundCreditSelection = {};
  const lines: Record<number, number> = {};
  const removable = new Map((preview.uninvoicedElements?.lines ?? []).map((l) => [l.orderLineId, l.available]));
  const invoices = preview.invoicedElements?.invoices ?? [];
  for (const r of preview.returnedToRefund ?? []) {
    let left = r.quantity;
    const available = removable.get(r.orderLineId) ?? 0;
    if (available > 0) {
      const take = Math.min(left, available);
      lines[r.orderLineId] = (lines[r.orderLineId] ?? 0) + take;
      left -= take;
    }
    for (const invoice of invoices) {
      for (const option of invoice.lines) {
        if (left <= 0) break;
        if (option.kind !== 'ITEM' || option.orderLineId !== r.orderLineId) continue;
        const key = selectionKey(invoice.invoiceId, option.index);
        const take = Math.min(left, option.quantityLeft - (selection[key] ?? 0));
        if (take <= 0) continue;
        selection[key] = (selection[key] ?? 0) + take;
        left -= take;
      }
    }
  }
  return { selection, lines };
}

export const REFUND_SCOPES: RefundScope[] = ['EXCESS', 'INVOICED'];

const NO_LIMITS: RefundLimits = { refundable: 0, moneyRefundable: 0, stripeRefundable: 0 };

/** The limits of `scope` (plan 15); an older server without `limits` only knows EXCESS (top level). */
export function scopeLimits(preview: RefundPreview, scope: RefundScope): RefundLimits {
  const limits = preview.limits?.[scope];
  if (limits) return limits;
  if (scope === 'INVOICED') return NO_LIMITS;
  return {
    refundable: preview.refundable,
    moneyRefundable: preview.moneyRefundable,
    stripeRefundable: preview.stripeRefundable,
  };
}

/** The preview as seen by one scope: its limits in place of the top-level (EXCESS) ones. */
export function previewForScope(preview: RefundPreview, scope: RefundScope): RefundPreview {
  return { ...preview, ...scopeLimits(preview, scope) };
}

/** Promotional gift units (elements valued 0) are left: a units-only INVOICED refund is possible. */
export function unitsOnlyAvailable(preview: RefundPreview): boolean {
  return (preview.invoicedElements?.invoices ?? []).some((i) => i.lines.some(isZeroValueElement));
}

/** The scopes with something to refund, EXCESS first (INVOICED also with gift units only). */
export function refundScopes(preview: RefundPreview): RefundScope[] {
  return REFUND_SCOPES.filter(
    (scope) =>
      scopeLimits(preview, scope).refundable > 0 || (scope === 'INVOICED' && unitsOnlyAvailable(preview))
  );
}

/**
 * An INVOICED selection of gift units only: non-empty, every quantity fits, and its total is 0. It
 * is a units-only refund: no money moves, so the method and money fields do not apply.
 */
export function isUnitsOnlyRefund(form: RefundForm, preview: RefundPreview, lineOf?: InvoiceLineLookup): boolean {
  if (form.scope !== 'INVOICED') return false;
  if (chosenLines(form).length || (form.shipping ?? []).length) return false;
  const elements = preview.invoicedElements?.invoices ?? [];
  const selection = form.selection ?? {};
  return (
    refundCreditItems({ invoices: elements }, selection).length > 0 &&
    refundElementsFit(elements, selection) &&
    refundElementsTotal(elements, selection, lineOf) === 0
  );
}

/** EXCESS when there is an excess, else INVOICED when there is invoiced value (else EXCESS). */
export function defaultRefundScope(preview: RefundPreview): RefundScope {
  return refundScopes(preview)[0] ?? 'EXCESS';
}

/** The default amount of a scope: its maximum, or the hand-off amount capped by it. */
function defaultAmount(p: RefundPreview, initial?: RefundInitial): number {
  if (initial?.amount === undefined) return p.refundable;
  const cap = p.moneyRefundable > 0 ? Math.min(p.moneyRefundable, p.refundable) : p.refundable;
  return Math.max(0, Math.min(initial.amount, cap));
}

/**
 * Another scope chosen: its maximum (or the hand-off amount capped by it); the method stays while
 * the new scope allows it, else the default one.
 */
export function switchRefundScope(
  form: RefundForm,
  preview: RefundPreview,
  scope: RefundScope,
  locale: string,
  initial?: RefundInitial
): RefundForm {
  const p = previewForScope(preview, scope);
  const allowed =
    form.method === 'STORE_CREDIT' ||
    (form.method === 'STRIPE' ? p.hasStripe && p.stripeRefundable > 0 : p.moneyRefundable > 0);
  return {
    ...form,
    scope,
    amount: formatAmountInput(defaultAmount(p, initial), locale),
    method: allowed ? form.method : p.moneyRefundable > 0 ? 'MANUAL_TRANSFER' : 'STORE_CREDIT',
  };
}

/**
 * Defaults: the scope (EXCESS when there is an excess, else INVOICED) and its maximum refundable, a manual transfer (store credit when nothing can go back as
 * money), a store credit valid for 12 months. `initial` sets the reason and an amount, capped by
 * the preview: by the money refundable when the default method returns money (store-credit-paid
 * orders), else by the refundable.
 */
export function emptyRefundForm(
  preview: RefundPreview,
  locale: string,
  now = new Date(),
  initial?: RefundInitial
): RefundForm {
  // A refund of a return: its units are chosen (an INVOICED refund).
  const returned = initial?.reason === 'RETURN' ? returnedSelection(preview) : { selection: {}, lines: {} };
  const prefilled = Object.keys(returned.selection).length + Object.keys(returned.lines).length > 0;
  const scope = prefilled && refundScopes(preview).includes('INVOICED') ? 'INVOICED' : defaultRefundScope(preview);
  const p = previewForScope(preview, scope);
  return {
    scope,
    amount: formatAmountInput(defaultAmount(p, initial), locale),
    selection: scope === 'INVOICED' ? returned.selection : {},
    lines: scope === 'INVOICED' ? returned.lines : {},
    shipping: [],
    reason: initial?.reason ?? '',
    description: '',
    method: p.moneyRefundable > 0 ? 'MANUAL_TRANSFER' : 'STORE_CREDIT',
    reference: '',
    expiresAt: addMonthsDate(now),
    conditions: '',
  };
}

/**
 * Checks the refund form against the preview (requirement 15.5) and builds the request body
 * (without the idempotency key). Only the fields of the chosen method are sent.
 */
export function validateRefundForm(
  form: RefundForm,
  fullPreview: RefundPreview,
  now = new Date(),
  lineOf?: InvoiceLineLookup,
  /** The server's value of the chosen units not invoiced (`chosenLines`); null while unknown. */
  linesValue: number | null = 0
): { errors: FieldError[]; input: RefundDraft | null } {
  const errors: FieldError[] = [];
  // Gift units only (total 0): a units-only refund, stored as a MANUAL_TRANSFER of 0.
  if (isUnitsOnlyRefund(form, fullPreview, lineOf)) {
    if (!REFUND_REASONS.includes(form.reason as RefundReason)) errors.push({ path: 'reason', code: 'required' });
    if (tooLong(form.description, MAX_LONG_TEXT)) errors.push({ path: 'description', code: 'too_long' });
    if (errors.length) return { errors, input: null };
    const input: RefundDraft = {
      method: 'MANUAL_TRANSFER',
      amount: 0,
      reason: form.reason,
      scope: 'INVOICED',
      items: refundCreditItems({ invoices: fullPreview.invoicedElements?.invoices ?? [] }, form.selection),
    };
    const description = form.description.trim();
    if (description) input.description = description;
    return { errors: [], input };
  }
  const preview = previewForScope(fullPreview, form.scope ?? 'EXCESS');
  // INVOICED: the amount is the value of the chosen elements (whole units, whole shipping lines).
  const invoiced = form.scope === 'INVOICED';
  const elements = fullPreview.invoicedElements?.invoices ?? [];
  const selection = form.selection ?? {};
  const items = invoiced ? refundCreditItems({ invoices: elements }, selection) : [];
  // Elements not invoiced (2026-12-17): units of lines no invoice holds, shipping lines.
  const lines = invoiced ? chosenLines(form) : [];
  const shipping = invoiced ? chosenShipping(form, fullPreview) : [];
  let cents: number | null = parseMoneyToCents(form.amount);
  if (invoiced) {
    const available = new Map((fullPreview.uninvoicedElements?.lines ?? []).map((l) => [l.orderLineId, l.available]));
    const linesFit = lines.every((l) => Number.isInteger(l.quantity) && l.quantity <= (available.get(l.orderLineId) ?? 0));
    cents =
      refundElementsTotal(elements, selection, lineOf) +
      (linesValue ?? 0) +
      shipping.reduce((sum, x) => sum + x.value, 0);
    if (!refundElementsFit(elements, selection) || !linesFit) errors.push({ path: 'items', code: 'invalid_quantity' });
    else if (!items.length && !lines.length && !shipping.length) errors.push({ path: 'items', code: 'required' });
    else if (lines.length && linesValue === null) errors.push({ path: 'items', code: 'quote_pending' });
  }
  const stripe = form.method === 'STRIPE';
  // Store-credit value never goes back as money (design 4.7).
  const money = stripe || form.method === 'MANUAL_TRANSFER';

  if (stripe && !preview.hasStripe) errors.push({ path: 'method', code: 'stripe_unavailable' });
  if (invoiced && errors.some((e) => e.path === 'items')) {
    // The selection is wrong: no amount to check.
  } else if (cents === null || cents <= 0 || cents > MAX_MONEY_CENTS) {
    errors.push({ path: 'amount', code: 'invalid_amount' });
  } else if (cents > preview.refundable) {
    errors.push({ path: 'amount', code: 'exceeds_refundable' });
  } else if (money && cents > preview.moneyRefundable) {
    errors.push({ path: 'amount', code: 'exceeds_money_refundable' });
  } else if (stripe && preview.hasStripe && cents > preview.stripeRefundable) {
    errors.push({ path: 'amount', code: 'exceeds_stripe_refundable' });
  }
  if (!REFUND_REASONS.includes(form.reason as RefundReason)) {
    errors.push({ path: 'reason', code: 'required' });
  }
  if (tooLong(form.description, MAX_LONG_TEXT)) errors.push({ path: 'description', code: 'too_long' });

  let expiresAt: string | null = null;
  if (form.method === 'MANUAL_TRANSFER' && tooLong(form.reference, MAX_SHORT_TEXT)) {
    errors.push({ path: 'reference', code: 'too_long' });
  }
  if (form.method === 'STORE_CREDIT') {
    expiresAt = futureDate(form.expiresAt, now);
    if (!expiresAt) errors.push({ path: 'expiresAt', code: 'invalid_date' });
    if (tooLong(form.conditions, MAX_LONG_TEXT)) errors.push({ path: 'conditions', code: 'too_long' });
  }

  if (errors.length) return { errors, input: null };

  const input: RefundDraft = { method: form.method, amount: cents as number, reason: form.reason };
  // EXCESS is the server's default: only INVOICED is sent, with its elements.
  if (invoiced) {
    input.scope = 'INVOICED';
    if (items.length) input.items = items;
    if (lines.length) input.lines = lines;
    if (shipping.length) input.shipping = shipping.map((x) => ({ shippingLineId: x.shippingLineId }));
  }
  const description = form.description.trim();
  if (description) input.description = description;
  if (form.method === 'MANUAL_TRANSFER') {
    const reference = form.reference.trim();
    if (reference) input.reference = reference;
  }
  if (form.method === 'STORE_CREDIT') {
    input.expiresAt = expiresAt as string;
    const conditions = form.conditions.trim();
    if (conditions) input.conditions = conditions;
  }
  return { errors: [], input };
}

/**
 * The server's field errors of a refund request: `items.<j>` (any suffix) on the element sent at
 * position j (`rows`, by `selectionKey`); everything else as a field error (`method` —
 * `stripe_unavailable`, `stripe_split_unavailable` —, `amount`, `items`…), an `items.<j>` beyond
 * what was sent as `items`.
 */
export function refundServerErrors(
  list: FieldError[],
  sent: { invoiceId: number; index: number }[]
): { rows: Record<string, string>; fields: FieldError[] } {
  const rows: Record<string, string> = {};
  const fields: FieldError[] = [];
  for (const e of list) {
    // Elements not invoiced (`lines…`, `shipping…`): on the elements as a whole.
    if (/^(lines|shipping)(\.|$)/.test(e.path)) {
      fields.push({ path: 'items', code: e.code });
      continue;
    }
    const match = /^items\.(\d+)(\.|$)/.exec(e.path);
    if (!match) {
      fields.push({ path: e.path, code: e.code });
      continue;
    }
    const target = sent[Number(match[1])];
    if (target) {
      const key = selectionKey(target.invoiceId, target.index);
      if (!rows[key]) rows[key] = e.code;
    } else fields.push({ path: 'items', code: e.code });
  }
  return { rows, fields };
}

/**
 * A Stripe refund whose outcome is unknown (PROCESSING, never answered by Stripe): the admin can
 * resume it or mark it as failed.
 */
export function isStuckStripeRefund(r: { method: string; status: string; externalId: string | null }): boolean {
  return r.method === 'STRIPE' && r.status === 'PROCESSING' && !r.externalId;
}

/**
 * A Stripe refund Stripe has (PROCESSING with a Stripe id) whose final answer has not arrived:
 * the admin can read its status back from Stripe.
 */
export function isRefreshableStripeRefund(r: { method: string; status: string; externalId: string | null }): boolean {
  return r.method === 'STRIPE' && r.status === 'PROCESSING' && !!r.externalId;
}

// ---------------------------------------------------------------------------
// Payment instructions
// ---------------------------------------------------------------------------

/** Example manual instructions (requirement 10.9): reference and amount due, editable by the admin. */
export function defaultInstructionsText(
  t: (id: string, values?: Record<string, string | number>) => string,
  p: { reference: number; due: number; locale: string; currency?: string }
): string {
  return t('ecommerce.orders.instructions.defaultText', {
    reference: p.reference,
    amount: formatCents(p.due, p.locale, p.currency),
  });
}

/**
 * The newest notification of one of `types` with an id above `afterId` (the e-mail an action
 * just queued), or null while it is not there yet.
 */
export function findNewNotification(
  list: NotificationView[],
  afterId: number,
  types: string[]
): NotificationView | null {
  return (
    list
      .filter((n) => n.id > afterId && types.includes(n.type))
      .sort((a, b) => b.id - a.id)[0] ?? null
  );
}

// ---------------------------------------------------------------------------
// Store credit
// ---------------------------------------------------------------------------

export type StoreCreditForm = { amount: string; expiresAt: string; conditions: string };

export function emptyStoreCreditForm(now = new Date()): StoreCreditForm {
  return { amount: '', expiresAt: addMonthsDate(now), conditions: '' };
}

export function validateStoreCreditForm(
  form: StoreCreditForm,
  now = new Date()
): { errors: FieldError[]; input: { amount: number; expiresAt: string; conditions?: string } | null } {
  const errors: FieldError[] = [];
  const cents = parseMoneyToCents(form.amount);
  if (cents === null || cents <= 0 || cents > MAX_MONEY_CENTS) {
    errors.push({ path: 'amount', code: 'invalid_amount' });
  }
  const expiresAt = futureDate(form.expiresAt, now);
  if (!expiresAt) errors.push({ path: 'expiresAt', code: 'invalid_date' });
  if (tooLong(form.conditions, MAX_LONG_TEXT)) errors.push({ path: 'conditions', code: 'too_long' });
  if (errors.length) return { errors, input: null };
  const conditions = form.conditions.trim();
  return {
    errors: [],
    input: { amount: cents as number, expiresAt: expiresAt as string, ...(conditions ? { conditions } : {}) },
  };
}

export type StoreCreditDisplayStatus = 'ACTIVE' | 'USED' | 'EXPIRED' | 'VOID';

export function storeCreditDisplayStatus(
  credit: Pick<StoreCredit, 'status' | 'balance' | 'expiresAt'>,
  now = new Date()
): StoreCreditDisplayStatus {
  if (credit.status === 'VOID') return 'VOID';
  if (credit.expiresAt && Date.parse(credit.expiresAt) <= now.getTime()) return 'EXPIRED';
  if (credit.balance <= 0) return 'USED';
  return 'ACTIVE';
}

/** The edit form of a credit still valid: its total value, expiry date and conditions. */
export function storeCreditEditForm(
  credit: Pick<StoreCredit, 'initialAmount' | 'expiresAt' | 'conditions'>,
  locale: string
): StoreCreditForm {
  return {
    amount: formatAmountInput(credit.initialAmount, locale),
    expiresAt: credit.expiresAt ? toDateInput(new Date(credit.expiresAt)) : '',
    conditions: credit.conditions ?? '',
  };
}

/**
 * The edit form checked: as an issue, and the total never below what was already used
 * (`STORE_CREDIT_BELOW_USED`).
 */
export function validateStoreCreditEdit(
  form: StoreCreditForm,
  credit: Pick<StoreCredit, 'initialAmount' | 'balance'>,
  now = new Date()
): ReturnType<typeof validateStoreCreditForm> {
  const result = validateStoreCreditForm(form, now);
  const used = Math.max(0, credit.initialAmount - credit.balance);
  if (result.input && result.input.amount < used) {
    return { errors: [{ path: 'amount', code: 'STORE_CREDIT_BELOW_USED' }], input: null };
  }
  return result;
}
