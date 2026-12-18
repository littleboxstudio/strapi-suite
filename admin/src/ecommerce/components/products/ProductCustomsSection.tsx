import { useMemo } from 'react';
import { useIntl } from 'react-intl';
import { Field, Grid, SingleSelect, SingleSelectOption, TextInput, Typography } from '@strapi/design-system';
import { getTranslation } from '../../../core/utils/getTranslation';
import { countryOptions } from '../../utils/settingsForm';
import type { ProductCustoms } from '../../utils/productForm';

/**
 * Customs data of a product (spec 10): the HS code and the country of origin. Optional and generic:
 * only shipments outside the EU need them.
 */
export function ProductCustomsSection({
  value,
  onChange,
  errors,
  disabled,
}: {
  value: ProductCustoms;
  onChange: (next: ProductCustoms, field: keyof ProductCustoms) => void;
  errors: Partial<Record<keyof ProductCustoms, string>>;
  disabled?: boolean;
}) {
  const { formatMessage, locale } = useIntl();
  const t = (id: string) => formatMessage({ id: getTranslation(id) });
  const countries = useMemo(() => countryOptions(locale), [locale]);

  return (
    <>
      <Typography variant="omega" textColor="neutral600">
        {t('ecommerce.product.customs.hint')}
      </Typography>
      <Grid.Root gap={4}>
        <Grid.Item col={6} s={12} direction="column" alignItems="stretch">
          <Field.Root name="hsCode" error={errors.hsCode} hint={t('ecommerce.product.customs.hsCode.hint')}>
            <Field.Label>{t('ecommerce.product.customs.hsCode')}</Field.Label>
            <TextInput
              value={value.hsCode}
              inputMode="numeric"
              maxLength={20}
              disabled={disabled}
              onChange={(e: any) => onChange({ ...value, hsCode: e.target.value }, 'hsCode')}
            />
            <Field.Error />
            <Field.Hint />
          </Field.Root>
        </Grid.Item>
        <Grid.Item col={6} s={12} direction="column" alignItems="stretch">
          <Field.Root name="originCountry" error={errors.originCountry}>
            <Field.Label>{t('ecommerce.product.customs.originCountry')}</Field.Label>
            <SingleSelect
              value={value.originCountry || null}
              disabled={disabled}
              hasError={!!errors.originCountry}
              placeholder={t('ecommerce.product.customs.originCountry.placeholder')}
              onChange={(next: string | number) => onChange({ ...value, originCountry: String(next) }, 'originCountry')}
              onClear={() => onChange({ ...value, originCountry: '' }, 'originCountry')}
            >
              {countries.map((c) => (
                <SingleSelectOption key={c.code} value={c.code}>
                  {c.name}
                </SingleSelectOption>
              ))}
            </SingleSelect>
            <Field.Error />
          </Field.Root>
        </Grid.Item>
      </Grid.Root>
    </>
  );
}
