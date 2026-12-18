import { useEffect, useState } from 'react';
import { useIntl } from 'react-intl';
import { useNotification } from '@strapi/strapi/admin';
import {
  Box,
  Button,
  Flex,
  Loader,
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
import { ActionConfirmModal } from '../ActionConfirmModal';
import FetchCttServices from '../../usecases/settings/fetchCttServices';
import SaveCttServices from '../../usecases/settings/saveCttServices';
import FetchCttPointsStatus from '../../usecases/settings/fetchCttPointsStatus';
import SyncCttPoints from '../../usecases/settings/syncCttPoints';
import GenerateCttValidation from '../../usecases/settings/generateCttValidation';
import FetchSettingsLocales from '../../usecases/settings/fetchSettingsLocales';
import { CttServiceModal } from './CttServiceModal';
import { extractFieldErrors } from '../../utils/productForm';
import {
  CTT_EXPRESSO_ID,
  CTT_SERVICE_IDS,
  activeCttServiceCount,
  cttModuleIssueMessageId,
  cttPointsStatusMessage,
  cttPointsSyncNotice,
  cttServicesErrorMap,
  cttSettingsError,
  cttValidationFilename,
  isCttSandboxUrl,
  isCttValidationRunning,
  withCttServiceActive,
} from '../../utils/cttServicesForm';
import type { ManualMethodErrors } from '../../utils/manualMethodForm';
import type { EcommerceLocales } from '../../types';
import type { CttPointsStatus, CttService, CttServiceId, CttServices } from '../../settingsTypes';
import { ToneBadge } from '../orders/StatusBadges';

type Props = {
  readOnly: boolean;
  /** The store markets. */
  markets: string[];
  /** Whether the CTT Expresso integration is active (the server turns it off with no service). */
  integrationActive: boolean;
  onIntegrationActiveChange: (active: boolean) => void;
  /** The saved base URL: the validation examples only run against the sandbox. */
  baseUrl: unknown;
};

/**
 * The CTT Expresso part of its card (spec 3): the six services with their own names, product
 * codes and rate tables, the CTT Points copy ("Atualizar pontos") and the validation examples.
 * Every services save sends all six services.
 */
const CttServicesSection = ({
  readOnly,
  markets,
  integrationActive,
  onIntegrationActiveChange,
  baseUrl,
}: Props) => {
  const { formatMessage, formatDate } = useIntl();
  const { toggleNotification } = useNotification();
  const t = (id: string, values?: Record<string, any>) =>
    formatMessage({ id: getTranslation(id) }, values);

  const [services, setServices] = useState<CttServices | null>(null);
  const [locales, setLocales] = useState<EcommerceLocales | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [editing, setEditing] = useState<CttServiceId | null>(null);
  const [toggling, setToggling] = useState<CttServiceId | null>(null);
  const [confirmDisable, setConfirmDisable] = useState<CttServiceId | null>(null);
  const [points, setPoints] = useState<CttPointsStatus | null>(null);
  const [pointsError, setPointsError] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [generating, setGenerating] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // Needs the products read permission; without it the services stay read-only.
    new FetchSettingsLocales()
      .execute()
      .then((info) => {
        if (!cancelled) setLocales(info);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    new FetchCttServices()
      .execute()
      .then((stored) => {
        if (!cancelled) setServices(stored);
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [markets]);

  const loadPoints = () =>
    new FetchCttPointsStatus()
      .execute()
      .then((status) => {
        setPoints(status);
        setPointsError(false);
      })
      .catch(() => setPointsError(true));

  useEffect(() => {
    loadPoints();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const serviceLabel = (id: CttServiceId) => t(`ecommerce.settings.cttServices.services.${id}`);

  /**
   * Saves all services. Resolves to null when saved, or to the errors of service `id` (keyed like
   * its draft) after telling the user what is wrong.
   */
  const persist = async (next: CttServices, id: CttServiceId): Promise<ManualMethodErrors | null> => {
    try {
      const result = await new SaveCttServices().execute(next);
      setServices(result.services);
      if (result.active !== integrationActive) onIntegrationActiveChange(result.active);
      if (integrationActive && !result.active) {
        toggleNotification({
          type: 'warning',
          message: t('ecommerce.settings.cttServices.deactivated'),
        });
      }
      return null;
    } catch (err) {
      const fieldErrors = extractFieldErrors(err);
      if (!fieldErrors) {
        toggleNotification({ type: 'danger', message: t('ecommerce.settings.saveError') });
        return {};
      }
      const map = cttServicesErrorMap(fieldErrors);
      const prefix = `${id}.`;
      const own = Object.fromEntries(
        Object.entries(map)
          .filter(([path]) => path.startsWith(prefix))
          .map(([path, code]) => [path.slice(prefix.length), code])
      );
      if (map.services) {
        toggleNotification({
          type: 'warning',
          message: t(cttModuleIssueMessageId(CTT_EXPRESSO_ID, map.services)),
        });
      } else if (Object.keys(own).length === 0) {
        // Another service is invalid (e.g. its stored rates): name it.
        const other = CTT_SERVICE_IDS.find((sid) =>
          Object.keys(map).some((path) => path.startsWith(`${sid}.`))
        );
        toggleNotification({
          type: 'warning',
          message: other
            ? `${t('ecommerce.settings.errors.fix')} (${serviceLabel(other)})`
            : t('ecommerce.settings.errors.fix'),
        });
      } else {
        toggleNotification({ type: 'warning', message: t('ecommerce.settings.errors.fix') });
      }
      return own;
    }
  };

  const saveService = async (id: CttServiceId, service: CttService) => {
    if (!services) return {};
    const errors = await persist({ ...services, [id]: service }, id);
    if (!errors) {
      setEditing(null);
      toggleNotification({ type: 'success', message: t('ecommerce.settings.saved') });
    }
    return errors;
  };

  const setServiceActive = async (id: CttServiceId, active: boolean) => {
    if (!services || toggling) return;
    setToggling(id);
    try {
      const wasActive = integrationActive;
      const next = withCttServiceActive(services, id, active);
      const errors = await persist(next, id);
      // When the integration was turned off, `persist` already said so.
      if (!errors && !(wasActive && activeCttServiceCount(next) === 0)) {
        toggleNotification({
          type: 'success',
          message: t(
            active
              ? 'ecommerce.settings.cttServices.enabledNotice'
              : 'ecommerce.settings.cttServices.disabledNotice'
          ),
        });
      }
      // The server makes the first points copy when a point service is switched on.
      if (!errors && active) setTimeout(() => void loadPoints(), 5000);
    } finally {
      setToggling(null);
    }
  };

  const errorText = (err: unknown, fallback: string) => {
    const { id, detail } = cttSettingsError(err, fallback);
    return detail ? `${t(id)} ${detail}` : t(id);
  };

  const syncPoints = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const result = await new SyncCttPoints().execute();
      const notice = cttPointsSyncNotice(result);
      toggleNotification({ type: notice.type, message: t(notice.id, notice.values) });
      await loadPoints();
    } catch (err) {
      toggleNotification({ type: 'danger', message: errorText(err, 'ecommerce.settings.ctt.points.error') });
    } finally {
      setSyncing(false);
    }
  };

  const generateValidation = async () => {
    if (generating) return;
    setGenerating(true);
    try {
      const blob = await new GenerateCttValidation().execute();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = cttValidationFilename();
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      toggleNotification({ type: 'success', message: t('ecommerce.settings.ctt.validation.generated') });
    } catch (err) {
      if (isCttValidationRunning(err)) {
        toggleNotification({ type: 'warning', message: t('ecommerce.settings.ctt.validation.alreadyRunning') });
        return;
      }
      toggleNotification({
        type: 'danger',
        message: errorText(err, 'ecommerce.settings.ctt.validation.error'),
      });
    } finally {
      setGenerating(false);
    }
  };

  const canEdit = !readOnly && locales !== null;

  const nameOf = (service: CttService) =>
    (locales && service.name[locales.defaultLocale]) ||
    Object.values(service.name).find((n) => n) ||
    '';

  const servicesTable = () => {
    if (loadError) {
      return <Typography textColor="danger600">{t('ecommerce.settings.loadError')}</Typography>;
    }
    if (!services) {
      return (
        <Flex justifyContent="center" padding={6}>
          <Loader small />
        </Flex>
      );
    }
    return (
      <Table colCount={6} rowCount={CTT_SERVICE_IDS.length + 1}>
        <Thead>
          <Tr>
            {(['service', 'name', 'productCode', 'tax', 'active'] as const).map((column) => (
              <Th key={column}>
                <Typography variant="sigma">
                  {t(`ecommerce.settings.cttServices.table.${column}`)}
                </Typography>
              </Th>
            ))}
            <Th>
              <VisuallyHidden>{t('ecommerce.settings.cttServices.table.actions')}</VisuallyHidden>
            </Th>
          </Tr>
        </Thead>
        <Tbody>
          {CTT_SERVICE_IDS.map((id) => {
            const service = services[id];
            return (
              <Tr key={id}>
                <Td>
                  <Typography textColor="neutral800" fontWeight="bold">
                    {serviceLabel(id)}
                  </Typography>
                </Td>
                <Td>
                  <Typography textColor="neutral800">{nameOf(service)}</Typography>
                </Td>
                <Td>
                  <Typography textColor="neutral800">{service.productCode}</Typography>
                </Td>
                <Td>
                  <Typography textColor="neutral800">{`${service.tax}%`}</Typography>
                </Td>
                <Td>
                  {service.active ? (
                    <ToneBadge variant="success">
                      {t('ecommerce.settings.integrations.active')}
                    </ToneBadge>
                  ) : (
                    <ToneBadge>{t('ecommerce.settings.integrations.inactive')}</ToneBadge>
                  )}
                </Td>
                <Td>
                  {!readOnly && (
                    <Flex gap={1} justifyContent="flex-end">
                      <Button
                        size="S"
                        variant={service.active ? 'danger-light' : 'success-light'}
                        loading={toggling === id}
                        disabled={toggling !== null && toggling !== id}
                        onClick={() =>
                          service.active ? setConfirmDisable(id) : setServiceActive(id, true)
                        }
                      >
                        {t(
                          service.active
                            ? 'ecommerce.settings.cttServices.disable'
                            : 'ecommerce.settings.cttServices.enable'
                        )}
                      </Button>
                      {canEdit && (
                        <Button
                          size="S"
                          variant="secondary"
                          aria-label={`${t('ecommerce.settings.cttServices.edit')}: ${serviceLabel(id)}`}
                          onClick={() => setEditing(id)}
                        >
                          {t('ecommerce.settings.cttServices.edit')}
                        </Button>
                      )}
                    </Flex>
                  )}
                </Td>
              </Tr>
            );
          })}
        </Tbody>
      </Table>
    );
  };

  const pointsStatus = () => {
    if (pointsError) {
      return (
        <Typography variant="pi" textColor="danger600">
          {t('ecommerce.settings.ctt.points.statusError')}
        </Typography>
      );
    }
    if (!points) return <Loader small />;
    const message = cttPointsStatusMessage(points);
    const date = message.syncedAt
      ? formatDate(message.syncedAt, { dateStyle: 'medium', timeStyle: 'short' })
      : '';
    return (
      <Typography variant="pi" textColor="neutral700" role="status">
        {t(message.id, { ...message.values, date })}
      </Typography>
    );
  };

  const sandbox = isCttSandboxUrl(baseUrl);

  /** Turning off the last active service of an active integration deactivates it. */
  const disablesIntegration =
    !!confirmDisable &&
    !!services &&
    integrationActive &&
    activeCttServiceCount(withCttServiceActive(services, confirmDisable, false)) === 0;

  return (
    <Flex direction="column" alignItems="stretch" gap={5}>
      <Typography variant="pi" textColor="neutral600">
        {t('ecommerce.settings.ctt.testNote')}
      </Typography>

      {servicesTable()}

      <Box background="neutral100" hasRadius padding={4}>
        <Flex direction="column" alignItems="stretch" gap={2}>
          <Typography variant="delta" tag="h3">
            {t('ecommerce.settings.ctt.points.title')}
          </Typography>
          <Typography variant="omega" textColor="neutral600">
            {t('ecommerce.settings.ctt.points.description')}
          </Typography>
          <Flex gap={3} alignItems="center" wrap="wrap">
            {!readOnly && (
              <Button variant="secondary" onClick={syncPoints} loading={syncing}>
                {t('ecommerce.settings.ctt.points.sync')}
              </Button>
            )}
            {pointsStatus()}
          </Flex>
        </Flex>
      </Box>

      {!readOnly && (
        <Box background="neutral100" hasRadius padding={4}>
          <Flex direction="column" alignItems="stretch" gap={2}>
            <Typography variant="delta" tag="h3">
              {t('ecommerce.settings.ctt.validation.title')}
            </Typography>
            <Typography variant="omega" textColor="neutral600">
              {t('ecommerce.settings.ctt.validation.description')}
            </Typography>
            <Typography variant="pi" textColor={sandbox ? 'neutral600' : 'warning600'}>
              {t('ecommerce.settings.ctt.validation.sandboxOnly')}
            </Typography>
            <Flex>
              <Button
                variant="secondary"
                onClick={generateValidation}
                loading={generating}
                disabled={!sandbox}
              >
                {t('ecommerce.settings.ctt.validation.generate')}
              </Button>
            </Flex>
          </Flex>
        </Box>
      )}

      {editing && services && locales && canEdit && (
        <CttServiceModal
          id={editing}
          service={services[editing]}
          locales={locales.locales}
          defaultLocale={locales.defaultLocale}
          markets={markets}
          onClose={() => setEditing(null)}
          onSave={(service) => saveService(editing, service)}
        />
      )}

      <ActionConfirmModal
        open={!!confirmDisable}
        title={t('ecommerce.settings.cttServices.disableConfirm.title')}
        text={
          confirmDisable
            ? t(
                disablesIntegration
                  ? 'ecommerce.settings.cttServices.deactivateConfirm.text'
                  : 'ecommerce.settings.cttServices.disableConfirm.text',
                { service: serviceLabel(confirmDisable) }
              )
            : ''
        }
        confirmLabel={t('ecommerce.settings.cttServices.disable')}
        cancelLabel={t('ecommerce.settings.cancel')}
        confirmVariant="danger"
        onCancel={() => setConfirmDisable(null)}
        onConfirm={() => {
          const id = confirmDisable;
          setConfirmDisable(null);
          if (id) setServiceActive(id, false);
        }}
      />
    </Flex>
  );
};

export { CttServicesSection };
