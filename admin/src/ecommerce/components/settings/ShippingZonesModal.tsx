import { useMemo, useState } from 'react';
import { useIntl } from 'react-intl';
import { useNotification } from '@strapi/strapi/admin';
import {
  Box,
  Button,
  Checkbox,
  Combobox,
  ComboboxOption,
  Flex,
  Modal,
  Searchbar,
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
import UpdateStoreSettings from '../../usecases/settings/updateStoreSettings';
import { extractFieldErrors } from '../../utils/productForm';
import { countryOptions } from '../../utils/settingsForm';
import {
  addCountry,
  blockedRemovals,
  catalogZones,
  filterCountries,
  inUseNames,
  removeCountry,
  setCountryActive,
  setZones,
} from '../../utils/shippingZones';
import { ToneBadge } from '../orders/StatusBadges';
import SearchFieldHeight from '../SearchFieldHeight';
import type { ShippingCountry } from '../../settingsTypes';

type ZonePickerProps = {
  countryName: string;
  zones: { id: string; name: string }[];
  selected: string[];
  t: (id: string, values?: Record<string, any>) => string;
  onClose: () => void;
  onApply: (zones: string[]) => void;
};

/** Picks a country's zones from the catalog; nothing changes until Apply. */
const ZonePickerModal = ({
  countryName,
  zones,
  selected,
  t,
  onClose,
  onApply,
}: ZonePickerProps) => {
  const [picked, setPicked] = useState<string[]>(selected);
  const toggle = (id: string, on: boolean) =>
    setPicked((prev) =>
      on ? [...prev.filter((z) => z !== id), id] : prev.filter((z) => z !== id)
    );

  return (
    <Modal.Root open onOpenChange={(open: boolean) => !open && onClose()}>
      <Modal.Content>
        <Modal.Header>
          <Modal.Title>{t('zonePicker.title', { country: countryName })}</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <Flex direction="column" alignItems="stretch" gap={4}>
            <Typography variant="omega" textColor="neutral600">
              {t('zonePicker.hint')}
            </Typography>
            <Flex
              direction="column"
              alignItems="stretch"
              gap={2}
              style={{ maxHeight: 360, overflowY: 'auto' }}
            >
              {zones.map((z) => (
                <Checkbox
                  key={z.id}
                  checked={picked.includes(z.id)}
                  onCheckedChange={(next: boolean | 'indeterminate') => toggle(z.id, next === true)}
                >
                  {z.name}
                </Checkbox>
              ))}
            </Flex>
          </Flex>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="tertiary" onClick={onClose}>
            {t('modal.cancel')}
          </Button>
          <Button variant="secondary" onClick={() => onApply(picked)}>
            {t('zonePicker.apply')}
          </Button>
        </Modal.Footer>
      </Modal.Content>
    </Modal.Root>
  );
};

type Props = {
  countries: ShippingCountry[];
  onClose: () => void;
  onSaved: (countries: ShippingCountry[]) => void;
};

/**
 * The countries the store ships to, as a table (add, enable/disable, delete) and, per country, the
 * zones chosen from the plugin's catalog in a picker. Nobody invents a zone: only catalog zones are offered. Removing a
 * country or zone a shipping method still uses is refused by the server, naming the methods.
 */
const ShippingZonesModal = ({ countries, onClose, onSaved }: Props) => {
  const { formatMessage, locale } = useIntl();
  const { toggleNotification } = useNotification();
  const t = (id: string, values?: Record<string, any>) =>
    formatMessage({ id: getTranslation(`ecommerce.settings.zones.${id}`) }, values);

  const [list, setList] = useState<ShippingCountry[]>(countries);
  const [pick, setPick] = useState('');
  /** Remounts the country picker after an add so its typed text is cleared too. */
  const [pickerKey, setPickerKey] = useState(0);
  const [saving, setSaving] = useState(false);
  const [inUse, setInUse] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  /** The country whose zones are being picked. */
  const [zonesFor, setZonesFor] = useState<string | null>(null);

  const options = useMemo(() => countryOptions(locale), [locale]);
  const nameOf = (code: string) => options.find((c) => c.code === code)?.name ?? code;
  const available = options.filter((c) => !list.some((x) => x.country === c.code));

  const change = (next: ShippingCountry[]) => {
    setList(next);
    setInUse({});
    setError(null);
  };

  const save = async () => {
    if (saving) return;
    if (list.length === 0) {
      setError(t('errors.required'));
      return;
    }
    setSaving(true);
    try {
      const saved = await new UpdateStoreSettings().execute({ shippingCountries: list });
      toggleNotification({ type: 'success', message: t('saved') });
      onSaved(saved.shippingCountries ?? list);
    } catch (err) {
      const fields = extractFieldErrors(err) ?? [];
      const used = inUseNames(fields);
      if (Object.keys(used).length) setInUse(used);
      else setError(t('errors.saveError'));
      toggleNotification({
        type: 'danger',
        message: t(Object.keys(used).length ? 'errors.inUse' : 'errors.saveError'),
      });
    } finally {
      setSaving(false);
    }
  };

  const visible = filterCountries(list, nameOf, query);
  const picking = zonesFor ? list.find((c) => c.country === zonesFor) : undefined;

  return (
    <>
      <Modal.Root open onOpenChange={(open: boolean) => !open && onClose()}>
        <Modal.Content style={{ maxWidth: 830, width: '100%' }}>
          <Modal.Header>
            <Modal.Title>{t('title')}</Modal.Title>
          </Modal.Header>
          <Modal.Body>
            <Flex direction="column" alignItems="stretch" gap={4}>
              <Typography variant="omega" textColor="neutral600">
                {t('modal.hint')}
              </Typography>
              <Flex gap={2} alignItems="flex-end">
                <Box style={{ flex: 1 }}>
                  <Combobox
                    key={pickerKey}
                    aria-label={t('modal.chooseCountry')}
                    placeholder={t('modal.chooseCountry')}
                    value={pick}
                    onChange={(value: string) => setPick(value ?? '')}
                  >
                    {available.map((c) => (
                      <ComboboxOption key={c.code} value={c.code}>
                        {c.name}
                      </ComboboxOption>
                    ))}
                  </Combobox>
                </Box>
                <Button
                  variant="secondary"
                  size="L"
                  disabled={!pick}
                  onClick={() => {
                    change(addCountry(list, pick));
                    setPick('');
                    setPickerKey((k) => k + 1);
                  }}
                >
                  {t('modal.addCountry')}
                </Button>
              </Flex>
              {error && (
                <Typography variant="pi" textColor="danger600" role="alert">
                  {error}
                </Typography>
              )}
              {Object.keys(inUse).length > 0 && (
                <Box
                  background="danger100"
                  borderColor="danger200"
                  hasRadius
                  padding={4}
                  role="alert"
                >
                  <Flex direction="column" alignItems="stretch" gap={1}>
                    <Typography fontWeight="bold" textColor="danger700">
                      {t('errors.inUse')}
                    </Typography>
                    {blockedRemovals(inUse, nameOf, locale).map((b) => (
                      <Typography key={b.label} variant="pi" textColor="danger700">
                        {`${b.label}: ${b.names.join(', ')}`}
                      </Typography>
                    ))}
                  </Flex>
                </Box>
              )}
              {list.length > 1 && (
                <SearchFieldHeight>
                  <Searchbar
                    name="search-shipping-countries"
                    value={query}
                    clearLabel={t('modal.searchCountries')}
                    placeholder={t('modal.searchCountries')}
                    onClear={() => setQuery('')}
                    onChange={(e: any) => setQuery(e.target.value)}
                  >
                    {t('modal.searchCountries')}
                  </Searchbar>
                </SearchFieldHeight>
              )}
              {list.length > 0 && (
                <Table colCount={4} rowCount={visible.length + 1}>
                  <Thead>
                    <Tr>
                      {(['country', 'status', 'zones'] as const).map((column) => (
                        <Th key={column}>
                          <Typography variant="sigma">{t(`modal.table.${column}`)}</Typography>
                        </Th>
                      ))}
                      <Th>
                        <VisuallyHidden>{t('modal.table.actions')}</VisuallyHidden>
                      </Th>
                    </Tr>
                  </Thead>
                  <Tbody>
                    {visible.length === 0 ? (
                      <Tr>
                        <Td colSpan={4}>
                          <Typography textColor="neutral600">
                            {t('modal.noCountryMatch')}
                          </Typography>
                        </Td>
                      </Tr>
                    ) : (
                      visible.map((entry) => {
                        const name = nameOf(entry.country);
                        const hasZones = catalogZones(entry.country, locale).length > 0;
                        return (
                          <Tr key={entry.country}>
                            <Td>
                              <Typography textColor="neutral800">{name}</Typography>
                            </Td>
                            <Td>
                              {entry.active ? (
                                <ToneBadge variant="success">{t('modal.active')}</ToneBadge>
                              ) : (
                                <ToneBadge>{t('modal.inactive')}</ToneBadge>
                              )}
                            </Td>
                            <Td>
                              <Typography textColor="neutral800">
                                {hasZones ? entry.zones.length : '—'}
                              </Typography>
                            </Td>
                            <Td>
                              <Flex gap={1} justifyContent="flex-end">
                                <Button
                                  size="S"
                                  variant="danger-light"
                                  aria-label={`${t('modal.delete')}: ${name}`}
                                  onClick={() => change(removeCountry(list, entry.country))}
                                >
                                  {t('modal.delete')}
                                </Button>
                                <Button
                                  size="S"
                                  variant={entry.active ? 'danger-light' : 'success-light'}
                                  aria-label={`${t(entry.active ? 'modal.disable' : 'modal.enable')}: ${name}`}
                                  onClick={() =>
                                    change(setCountryActive(list, entry.country, !entry.active))
                                  }
                                >
                                  {t(entry.active ? 'modal.disable' : 'modal.enable')}
                                </Button>
                                <Button
                                  size="S"
                                  variant="secondary"
                                  disabled={!hasZones}
                                  title={hasZones ? undefined : t('modal.noZonesInCatalog')}
                                  aria-label={`${t('modal.addZone')}: ${name}`}
                                  onClick={() => setZonesFor(entry.country)}
                                >
                                  {t('modal.addZone')}
                                </Button>
                              </Flex>
                            </Td>
                          </Tr>
                        );
                      })
                    )}
                  </Tbody>
                </Table>
              )}
            </Flex>
          </Modal.Body>
          <Modal.Footer>
            <Button variant="tertiary" onClick={onClose}>
              {t('modal.cancel')}
            </Button>
            <Button variant="secondary" onClick={save} loading={saving}>
              {t('modal.save')}
            </Button>
          </Modal.Footer>
        </Modal.Content>
      </Modal.Root>
      {picking && (
        <ZonePickerModal
          countryName={nameOf(picking.country)}
          zones={catalogZones(picking.country, locale)}
          selected={picking.zones}
          t={t}
          onClose={() => setZonesFor(null)}
          onApply={(zones) => {
            change(setZones(list, picking.country, zones));
            setZonesFor(null);
          }}
        />
      )}
    </>
  );
};

export { ShippingZonesModal };
