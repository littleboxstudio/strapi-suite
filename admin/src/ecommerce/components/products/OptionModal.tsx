import { useState } from 'react';
import { useIntl } from 'react-intl';
import {
  Box,
  Button,
  Field,
  Flex,
  IconButton,
  Modal,
  Table,
  Tbody,
  Td,
  TextInput,
  Tr,
  Typography,
} from '@strapi/design-system';
import { Drag, Trash } from '@strapi/icons';
import ConfirmModal from '../../../components/ConfirmModal';
import { getTranslation } from '../../../core/utils/getTranslation';
import { NoticeModal } from '../NoticeModal';
import { LocaleSwitcher } from '../LocaleSwitcher';
import type { ErrorMap, FormOption, FormVariant } from '../../utils/productForm';
import { cleanOptionDraft, moveItem, validateOptionDraft } from '../../utils/productOptions';
import { useRowDrag } from './useRowDrag';

/** Mount it only while open: the draft is initialised once, from the props. */
type Props = {
  /** The option being edited, or null to create one. */
  option: FormOption | null;
  /** A fresh key for a new option or value. */
  newKey: () => string;
  /** The product's other options (their names cannot repeat). */
  others: FormOption[];
  locales: { code: string; name: string }[];
  defaultLocale: string;
  initialLocale: string;
  /** Server errors of this option, paths relative to it (`name`, `values`, `values.<j>`). */
  serverErrors: ErrorMap;
  /** The variants with a value (they are removed with it when the modal is confirmed). */
  variantsUsing: (valueKey: string) => FormVariant[];
  onClose: () => void;
  onConfirm: (option: FormOption) => void;
};

/** Each value row: 10px above and below, 5px on the sides. */
const CELL = { padding: '10px 5px', height: 'auto', verticalAlign: 'top' } as const;

/** A value about to be removed (confirmed first), or blocked because its variants were ordered. */
type Removal = { index: number; label: string; skus: string[]; blocked: boolean };

/**
 * Creates or edits an option: its name and a table of values (drag to reorder, "Add value" opens a
 * new row, Delete asks first). Nothing changes on the product until Confirm.
 */
const OptionModal = ({
  option,
  newKey,
  others,
  locales,
  defaultLocale,
  initialLocale,
  serverErrors,
  variantsUsing,
  onClose,
  onConfirm,
}: Props) => {
  const { formatMessage } = useIntl();
  const t = (id: string, values?: Record<string, any>) =>
    formatMessage({ id: getTranslation(id) }, values);

  const [draft, setDraft] = useState<FormOption>(
    () =>
      option ?? {
        key: newKey(),
        translations: {},
        values: [{ key: newKey(), translations: {} }],
      }
  );
  const [locale, setLocale] = useState(initialLocale || defaultLocale);
  const [errors, setErrors] = useState<ErrorMap>(serverErrors);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [removal, setRemoval] = useState<Removal | null>(null);
  const isDefault = locale === defaultLocale;

  const { rowProps, handleProps } = useRowDrag((from, to) => {
    setDraft((d) => ({ ...d, values: moveItem(d.values, from, to) }));
    // Row errors point at positions: drop them, Confirm checks again.
    clearErrors((p) => p.startsWith('values.'));
  }, draft.values.length > 1);

  const errorText = (path: string) =>
    errors[path] ? t(`ecommerce.product.errors.${errors[path]}`) : undefined;

  const clearErrors = (match: (path: string) => boolean) =>
    setErrors((e) => Object.fromEntries(Object.entries(e).filter(([p]) => !match(p))));

  const setName = (name: string) => {
    setDraft((d) => ({ ...d, translations: { ...d.translations, [locale]: { name } } }));
    clearErrors((p) => p === 'name');
  };

  const setLabel = (index: number, label: string) => {
    setDraft((d) => ({
      ...d,
      values: d.values.map((v, j) =>
        j === index ? { ...v, translations: { ...v.translations, [locale]: { label } } } : v
      ),
    }));
    clearErrors((p) => p === `values.${index}`);
  };

  const addValue = () => {
    const key = newKey();
    setDraft((d) => ({ ...d, values: [...d.values, { key, translations: {} }] }));
    setFocusKey(key);
    clearErrors((p) => p === 'values');
  };

  const askRemove = (index: number) => {
    const value = draft.values[index];
    const using = variantsUsing(value.key);
    setRemoval({
      index,
      label: value.translations[locale]?.label?.trim() || value.translations[defaultLocale]?.label || '',
      skus: using.map((v) => v.sku),
      blocked: value.deletable === false || using.some((v) => v.deletable === false),
    });
  };

  const confirmRemove = () => {
    if (!removal) return;
    setDraft((d) => ({ ...d, values: d.values.filter((_, j) => j !== removal.index) }));
    clearErrors((p) => p.startsWith('values'));
    setRemoval(null);
  };

  const confirm = () => {
    const cleaned = cleanOptionDraft(draft);
    const found = validateOptionDraft(cleaned, others, defaultLocale);
    if (Object.keys(found).length) {
      setDraft(cleaned);
      setErrors(found);
      // The required texts are the default locale's: show them there.
      setLocale(defaultLocale);
      return;
    }
    onConfirm(cleaned);
  };

  const skuList = (skus: string[]) => skus.slice(0, 10).join(', ') + (skus.length > 10 ? '…' : '');

  return (
    <Modal.Root open onOpenChange={(next: boolean) => !next && onClose()}>
      <Modal.Content>
        <Modal.Header>
          <Modal.Title>
            {t(option ? 'ecommerce.product.options.modal.editTitle' : 'ecommerce.product.options.modal.newTitle')}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <Flex direction="column" alignItems="stretch" gap={5}>
            <LocaleSwitcher
              locales={locales}
              defaultLocale={defaultLocale}
              value={locale}
              onChange={setLocale}
              isFilled={(code) => !!draft.translations[code]?.name?.trim()}
              label={t('ecommerce.product.locale')}
            />

            <Field.Root
              name="option-name"
              required={isDefault}
              error={isDefault ? errorText('name') : undefined}
              hint={isDefault ? undefined : t('ecommerce.product.fallbackHint', { locale: defaultLocale })}
            >
              <Field.Label>{t('ecommerce.product.options.name')}</Field.Label>
              <TextInput
                value={draft.translations[locale]?.name ?? ''}
                autoFocus={!option}
                placeholder={
                  isDefault
                    ? t('ecommerce.product.options.namePlaceholder')
                    : draft.translations[defaultLocale]?.name
                }
                onChange={(e: any) => setName(e.target.value)}
              />
              <Field.Error />
              <Field.Hint />
            </Field.Root>

            <Flex direction="column" alignItems="stretch" gap={3}>
              <Flex justifyContent="space-between" alignItems="center" gap={3}>
                <Typography variant="delta" tag="h3">
                  {t('ecommerce.product.options.values')}
                </Typography>
                <Button variant="secondary" onClick={addValue}>
                  {t('ecommerce.product.options.addValue')}
                </Button>
              </Flex>
              {errorText('values') && (
                <Typography variant="pi" textColor="danger600" role="alert">
                  {errorText('values')}
                </Typography>
              )}
              {draft.values.length > 0 && (
                <Table colCount={2} rowCount={draft.values.length}>
                  <Tbody>
                    {draft.values.map((value, j) => {
                      const label = value.translations[locale]?.label ?? '';
                      const error = isDefault ? errorText(`values.${j}`) : undefined;
                      return (
                        <Tr key={value.key} {...rowProps(j)}>
                          <Td style={{ ...CELL, verticalAlign: 'middle' }}>
                            <Box
                              aria-label={t('ecommerce.product.options.drag', {
                                name: label || value.translations[defaultLocale]?.label || '',
                              })}
                              {...handleProps(j)}
                            >
                              <Drag fill={draft.values.length > 1 ? 'neutral600' : 'neutral300'} />
                            </Box>
                          </Td>
                          <Td style={{ ...CELL, width: '100%' }}>
                            <Field.Root name={`value-${j}`} error={error}>
                              {/* stretch: the delete button takes the field's height. */}
                              <Flex gap={2} alignItems="stretch">
                                <Box style={{ flex: 1 }}>
                                  <TextInput
                                    aria-label={t('ecommerce.product.options.value')}
                                    value={label}
                                    autoFocus={value.key === focusKey}
                                    placeholder={
                                      isDefault
                                        ? t('ecommerce.product.options.valuePlaceholder')
                                        : value.translations[defaultLocale]?.label
                                    }
                                    onChange={(e: any) => setLabel(j, e.target.value)}
                                    onKeyDown={(e: any) => {
                                      if (e.key === 'Enter') {
                                        e.preventDefault();
                                        if (j === draft.values.length - 1 && label.trim()) addValue();
                                      }
                                    }}
                                  />
                                </Box>
                                <IconButton
                                  label={t('ecommerce.product.options.delete')}
                                  variant="ghost"
                                  onClick={() => askRemove(j)}
                                  style={{ height: 'auto', aspectRatio: '1' }}
                                >
                                  {/* neutral800: white in dark mode, dark in light mode. */}
                                  <Trash fill="neutral800" />
                                </IconButton>
                              </Flex>
                              <Field.Error />
                            </Field.Root>
                          </Td>
                        </Tr>
                      );
                    })}
                  </Tbody>
                </Table>
              )}
              {draft.values.length > 1 && (
                <Typography variant="pi" textColor="neutral600">
                  {t('ecommerce.product.options.valuesReorderHint')}
                </Typography>
              )}
            </Flex>
          </Flex>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="tertiary" onClick={onClose}>
            {t('ecommerce.product.variant.cancel')}
          </Button>
          <Button onClick={confirm}>{t('ecommerce.product.variant.confirm')}</Button>
        </Modal.Footer>
      </Modal.Content>

      <NoticeModal
        open={!!removal?.blocked}
        title={t('ecommerce.product.options.removeValueBlocked.title')}
        text={t('ecommerce.product.options.removeValueBlocked.text', { value: removal?.label ?? '' })}
        okLabel={t('ecommerce.product.ok')}
        onClose={() => setRemoval(null)}
      />
      <ConfirmModal
        open={!!removal && !removal.blocked}
        title={t('ecommerce.product.options.removeValueConfirm.title', { value: removal?.label ?? '' })}
        text={
          removal?.skus.length
            ? t('ecommerce.product.options.removeValueConfirm.text', {
                count: removal.skus.length,
                skus: skuList(removal.skus),
              })
            : t('ecommerce.product.options.removeValueConfirm.noVariants')
        }
        confirm={{
          variant: 'danger-light',
          button: t('ecommerce.product.options.delete'),
          action: confirmRemove,
        }}
        cancel={{
          button: t('ecommerce.product.variant.cancel'),
          action: () => setRemoval(null),
        }}
      />
    </Modal.Root>
  );
};

export { OptionModal };
