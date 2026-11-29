import { useMemo, useState, type ReactNode } from 'react';
import { useIntl } from 'react-intl';
import {
  Box,
  Button,
  Divider,
  Field,
  Flex,
  IconButton,
  SingleSelect,
  SingleSelectOption,
  Typography,
} from '@strapi/design-system';
import { Plus, Trash } from '@strapi/icons';
import { getTranslation } from '../../../core/utils/getTranslation';
import { FilteredMarkets, MarketPicker, MarketCard } from './MarketPicker';
import { BracketRows } from './BracketRows';
import { NOTICE_BACKGROUND, NOTICE_TEXT } from '../orders/NoticeBar';
import { FillMarketsModal } from './FillMarketsModal';
import { countryOptions } from '../../utils/settingsForm';
import { zoneName } from '../../utils/shippingZones';
import { useShippingZones } from '../../hooks/useShippingZones';
import {
  fillAllMarkets,
  newBracketRows,
  newMarketRates,
  type BracketDraft,
  type ManualMethodDraft,
  type ZoneDraft,
} from '../../utils/manualMethodForm';

/** The part of a draft this editor changes. */
export type RatesDraft = Pick<ManualMethodDraft, 'markets' | 'brackets' | 'noBase' | 'zones'>;

/** INHERIT: no entry (a stored zone without its own rate, before it is chosen). */
type ZoneMode = 'INHERIT' | ZoneDraft['mode'];

type Props = {
  /** The store markets; without any, only a notice is shown. */
  markets: string[];
  value: RatesDraft;
  /** Applies a change to the draft (functional, so quick edits are not lost). */
  onChange: (change: (current: RatesDraft) => RatesDraft) => void;
  /** Error code per path: `markets`, `rates`, `rates.<market>`, `rates.<market>.<i>.<field>`. */
  errors: Record<string, string>;
  /** Bumped when errors are shown: clears the market search so no market with an error is hidden. */
  errorRound: number;
  clearError: (path: string) => void;
  /** Drops every error at `prefix` or below it. */
  clearErrorsUnder: (prefix: string) => void;
  /** Whether at least one market must be chosen (manual methods; not DPD services). */
  required?: boolean;
  /** Shown instead of the search's "no match" text while no market is chosen (DPD services). */
  emptyText?: string;
  /** Extra content at the end of each market's card (Store pickup: the market's stores). */
  marketFooter?: (code: string, name: string) => ReactNode;
  /**
   * Store pickup: in a country with zones, each zone is priced only while it has stores (otherwise
   * it says it has no store pickup), and shows its stores below.
   */
  perZone?: {
    hasStores: (code: string, zone: string) => boolean;
    noStoresText: string;
    zoneFooter: (code: string, zone: string, label: string) => ReactNode;
  };
};

/**
 * The rate table of a shipping method: the markets it serves and the weight ranges of each
 * (shared by the manual methods and the DPD services).
 */
const MarketRatesEditor = ({
  markets,
  value,
  onChange,
  errors,
  errorRound,
  clearError,
  clearErrorsUnder,
  required = true,
  emptyText,
  marketFooter,
  perZone,
}: Props) => {
  const { formatMessage, locale: uiLocale } = useIntl();
  const t = (id: string, values?: Record<string, any>) =>
    formatMessage({ id: getTranslation(id) }, values);
  /** The zones configured per country (Settings → Shipping → Shipping zones). */
  const zonesOf = useShippingZones();

  const countries = useMemo(() => countryOptions(uiLocale), [uiLocale]);
  const countryName = (code: string) => countries.find((c) => c.code === code)?.name ?? code;
  /** The store markets, by country name. */
  const storeMarketOptions = useMemo(
    () => countries.filter((c) => markets.includes(c.code)),
    [countries, markets]
  );
  const [filling, setFilling] = useState(false);

  const errorText = (path: string) =>
    errors[path] ? t(`ecommerce.settings.errors.${errors[path]}`) : undefined;

  /**
   * A newly selected market starts with one empty row (with zones: one per zone); a reselected one
   * keeps its rows.
   */
  const setMarkets = (next: string[]) => {
    onChange((d) => {
      const brackets = { ...d.brackets };
      const noBase = { ...(d.noBase ?? {}) };
      const zones = { ...(d.zones ?? {}) };
      next.forEach((code) => {
        if (brackets[code]) return;
        const fresh = newMarketRates(zonesOf[code] ?? []);
        brackets[code] = fresh.brackets;
        noBase[code] = fresh.noBase;
        zones[code] = fresh.zones;
      });
      return { ...d, markets: next, brackets, noBase, zones };
    });
    clearError('markets');
    clearError('rates');
    value.markets
      .filter((code) => !next.includes(code))
      .forEach((code) => clearErrorsUnder(`rates.${code}`));
  };

  const changeRows = (code: string, change: (rows: BracketDraft[]) => BracketDraft[]) =>
    onChange((d) => ({
      ...d,
      brackets: { ...d.brackets, [code]: change(d.brackets[code] ?? []) },
    }));

  const updateRow = (code: string, index: number, field: keyof BracketDraft, text: string) => {
    changeRows(code, (rows) =>
      rows.map((row, i) => (i === index ? { ...row, [field]: text } : row))
    );
    clearError(`rates.${code}.${index}.${field}`);
    clearError(`rates.${code}`);
  };

  const addRow = (code: string) => {
    changeRows(code, (rows) => [...rows, ...newBracketRows()]);
    clearErrorsUnder(`rates.${code}`);
  };

  const removeRow = (code: string, index: number) => {
    changeRows(code, (rows) => rows.filter((_, i) => i !== index));
    clearErrorsUnder(`rates.${code}`);
  };

  const zoneOf = (code: string, zone: string): ZoneDraft | undefined => value.zones?.[code]?.[zone];

  const changeZone = (code: string, zone: string, next: ZoneDraft | null) =>
    onChange((d) => {
      const own = { ...(d.zones?.[code] ?? {}) };
      if (next) own[zone] = next;
      else delete own[zone];
      return { ...d, zones: { ...(d.zones ?? {}), [code]: own } };
    });

  const setZoneMode = (code: string, zone: string, mode: ZoneMode) => {
    const current = zoneOf(code, zone);
    if (mode === 'INHERIT') changeZone(code, zone, null);
    else if (mode === 'OFF') changeZone(code, zone, { mode: 'OFF', rows: [] });
    else
      changeZone(code, zone, {
        mode: 'CUSTOM',
        rows: current?.rows.length ? current.rows : newBracketRows(),
      });
    clearErrorsUnder(`rates.${code}.zones.${zone}`);
    clearError(`rates.${code}`);
  };

  const changeZoneRows = (
    code: string,
    zone: string,
    change: (rows: BracketDraft[]) => BracketDraft[]
  ) => {
    const current = zoneOf(code, zone);
    if (current?.mode !== 'CUSTOM') return;
    changeZone(code, zone, { mode: 'CUSTOM', rows: change(current.rows) });
  };

  const fillAll = (rows: BracketDraft[]) => {
    onChange((d) => fillAllMarkets(d, rows));
    clearErrorsUnder('rates');
    setFilling(false);
  };

  if (markets.length === 0) {
    return (
      <Box background="warning100" borderColor="warning200" hasRadius padding={4}>
        <Typography textColor="neutral800">
          {t('ecommerce.settings.manual.noStoreMarkets')}
        </Typography>
      </Box>
    );
  }

  const ratesError = errorText('rates');
  const marketsError =
    errors.markets === 'required'
      ? t('ecommerce.settings.manual.marketsRequired')
      : errorText('markets');

  return (
    <Flex direction="column" alignItems="stretch" gap={4}>
      <Field.Root name="markets" error={marketsError} required={required}>
        <Field.Label>{t('ecommerce.settings.manual.markets')}</Field.Label>
        <Flex gap={2} wrap="wrap">
          <MarketPicker
            options={storeMarketOptions}
            selected={value.markets}
            hasError={!!marketsError}
            onChange={setMarkets}
          />
          <Button
            variant="secondary"
            size="L"
            disabled={value.markets.length === markets.length}
            onClick={() =>
              setMarkets([
                ...value.markets,
                ...markets.filter((code) => !value.markets.includes(code)),
              ])
            }
          >
            {t('ecommerce.settings.manual.selectAll')}
          </Button>
          <Button
            variant="secondary"
            size="L"
            disabled={value.markets.length === 0}
            onClick={() => setFilling(true)}
          >
            {t('ecommerce.settings.manual.fillAll.open')}
          </Button>
          <Button
            variant="tertiary"
            size="L"
            disabled={value.markets.length === 0}
            onClick={() => setMarkets([])}
          >
            {t('ecommerce.settings.manual.clear')}
          </Button>
        </Flex>
        <Field.Error />
      </Field.Root>

      {ratesError && (
        <Typography variant="pi" textColor="danger600" role="alert">
          {ratesError}
        </Typography>
      )}

      {value.markets.length > 0 && (
        <Typography variant="pi" textColor="neutral600">
          {t('ecommerce.settings.manual.noLimit')}
        </Typography>
      )}

      <FilteredMarkets
        codes={value.markets}
        nameOf={countryName}
        resetKey={errorRound}
        emptyText={emptyText}
      >
        {(visibleMarkets) => (
          <Flex direction="column" alignItems="stretch">
            {visibleMarkets.map((code) => {
              const rows = value.brackets[code] ?? [];
              const marketError = errors[`rates.${code}`];
              /** A country with zones is priced per zone only (no base rate). */
              const zoneOnly = (zonesOf[code] ?? []).length > 0;
              /** Store pickup: a zone is priced while it has stores (no mode to choose). */
              const byStores = zoneOnly && !!perZone;
              return (
                <MarketCard key={code}>
                  <Flex direction="column" alignItems="stretch" gap={2}>
                    <Flex justifyContent="space-between" alignItems="center" gap={2} wrap="wrap">
                      <Typography variant="omega" fontWeight="bold" tag="h3">
                        {countryName(code)}
                      </Typography>
                      <Flex gap={1}>
                        {!value.noBase?.[code] && !zoneOnly && (
                          <IconButton
                            label={`${t('ecommerce.settings.manual.addRange')}: ${countryName(code)}`}
                            variant="ghost"
                            onClick={() => addRow(code)}
                          >
                            <Plus />
                          </IconButton>
                        )}
                        <IconButton
                          label={`${t('ecommerce.settings.manual.removeMarket')}: ${countryName(code)}`}
                          variant="ghost"
                          onClick={() => setMarkets(value.markets.filter((c) => c !== code))}
                        >
                          <Trash />
                        </IconButton>
                      </Flex>
                    </Flex>
                    {!value.noBase?.[code] && !zoneOnly && (
                      <BracketRows
                        rows={rows}
                        label={countryName(code)}
                        errorText={(i, field) => errorText(`rates.${code}.${i}.${field}`)}
                        onChange={(i, field, text) => updateRow(code, i, field, text)}
                        onRemove={(i) => removeRow(code, i)}
                      />
                    )}
                    {marketError && (
                      <Typography variant="pi" textColor="danger600" role="alert">
                        {marketError === 'required'
                          ? t(
                              value.noBase?.[code]
                                ? 'ecommerce.settings.manual.baseOrZoneRequired'
                                : 'ecommerce.settings.manual.rangesRequired'
                            )
                          : errorText(`rates.${code}`)}
                      </Typography>
                    )}
                    {(zonesOf[code] ?? []).map((zone, zoneIndex) => {
                      const own = zoneOf(code, zone);
                      const mode: ZoneMode = own?.mode ?? 'INHERIT';
                      const zoneError = errors[`rates.${code}.zones.${zone}`];
                      const label = `${countryName(code)} · ${zoneName(zone, uiLocale)}`;
                      const priced = byStores ? perZone!.hasStores(code, zone) : mode === 'CUSTOM';
                      return (
                        <Box key={zone} paddingTop={2}>
                          {/* A separator between zones. */}
                          {zoneIndex > 0 && (
                            <Box paddingBottom={3}>
                              <Divider />
                            </Box>
                          )}
                          <Flex direction="column" alignItems="stretch" gap={2}>
                            <Flex
                              justifyContent="space-between"
                              alignItems="center"
                              gap={2}
                              wrap="wrap"
                            >
                              <Typography fontWeight="semiBold">
                                {zoneName(zone, uiLocale)}
                              </Typography>
                              <Flex gap={1} alignItems="center">
                                {priced && (
                                  <IconButton
                                    label={`${t('ecommerce.settings.manual.addRange')}: ${label}`}
                                    variant="ghost"
                                    onClick={() =>
                                      mode === 'CUSTOM'
                                        ? changeZoneRows(code, zone, (r) => [
                                            ...r,
                                            ...newBracketRows(),
                                          ])
                                        : setZoneMode(code, zone, 'CUSTOM')
                                    }
                                  >
                                    <Plus />
                                  </IconButton>
                                )}
                                {!byStores && (
                                  <Box style={{ minWidth: 220 }}>
                                    <SingleSelect
                                      size="S"
                                      aria-label={`${t('ecommerce.settings.manual.zoneMode')}: ${label}`}
                                      value={mode}
                                      onChange={(next: string | number) =>
                                        setZoneMode(code, zone, String(next) as ZoneMode)
                                      }
                                    >
                                      {(['CUSTOM', 'OFF'] as const).map((m) => (
                                        <SingleSelectOption key={m} value={m}>
                                          {t(`ecommerce.settings.manual.zoneModes.${m}`)}
                                        </SingleSelectOption>
                                      ))}
                                    </SingleSelect>
                                  </Box>
                                )}
                              </Flex>
                            </Flex>
                            {byStores && !priced && (
                              <Box padding={3} hasRadius style={{ background: NOTICE_BACKGROUND }}>
                                <Typography variant="omega" style={{ color: NOTICE_TEXT }}>
                                  {perZone!.noStoresText}
                                </Typography>
                              </Box>
                            )}
                            {priced && mode === 'CUSTOM' && own && (
                              <BracketRows
                                rows={own.rows}
                                label={label}
                                errorText={(i, field) =>
                                  errorText(`rates.${code}.zones.${zone}.${i}.${field}`)
                                }
                                onChange={(i, field, text) => {
                                  changeZoneRows(code, zone, (r) =>
                                    r.map((row, j) => (j === i ? { ...row, [field]: text } : row))
                                  );
                                  clearError(`rates.${code}.zones.${zone}.${i}.${field}`);
                                }}
                                onRemove={(i) =>
                                  changeZoneRows(code, zone, (r) => r.filter((_, j) => j !== i))
                                }
                              />
                            )}
                            {zoneError && (
                              <Typography variant="pi" textColor="danger600" role="alert">
                                {zoneError === 'required'
                                  ? t('ecommerce.settings.manual.rangesRequired')
                                  : errorText(`rates.${code}.zones.${zone}`)}
                              </Typography>
                            )}
                            {byStores && perZone!.zoneFooter(code, zone, label)}
                          </Flex>
                        </Box>
                      );
                    })}
                    {marketFooter?.(code, countryName(code))}
                  </Flex>
                </MarketCard>
              );
            })}
          </Flex>
        )}
      </FilteredMarkets>

      {filling && (
        <FillMarketsModal
          marketCount={value.markets.length}
          onClose={() => setFilling(false)}
          onApply={fillAll}
        />
      )}
    </Flex>
  );
};

export { MarketRatesEditor };
