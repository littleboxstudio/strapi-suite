import { useState } from 'react';
import { useIntl } from 'react-intl';
import { Box, Button, Flex, Typography } from '@strapi/design-system';
import { getTranslation } from '../../../core/utils/getTranslation';
import type { ShippingCountry } from '../../settingsTypes';
import { ShippingZonesModal } from './ShippingZonesModal';

type Props = {
  countries: ShippingCountry[];
  readOnly: boolean;
  onSaved: (countries: ShippingCountry[]) => void;
};

/** Settings → Shipping, top: the countries the store ships to and their zones, edited in a modal. */
const ShippingZonesSection = ({ countries, readOnly, onSaved }: Props) => {
  const { formatMessage } = useIntl();
  const t = (id: string) => formatMessage({ id: getTranslation(`ecommerce.settings.zones.${id}`) });
  const [open, setOpen] = useState(false);

  return (
    <Box background="neutral0" shadow="tableShadow" hasRadius padding={6}>
      <Flex direction="column" alignItems="stretch" gap={4}>
        <Flex direction="column" alignItems="flex-start" gap={2}>
          <Typography variant="delta" tag="h2">
            {t('title')}
          </Typography>
          <Typography variant="omega" textColor="neutral600">
            {t('description')}
          </Typography>
        </Flex>
        {!readOnly && (
          <Flex>
            <Button variant="secondary" onClick={() => setOpen(true)}>
              {t('configure')}
            </Button>
          </Flex>
        )}
      </Flex>
      {open && (
        <ShippingZonesModal
          countries={countries}
          onClose={() => setOpen(false)}
          onSaved={(saved) => {
            setOpen(false);
            onSaved(saved);
          }}
        />
      )}
    </Box>
  );
};

export { ShippingZonesSection };
