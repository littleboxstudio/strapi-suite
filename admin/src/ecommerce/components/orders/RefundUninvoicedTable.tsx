import { useIntl } from 'react-intl';
import {
  Box,
  Checkbox,
  Field,
  Flex,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  Typography,
  VisuallyHidden,
} from '@strapi/design-system';
import { getTranslation } from '../../../core/utils/getTranslation';
import { useFormatCents } from '../../hooks/useCurrency';
import type { RefundLinesQuote, RefundPreview } from '../../orderTypes';
import ColumnLabel from '../ColumnLabel';
import { ToneBadge } from './StatusBadges';
import QuantityInput from './QuantityInput';
import { FIT_CELL, PRODUCT_CELL } from './lineCells';

const COLUMNS = ['name', 'quantityLeft', 'quantity', 'value'] as const;

type Props = {
  elements: NonNullable<RefundPreview['uninvoicedElements']>;
  /** Units chosen per order line. */
  lines: Record<number, number>;
  /** Shipping lines chosen. */
  shipping: number[];
  /** The server's value of the chosen units; null while it is being computed. */
  quote: RefundLinesQuote | null;
  quantityLabel: string;
  disabled?: boolean;
  /** The order's gift lines: they show the gift badge. */
  giftLineIds?: Set<number>;
  onChooseLine: (orderLineId: number, quantity: number) => void;
  onChooseShipping: (shippingLineId: number, chosen: boolean) => void;
};

/**
 * What a refund may give back that no invoice holds (2026-12-17), under a sigma title: whole units
 * of order lines (an input; they leave the order) and whole shipping lines (a checkbox). The units'
 * value is the server's (their share of the order discount off).
 */
const RefundUninvoicedTable = ({
  elements,
  lines,
  shipping,
  quote,
  quantityLabel,
  disabled,
  giftLineIds,
  onChooseLine,
  onChooseShipping,
}: Props) => {
  const formatCents = useFormatCents();
  const { formatMessage, locale } = useIntl();
  const t = (id: string, values?: Record<string, any>) => formatMessage({ id: getTranslation(id) }, values);
  const p = 'ecommerce.orders.refunds.creditNote';
  const money = (cents: number) => formatCents(cents, locale);
  const rows = elements.lines.length + elements.shipping.length;
  if (!rows) return null;
  const quoted = new Map((quote?.lines ?? []).map((l) => [l.orderLineId, l.value]));

  return (
    <Flex direction="column" alignItems="stretch" gap={2}>
      <Typography variant="sigma" textColor="neutral600">
        {t('ecommerce.orders.refund.uninvoiced.title')}
      </Typography>
      <Table colCount={COLUMNS.length} rowCount={rows + 1}>
        <Thead>
          <Tr>
            {COLUMNS.map((c) => (
              <Th key={c}>
                <ColumnLabel column={c}>{c === 'quantity' ? quantityLabel : t(`${p}.columns.${c}`)}</ColumnLabel>
              </Th>
            ))}
          </Tr>
        </Thead>
        <Tbody>
          {elements.lines.map((line) => {
            const quantity = lines[line.orderLineId] ?? 0;
            const error =
              quantity > line.available
                ? t('ecommerce.orders.invoices.issue.atMost', { max: line.available })
                : undefined;
            const value = quantity > 0 ? quoted.get(line.orderLineId) : 0;
            return (
              <Tr key={`l:${line.orderLineId}`}>
                <Td style={PRODUCT_CELL}>
                  <Flex direction="column" alignItems="flex-start" gap={1}>
                    <Typography textColor="neutral800">{line.name}</Typography>
                    {(line.option || line.sku) && (
                      <Typography variant="pi" textColor="neutral600">
                        {[line.option, line.sku].filter(Boolean).join(' · ')}
                      </Typography>
                    )}
                    {giftLineIds?.has(line.orderLineId) && (
                      <ToneBadge variant="success">{t('ecommerce.orders.detail.lines.gift')}</ToneBadge>
                    )}
                  </Flex>
                </Td>
                <Td style={FIT_CELL}>
                  <Typography textColor="neutral800">{line.available}</Typography>
                </Td>
                <Td style={FIT_CELL}>
                  <Box style={{ width: 120 }}>
                    <Field.Root name={`line-${line.orderLineId}`} error={error}>
                      <VisuallyHidden>
                        <Field.Label>{quantityLabel}</Field.Label>
                      </VisuallyHidden>
                      <QuantityInput
                        value={quantity}
                        disabled={disabled}
                        onChange={(q) => onChooseLine(line.orderLineId, q)}
                      />
                      <Field.Error />
                    </Field.Root>
                  </Box>
                </Td>
                <Td style={FIT_CELL}>
                  <Typography textColor="neutral800">{value === undefined ? '…' : money(value)}</Typography>
                </Td>
              </Tr>
            );
          })}
          {elements.shipping.map((line) => {
            const name = t('ecommerce.orders.invoices.lines.shipping', { name: line.name });
            const chosen = shipping.includes(line.shippingLineId);
            return (
              <Tr key={`s:${line.shippingLineId}`}>
                <Td style={PRODUCT_CELL}>
                  <Typography textColor="neutral800">{name}</Typography>
                </Td>
                <Td style={FIT_CELL}>
                  <Typography textColor="neutral800">1</Typography>
                </Td>
                <Td style={FIT_CELL}>
                  <Checkbox
                    aria-label={name}
                    disabled={disabled}
                    checked={chosen}
                    onCheckedChange={(checked: boolean | 'indeterminate') =>
                      onChooseShipping(line.shippingLineId, checked === true)
                    }
                  />
                </Td>
                <Td style={FIT_CELL}>
                  <Typography textColor="neutral800">{money(chosen ? line.value : 0)}</Typography>
                </Td>
              </Tr>
            );
          })}
        </Tbody>
      </Table>
    </Flex>
  );
};

export default RefundUninvoicedTable;
