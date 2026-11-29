import { useIntl } from 'react-intl';
import { Box, Button, Flex, Table, Tbody, Td, Th, Thead, Tr, Typography } from '@strapi/design-system';
import { getTranslation } from '../../../core/utils/getTranslation';
import { useFormatCents } from '../../hooks/useCurrency';
import { hasRowActions, type ShippingLineRow } from '../../utils/orderEditing';
import type { BadgeVariant } from '../../utils/statusBadges';
import type { ShippingLineView } from '../../orderTypes';
import ColumnLabel from '../ColumnLabel';
import EmptyNote from './EmptyNote';
import { ToneBadge } from './StatusBadges';

const BADGE_VARIANT: Record<ShippingLineRow['badges'][number], BadgeVariant> = {
  PAID: 'success',
  UNPAID: 'danger',
  INVOICED: 'secondary',
};

type Props = {
  rows: ShippingLineRow[];
  /** Called by a row's Edit button (rows without actions have none). */
  onEdit?: (line: ShippingLineView) => void;
  /** Called by a row's Remove button. */
  onRemove?: (line: ShippingLineView) => void;
};

/**
 * The order's shipping charges, one row per line (spec 6.3). Every row shows its own amount, so the
 * rows add up to the charge; corrections sit, muted and indented, under the line they correct.
 */
const ShippingChargesTable = ({ rows, onEdit, onRemove }: Props) => {
  const formatCents = useFormatCents();
  const { formatMessage, formatDate, locale } = useIntl();
  const t = (id: string, values?: Record<string, any>, defaultMessage?: string) =>
    formatMessage({ id: getTranslation(id), defaultMessage }, values);
  const money = (cents: number) => formatCents(cents, locale);
  // Only the buttons this table can show: no button on any row, no Actions column.
  const shown = (actions: ShippingLineRow['actions']) =>
    actions.filter((a) => (a === 'EDIT' && !!onEdit) || (a === 'REMOVE' && !!onRemove));
  const columns = [
    'method',
    'date',
    'amount',
    'status',
    ...(hasRowActions(rows.map((r) => ({ actions: shown(r.actions) }))) ? ['actions'] : []),
  ];

  if (!rows.length) return <EmptyNote>{t('ecommerce.orders.shippingCharges.empty')}</EmptyNote>;

  return (
    <Box style={{ overflowX: 'auto' }}>
      <Table colCount={columns.length} rowCount={rows.length + 1}>
        <Thead>
          <Tr>
            {columns.map((c) => (
              <Th key={c}>
                <ColumnLabel column={c}>{t(`ecommerce.orders.shippingCharges.columns.${c}`)}</ColumnLabel>
              </Th>
            ))}
          </Tr>
        </Thead>
        <Tbody>
          {rows.map(({ line, badges, actions, correctionOf, now }) => {
            const correction = correctionOf !== null;
            const text = correction ? 'neutral600' : 'neutral800';
            return (
              <Tr key={line.id}>
                <Td>
                  <Flex direction="column" alignItems="flex-start" paddingLeft={correction ? 4 : 0}>
                    <Typography textColor={text}>{line.name}</Typography>
                    <Typography variant="pi" textColor="neutral600">
                      #{line.id} ·{' '}
                      {correction
                        ? t('ecommerce.orders.shippingCharges.correctionOf', { id: correctionOf })
                        : t(`ecommerce.orders.shippingCharges.origin.${line.origin}`, undefined, line.origin)}
                    </Typography>
                  </Flex>
                </Td>
                <Td>
                  <Typography textColor={text}>
                    {line.createdAt ? formatDate(line.createdAt, { dateStyle: 'medium', timeStyle: 'short' }) : '—'}
                  </Typography>
                </Td>
                <Td>
                  <Flex direction="column" alignItems="flex-start">
                    <Typography
                      textColor={line.amount < 0 ? 'success700' : text}
                      fontWeight={correction ? undefined : 'semiBold'}
                    >
                      {correction && line.amount > 0 ? '+' : ''}
                      {money(line.amount)}
                    </Typography>
                    {now !== null && (
                      <Typography variant="pi" textColor="neutral600">
                        {t('ecommerce.orders.shippingCharges.now', { amount: money(now) })}
                      </Typography>
                    )}
                  </Flex>
                </Td>
                <Td>
                  <Flex gap={1} wrap="wrap">
                    {badges.length
                      ? badges.map((b) => (
                          <ToneBadge key={b} variant={BADGE_VARIANT[b]}>
                            {t(`ecommerce.orders.shippingCharges.badge.${b}`)}
                          </ToneBadge>
                        ))
                      : <Typography textColor="neutral600">—</Typography>}
                  </Flex>
                </Td>
                {columns.includes('actions') && (
                  <Td>
                    <Flex justifyContent="flex-end" gap={2}>
                      {actions.includes('EDIT') && onEdit && (
                        <Button size="S" variant="tertiary" onClick={() => onEdit(line)}>
                          {t('ecommerce.orders.shippingCharges.edit')}
                        </Button>
                      )}
                      {actions.includes('REMOVE') && onRemove && (
                        <Button size="S" variant="danger-light" onClick={() => onRemove(line)}>
                          {t('ecommerce.orders.shippingCharges.remove')}
                        </Button>
                      )}
                    </Flex>
                  </Td>
                )}
              </Tr>
            );
          })}
        </Tbody>
      </Table>
    </Box>
  );
};

export default ShippingChargesTable;
