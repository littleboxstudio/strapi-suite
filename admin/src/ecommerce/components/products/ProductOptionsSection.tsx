import { useIntl } from 'react-intl';
import styled from 'styled-components';
import {
  Box,
  Button,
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
import { Drag } from '@strapi/icons';
import { getTranslation } from '../../../core/utils/getTranslation';
import NoticeBar from '../orders/NoticeBar';
import { hasErrorsUnder, type ErrorMap, type FormOption } from '../../utils/productForm';
import { MAX_VARIANTS, countCombinations, moveItem } from '../../utils/productOptions';
import { useRowDrag } from './useRowDrag';

type Props = {
  options: FormOption[];
  /** The page's locale: names and labels are shown in it (default-locale text when blank). */
  locale: string;
  defaultLocale: string;
  errors: ErrorMap;
  /** A drag changed the order (the page reorders the variants' value keys too). */
  onReorder: (options: FormOption[]) => void;
  onEdit: (index: number) => void;
  /** Asks the page to confirm (or explain why the option cannot go). */
  onRemove: (index: number) => void;
  disabled?: boolean;
};

/** Values listed in a row before "…". */
const SHOWN_VALUES = 12;

const OptionRow = styled(Tr)<{ $invalid: boolean }>`
  box-shadow: ${({ theme, $invalid }) =>
    $invalid ? `inset 3px 0 0 ${theme.colors.danger600}` : 'none'};
`;

/**
 * The product's options (Size, Colour…) in a table: drag a row by its handle to reorder, Edit opens
 * the option's modal, Delete asks first. Shows how many combinations they make and, above 2000, an
 * orange notice: only 2000 can become variants (it never blocks adding options or values).
 */
const ProductOptionsSection = ({
  options,
  locale,
  defaultLocale,
  errors,
  onReorder,
  onEdit,
  onRemove,
  disabled = false,
}: Props) => {
  const { formatMessage, formatNumber } = useIntl();
  const t = (id: string, values?: Record<string, any>) =>
    formatMessage({ id: getTranslation(id) }, values);
  const canDrag = !disabled && options.length > 1;
  const { rowProps, handleProps } = useRowDrag(
    (from, to) => onReorder(moveItem(options, from, to)),
    canDrag
  );
  const combinations = countCombinations(options);

  const text = (texts: Record<string, any>, field: 'name' | 'label') => {
    const own = texts[locale]?.[field]?.trim();
    return own
      ? { text: own as string, fallback: false }
      : { text: (texts[defaultLocale]?.[field] ?? '') as string, fallback: true };
  };

  if (options.length === 0) {
    return (
      <Typography variant="omega" textColor="neutral600">
        {t('ecommerce.product.options.empty')}
      </Typography>
    );
  }

  return (
    <Flex direction="column" alignItems="stretch" gap={3}>
      <Table colCount={4} rowCount={options.length + 1}>
        <Thead>
          <Tr>
            <Th style={{ width: 40 }}>
              <VisuallyHidden>{t('ecommerce.product.options.columns.order')}</VisuallyHidden>
            </Th>
            <Th>
              <Typography variant="sigma">{t('ecommerce.product.options.name')}</Typography>
            </Th>
            <Th>
              <Typography variant="sigma">{t('ecommerce.product.options.values')}</Typography>
            </Th>
            <Th>
              <VisuallyHidden>{t('ecommerce.product.variants.table.actions')}</VisuallyHidden>
            </Th>
          </Tr>
        </Thead>
        <Tbody>
          {options.map((option, index) => {
            const invalid = hasErrorsUnder(errors, `options.${index}`);
            const name = text(option.translations, 'name');
            const labels = option.values.map((v) => text(v.translations, 'label').text).filter(Boolean);
            const shown =
              labels.slice(0, SHOWN_VALUES).join(', ') + (labels.length > SHOWN_VALUES ? ', …' : '');
            return (
              <OptionRow
                key={option.key}
                $invalid={invalid}
                aria-invalid={invalid || undefined}
                {...rowProps(index)}
              >
                <Td>
                  <Box
                    aria-label={t('ecommerce.product.options.drag', { name: name.text })}
                    title={t('ecommerce.product.options.drag', { name: name.text })}
                    {...handleProps(index)}
                  >
                    <Drag fill={canDrag ? 'neutral600' : 'neutral300'} />
                  </Box>
                </Td>
                <Td>
                  <Typography
                    textColor={name.fallback ? 'neutral500' : 'neutral800'}
                    fontStyle={name.fallback ? 'italic' : undefined}
                    fontWeight="semiBold"
                  >
                    {name.text}
                  </Typography>
                  {invalid && (
                    <Typography variant="pi" textColor="danger600" tag="p">
                      {t('ecommerce.product.options.rowErrors')}
                    </Typography>
                  )}
                </Td>
                <Td style={{ whiteSpace: 'normal' }}>
                  <Typography textColor="neutral700" style={{ wordBreak: 'break-word' }}>
                    {shown}
                  </Typography>
                </Td>
                <Td>
                  <Flex gap={2} justifyContent="flex-end">
                    <Button size="S" variant="tertiary" disabled={disabled} onClick={() => onEdit(index)}>
                      {t('ecommerce.product.options.edit')}
                    </Button>
                    <Button
                      size="S"
                      variant="danger-light"
                      disabled={disabled}
                      onClick={() => onRemove(index)}
                    >
                      {t('ecommerce.product.options.delete')}
                    </Button>
                  </Flex>
                </Td>
              </OptionRow>
            );
          })}
        </Tbody>
      </Table>

      <Typography variant="omega" textColor="neutral600">
        {t('ecommerce.product.options.combinations', {
          count: combinations,
          formatted: formatNumber(combinations),
        })}
        {options.length > 1 && `. ${t('ecommerce.product.options.reorderHint')}`}
      </Typography>
      {combinations > MAX_VARIANTS && (
        <NoticeBar
          wrap
          text={t('ecommerce.product.options.tooMany', {
            count: formatNumber(combinations),
            max: formatNumber(MAX_VARIANTS),
          })}
        />
      )}
    </Flex>
  );
};

export { ProductOptionsSection };
