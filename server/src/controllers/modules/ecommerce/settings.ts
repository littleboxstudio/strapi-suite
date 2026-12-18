import fs from 'fs';
import { removeTempUploads } from './uploads';
import type { Core } from '@strapi/strapi';
import { PLUGIN_ID } from '../../../config';
import { STRIPE_WEBHOOK_EVENTS } from '../../../services/modules/ecommerce/stripeWebhooks';
import { STRIPE_WEBHOOK_SUBPATH } from '../../../middlewares/ecommerceRawBody';
import { handleDomainError as handleSharedDomainError } from './errors';
import { MAX_LOGO_BYTES } from '../../../services/modules/ecommerce/domain/imageProcessing';
import { withStoreRegions } from '../../../services/modules/ecommerce/domain/storePickup';
import { CTT_EXPRESSO_ID } from '../../../services/modules/ecommerce/domain/cttServices';
import { syncCttPointsNow, triggerCttPointsFirstCopy } from '../../../services/modules/ecommerce/providers/carriers/ctt/jobs';
import { cttValidationExclusive, generateCttValidationExamples } from '../../../services/modules/ecommerce/providers/carriers/ctt/validationExamples';
import { EcommerceCarrierError } from '../../../services/modules/ecommerce/errors';

const EcommerceSettingsController = ({ strapi }: { strapi: Core.Strapi }) => {
  const service = (name: string): any => strapi.plugin(PLUGIN_ID).service(name);
  const settings = () => service('EcommerceSettingsService');
  const templates = () => service('EcommerceEmailTemplateService');

  const userId = (ctx: any): string | undefined => {
    const id = ctx.state?.user?.id;
    return id === undefined || id === null ? undefined : String(id);
  };
  const body = (ctx: any) => ctx.request?.body ?? {};

  const handleDomainError = (ctx: any, err: unknown) =>
    handleSharedDomainError(ctx, err, { invalid: 'Invalid settings', notFound: 'Not found' });

  /** Runs `fn`, sends its result as the body (when defined) and maps domain errors. */
  const respond = async (ctx: any, fn: () => Promise<unknown>, noContent = false) => {
    try {
      const result = await fn();
      if (noContent) ctx.status = 204;
      else ctx.body = result;
    } catch (err) {
      return handleDomainError(ctx, err);
    }
  };

  /**
   * Spec 5.1: the first CTT points copy when a point service is (or becomes) active on an active
   * integration. Runs after the answer (never blocks or fails the save); it checks the rest itself.
   */
  const cttPointsFirstCopy = () => {
    setImmediate(() => void triggerCttPointsFirstCopy(strapi));
  };

  return {
    /** Reuses the products locales endpoint so both serve the same payload. */
    getLocales: (ctx: any) => {
      const products: any = strapi.plugin(PLUGIN_ID).controller('EcommerceProductController');
      return products.getLocales(ctx);
    },

    /**
     * Translates an e-mail template's strings ({ sourceLocale, targetLocales, strings }) with the
     * products' AI translation, behind the settings permission instead of the products one.
     */
    translateEmailTemplate: (ctx: any) => {
      const products: any = strapi.plugin(PLUGIN_ID).controller('EcommerceProductController');
      return products.translate(ctx);
    },

    /** What the admin shows to set up the Stripe webhook (no secrets). */
    getStripeWebhook: (ctx: any) => {
      // Same prefix as the raw-body middleware, so the URL copied into Stripe is the one served.
      const prefix = String(strapi.config.get('api.rest.prefix', '/api')).replace(/\/+$/, '');
      ctx.body = {
        path: `${prefix}/${PLUGIN_ID}${STRIPE_WEBHOOK_SUBPATH}`,
        events: [...STRIPE_WEBHOOK_EVENTS],
      };
    },

    getStorefrontToken: (ctx: any) => respond(ctx, () => settings().getStorefrontToken()),
    /** The response carries the plain token once: never cached. */
    generateStorefrontToken: (ctx: any) => {
      ctx.set?.('Cache-Control', 'no-store');
      return respond(ctx, () => settings().generateStorefrontToken(userId(ctx)));
    },
    regenerateStorefrontToken: (ctx: any) => {
      ctx.set?.('Cache-Control', 'no-store');
      return respond(ctx, () => settings().regenerateStorefrontToken(userId(ctx)));
    },

    getCurrency: (ctx: any) =>
      respond(ctx, async () => ({ currency: (await settings().getStoreSettings()).currency })),
    getStore: (ctx: any) =>
      respond(ctx, async () => ({
        ...(await settings().getStoreSettings()),
        accountsReadiness: await settings().accountsReadiness(),
      })),
    updateStore: (ctx: any) =>
      respond(ctx, () => settings().updateStoreSettings(body(ctx), userId(ctx))),

    uploadStoreLogo: async (ctx: any) => {
      const file = ctx.request?.files?.file;
      // The uploaded original is always discarded; only the processed PNG is stored.
      const cleanup = () => removeTempUploads(ctx.request?.files?.file);
      if (!file || Array.isArray(file)) {
        await cleanup();
        return ctx.badRequest('A file is required');
      }
      if (file.size > MAX_LOGO_BYTES) {
        await cleanup();
        return ctx.badRequest('The logo exceeds 400 KB');
      }
      try {
        const buffer = await fs.promises.readFile(file.filepath);
        ctx.body = await settings().uploadStoreLogo(
          { buffer, originalName: file.originalFilename || 'logo' },
          userId(ctx)
        );
      } catch (err: any) {
        if (err?.message === 'INVALID_IMAGE') {
          return ctx.badRequest('Invalid image', { code: 'INVALID_IMAGE' });
        }
        if (err?.message === 'UPLOAD_FAILED') {
          return ctx.badRequest('Upload failed', { code: 'UPLOAD_FAILED' });
        }
        return handleDomainError(ctx, err);
      } finally {
        await cleanup();
      }
    },
    removeStoreLogo: (ctx: any) => respond(ctx, () => settings().removeStoreLogo(userId(ctx))),

    listIntegrations: (ctx: any) => respond(ctx, () => settings().listIntegrations()),
    updateIntegration: (ctx: any) =>
      respond(ctx, () =>
        settings().updateIntegration(
          ctx.params.id,
          { config: body(ctx).config, secrets: body(ctx).secrets },
          userId(ctx)
        )
      ),
    setIntegrationActive: (ctx: any) => {
      const { active } = body(ctx);
      if (typeof active !== 'boolean') return ctx.badRequest('active must be a boolean');
      return respond(ctx, async () => {
        const view = await settings().setActive(ctx.params.id, active, userId(ctx));
        if (active && ctx.params.id === CTT_EXPRESSO_ID) cttPointsFirstCopy();
        return view;
      });
    },
    testIntegration: (ctx: any) => respond(ctx, () => settings().testConnection(ctx.params.id)),
    integrationLookups: (ctx: any) =>
      respond(ctx, () => settings().integrationLookups(ctx.params.id, ctx.query?.companyId)),

    listShippingMethods: (ctx: any) => respond(ctx, () => settings().listManualMethods()),
    createShippingMethod: async (ctx: any) => {
      await respond(ctx, async () => {
        const created = await settings().createManualMethod(body(ctx), userId(ctx));
        ctx.status = 201;
        return created;
      });
    },
    updateShippingMethod: (ctx: any) =>
      respond(ctx, () => settings().updateManualMethod(Number(ctx.params.id), body(ctx), userId(ctx))),
    deleteShippingMethod: (ctx: any) =>
      respond(ctx, () => settings().deleteManualMethod(Number(ctx.params.id), userId(ctx)), true),
    getDpdServices: (ctx: any) => respond(ctx, () => settings().getDpdServices()),
    saveDpdServices: (ctx: any) => respond(ctx, () => settings().saveDpdServices(body(ctx), userId(ctx))),
    getCttServices: (ctx: any) => respond(ctx, () => settings().getCttServices()),
    saveCttServices: (ctx: any) =>
      respond(ctx, async () => {
        const saved = await settings().saveCttServices(body(ctx), userId(ctx));
        if (saved?.active) cttPointsFirstCopy();
        return saved;
      }),
    /**
     * POST /carriers/ctt-expresso/pickup-points/sync → `{ count, syncedAt }` (CTT_POINTS_SYNC_FAILED
     * keeps the old copy), or `{ alreadyRunning: true }` while the daily job or first copy runs.
     */
    syncCttPickupPoints: (ctx: any) => respond(ctx, () => syncCttPointsNow(strapi)),
    /** GET /carriers/ctt-expresso/pickup-points/status → `{ count, syncedAt }` (null before the first copy). */
    cttPickupPointsStatus: (ctx: any) =>
      respond(ctx, () => service('EcommerceCttPickupPointService').status()),
    /**
     * POST /carriers/ctt-expresso/validation-examples → the zip of the validation flows (spec 12,
     * Ruling 17), sandbox only (`CTT_SANDBOX_ONLY`). It creates real sandbox shipments but no order,
     * shipment or module row. The point services use a point of the module's copy (searched near the
     * sender) when there is one. Takes up to ~1 min, within the generator's own time budget (240 s,
     * below Node's default 300 s `requestTimeout`). Logs only the counts.
     */
    cttValidationExamples: async (ctx: any) => {
      try {
        const run = await cttValidationExclusive(async () => {
          const runtime = await settings().getRuntime(CTT_EXPRESSO_ID);
          if (!runtime) throw new EcommerceCarrierError('CARRIER_NOT_CONFIGURED', 'CTT Expresso is not configured.');
          const senderPostalCode = String(runtime.config?.senderPostalCode ?? '').trim();
          return generateCttValidationExamples({
            runtime,
            localPoint: async () => {
              const found: any[] = await service('EcommerceCttPickupPointService').search({
                postalCode: senderPostalCode || '1000-001',
              });
              // Never a Phone House (PuP IDs starting with 2): it is never offered.
              const point = found.find((p) => p && p.type && !String(p.id).startsWith('2'));
              return point
                ? { id: point.id, name: point.name, address: point.address, postalCode: point.postalCode, city: point.city }
                : null;
            },
          });
        });
        if ('alreadyRunning' in run) {
          ctx.status = 409;
          ctx.body = {
            data: null,
            error: {
              status: 409,
              name: 'ConflictError',
              message: 'A validation run is already in progress',
              details: { code: 'CTT_VALIDATION_RUNNING', alreadyRunning: true },
            },
          };
          return;
        }
        const out = run;
        const count = (status: string) => out.flows.filter((f) => f.status === status).length;
        strapi.log?.info?.(
          `[ecommerce:ctt] validation examples: ${out.flows.length} flows, ${count('FAILED')} failed, ${count('SKIPPED')} skipped`
        );
        ctx.type = 'application/zip';
        ctx.set('Content-Disposition', `attachment; filename="${out.filename}"`);
        ctx.set('Cache-Control', 'private, no-store');
        ctx.body = out.zip;
      } catch (err) {
        return handleDomainError(ctx, err);
      }
    },
    getStorePickup: (ctx: any) => respond(ctx, async () => withStoreRegions(await settings().getStorePickup())),
    saveStorePickup: (ctx: any) =>
      respond(ctx, async () => {
        const saved = await settings().saveStorePickup(body(ctx), userId(ctx));
        return { ...saved, config: withStoreRegions(saved.config) };
      }),

    /** The cron log: the newest 50 runs of the scheduled jobs. */
    listCronRuns: (ctx: any) => respond(ctx, () => service('EcommerceCronRunService').list()),
    listEmailTemplates: (ctx: any) => respond(ctx, () => templates().list()),
    getEmailTemplate: (ctx: any) =>
      respond(ctx, () => templates().get(ctx.params.type, ctx.params.locale)),
    saveEmailTemplate: (ctx: any) =>
      respond(ctx, () =>
        templates().save(
          ctx.params.type,
          ctx.params.locale,
          { subject: body(ctx).subject, html: body(ctx).html },
          userId(ctx)
        )
      ),
    previewEmailTemplate: (ctx: any) =>
      respond(ctx, () =>
        templates().preview(ctx.params.type, { subject: body(ctx).subject, html: body(ctx).html })
      ),
    sendTestEmail: (ctx: any) =>
      respond(ctx, () =>
        templates().sendTest(ctx.params.type, ctx.params.locale, body(ctx).to, userId(ctx))
      ),
    restoreDefaultEmailTemplate: (ctx: any) =>
      respond(ctx, () =>
        templates().restoreDefault(ctx.params.type, ctx.params.locale, userId(ctx))
      ),
    listEmailTemplateVersions: (ctx: any) =>
      respond(ctx, () => templates().listVersions(ctx.params.type, ctx.params.locale)),
    restoreEmailTemplateVersion: (ctx: any) =>
      respond(ctx, () =>
        templates().restoreVersion(
          ctx.params.type,
          ctx.params.locale,
          Number(ctx.params.versionId),
          userId(ctx)
        )
      ),
  };
};

export default EcommerceSettingsController;
