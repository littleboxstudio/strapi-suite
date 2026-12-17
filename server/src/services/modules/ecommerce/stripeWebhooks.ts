import type { Core } from '@strapi/strapi';
import { randomUUID } from 'crypto';
import { PLUGIN_ID, LtbConfigs } from '../../../config';
import { EcommercePaymentError } from './errors';
import { isUniqueViolation } from './dbErrors';
import { str } from './providers/http';
import {
  verifyStripeSignature,
  type RetrievedCheckoutSession,
} from './providers/payments/stripeClient';
import type { ProviderRuntime } from './providers/registry';
import type { OrderHistoryEntry } from './orderHistory';
import { raiseFlag, readReviewFlags } from './domain/orderEditing';
import type { OrderState } from './orders';
import { refundElementsConflict } from './domain/refunds';

/** The Stripe event types `dispatch` handles (shown in the admin so the webhook can be set up). */
export const STRIPE_WEBHOOK_EVENTS = [
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'checkout.session.expired',
  'charge.refunded',
  'refund.updated',
  'refund.failed',
] as const;

export type WebhookOutcome = 'PROCESSED' | 'IGNORED';
export type WebhookResult =
  | { duplicate: true }
  | { duplicate: false; status: WebhookOutcome | 'FAILED' };

/**
 * A permanent failure: redelivering the event can never succeed (the signed session does not
 * match the stored payment). Recorded as FAILED and answered 200 so Stripe stops retrying.
 */
const TERMINAL_ERROR = 'Error:STRIPE_SESSION_MISMATCH';
const isTerminalRow = (row: any): boolean =>
  row?.status === 'FAILED' &&
  typeof row.error === 'string' &&
  row.error.endsWith(':STRIPE_SESSION_MISMATCH');
const isTerminalError = (err: unknown): boolean =>
  err instanceof EcommercePaymentError && err.code === 'STRIPE_SESSION_MISMATCH';

const ACTOR = 'webhook:stripe';

type Collector = { emit(e: any): void; flush(): Promise<void> };

type StripeEvent = { id: string; type: string; data: { object: any } };

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const idOf = (v: any): number | null =>
  v === null || v === undefined ? null : Number(typeof v === 'object' ? v.id : v);
const idString = (v: any): string | null =>
  typeof v === 'string' ? v : v && typeof v.id === 'string' ? v.id : null;

/** Safe to store: never the error message (DB errors may quote row data). */
const errorLabel = (err: unknown): string => {
  if (err instanceof EcommercePaymentError) return `${err.name}:${err.code}`;
  if (err instanceof Error) return err.name || 'Error';
  return typeof err;
};

/** A unique violation raised by our own `webhook-event` insert, not by the processing. */
class DuplicateEvent extends Error {}

/**
 * Stripe webhooks (design 4.6 / 4.14). The `Stripe-Signature` is verified against the raw body
 * with the stored `webhookSecret` (300 s tolerance). Each `event.id` is processed once: the
 * `webhook-event` row (unique `eventId`) is written in the same transaction as the processing,
 * so a concurrent delivery of the same event blocks on the index and then sees a duplicate. A
 * failed processing rolls back and leaves a `FAILED` row; Stripe's retry reprocesses it.
 */
const EcommerceStripeWebhookService = ({ strapi }: { strapi: Core.Strapi }) => {
  const uids = () => {
    const config: LtbConfigs = strapi.config.get(`plugin::${PLUGIN_ID}`);
    return config.uuid.modules.ecommerce;
  };
  const service = (name: string): any => strapi.plugin(PLUGIN_ID).service(name);
  const settings = (): {
    getRuntime(id: string): Promise<(ProviderRuntime & { active: boolean }) | null>;
  } => service('EcommerceSettingsService');
  const orders = (): {
    computeOrderState(orderId: number): Promise<OrderState>;
    recalculate(orderId: number, opts: { actor?: string; operationId?: string }): Promise<unknown>;
    lockOrder(orderId: number): Promise<void>;
  } => service('EcommerceOrderService');
  const stripePayments = (): {
    completeFromSession(
      row: { id: number },
      retrieved: RetrievedCheckoutSession,
      actor: string,
      opts?: { collector?: { emit(e: any): void } }
    ): Promise<{ completed: boolean }>;
  } => service('EcommerceStripePaymentService');
  const events = (): { collector(): Collector } => service('EcommerceEventBus');
  const history = (): { record(entry: OrderHistoryEntry): Promise<void> } =>
    service('EcommerceOrderHistoryService');

  const verify = async (rawBody: Buffer, signature: string): Promise<StripeEvent> => {
    const rt = await settings().getRuntime('stripe');
    const secret = rt ? str(rt, 'webhookSecret') : '';
    if (!secret || !Buffer.isBuffer(rawBody) || !verifyStripeSignature(rawBody, signature, secret)) {
      throw new EcommercePaymentError('WEBHOOK_SIGNATURE_INVALID', 'Invalid webhook signature.');
    }
    let event: any;
    try {
      event = JSON.parse(rawBody.toString('utf8'));
    } catch {
      event = null;
    }
    if (
      !event ||
      typeof event.id !== 'string' ||
      !event.id ||
      typeof event.type !== 'string' ||
      !event.data ||
      typeof event.data.object !== 'object' ||
      event.data.object === null
    ) {
      throw new EcommercePaymentError('WEBHOOK_PAYLOAD_INVALID', 'Not a Stripe event.');
    }
    return event as StripeEvent;
  };

  /** The fields `completeFromSession` checks, read from the (signed) event's session object. */
  const sessionFromEvent = (obj: any): RetrievedCheckoutSession => ({
    id: String(obj.id),
    status: obj.status ?? 'complete',
    paymentStatus: obj.payment_status,
    paymentIntentId: idString(obj.payment_intent),
    amountTotal: obj.amount_total ?? null,
    metadata: obj.metadata ?? {},
  });

  const findSession = (sessionId: unknown) =>
    typeof sessionId === 'string' && sessionId
      ? strapi.db.query(uids().stripeSession).findOne({
          where: { sessionId },
          populate: { order: { select: ['id'] }, payment: true },
        })
      : Promise.resolve(null);

  const onSessionSettled = async (obj: any, collector: Collector): Promise<WebhookOutcome> => {
    const row = await findSession(obj.id);
    if (!row) return 'IGNORED'; // not a session created by this plugin
    await stripePayments().completeFromSession(row, sessionFromEvent(obj), ACTOR, { collector });
    return 'PROCESSED';
  };

  /** Closes the session and moves its still-PENDING payment to `paymentStatus`. */
  const closeSession = async (
    obj: any,
    from: string[],
    paymentStatus: 'FAILED' | 'CANCELLED'
  ): Promise<WebhookOutcome> => {
    const u = uids();
    const row = await findSession(obj.id);
    if (!row) return 'IGNORED';
    const orderId = idOf(row.order);
    if (orderId === null) return 'IGNORED';
    await orders().lockOrder(orderId);
    const { count } = await strapi.db.query(u.stripeSession).updateMany({
      where: { id: row.id, status: { $in: from } },
      data: { status: 'EXPIRED' },
    });
    if (!count) return 'IGNORED';
    const paymentId = idOf(row.payment);
    if (paymentId !== null) {
      const { count: moved } = await strapi.db.query(u.payment).updateMany({
        where: { id: paymentId, status: 'PENDING' },
        data: { status: paymentStatus },
      });
      if (moved) {
        await history().record({
          orderId,
          type: paymentStatus === 'FAILED' ? 'PAYMENT_FAILED' : 'PAYMENT_CANCELLED',
          description:
            paymentStatus === 'FAILED'
              ? 'Stripe payment failed'
              : 'Stripe payment cancelled (session expired)',
          previousValue: { paymentId, status: 'PENDING' },
          newValue: { paymentId, status: paymentStatus, sessionId: row.sessionId },
          actor: ACTOR,
        });
      }
    }
    return 'PROCESSED';
  };

  /** Applies one Stripe refund status to the refund stored with that `externalId`. */
  const applyRefund = async (
    stripeRefund: any,
    collector: Collector
  ): Promise<boolean> => {
    const u = uids();
    const externalId = idString(stripeRefund);
    const status = stripeRefund?.status;
    if (!externalId) return false;
    const target =
      status === 'succeeded'
        ? 'COMPLETED'
        : status === 'failed' || status === 'canceled'
          ? 'FAILED'
          : null;
    if (!target) return false;
    let row = await strapi.db.query(u.refund).findOne({
      where: { externalId },
      populate: { order: { select: ['id'] } },
    });
    if (!row) {
      // The event may beat the refund service storing the Stripe id: the refund carries our
      // `refundId` in its (signed) metadata.
      const refundId = Number(stripeRefund?.metadata?.refundId);
      if (Number.isSafeInteger(refundId) && refundId > 0) {
        const candidate = await strapi.db.query(u.refund).findOne({
          where: { id: refundId },
          populate: { order: { select: ['id'] } },
        });
        if (candidate && candidate.method === 'STRIPE' && !candidate.externalId) row = candidate;
      }
    }
    if (!row) return false; // REFUND rows are created by the refund service
    const orderId = idOf(row.order);
    if (orderId === null) return false;
    await orders().lockOrder(orderId);
    // Stripe is the truth for money that left: `succeeded` also completes a refund we marked
    // FAILED ourselves (an indeterminate answer, an admin's attestation), never one Stripe
    // itself reported failed (final at Stripe; a late `succeeded` is an out-of-order event).
    // A COMPLETED refund Stripe reports `failed` (e.g. the card was closed) is reversed: the
    // money came back to the merchant. A `canceled` never applies to a COMPLETED refund.
    const from =
      target === 'COMPLETED'
        ? ['PENDING', 'PROCESSING', 'FAILED']
        : status === 'failed'
          ? ['PENDING', 'PROCESSING', 'COMPLETED']
          : ['PENDING', 'PROCESSING'];
    const current = await strapi.db.query(u.refund).findOne({ where: { id: row.id } });
    if (!current || !from.includes(current.status)) return false;
    if (current.status === 'FAILED' && current.method !== 'STRIPE') return false;
    if (current.status === 'FAILED' && current.metadata?.stripeFailed === true) return false;
    if (current.status === 'COMPLETED' && current.method !== 'STRIPE') return false;
    const reversed = current.status === 'COMPLETED';
    const promoted = current.status === 'FAILED';
    const existingMeta =
      current.metadata && typeof current.metadata === 'object' ? current.metadata : {};
    const { count } = await strapi.db.query(u.refund).updateMany({
      where: { id: row.id, status: current.status },
      data:
        target === 'COMPLETED'
          ? {
              status: 'COMPLETED',
              completedAt: new Date().toISOString(),
              externalId,
              ...(promoted ? { metadata: { ...existingMeta, promotedFromFailed: true } } : {}),
            }
          : { status: 'FAILED', externalId, metadata: failureMetadata(current.metadata, stripeRefund) },
    });
    if (!count) return false;
    const operationId = randomUUID();
    const failureReason =
      target === 'FAILED' ? ((failureMetadata(null, stripeRefund) as any).failureReason ?? null) : null;
    await history().record({
      orderId,
      type: target === 'COMPLETED' ? 'REFUND_COMPLETED' : 'REFUND_FAILED',
      description:
        target === 'COMPLETED'
          ? `Stripe refund of ${num(row.amount)} cents completed`
          : reversed
            ? `Refund failed at Stripe after completion: ${num(row.amount)} cents returned to the merchant balance${failureReason ? ` (${failureReason})` : ''}`
            : `Stripe refund of ${num(row.amount)} cents failed`,
      previousValue: { refundId: row.id, status: current.status },
      newValue: { refundId: row.id, status: target, externalId, ...(failureReason ? { failureReason } : {}) },
      actor: ACTOR,
      operationId,
    });
    // A completion or a reversal changes the refunded amount; any change of an INVOICED refund
    // changes the order total (its credit adjustment counts only while it holds).
    // Its units not invoiced follow its status (design 2026-12-17): out while it holds, back when
    // it failed; a late completion whose units were used meanwhile is a conflict.
    let unitsConflict = false;
    if (current.scope === 'INVOICED') {
      const synced = await service('EcommerceReturnService').syncRemoval(
        orderId,
        { ...current, status: target },
        ACTOR
      );
      unitsConflict = synced === 'conflict';
    }
    if (target === 'COMPLETED' || reversed || current.scope === 'INVOICED') {
      await orders().recalculate(orderId, { actor: ACTOR, operationId });
    }
    if (reversed && current.scope === 'INVOICED') {
      await flagReversedCreditNote(orderId, row.id, existingMeta, operationId);
    }
    if (promoted && current.scope === 'INVOICED') {
      await flagElementsConflict(orderId, row.id, operationId, unitsConflict);
    }
    if (promoted) {
      // Its amount may have been refunded again meanwhile: the customer got it twice.
      const { summary } = await orders().computeOrderState(orderId);
      if (summary.overRefunded > 0) {
        strapi.log?.warn(
          `[ecommerce] order ${orderId} over-refunded by ${summary.overRefunded} cents (refund ${row.id} completed after failing)`
        );
        await history().record({
          orderId,
          type: 'REFUND_OVER_REFUNDED',
          description: `Stripe completed refund ${row.id} after it was held as failed: the order is over-refunded by ${summary.overRefunded} cents`,
          previousValue: null,
          newValue: { refundId: row.id, overRefunded: summary.overRefunded, refunded: summary.refunded },
          actor: ACTOR,
          operationId,
        });
      }
    }
    collector.emit({
      type: target === 'COMPLETED' ? 'REFUND_COMPLETED' : 'REFUND_FAILED',
      orderId,
      payload: {
        refundId: row.id,
        amount: num(row.amount),
        method: row.method ?? 'STRIPE',
        kind: row.kind ?? 'MONEY',
        externalId,
        // Notifications ignore this source: the customer already got "refund completed".
        ...(reversed ? { source: 'STRIPE_REVERSED' } : {}),
      },
    });
    return true;
  };

  /**
   * Stripe completed an INVOICED refund we held as FAILED (plan 15): it reserves its elements
   * again, but while it was FAILED they were free, so another refund, a credit note or a return may
   * have taken them (`refundElementsConflict`, itself left out). Nothing is undone (the money left);
   * recorded and flagged for the admin.
   */
  const flagElementsConflict = async (
    orderId: number,
    refundId: number,
    operationId: string,
    /** Its units not invoiced could not be taken out again (design 2026-12-17). */
    unitsConflict = false
  ) => {
    const state = await orders().computeOrderState(orderId);
    const refund = state.refunds.find((r: any) => r.id === refundId);
    if (!refund) return;
    const conflict = unitsConflict || refundElementsConflict({
      refund,
      refunds: state.refunds,
      docs: state.invoicing.docs,
      order: state.invoicing.positionOrder,
      annulledInvoiceIds: state.invoicing.position.annulledInvoiceIds,
    });
    if (!conflict) return;
    const u = uids();
    await history().record({
      orderId,
      type: 'REFUND_ELEMENTS_CONFLICT',
      description: `Stripe completed refund ${refundId} after it was held as failed: elements it reserves were used meanwhile`,
      previousValue: null,
      newValue: { refundId },
      actor: ACTOR,
      operationId,
    });
    const order = await strapi.db.query(u.order).findOne({ where: { id: orderId } });
    const reason = 'REFUND_ELEMENTS_CONFLICT' as const;
    const flags = raiseFlag(readReviewFlags(order?.reviewFlags), {
      code: 'REFUND_REVIEW',
      reason,
      raisedAt: new Date().toISOString(),
      actor: ACTOR,
    });
    await strapi.db.query(u.order).update({ where: { id: orderId }, data: { reviewFlags: { flags } } });
    await history().record({
      orderId,
      type: 'REVIEW_FLAG_RAISED',
      description: `Review flag raised: REFUND_REVIEW (${reason})`,
      previousValue: null,
      newValue: { code: 'REFUND_REVIEW', reason },
      actor: ACTOR,
      operationId,
    });
  };

  /**
   * Stripe reversed an INVOICED refund that already has a live credit note (plan 15): the money
   * did not leave, so the refund stays FAILED and the total goes back up, but the credit note is
   * still issued and no longer matches money given back. Recorded and flagged for the admin.
   */
  const flagReversedCreditNote = async (
    orderId: number,
    refundId: number,
    metadata: Record<string, any>,
    operationId: string
  ) => {
    const creditNoteId = metadata.creditNoteId == null ? null : Number(metadata.creditNoteId);
    if (creditNoteId === null || !Number.isSafeInteger(creditNoteId)) return;
    const u = uids();
    const note = await strapi.db.query(u.invoice).findOne({ where: { id: creditNoteId } });
    if (!note || note.kind !== 'CREDIT_NOTE' || note.status === 'FAILED') return;
    await history().record({
      orderId,
      type: 'REFUND_REVERSED_WITH_CREDIT_NOTE',
      description: `Stripe reversed refund ${refundId}, which has credit note ${creditNoteId}: the credit note no longer matches money given back`,
      previousValue: null,
      newValue: { refundId, creditNoteId },
      actor: ACTOR,
      operationId,
    });
    const order = await strapi.db.query(u.order).findOne({ where: { id: orderId } });
    const reason = 'REFUND_REVERSED_WITH_CREDIT_NOTE' as const;
    const flags = raiseFlag(readReviewFlags(order?.reviewFlags), {
      code: 'REFUND_REVIEW',
      reason,
      raisedAt: new Date().toISOString(),
      actor: ACTOR,
    });
    await strapi.db.query(u.order).update({ where: { id: orderId }, data: { reviewFlags: { flags } } });
    await history().record({
      orderId,
      type: 'REVIEW_FLAG_RAISED',
      description: `Review flag raised: REFUND_REVIEW (${reason})`,
      previousValue: null,
      newValue: { code: 'REFUND_REVIEW', reason },
      actor: ACTOR,
      operationId,
    });
  };

  /**
   * Keeps the row's metadata, flags the failure as Stripe's own (`stripeFailed`: final, never
   * promoted back) and adds Stripe's `failure_reason` (an enum string, never free text).
   */
  const failureMetadata = (existing: unknown, stripeRefund: any): object => {
    const base = { ...(existing && typeof existing === 'object' ? (existing as object) : {}), stripeFailed: true };
    const reason = stripeRefund?.failure_reason;
    return typeof reason === 'string' && /^[a-z_]{1,64}$/.test(reason)
      ? { ...base, failureReason: reason }
      : base;
  };

  const dispatch = async (event: StripeEvent, collector: Collector): Promise<WebhookOutcome> => {
    const obj = event.data.object;
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded':
        return onSessionSettled(obj, collector);
      case 'checkout.session.async_payment_failed':
        return closeSession(obj, ['OPEN', 'COMPLETE'], 'FAILED');
      case 'checkout.session.expired':
        // A COMPLETE session (paid, or awaiting an asynchronous payment) is never cancelled here.
        return closeSession(obj, ['OPEN'], 'CANCELLED');
      case 'charge.refunded': {
        // Newer API versions omit `refunds`: refund.updated then carries each refund.
        const list = Array.isArray(obj?.refunds?.data) ? obj.refunds.data : [];
        let changed = false;
        for (const r of list) changed = (await applyRefund(r, collector)) || changed;
        return changed ? 'PROCESSED' : 'IGNORED';
      }
      case 'refund.updated':
      case 'refund.failed':
        return (await applyRefund(obj, collector)) ? 'PROCESSED' : 'IGNORED';
      default:
        return 'IGNORED';
    }
  };

  /** Records (or refreshes) a FAILED row after the processing transaction rolled back. */
  const recordFailure = async (event: StripeEvent, err: unknown): Promise<void> => {
    const q = strapi.db.query(uids().webhookEvent);
    const error = isTerminalError(err) ? TERMINAL_ERROR : errorLabel(err);
    try {
      const existing = await q.findOne({ where: { eventId: event.id } });
      if (existing) {
        if (existing.status === 'FAILED') {
          await q.update({ where: { id: existing.id }, data: { error } });
        }
        return;
      }
      await q.create({
        data: { provider: 'stripe', eventId: event.id, type: event.type, status: 'FAILED', error },
      });
    } catch (e) {
      // A concurrent delivery recorded it first: nothing to add. Any other failure must not
      // hide the original error (Stripe still gets a 500 and retries).
      if (!isUniqueViolation(e)) {
        strapi.log?.error(
          `[ecommerce] could not record failed Stripe webhook ${event.id}: ${errorLabel(e)}`
        );
      }
    }
  };

  const handle = async (rawBody: Buffer, signature: string): Promise<WebhookResult> => {
    const event = await verify(rawBody, signature);
    const u = uids();
    const existing = await strapi.db
      .query(u.webhookEvent)
      .findOne({ where: { eventId: event.id } });
    // PROCESSED / IGNORED, or a terminal failure: never processed again.
    if (existing && (existing.status !== 'FAILED' || isTerminalRow(existing))) {
      return { duplicate: true };
    }

    const collector = events().collector();
    let status: WebhookOutcome | 'DUPLICATE';
    try {
      status = await strapi.db.transaction(async () => {
        const q = strapi.db.query(u.webhookEvent);
        let rowId: number;
        if (existing) {
          // Retry of a FAILED event: only one concurrent retry claims it.
          const { count } = await q.updateMany({
            where: { id: existing.id, status: 'FAILED' },
            data: { status: 'PROCESSED', error: null },
          });
          if (!count) return 'DUPLICATE' as const;
          rowId = existing.id;
        } else {
          try {
            const row = await q.create({
              data: {
                provider: 'stripe',
                eventId: event.id,
                type: event.type,
                status: 'PROCESSED',
                error: null,
              },
            });
            rowId = row.id;
          } catch (err) {
            // Rethrown so the transaction rolls back (PostgreSQL aborts it anyway).
            if (isUniqueViolation(err)) throw new DuplicateEvent();
            throw err;
          }
        }
        const outcome = await dispatch(event, collector);
        if (outcome === 'IGNORED') {
          await q.update({ where: { id: rowId }, data: { status: 'IGNORED' } });
        }
        return outcome;
      });
    } catch (err) {
      if (err instanceof DuplicateEvent) return { duplicate: true };
      strapi.log?.error(
        `[ecommerce] Stripe webhook ${event.type} (${event.id}) failed: ${errorLabel(err)}`
      );
      await recordFailure(event, err);
      // Permanent: answered 200 so Stripe stops redelivering; it stays visible as FAILED.
      if (isTerminalError(err)) return { duplicate: false, status: 'FAILED' };
      throw err;
    }
    if (status === 'DUPLICATE') return { duplicate: true };
    await collector.flush();
    return { duplicate: false, status };
  };

  return { handle };
};

export default EcommerceStripeWebhookService;
