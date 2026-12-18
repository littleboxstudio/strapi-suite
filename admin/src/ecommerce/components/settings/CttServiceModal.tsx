import { useState } from 'react';
import { useShippingZones } from '../../hooks/useShippingZones';
import { useIntl } from 'react-intl';
import { Box, Button, Field, Flex, Modal, TextInput, Typography } from '@strapi/design-system';
import { getTranslation } from '../../../core/utils/getTranslation';
import { MarketRatesEditor } from './MarketRatesEditor';
import { MethodNameTaxFields } from './MethodNameTaxFields';
import {
  cttServiceErrorMessageId,
  cttServiceMarkets,
  cttServiceToDraft,
  draftToCttService,
  isCttPointService,
  type CttServiceDraft,
} from '../../utils/cttServicesForm';
import type { ManualMethodDraft, ManualMethodErrors } from '../../utils/manualMethodForm';
import type { CttService, CttServiceId } from '../../settingsTypes';

/** Mount it only while open: the draft is initialised once, from the props. */
type Props = {
  id: CttServiceId;
  service: CttService;
  locales: { code: string; name: string }[];
  defaultLocale: string;
  /** The shipping countries (the point services keep only Portugal). */
  markets: string[];
  onClose: () => void;
  /**
   * Saves the service (with the others unchanged). Resolves to the server errors of this service
   * (keyed like the draft), or null when it was saved.
   */
  onSave: (service: CttService) => Promise<ManualMethodErrors | null>;
};

/**
 * Edits one CTT Expresso service like a manual shipping method (name per locale, VAT rate, rate
 * table per country and zone) plus its CTT product code. Switching the service on or off is done
 * from the services table.
 */
const CttServiceModal = ({
  id,
  service,
  locales,
  defaultLocale,
  markets: storeMarkets,
  onClose,
  onSave,
}: Props) => {
  const { formatMessage, locale: uiLocale } = useIntl();
  const t = (key: string, values?: Record<string, any>) =>
    formatMessage({ id: getTranslation(key) }, values);
  /** The countries this service may have prices for (point services: Portugal only). */
  const markets = cttServiceMarkets(id, storeMarkets);
  const zones = useShippingZones();

  const [draft, setDraft] = useState<CttServiceDraft>(() =>
    cttServiceToDraft(
      service,
      locales.map((l) => l.code),
      uiLocale,
      markets,
      zones
    )
  );
  const [errors, setErrors] = useState<ManualMethodErrors>({});
  const [errorRound, setErrorRound] = useState(0);
  const [locale, setLocale] = useState(defaultLocale);
  const [saving, setSaving] = useState(false);

  const clearError = (path: string) =>
    setErrors((current) => {
      if (!(path in current)) return current;
      const { [path]: _removed, ...rest } = current;
      return rest;
    });

  const clearErrorsUnder = (prefix: string) =>
    setErrors((current) => {
      const keys = Object.keys(current).filter((k) => k === prefix || k.startsWith(`${prefix}.`));
      if (keys.length === 0) return current;
      const rest = { ...current };
      keys.forEach((k) => delete rest[k]);
      return rest;
    });

  const update = <K extends keyof ManualMethodDraft>(
    field: K,
    value: ManualMethodDraft[K],
    errorPath: string = field
  ) => {
    setDraft((d) => ({ ...d, [field]: value }));
    clearError(errorPath);
  };

  const showErrors = (map: ManualMethodErrors) => {
    setErrors(map);
    setErrorRound((n) => n + 1);
    if (map[`name.${defaultLocale}`]) setLocale(defaultLocale);
  };

  const save = async () => {
    if (saving) return;
    const result = draftToCttService(draft, defaultLocale);
    if (!result.service) {
      showErrors(result.errors);
      return;
    }
    setSaving(true);
    try {
      const serverErrors = await onSave(result.service);
      if (serverErrors) showErrors(serverErrors);
    } finally {
      setSaving(false);
    }
  };

  const title = t(`ecommerce.settings.cttServices.services.${id}`);

  return (
    <Modal.Root open onOpenChange={(next: boolean) => !next && onClose()}>
      <Modal.Content>
        <Modal.Header>
          <Modal.Title>
            {t('ecommerce.settings.cttServices.editTitle', { service: title })}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <Flex direction="column" alignItems="stretch" gap={5}>
            <MethodNameTaxFields
              locales={locales}
              defaultLocale={defaultLocale}
              locale={locale}
              onLocaleChange={setLocale}
              draft={draft}
              errors={errors}
              update={update}
            />
            <Field.Root
              name="productCode"
              required
              error={
                errors.productCode
                  ? t(cttServiceErrorMessageId('productCode', errors.productCode))
                  : undefined
              }
              hint={t('ecommerce.settings.cttServices.fields.productCodeHint')}
            >
              <Field.Label>{t('ecommerce.settings.cttServices.fields.productCode')}</Field.Label>
              <TextInput
                value={draft.productCode}
                hasError={!!errors.productCode}
                onChange={(e: any) => {
                  const value = e.target.value;
                  setDraft((d) => ({ ...d, productCode: value }));
                  clearError('productCode');
                }}
              />
              <Field.Error />
              <Field.Hint />
            </Field.Root>
            {isCttPointService(id) && (
              <Box background="neutral100" hasRadius padding={4}>
                <Typography variant="omega" textColor="neutral700">
                  {t('ecommerce.settings.cttServices.pointOnlyPortugal')}
                </Typography>
              </Box>
            )}
            <MarketRatesEditor
              markets={markets}
              value={draft}
              onChange={(change) => setDraft((d) => ({ ...d, ...change(d) }))}
              errors={errors}
              errorRound={errorRound}
              clearError={clearError}
              clearErrorsUnder={clearErrorsUnder}
              required={false}
              emptyText={t('ecommerce.settings.cttServices.noMarketsSelected')}
            />
          </Flex>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="tertiary" onClick={onClose}>
            {t('ecommerce.settings.cancel')}
          </Button>
          <Button variant="secondary" onClick={save} loading={saving} disabled={markets.length === 0}>
            {t('ecommerce.settings.save')}
          </Button>
        </Modal.Footer>
      </Modal.Content>
    </Modal.Root>
  );
};

export { CttServiceModal };
