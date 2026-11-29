import { useEffect, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import { useNotification } from '@strapi/strapi/admin';
import {
  Box,
  Button,
  Field,
  Flex,
  Loader,
  Modal,
  Table,
  Tbody,
  Td,
  Textarea,
  Th,
  Thead,
  Tr,
  Typography,
} from '@strapi/design-system';
import { getTranslation } from '../../../core/utils/getTranslation';
import ConfirmModal from '../../../components/ConfirmModal';
import FetchRefunds from '../../usecases/orders/fetchRefunds';
import ResumeRefund from '../../usecases/orders/resumeRefund';
import RefreshRefund from '../../usecases/orders/refreshRefund';
import MarkRefundFailed from '../../usecases/orders/markRefundFailed';
import RemoveRefund from '../../usecases/orders/removeRefund';
import { openInvoicePdf } from '../../utils/openInvoicePdf';
import { giftOrderLineIds, refundItemRows, refundRowActions } from '../../utils/refundCreditNote';
import { useFormatCents } from '../../hooks/useCurrency';
import { actorLabel, apiErrorMessageId } from '../../utils/orderDetail';
import { MAX_LONG_TEXT, isRefreshableStripeRefund, isStuckStripeRefund } from '../../utils/refundForm';
import type { InvoiceView, OrderRefund, RefundView } from '../../orderTypes';
import ColumnLabel from '../ColumnLabel';
import { ActionConfirmModal } from '../ActionConfirmModal';
import { ToneBadge } from './StatusBadges';
import { FIT_CELL, PRODUCT_CELL } from './lineCells';
import RefundCreditNoteModal from './RefundCreditNoteModal';

type Props = {
  orderId: number;
  /** The order's refund summaries: they carry the failure reason. */
  summaries: OrderRefund[];
  /** Changes whenever the order was reloaded: the list is fetched again. */
  refreshKey: number;
  /** `refunds.manage`: resume / mark as failed / refresh status / remove. */
  canRefund: boolean;
  /** `invoicing.manage`: the credit note of an INVOICED refund. */
  canInvoice: boolean;
  /** A billing provider is active: INVOICED refunds offer their credit note. */
  billingActive: boolean;
  /** The order is archived: no credit note, no remove. */
  archived: boolean;
  /** The order's documents: a refund's credit note (status, number, PDF). */
  invoices: InvoiceView[];
  /** The order's lines: gift lines show the gift badge on the refund's elements. */
  orderLines?: { id: number; isGift?: boolean | null }[];
  /** After resume / mark as failed (the order changed). */
  onChanged: () => void;
};

const COLUMNS = ['reference', 'method', 'amount', 'date', 'status', 'externalId', 'actions'] as const;

const ELEMENT_COLUMNS = ['invoice', 'name', 'quantity', 'value'] as const;

const STATUS_VARIANT: Record<string, 'warning' | 'success' | 'neutral' | 'danger' | 'secondary'> = {
  PENDING: 'warning',
  PROCESSING: 'secondary',
  COMPLETED: 'success',
  FAILED: 'danger',
  CANCELLED: 'neutral',
};

/** The order's refunds (requirement 15.11), with resume / mark-as-failed for stuck Stripe refunds. */
const RefundsTable = ({
  orderId,
  summaries,
  refreshKey,
  canRefund,
  canInvoice,
  billingActive,
  archived,
  invoices,
  orderLines = [],
  onChanged,
}: Props) => {
  const formatCents = useFormatCents();
  const giftLineIds = giftOrderLineIds(orderLines);
  const { formatMessage, formatDate, locale: uiLocale } = useIntl();
  const { toggleNotification } = useNotification();
  const t = (id: string, values?: Record<string, any>, defaultMessage?: string) =>
    formatMessage({ id: getTranslation(id), defaultMessage }, values);
  const money = (cents: number) => formatCents(cents, uiLocale);
  const date = (iso: string | null) =>
    iso ? formatDate(iso, { dateStyle: 'medium', timeStyle: 'short' }) : '—';

  const [refunds, setRefunds] = useState<RefundView[] | null>(null);
  const [error, setError] = useState(false);
  const [viewing, setViewing] = useState<RefundView | null>(null);
  const [resuming, setResuming] = useState<RefundView | null>(null);
  const [marking, setMarking] = useState<RefundView | null>(null);
  const [removing, setRemoving] = useState<RefundView | null>(null);
  const [crediting, setCrediting] = useState<RefundView | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef(0);

  useEffect(() => {
    const current = ++request.current;
    new FetchRefunds()
      .execute(orderId)
      .then((list) => {
        if (current !== request.current) return;
        setRefunds([...list].sort((a, b) => b.id - a.id));
        setError(false);
      })
      .catch(() => {
        if (current === request.current) setError(true);
      });
  }, [orderId, refreshKey]);

  const failureOf = (id: number): string | null => summaries.find((s) => s.id === id)?.failureReason ?? null;
  const failureText = (reason: string) =>
    t('ecommerce.orders.refunds.failure', {
      reason: t(`ecommerce.orders.refunds.failureReasons.${reason}`, undefined, reason),
    });

  const run = async (action: () => Promise<unknown>, success: string, fallback: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
      toggleNotification({ type: 'success', message: t(success) });
    } catch (err) {
      toggleNotification({ type: 'danger', message: t(apiErrorMessageId(err, fallback)) });
    } finally {
      setBusy(false);
      setResuming(null);
      setMarking(null);
      setRemoving(null);
      onChanged();
    }
  };

  const resume = (r: RefundView) =>
    run(
      () => new ResumeRefund().execute(r.id),
      'ecommerce.orders.refunds.stuck.resumed',
      'ecommerce.orders.refunds.stuck.resumeError'
    );

  const refreshStatus = (r: RefundView) =>
    run(
      () => new RefreshRefund().execute(r.id),
      'ecommerce.orders.refunds.refreshed',
      'ecommerce.orders.refunds.refreshError'
    );

  const markFailed = (r: RefundView) =>
    run(
      () => new MarkRefundFailed().execute(r.id, note.trim() || undefined),
      'ecommerce.orders.refunds.stuck.marked',
      'ecommerce.orders.refunds.stuck.markError'
    );

  const remove = (r: RefundView) =>
    run(
      () => new RemoveRefund().execute(r.id),
      'ecommerce.orders.refunds.remove.success',
      'ecommerce.orders.refunds.remove.error'
    );

  const creditNoteOf = (r: RefundView): InvoiceView | null =>
    r.creditNoteId == null ? null : (invoices.find((i) => i.id === r.creditNoteId) ?? null);

  const actionsOf = (r: RefundView) =>
    refundRowActions(r, { billingActive, archived, canRefund, canInvoice, creditNote: creditNoteOf(r) });

  const openPdf = async (r: RefundView) => {
    const doc = creditNoteOf(r);
    if (busy || !doc) return;
    setBusy(true);
    try {
      await openInvoicePdf(doc);
    } catch (err) {
      toggleNotification({
        type: 'danger',
        message: t(apiErrorMessageId(err, 'ecommerce.orders.invoices.pdf.error')),
      });
    } finally {
      setBusy(false);
    }
  };

  if (error && !refunds) {
    return <Typography textColor="danger600">{t('ecommerce.orders.refunds.loadError')}</Typography>;
  }
  if (!refunds) {
    return (
      <Flex justifyContent="center" padding={4}>
        <Loader small />
      </Flex>
    );
  }
  if (!refunds.length) {
    return (
      <Box padding={4} background="neutral100" hasRadius>
        <Typography variant="omega" textColor="neutral600">
          {t('ecommerce.orders.refunds.empty')}
        </Typography>
      </Box>
    );
  }

  const detailRows = (r: RefundView): [string, string][] => {
    const rows: [string, string][] = [
      [t('ecommerce.orders.refunds.columns.method'), t(`ecommerce.orders.refund.methods.${r.method}`, undefined, r.method)],
      [t('ecommerce.orders.refunds.columns.amount'), money(r.amount)],
      [t('ecommerce.orders.refunds.details.scope'), t(`ecommerce.orders.refund.scopes.${r.scope ?? 'EXCESS'}`)],
      [
        t('ecommerce.orders.refunds.columns.status'),
        t(`ecommerce.orders.refunds.statuses.${r.status}`, undefined, r.status),
      ],
      [
        t('ecommerce.orders.refunds.details.reason'),
        r.reason ? t(`ecommerce.orders.refund.reasons.${r.reason}`, undefined, r.reason) : '—',
      ],
      [t('ecommerce.orders.refunds.details.description'), r.description || '—'],
      [t('ecommerce.orders.refunds.details.actor'), actorLabel(r.actor, (id, values) => t(id, values))],
    ];
    if (r.payment) {
      const method = t(`ecommerce.orders.detail.payments.methods.${r.payment.method}`, undefined, r.payment.method);
      const ref = r.payment.reference || r.payment.externalId;
      rows.push([
        t('ecommerce.orders.refunds.details.payment'),
        `${method} · ${money(r.payment.amount)}${ref ? ` · ${ref}` : ''}`,
      ]);
    }
    if (r.storeCredit) {
      rows.push([
        t('ecommerce.orders.refunds.details.storeCredit'),
        t('ecommerce.orders.refunds.details.storeCreditValue', { id: r.storeCredit.id }),
      ]);
    }
    const creditNote = creditNoteOf(r);
    if (r.creditNoteId != null) {
      rows.push([
        t('ecommerce.orders.refunds.details.creditNote'),
        creditNote?.status === 'ISSUED'
          ? creditNote.number || `#${creditNote.id}`
          : t('ecommerce.orders.refunds.creditNotePending'),
      ]);
    }
    if (r.reference) rows.push([t('ecommerce.orders.refunds.details.reference'), r.reference]);
    if (r.externalId) rows.push([t('ecommerce.orders.refunds.details.externalId'), r.externalId]);
    rows.push([t('ecommerce.orders.refunds.details.createdAt'), date(r.createdAt)]);
    if (r.completedAt) rows.push([t('ecommerce.orders.refunds.details.completedAt'), date(r.completedAt)]);
    const failure = r.status === 'FAILED' ? failureOf(r.id) : null;
    if (failure) {
      rows.push([
        t('ecommerce.orders.refunds.details.failure'),
        t(`ecommerce.orders.refunds.failureReasons.${failure}`, undefined, failure),
      ]);
    }
    return rows;
  };

  return (
    <>
      <Table colCount={COLUMNS.length} rowCount={refunds.length + 1}>
        <Thead>
          <Tr>
            {COLUMNS.map((column) => (
              <Th key={column}>
                <ColumnLabel column={column}>{t(`ecommerce.orders.refunds.columns.${column}`)}</ColumnLabel>
              </Th>
            ))}
          </Tr>
        </Thead>
        <Tbody>
          {refunds.map((r) => {
            const stuck = isStuckStripeRefund(r);
            const refreshable = isRefreshableStripeRefund(r);
            const failure = r.status === 'FAILED' ? failureOf(r.id) : null;
            const actions = actionsOf(r);
            const creditNote = creditNoteOf(r);
            const creditNotePending = r.creditNoteId != null && creditNote?.status !== 'ISSUED';
            return (
              <Tr key={r.id}>
                <Td>
                  <Typography textColor="neutral800" fontWeight="semiBold">
                    #{r.id}
                  </Typography>
                </Td>
                <Td>
                  <Typography textColor="neutral800">
                    {t(`ecommerce.orders.refund.methods.${r.method}`, undefined, r.method)}
                  </Typography>
                </Td>
                <Td>
                  <Flex direction="column" alignItems="flex-start" gap={1}>
                    <Typography textColor="neutral800">{money(r.amount)}</Typography>
                    {r.scope === 'INVOICED' && (
                      <Typography variant="pi" textColor="neutral600">
                        {t('ecommerce.orders.refund.scopes.INVOICED')}
                      </Typography>
                    )}
                  </Flex>
                </Td>
                <Td>
                  <Typography textColor="neutral800">{date(r.completedAt ?? r.createdAt)}</Typography>
                </Td>
                <Td>
                  <Flex direction="column" alignItems="flex-start" gap={1}>
                    <ToneBadge variant={STATUS_VARIANT[r.status] ?? 'neutral'}>
                      {t(`ecommerce.orders.refunds.statuses.${r.status}`, undefined, r.status)}
                    </ToneBadge>
                    {failure && (
                      <Typography variant="pi" textColor="danger600">
                        {failureText(failure)}
                      </Typography>
                    )}
                    {stuck && (
                      <Typography variant="pi" textColor="warning600">
                        {t('ecommerce.orders.refunds.stuck.hint')}
                      </Typography>
                    )}
                    {creditNotePending && (
                      <Typography variant="pi" textColor="warning600">
                        {t('ecommerce.orders.refunds.creditNotePending')}
                      </Typography>
                    )}
                  </Flex>
                </Td>
                <Td style={{ maxWidth: 200 }}>
                  <Typography textColor="neutral800" ellipsis>
                    {r.externalId || r.reference || '—'}
                  </Typography>
                </Td>
                <Td>
                  <Flex gap={1} justifyContent="flex-end" wrap="wrap">
                    {stuck && canRefund && (
                      <>
                        <Button size="S" variant="secondary" disabled={busy} onClick={() => setResuming(r)}>
                          {t('ecommerce.orders.refunds.resume')}
                        </Button>
                        <Button
                          size="S"
                          variant="danger-light"
                          disabled={busy}
                          onClick={() => {
                            setNote('');
                            setMarking(r);
                          }}
                        >
                          {t('ecommerce.orders.refunds.markFailed')}
                        </Button>
                      </>
                    )}
                    {refreshable && canRefund && (
                      <Button size="S" variant="secondary" disabled={busy} onClick={() => refreshStatus(r)}>
                        {t('ecommerce.orders.refunds.refresh')}
                      </Button>
                    )}
                    {actions.creditNote && (
                      <Button size="S" variant="secondary" disabled={busy} onClick={() => setCrediting(r)}>
                        {t('ecommerce.orders.refunds.creditNoteButton')}
                      </Button>
                    )}
                    {actions.pdf && (
                      <Button size="S" variant="secondary" disabled={busy} onClick={() => openPdf(r)}>
                        {t('ecommerce.orders.refunds.pdf')}
                      </Button>
                    )}
                    {actions.remove && (
                      <Button size="S" variant="danger-light" disabled={busy} onClick={() => setRemoving(r)}>
                        {t('ecommerce.orders.refunds.remove.button')}
                      </Button>
                    )}
                    <Button size="S" variant="tertiary" onClick={() => setViewing(r)}>
                      {t('ecommerce.orders.refunds.view')}
                    </Button>
                  </Flex>
                </Td>
              </Tr>
            );
          })}
        </Tbody>
      </Table>

      {viewing && (
        <Modal.Root open onOpenChange={(next: boolean) => !next && setViewing(null)}>
          <Modal.Content>
            <Modal.Header>
              <Modal.Title>{t('ecommerce.orders.refunds.details.title', { id: viewing.id })}</Modal.Title>
            </Modal.Header>
            <Modal.Body>
              {/* The refund's details as a two-column table: label, value. */}
              <Table colCount={2} rowCount={detailRows(viewing).length}>
                <Tbody>
                  {detailRows(viewing).map(([label, value]) => (
                    <Tr key={label}>
                      <Td style={{ width: '40%', verticalAlign: 'top', height: 'auto', paddingTop: 12, paddingBottom: 12 }}>
                        <Typography textColor="neutral600">{label}</Typography>
                      </Td>
                      <Td style={{ verticalAlign: 'top', height: 'auto', paddingTop: 12, paddingBottom: 12, whiteSpace: 'normal' }}>
                        <Typography
                          textColor="neutral800"
                          style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
                        >
                          {value}
                        </Typography>
                      </Td>
                    </Tr>
                  ))}
                </Tbody>
              </Table>
              {!!viewing.items?.length && (
                // An INVOICED refund's elements, with the values stored when it was created.
                <Flex direction="column" alignItems="stretch" gap={2} paddingTop={5}>
                  <Typography variant="sigma" textColor="neutral600">
                    {t('ecommerce.orders.refunds.details.elements')}
                  </Typography>
                  <Table colCount={ELEMENT_COLUMNS.length} rowCount={viewing.items.length + 1}>
                    <Thead>
                      <Tr>
                        {ELEMENT_COLUMNS.map((c) => (
                          <Th key={c}>
                            <ColumnLabel column={c}>{t(`ecommerce.orders.refunds.details.elementColumns.${c}`)}</ColumnLabel>
                          </Th>
                        ))}
                      </Tr>
                    </Thead>
                    <Tbody>
                      {refundItemRows(viewing.items, invoices).map((row) => (
                        <Tr key={row.key}>
                          <Td style={FIT_CELL}>
                            <Typography textColor="neutral800">{row.invoice}</Typography>
                          </Td>
                          <Td style={PRODUCT_CELL}>
                            <Flex direction="column" alignItems="flex-start" gap={1}>
                              <Typography textColor="neutral800">
                                {row.name === null
                                  ? '—'
                                  : row.kind === 'SHIPPING'
                                    ? t('ecommerce.orders.invoices.lines.shipping', { name: row.name })
                                    : row.name}
                              </Typography>
                              {row.kind === 'ITEM' && row.orderLineId !== null && giftLineIds.has(row.orderLineId) && (
                                <ToneBadge variant="success">{t('ecommerce.orders.detail.lines.gift')}</ToneBadge>
                              )}
                            </Flex>
                          </Td>
                          <Td style={FIT_CELL}>
                            <Typography textColor="neutral800">{row.quantity}</Typography>
                          </Td>
                          <Td style={FIT_CELL}>
                            <Typography textColor="neutral800">{money(row.value)}</Typography>
                          </Td>
                        </Tr>
                      ))}
                    </Tbody>
                  </Table>
                </Flex>
              )}
            </Modal.Body>
            <Modal.Footer>
              <span />
              <Button variant="secondary" onClick={() => setViewing(null)}>{t('ecommerce.orders.refunds.details.close')}</Button>
            </Modal.Footer>
          </Modal.Content>
        </Modal.Root>
      )}

      <ConfirmModal
        key={`resume-${resuming?.id ?? 0}`}
        open={canRefund && !!resuming}
        title={t('ecommerce.orders.refunds.stuck.resumeTitle')}
        text={t('ecommerce.orders.refunds.stuck.warning')}
        confirm={{
          variant: 'danger-light',
          button: t('ecommerce.orders.refunds.stuck.resumeConfirm'),
          action: () => {
            const target = resuming;
            setResuming(null);
            if (target) resume(target);
          },
        }}
        cancel={{ button: t('ecommerce.orders.refunds.stuck.cancel'), action: () => setResuming(null) }}
      />

      <ActionConfirmModal
        open={canRefund && !!removing}
        title={t('ecommerce.orders.refunds.remove.title')}
        text={removing ? t('ecommerce.orders.refunds.remove.text', { id: removing.id, amount: money(removing.amount) }) : ''}
        confirmLabel={t('ecommerce.orders.refunds.remove.confirm')}
        cancelLabel={t('ecommerce.orders.refunds.remove.cancel')}
        onConfirm={() => {
          const target = removing;
          setRemoving(null);
          if (target) remove(target);
        }}
        onCancel={() => setRemoving(null)}
      />

      {crediting && (
        <RefundCreditNoteModal
          key={`credit-${crediting.id}`}
          refund={crediting}
          invoices={invoices}
          giftLineIds={giftLineIds}
          onClose={() => setCrediting(null)}
          onIssued={() => {
            setCrediting(null);
            onChanged();
          }}
        />
      )}

      {canRefund && marking && (
        <Modal.Root open onOpenChange={(next: boolean) => !next && !busy && setMarking(null)}>
          <Modal.Content>
            <Modal.Header>
              <Modal.Title>{t('ecommerce.orders.refunds.stuck.markTitle')}</Modal.Title>
            </Modal.Header>
            <Modal.Body>
              <Flex direction="column" alignItems="stretch" gap={4}>
                <Box padding={3} background="danger100" hasRadius>
                  <Typography variant="omega" textColor="danger700">
                    {t('ecommerce.orders.refunds.stuck.warning')}
                  </Typography>
                </Box>
                <Typography variant="omega" textColor="neutral800">
                  {t('ecommerce.orders.refunds.stuck.markText')}
                </Typography>
                {summaryLine(t, money, marking)}
                <Field.Root
                  name="note"
                  error={note.trim().length > MAX_LONG_TEXT ? t('ecommerce.orders.errors.too_long') : undefined}
                >
                  <Field.Label>{t('ecommerce.orders.refunds.stuck.note')}</Field.Label>
                  <Textarea value={note} onChange={(e: any) => setNote(e.target.value)} />
                  <Field.Error />
                </Field.Root>
              </Flex>
            </Modal.Body>
            <Modal.Footer>
              <Button variant="tertiary" onClick={() => setMarking(null)} disabled={busy}>
                {t('ecommerce.orders.refunds.stuck.cancel')}
              </Button>
              <Button
                variant="danger-light"
                loading={busy}
                disabled={note.trim().length > MAX_LONG_TEXT}
                onClick={() => markFailed(marking)}
              >
                {t('ecommerce.orders.refunds.stuck.markConfirm')}
              </Button>
            </Modal.Footer>
          </Modal.Content>
        </Modal.Root>
      )}
    </>
  );
};

/** "#12 · €10.00" — which refund the dialog is about. */
const summaryLine = (
  t: (id: string, values?: Record<string, any>, defaultMessage?: string) => string,
  money: (cents: number) => string,
  r: RefundView
) => (
  <Typography variant="pi" textColor="neutral600">
    #{r.id} · {t(`ecommerce.orders.refund.methods.${r.method}`, undefined, r.method)} · {money(r.amount)}
  </Typography>
);

export default RefundsTable;
