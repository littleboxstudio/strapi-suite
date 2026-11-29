import { useEffect, useState } from 'react';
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
import ConfirmModal from '../../components/ConfirmModal';
import { NoticeModal } from './NoticeModal';
import { getTranslation } from '../../core/utils/getTranslation';
import EmptyVariants from '../illustrations/EmptyVariants';
import { currencySymbol } from '../utils/money';
import { useCurrency, useFormatCents } from '../hooks/useCurrency';
import { hasErrorsUnder, type ErrorMap, type FormOption, type FormVariant } from '../utils/productForm';
import ListPagination from './ListPagination';
import { firstErrorPage } from '../utils/productOptions';
import { ToneBadge } from './orders/StatusBadges';
import { coverImage } from '../utils/gallery';

type Props = {
  variants: FormVariant[];
  /** The product's options: one column each, the cell showing the variant's value. */
  options: FormOption[];
  locale: string;
  defaultLocale: string;
  errors: ErrorMap;
  onEdit: (index: number) => void;
  onRemove: (index: number) => void;
  /** Disables add/edit/remove (e.g. while an AI translation is writing into the form). */
  disabled?: boolean;
};

const THUMBNAIL_SIZE = 36;
/** Rows per page: a product can have up to 2000 variants. */
const PAGE_SIZE = 50;

const VariantRow = styled(Tr)<{ $invalid: boolean }>`
  box-shadow: ${({ theme, $invalid }) =>
    $invalid ? `inset 3px 0 0 ${theme.colors.danger600}` : 'none'};
`;

const VariantsTable = ({
  variants,
  options,
  locale,
  defaultLocale,
  errors,
  onEdit,
  onRemove,
  disabled = false,
}: Props) => {
  const formatCents = useFormatCents();
  const { formatMessage, locale: uiLocale } = useIntl();
  const currency = useCurrency();
  // "Price ({currency})": every label naming the store currency gets its sign.
  const t = (id: string, values?: Record<string, any>) =>
    formatMessage({ id: getTranslation(id) }, { currency: currencySymbol(currency, uiLocale), ...values });
  const [confirmIndex, setConfirmIndex] = useState<number | null>(null);
  /** A saved variant that is in some order: it can only be deactivated. */
  const [blockedOpen, setBlockedOpen] = useState(false);
  const [page, setPage] = useState(1);
  const pageCount = Math.max(1, Math.ceil(variants.length / PAGE_SIZE));
  // Removing rows can leave the current page empty.
  useEffect(() => {
    if (page > pageCount) setPage(pageCount);
  }, [page, pageCount]);
  // When a save reports row errors, show the page of the first one (it may be page 25).
  useEffect(() => {
    const target = firstErrorPage(errors, PAGE_SIZE);
    if (target !== null) setPage(target);
  }, [errors]);

  if (variants.length === 0) {
    return (
      <Flex direction="column" alignItems="center" gap={3} padding={8}>
        <EmptyVariants />
        <Typography variant="omega" textColor="neutral600">
          {t('ecommerce.product.variants.empty')}
        </Typography>
      </Flex>
    );
  }

  /** A name or label in the locale; the default-locale one (grey, italic) when blank. */
  const localized = (texts: Record<string, any>, field: 'name' | 'label', strong = false) => {
    const own = texts[locale]?.[field];
    if (own) return <Typography textColor="neutral800" variant={strong ? 'sigma' : undefined}>{own}</Typography>;
    return (
      <Typography textColor="neutral500" fontStyle="italic" variant={strong ? 'sigma' : undefined}>
        {texts[defaultLocale]?.[field] ?? ''}
      </Typography>
    );
  };
  const valueCell = (v: FormVariant, optionIndex: number) => {
    const key = v.optionValueKeys?.[optionIndex];
    const value = options[optionIndex]?.values.find((x) => x.key === key);
    return value ? localized(value.translations, 'label') : null;
  };

  const first = (page - 1) * PAGE_SIZE;
  const rows = variants.slice(first, first + PAGE_SIZE);

  return (
    <Flex direction="column" alignItems="stretch" gap={3}>
      <Table colCount={7 + options.length} rowCount={variants.length}>
        <Thead>
          <Tr>
            <Th>
              <VisuallyHidden>{t('ecommerce.product.variants.table.image')}</VisuallyHidden>
            </Th>
            {options.map((o) => (
              <Th key={o.key}>{localized(o.translations, 'name', true)}</Th>
            ))}
            <Th>
              <Typography variant="sigma">{t('ecommerce.product.variants.table.sku')}</Typography>
            </Th>
            <Th>
              <Typography variant="sigma">{t('ecommerce.product.variants.table.price')}</Typography>
            </Th>
            <Th>
              <Typography variant="sigma">{t('ecommerce.product.variants.table.tax')}</Typography>
            </Th>
            <Th>
              <Typography variant="sigma">{t('ecommerce.product.variants.table.stock')}</Typography>
            </Th>
            <Th>
              <Typography variant="sigma">
                {t('ecommerce.product.variants.table.active')}
              </Typography>
            </Th>
            <Th>
              <VisuallyHidden>{t('ecommerce.product.variants.table.actions')}</VisuallyHidden>
            </Th>
          </Tr>
        </Thead>
        <Tbody>
          {rows.map((v, row) => {
            const index = first + row;
            const invalid = hasErrorsUnder(errors, `variants.${index}`);
            return (
              <VariantRow key={v.key} $invalid={invalid} aria-invalid={invalid || undefined}>
                <Td>
                  {coverImage(v.images) ? (
                    <img
                      src={coverImage(v.images)!.url}
                      alt=""
                      width={THUMBNAIL_SIZE}
                      height={THUMBNAIL_SIZE}
                      style={{ objectFit: 'cover', borderRadius: '4px', display: 'block' }}
                    />
                  ) : (
                    <Box
                      background="neutral150"
                      hasRadius
                      style={{ width: THUMBNAIL_SIZE, height: THUMBNAIL_SIZE }}
                    />
                  )}
                </Td>
                {options.map((o, i) => (
                  <Td key={o.key}>{valueCell(v, i)}</Td>
                ))}
                <Td>
                  <Typography
                    textColor={errors[`variants.${index}.sku`] ? 'danger600' : 'neutral800'}
                  >
                    {v.sku}
                  </Typography>
                </Td>
                <Td>
                  <Flex gap={2} alignItems="baseline">
                    <Typography textColor="neutral800">{formatCents(v.price, uiLocale)}</Typography>
                    {v.compareAtPrice != null && (
                      <Typography
                        variant="pi"
                        textColor={
                          errors[`variants.${index}.compareAtPrice`] ? 'danger600' : 'neutral500'
                        }
                        title={t('ecommerce.product.variant.compareAtPrice')}
                        style={{ textDecoration: 'line-through' }}
                      >
                        {formatCents(v.compareAtPrice, uiLocale)}
                      </Typography>
                    )}
                  </Flex>
                </Td>
                <Td>
                  <Typography textColor="neutral800">{`${v.tax}%`}</Typography>
                </Td>
                <Td>
                  <Typography textColor={v.stock < 0 ? 'danger600' : 'neutral800'}>
                    {v.stock}
                  </Typography>
                  {v.stockAdjustment ? (
                    <Typography variant="pi" textColor="neutral600">
                      {` (${v.stockAdjustment > 0 ? '+' : ''}${v.stockAdjustment})`}
                    </Typography>
                  ) : null}
                </Td>
                <Td>
                  {v.active ? (
                    <ToneBadge variant="success">
                      {t('ecommerce.product.variants.active')}
                    </ToneBadge>
                  ) : (
                    <ToneBadge>{t('ecommerce.product.variants.inactive')}</ToneBadge>
                  )}
                </Td>
                <Td>
                  <Flex gap={2} justifyContent="flex-end">
                    <Button size="S" variant="tertiary" onClick={() => onEdit(index)} disabled={disabled}>
                      {t('ecommerce.product.variants.edit')}
                    </Button>
                    <Button
                      size="S"
                      variant="danger-light"
                      onClick={() =>
                        v.deletable === false ? setBlockedOpen(true) : setConfirmIndex(index)
                      }
                      disabled={disabled}
                    >
                      {t('ecommerce.product.options.delete')}
                    </Button>
                  </Flex>
                </Td>
              </VariantRow>
            );
          })}
        </Tbody>
      </Table>
      <Flex justifyContent="flex-end" alignItems="center" gap={3} wrap="wrap">
        <ListPagination page={Math.min(page, pageCount)} pageCount={pageCount} onChange={setPage} />
      </Flex>
      <NoticeModal
        open={blockedOpen}
        title={t('ecommerce.product.variants.removeBlocked.title')}
        text={t('ecommerce.product.variants.removeBlocked.text')}
        okLabel={t('ecommerce.product.ok')}
        onClose={() => setBlockedOpen(false)}
      />
      <ConfirmModal
        open={confirmIndex !== null}
        title={t('ecommerce.product.variants.removeConfirm.title')}
        text={t('ecommerce.product.variants.removeConfirm.text')}
        confirm={{
          variant: 'danger-light',
          button: t('ecommerce.product.variants.remove'),
          action: () => {
            if (confirmIndex !== null && !disabled) onRemove(confirmIndex);
            setConfirmIndex(null);
          },
        }}
        cancel={{
          button: t('ecommerce.product.variants.removeConfirm.cancel'),
          action: () => setConfirmIndex(null),
        }}
      />
    </Flex>
  );
};

export { VariantsTable };
