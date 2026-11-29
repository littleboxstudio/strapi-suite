import { useEffect, useMemo, useState } from 'react';
import { useIntl } from 'react-intl';
import { Flex, Loader, Typography } from '@strapi/design-system';
import { getTranslation } from '../../../core/utils/getTranslation';
import FetchStoreSettings from '../../usecases/settings/fetchStoreSettings';
import { IntegrationsSection } from './IntegrationsSection';
import { ShippingZonesSection } from '../../components/settings/ShippingZonesSection';
import { ShippingZonesProvider } from '../../hooks/useShippingZones';
import { zonesOf } from '../../utils/shippingZones';
import type { ShippingCountry } from '../../settingsTypes';

/** Shipping tab: the shipping zones, then the carriers (the manual one holds its methods table). */
const ShippingSettings = ({ readOnly }: { readOnly: boolean }) => {
  const { formatMessage } = useIntl();
  const t = (id: string) => formatMessage({ id: getTranslation(id) });

  const [countries, setCountries] = useState<ShippingCountry[]>([]);
  // Stable references: the carriers section refetches when its countries change.
  const codes = useMemo(() => countries.map((c) => c.country), [countries]);
  const zones = useMemo(() => zonesOf(countries), [countries]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    new FetchStoreSettings()
      .execute()
      .then((store) => {
        if (cancelled) return;
        setCountries(store.shippingCountries ?? []);
        setLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (loadError) {
    return <Typography textColor="danger600">{t('ecommerce.settings.loadError')}</Typography>;
  }
  if (!loaded) {
    return (
      <Flex justifyContent="center" padding={8}>
        <Loader />
      </Flex>
    );
  }

  return (
    <ShippingZonesProvider value={zones}>
      <Flex direction="column" alignItems="stretch" gap={6}>
        <ShippingZonesSection countries={countries} readOnly={readOnly} onSaved={setCountries} />
        <IntegrationsSection
          category="carrier"
          readOnly={readOnly}
          markets={codes}
        />
      </Flex>
    </ShippingZonesProvider>
  );
};

export { ShippingSettings };
