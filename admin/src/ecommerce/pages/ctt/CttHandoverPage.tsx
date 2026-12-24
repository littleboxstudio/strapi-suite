import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import { useNotification } from '@strapi/strapi/admin';
import {
  Box,
  Button,
  Checkbox,
  Field,
  Flex,
  Grid,
  Loader,
  Modal,
  Table,
  Tbody,
  Td,
  TextInput,
  Th,
  Thead,
  Tr,
  Typography,
  VisuallyHidden,
} from '@strapi/design-system';
import { getTranslation } from '../../../core/utils/getTranslation';
import { HeaderActions } from '../../components/HeaderActions';
import { ActionConfirmModal } from '../../components/ActionConfirmModal';
import { DateInput } from '../../components/DateInput';
import ListPagination from '../../components/ListPagination';
import FetchCttPending from '../../usecases/ctt/fetchCttPending';
import FetchCttHandovers from '../../usecases/ctt/fetchCttHandovers';
import CloseCttAtStore from '../../usecases/ctt/closeCttAtStore';
import RequestCttPickup from '../../usecases/ctt/requestCttPickup';
import FetchCttCertificate from '../../usecases/ctt/fetchCttCertificate';
import FetchCttUnresolved from '../../usecases/ctt/fetchCttUnresolved';
import ConfirmCttHandover from '../../usecases/ctt/confirmCttHandover';
import ReleaseCttHandover from '../../usecases/ctt/releaseCttHandover';
import {
  cttErrorDetail,
  cttErrorMessageId,
  certificateLinks,
  type CttCertificateLink,
  cttProposedDate,
  handoverSuccessMessage,
  lisbonToday,
  pickupDraftFor,
  pickupDraftToInput,
  selectableIds,
  type CttPickupDraft,
  type CttPickupField,
} from '../../utils/cttHandovers';
import type { CttHandover, CttHandoverResult, CttPending, CttPendingShipment } from '../../cttTypes';

type PageInfo = { page: number; pageCount: number };

/**
 * "Expedição CTT" (spec 7.3): the CTT shipments not yet handed over, closed at a CTT store or
 * collected by a scheduled pickup (both close them at CTT), and the previous handovers with their
 * acceptance certificates. Nothing here touches the order: the state lives in the module's tables.
 */
const CttHandoverPage = () => {
  const { formatMessage, formatDate, locale } = useIntl();
  const { toggleNotification } = useNotification();
  const t = (id: string, values?: Record<string, string | number>) =>
    formatMessage({ id: getTranslation(id) }, values);

  const [pending, setPending] = useState<CttPending | null>(null);
  const [inactive, setInactive] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [history, setHistory] = useState<CttHandover[]>([]);
  const [historyPage, setHistoryPage] = useState(1);
  const [pageInfo, setPageInfo] = useState<PageInfo>({ page: 1, pageCount: 1 });
  const [busy, setBusy] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [unresolved, setUnresolved] = useState<CttHandover[]>([]);
  const [resolving, setResolving] = useState<{ handover: CttHandover; action: 'confirm' | 'release' } | null>(null);
  const [pickup, setPickup] = useState<CttPickupDraft | null>(null);
  const [pickupErrors, setPickupErrors] = useState<CttPickupField[]>([]);
  const [pickupError, setPickupError] = useState<string | null>(null);
  const [printing, setPrinting] = useState<CttHandover | null>(null);
  const historyRequest = useRef(0);

  const errorText = (err: unknown, fallback: string) => {
    const text = t(cttErrorMessageId(err, fallback));
    const detail = cttErrorDetail(err);
    return detail ? `${text} ${detail}` : text;
  };
  const isInactive = (err: unknown) => cttErrorMessageId(err, '') === 'ecommerce.ctt.errors.CARRIER_NOT_CONFIGURED';

  const loadPending = useCallback(() => {
    new FetchCttPending()
      .execute(locale)
      .then((data) => {
        setPending(data);
        setInactive(false);
        setLoadError(false);
        // A shipment that left the list (handed over, cancelled) is no longer selected.
        setSelected((prev) => new Set([...prev].filter((id) => data.shipments.some((s) => s.id === id))));
      })
      .catch((err) => {
        if (isInactive(err)) setInactive(true);
        else setLoadError(true);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locale]);

  const loadHistory = useCallback(() => {
    const current = ++historyRequest.current;
    new FetchCttHandovers()
      .execute(historyPage)
      .then((data) => {
        if (current !== historyRequest.current) return;
        setHistory(data.results);
        setPageInfo({ page: data.pagination?.page ?? historyPage, pageCount: data.pagination?.pageCount ?? 1 });
      })
      .catch(() => undefined);
  }, [historyPage]);

  const loadUnresolved = useCallback(() => {
    new FetchCttUnresolved()
      .execute()
      .then((list) => setUnresolved(Array.isArray(list) ? list : []))
      .catch(() => undefined);
  }, []);

  useEffect(loadPending, [loadPending]);
  useEffect(loadUnresolved, [loadUnresolved]);
  useEffect(loadHistory, [loadHistory]);

  const shipments = pending?.shipments ?? [];
  const chosen = useMemo(() => shipments.filter((s) => selected.has(s.id)), [shipments, selected]);
  // "Select all" leaves out the shipments CTT already moved (likely closed on the portal).
  const selectable = useMemo(() => selectableIds(shipments), [shipments]);
  const allChecked = selectable.length > 0 && selectable.every((id) => selected.has(id));

  const toggle = (id: number, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  /** A tab opened in the click handler itself, so the browser does not block it as a popup. */
  const blankWindow = (): Window | null => {
    const win = window.open('', '_blank');
    if (win) win.opener = null;
    return win;
  };

  /** Opens the certificate in a new tab to print it (the tab opens in the click itself). */
  const openCertificate = async (handoverId: number, link: CttCertificateLink) => {
    const win = blankWindow();
    try {
      const blob = await new FetchCttCertificate().execute(handoverId, link.documentId);
      const url = URL.createObjectURL(blob);
      if (win) {
        win.location.href = url;
      } else {
        const a = document.createElement('a');
        a.href = url;
        a.download = link.filename;
        a.click();
      }
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      win?.close();
      toggleNotification({ type: 'danger', message: errorText(err, 'ecommerce.ctt.certificate.error') });
    }
  };

  const refresh = () => {
    loadPending();
    loadUnresolved();
    setHistoryPage(1);
    loadHistory();
  };

  const afterHandover = (handover: CttHandoverResult, action: 'store' | 'pickup') => {
    setSelected(new Set());
    refresh();
    const message = handoverSuccessMessage(handover, action);
    toggleNotification({ type: message.type, message: t(message.id, message.values) });
  };

  /**
   * Closes the selected shipments at CTT. Nothing opens: the button loads meanwhile and the
   * certificates (one per product) are printed from "Previous handovers", refreshed at the end.
   */
  const close = async () => {
    setConfirmClose(false);
    if (busy || !chosen.length) return;
    setBusy(true);
    try {
      const handover = await new CloseCttAtStore().execute(chosen.map((s) => s.id));
      afterHandover(handover, 'store');
    } catch (err) {
      toggleNotification({ type: 'danger', message: errorText(err, 'ecommerce.ctt.store.error') });
      loadPending();
      loadUnresolved();
    } finally {
      setBusy(false);
    }
  };

  const resolve = async () => {
    if (!resolving || busy) return;
    const { handover, action } = resolving;
    setResolving(null);
    setBusy(true);
    try {
      if (action === 'confirm') await new ConfirmCttHandover().execute(handover.id);
      else await new ReleaseCttHandover().execute(handover.id);
      toggleNotification({ type: 'success', message: t(`ecommerce.ctt.unresolved.${action}.success`) });
    } catch (err) {
      toggleNotification({ type: 'danger', message: errorText(err, `ecommerce.ctt.unresolved.${action}.error`) });
    } finally {
      setBusy(false);
      refresh();
    }
  };

  const openPickup = () => {
    if (!pending || !chosen.length) return;
    setPickup(pickupDraftFor(chosen, pending.contact, lisbonToday()));
    setPickupErrors([]);
    setPickupError(null);
  };

  const submitPickup = async () => {
    if (!pickup || busy) return;
    const { input, errors } = pickupDraftToInput(pickup);
    if (!input) {
      setPickupErrors(errors);
      return;
    }
    setBusy(true);
    setPickupError(null);
    try {
      const handover = await new RequestCttPickup().execute(
        chosen.map((s) => s.id),
        input
      );
      setPickup(null);
      afterHandover(handover, 'pickup');
    } catch (err) {
      const proposed = cttProposedDate(err);
      const text = errorText(err, 'ecommerce.ctt.pickup.error');
      setPickupError(proposed ? `${text} ${t('ecommerce.ctt.pickup.proposedRetry', { date: proposed })}` : text);
      loadPending();
      loadUnresolved();
    } finally {
      setBusy(false);
    }
  };

  const edit = (field: keyof CttPickupDraft, value: string) => {
    setPickup((prev) => (prev ? { ...prev, [field]: value } : prev));
    setPickupErrors((prev) => prev.filter((f) => f !== field));
  };

  const fieldError = (field: CttPickupField) =>
    pickupErrors.includes(field) ? t(`ecommerce.ctt.pickup.invalid.${field}`) : undefined;

  const when = (iso: string | null) => (iso ? formatDate(iso, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
  const grams = (g: number) => (g > 0 ? `${(g / 1000).toLocaleString(locale, { maximumFractionDigits: 3 })} kg` : '—');

  if (inactive) {
    return (
      <Flex direction="column" alignItems="center" gap={3} padding={10} background="neutral0" shadow="tableShadow" hasRadius>
        <Typography variant="beta" tag="h1">
          {t('ecommerce.ctt.title')}
        </Typography>
        <Typography variant="omega" textColor="neutral600" textAlign="center">
          {t('ecommerce.ctt.inactive')}
        </Typography>
      </Flex>
    );
  }

  const numberField = (field: 'heightCm' | 'lengthCm' | 'widthCm') => (
    <Field.Root name={field} required error={fieldError(field)}>
      <Field.Label>{t(`ecommerce.ctt.pickup.fields.${field}`)}</Field.Label>
      <TextInput inputMode="numeric" value={pickup?.[field] ?? ''} onChange={(e: any) => edit(field, e.target.value)} />
      <Field.Error />
    </Field.Root>
  );

  return (
    <Flex direction="column" alignItems="stretch" gap={6}>
      <HeaderActions>
        <Button variant="secondary" disabled={busy || !chosen.length} onClick={openPickup}>
          {t('ecommerce.ctt.pickup.action')}
        </Button>
        <Button disabled={busy || !chosen.length} loading={busy} onClick={() => setConfirmClose(true)}>
          {t('ecommerce.ctt.store.action')}
        </Button>
      </HeaderActions>

      <Box>
        <Typography variant="alpha" tag="h1">
          {t('ecommerce.ctt.title')}
        </Typography>
        <Box paddingTop={1}>
          <Typography variant="omega" textColor="neutral600">
            {t('ecommerce.ctt.description')}
          </Typography>
        </Box>
      </Box>

      {unresolved.length > 0 && (
        <Flex direction="column" alignItems="stretch" gap={3}>
          <Typography variant="delta" tag="h2">
            {t('ecommerce.ctt.unresolved.title')}
          </Typography>
          <Typography variant="omega" textColor="warning600">
            {t('ecommerce.ctt.unresolved.description')}
          </Typography>
          <Table colCount={5} rowCount={unresolved.length + 1}>
            <Thead>
              <Tr>
                {(['createdAt', 'kind', 'shipments', 'status'] as const).map((col) => (
                  <Th key={col}>
                    <Typography variant="sigma">{t(`ecommerce.ctt.unresolved.table.${col}`)}</Typography>
                  </Th>
                ))}
                <Th>
                  <VisuallyHidden>{t('ecommerce.ctt.unresolved.table.actions')}</VisuallyHidden>
                </Th>
              </Tr>
            </Thead>
            <Tbody>
              {unresolved.map((h) => (
                <Tr key={h.id}>
                  <Td>
                    <Typography textColor="neutral800">{when(h.createdAt)}</Typography>
                  </Td>
                  <Td>
                    <Typography textColor="neutral800">{t(`ecommerce.ctt.history.kind.${h.kind}`)}</Typography>
                  </Td>
                  <Td>
                    <Typography textColor="neutral800">{h.objectCodes.join(', ')}</Typography>
                  </Td>
                  <Td>
                    <Typography textColor="warning600">{t(`ecommerce.ctt.unresolved.status.${h.status}`)}</Typography>
                  </Td>
                  <Td>
                    <Flex gap={2} justifyContent="flex-end">
                      <Button
                        variant="secondary"
                        size="S"
                        disabled={busy}
                        onClick={() => setResolving({ handover: h, action: 'confirm' })}
                      >
                        {t('ecommerce.ctt.unresolved.confirm.action')}
                      </Button>
                      <Button
                        variant="danger-light"
                        size="S"
                        disabled={busy}
                        onClick={() => setResolving({ handover: h, action: 'release' })}
                      >
                        {t('ecommerce.ctt.unresolved.release.action')}
                      </Button>
                    </Flex>
                  </Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        </Flex>
      )}

      <Flex direction="column" alignItems="stretch" gap={3}>
        <Typography variant="delta" tag="h2">
          {t('ecommerce.ctt.pending.title')}
        </Typography>
        {loadError && <Typography textColor="danger600">{t('ecommerce.ctt.pending.error')}</Typography>}
        {!pending && !loadError && (
          <Flex justifyContent="center" padding={8}>
            <Loader />
          </Flex>
        )}
        {pending && shipments.length === 0 && (
          <Flex justifyContent="center" padding={8} background="neutral0" shadow="tableShadow" hasRadius>
            <Typography variant="omega" textColor="neutral600">
              {t('ecommerce.ctt.pending.empty')}
            </Typography>
          </Flex>
        )}
        {shipments.length > 0 && (
          <>
            <Table colCount={7} rowCount={shipments.length + 1}>
              <Thead>
                <Tr>
                  <Th>
                    <Checkbox
                      aria-label={t('ecommerce.ctt.pending.selectAll')}
                      checked={allChecked ? true : chosen.length ? 'indeterminate' : false}
                      onCheckedChange={(next: boolean | 'indeterminate') =>
                        setSelected(next === true ? new Set(selectable) : new Set())
                      }
                    />
                  </Th>
                  {(['order', 'customer', 'service', 'object', 'weight', 'createdAt'] as const).map((col) => (
                    <Th key={col}>
                      <Typography variant="sigma">{t(`ecommerce.ctt.pending.table.${col}`)}</Typography>
                    </Th>
                  ))}
                </Tr>
              </Thead>
              <Tbody>
                {shipments.map((s: CttPendingShipment) => (
                  <Tr key={s.id}>
                    <Td>
                      <Checkbox
                        aria-label={t('ecommerce.ctt.pending.select', { object: s.objectCode })}
                        checked={selected.has(s.id)}
                        onCheckedChange={(next: boolean | 'indeterminate') => toggle(s.id, next === true)}
                      />
                    </Td>
                    <Td>
                      <Typography textColor="neutral800">{s.orderReference ?? '—'}</Typography>
                    </Td>
                    <Td>
                      <Typography textColor="neutral800">{s.customerName || '—'}</Typography>
                    </Td>
                    <Td>
                      <Typography textColor="neutral800">{s.serviceName}</Typography>
                    </Td>
                    <Td>
                      <Typography textColor="neutral800" fontWeight="semiBold">
                        {s.objectCode}
                      </Typography>
                      {s.likelyHandedOver && (
                        <Typography variant="pi" textColor="warning600" tag="p">
                          {t('ecommerce.ctt.pending.likelyHandedOver')}
                        </Typography>
                      )}
                    </Td>
                    <Td>
                      <Typography textColor="neutral800">{grams(s.weightGrams)}</Typography>
                    </Td>
                    <Td>
                      <Typography textColor="neutral800">{when(s.createdAt)}</Typography>
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
            <Typography variant="pi" textColor="neutral600">
              {t('ecommerce.ctt.pending.selected', { count: chosen.length, total: shipments.length })}
            </Typography>
          </>
        )}
      </Flex>

      <Flex direction="column" alignItems="stretch" gap={3}>
        <Typography variant="delta" tag="h2">
          {t('ecommerce.ctt.history.title')}
        </Typography>
        {history.length === 0 ? (
          <Flex justifyContent="center" padding={8} background="neutral0" shadow="tableShadow" hasRadius>
            <Typography variant="omega" textColor="neutral600">
              {t('ecommerce.ctt.history.empty')}
            </Typography>
          </Flex>
        ) : (
          <>
            <Table colCount={5} rowCount={history.length + 1}>
              <Thead>
                <Tr>
                  {(['createdAt', 'kind', 'shipments', 'pickup'] as const).map((col) => (
                    <Th key={col}>
                      <Typography variant="sigma">{t(`ecommerce.ctt.history.table.${col}`)}</Typography>
                    </Th>
                  ))}
                  <Th>
                    <VisuallyHidden>{t('ecommerce.ctt.history.table.certificate')}</VisuallyHidden>
                  </Th>
                </Tr>
              </Thead>
              <Tbody>
                {history.map((h) => {
                  const hasCertificates = certificateLinks(h).length > 0;
                  return (
                  <Tr key={h.id}>
                    <Td>
                      <Typography textColor="neutral800">{when(h.createdAt)}</Typography>
                    </Td>
                    <Td>
                      <Typography textColor="neutral800">{t(`ecommerce.ctt.history.kind.${h.kind}`)}</Typography>
                    </Td>
                    <Td>
                      <Typography textColor="neutral800" title={h.objectCodes.join(', ')}>
                        {t('ecommerce.ctt.history.shipments', { count: h.shipmentIds.length })}
                      </Typography>
                    </Td>
                    <Td>
                      {h.kind === 'PICKUP' ? (
                        <Flex direction="column" alignItems="flex-start" gap={1}>
                          <Typography textColor="neutral800">
                            {t('ecommerce.ctt.history.pickupSummary', {
                              id: h.pickupId ?? '—',
                              date: h.pickupDate ?? '—',
                              period: h.pickupPeriod ? t(`ecommerce.ctt.periods.${h.pickupPeriod}`) : '—',
                            })}
                          </Typography>
                          {h.proposedDate && (
                            <Typography variant="pi" textColor="warning600">
                              {t('ecommerce.ctt.history.proposed', { date: h.proposedDate })}
                            </Typography>
                          )}
                        </Flex>
                      ) : (
                        <Typography textColor="neutral600">—</Typography>
                      )}
                    </Td>
                    <Td>
                      <Box style={{ textAlign: 'right' }}>
                        {hasCertificates ? (
                          <Button variant="tertiary" size="S" onClick={() => setPrinting(h)}>
                            {t('ecommerce.ctt.certificate.print')}
                          </Button>
                        ) : (
                          <Typography variant="pi" textColor="neutral600">
                            {t('ecommerce.ctt.certificate.none')}
                          </Typography>
                        )}
                      </Box>
                    </Td>
                  </Tr>
                  );
                })}
              </Tbody>
            </Table>
            <ListPagination page={pageInfo.page} pageCount={pageInfo.pageCount} onChange={setHistoryPage} />
          </>
        )}
      </Flex>

      <ActionConfirmModal
        open={confirmClose}
        title={t('ecommerce.ctt.store.confirmTitle')}
        text={t('ecommerce.ctt.store.confirmText', { count: chosen.length })}
        confirmLabel={t('ecommerce.ctt.store.confirm')}
        cancelLabel={t('ecommerce.ctt.cancel')}
        confirmVariant="default"
        onConfirm={() => void close()}
        onCancel={() => setConfirmClose(false)}
      />

      <ActionConfirmModal
        open={resolving !== null}
        title={resolving ? t(`ecommerce.ctt.unresolved.${resolving.action}.title`) : ''}
        text={resolving ? t(`ecommerce.ctt.unresolved.${resolving.action}.text`, { objects: resolving.handover.objectCodes.join(', ') }) : ''}
        confirmLabel={resolving ? t(`ecommerce.ctt.unresolved.${resolving.action}.action`) : ''}
        cancelLabel={t('ecommerce.ctt.cancel')}
        confirmVariant={resolving?.action === 'release' ? 'danger' : 'default'}
        onConfirm={resolve}
        onCancel={() => setResolving(null)}
      />

      {printing && (
        <Modal.Root open onOpenChange={(next: boolean) => !next && setPrinting(null)}>
          <Modal.Content>
            <Modal.Header>
              <Modal.Title>{t('ecommerce.ctt.certificate.modalTitle')}</Modal.Title>
            </Modal.Header>
            <Modal.Body>
              <Flex direction="column" alignItems="stretch" gap={4}>
                <Typography variant="omega" textColor="neutral600">
                  {t('ecommerce.ctt.certificate.modalHint')}
                </Typography>
                <Table colCount={2} rowCount={certificateLinks(printing).length}>
                  <Tbody>
                    {certificateLinks(printing).map((link) => (
                      <Tr key={link.documentId ?? 'first'}>
                        <Td>
                          <Typography textColor="neutral800">
                            {link.serviceIds.length
                              ? link.serviceIds.map((id) => t(`ecommerce.settings.cttServices.services.${id}`)).join(', ')
                              : '—'}
                          </Typography>
                        </Td>
                        <Td>
                          <Flex justifyContent="flex-end">
                            <Button variant="secondary" size="S" onClick={() => openCertificate(printing.id, link)}>
                              {t(link.label.id, link.label.values)}
                            </Button>
                          </Flex>
                        </Td>
                      </Tr>
                    ))}
                  </Tbody>
                </Table>
              </Flex>
            </Modal.Body>
            <Modal.Footer>
              <Button variant="tertiary" onClick={() => setPrinting(null)}>
                {t('ecommerce.ctt.certificate.close')}
              </Button>
            </Modal.Footer>
          </Modal.Content>
        </Modal.Root>
      )}

      {pickup && (
        <Modal.Root open onOpenChange={(next: boolean) => !next && !busy && setPickup(null)}>
          <Modal.Content>
            <Modal.Header>
              <Modal.Title>{t('ecommerce.ctt.pickup.title')}</Modal.Title>
            </Modal.Header>
            <Modal.Body>
              <Flex direction="column" alignItems="stretch" gap={4}>
                <Typography variant="omega" textColor="neutral600">
                  {t('ecommerce.ctt.pickup.intro', { count: chosen.length })}
                </Typography>
                <Grid.Root gap={4}>
                  <Grid.Item col={6} s={12} direction="column" alignItems="stretch">
                    <Field.Root name="date" required error={fieldError('date')}>
                      <Field.Label>{t('ecommerce.ctt.pickup.fields.date')}</Field.Label>
                      <DateInput
                        type="date"
                        value={pickup.date}
                        min={lisbonToday()}
                        onChange={(e: any) => edit('date', e.target.value)}
                      />
                      <Field.Error />
                    </Field.Root>
                  </Grid.Item>
                  <Grid.Item col={6} s={12} direction="column" alignItems="stretch">
                    <Field.Root name="contactName" required error={fieldError('contactName')}>
                      <Field.Label>{t('ecommerce.ctt.pickup.fields.contactName')}</Field.Label>
                      <TextInput value={pickup.contactName} onChange={(e: any) => edit('contactName', e.target.value)} />
                      <Field.Error />
                    </Field.Root>
                  </Grid.Item>
                  <Grid.Item col={6} s={12} direction="column" alignItems="stretch">
                    <Field.Root name="phone" required error={fieldError('phone')}>
                      <Field.Label>{t('ecommerce.ctt.pickup.fields.phone')}</Field.Label>
                      <TextInput value={pickup.phone} onChange={(e: any) => edit('phone', e.target.value)} />
                      <Field.Error />
                    </Field.Root>
                  </Grid.Item>
                  <Grid.Item col={12} direction="column" alignItems="stretch">
                    <Field.Root name="email" error={fieldError('email')}>
                      <Field.Label>{t('ecommerce.ctt.pickup.fields.email')}</Field.Label>
                      <TextInput type="email" value={pickup.email} onChange={(e: any) => edit('email', e.target.value)} />
                      <Field.Error />
                    </Field.Root>
                  </Grid.Item>
                  <Grid.Item col={4} s={12} direction="column" alignItems="stretch">
                    {numberField('heightCm')}
                  </Grid.Item>
                  <Grid.Item col={4} s={12} direction="column" alignItems="stretch">
                    {numberField('lengthCm')}
                  </Grid.Item>
                  <Grid.Item col={4} s={12} direction="column" alignItems="stretch">
                    {numberField('widthCm')}
                  </Grid.Item>
                </Grid.Root>
                <Typography variant="pi" textColor="neutral600">
                  {t('ecommerce.ctt.pickup.sizesHint')}
                </Typography>
                {pickupError && <Typography textColor="danger600">{pickupError}</Typography>}
              </Flex>
            </Modal.Body>
            <Modal.Footer>
              <Button variant="tertiary" disabled={busy} onClick={() => setPickup(null)}>
                {t('ecommerce.ctt.cancel')}
              </Button>
              <Button loading={busy} onClick={submitPickup}>
                {t('ecommerce.ctt.pickup.submit')}
              </Button>
            </Modal.Footer>
          </Modal.Content>
        </Modal.Root>
      )}
    </Flex>
  );
};

export { CttHandoverPage };
