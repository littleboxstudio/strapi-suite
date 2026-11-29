import type { InvoiceCustomer, InvoiceLine } from '../../domain/invoicing';
import type { ProviderRuntime } from '../registry';

export type { InvoiceCustomer, InvoiceLine };

/** What the invoicing service asks a billing provider to issue. Money in cents, VAT included. */
export type InvoiceDraft = {
  kind: 'INVOICE' | 'CREDIT_NOTE';
  /** LB-INV-<invoiceId>: the reconciliation key (`findByReference`). */
  ourReference: string;
  /** "#1001" */
  orderReference: string;
  /** YYYY-MM-DD */
  date: string;
  locale: string;
  /** ISO 4217 of the order: a provider refuses a currency it cannot invoice in. */
  currency: string;
  customer: InvoiceCustomer;
  lines: InvoiceLine[];
  total: number;
  /** `name`: the billing payment method name (`paymentMethodName`); '' uses the configured method. */
  payments: { method: 'STRIPE' | 'MANUAL' | 'STORE_CREDIT'; name: string; amount: number; date: string }[];
  /** Credit notes: the document being credited (the first one, when there are `originals`). */
  original?: { externalId: string; total: number };
  /**
   * Credit notes on several documents (plan 15): each document credited, with the cents it
   * credits of it (Σ values = `total`). Absent: `original` alone, for the whole total.
   */
  originals?: { externalId: string; value: number }[];
  /** With `originals`: per entry of `lines`, the index in `originals` of the document it credits. */
  lineOriginals?: number[];
  reason?: string;
};

export type IssuedDocument = {
  externalId: string;
  number: string;
  series: string | null;
  documentType: string;
  /** Cents, as reported by the provider (null when unknown). */
  total: number | null;
  issuedAt: string;
  /** e.g. RECEIPT_FAILED, TOTAL_MISMATCH:<diff> */
  warnings: string[];
};

/**
 * A billing provider. Errors are `EcommerceBillingError`; `uncertain = true` means the document may
 * have been issued (never re-issue automatically: reconcile with `findByReference`).
 */
export type BillingProvider = {
  id: string;
  capabilities: { creditNotes: boolean; findByReference: boolean };
  /**
   * The longest `issue` may legitimately take (all its sequential calls). A PENDING invoice older
   * than this may be reconciled; the invoicing service uses 10 min when it is not declared.
   */
  maxIssueDurationMs?: number;
  issue(draft: InvoiceDraft, rt: ProviderRuntime): Promise<IssuedDocument>;
  getDocument(externalId: string, rt: ProviderRuntime): Promise<IssuedDocument>;
  getPdf(externalId: string, rt: ProviderRuntime): Promise<Buffer>;
  findByReference(ourReference: string, rt: ProviderRuntime): Promise<IssuedDocument | null>;
};
