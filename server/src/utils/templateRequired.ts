import { hostValidationError } from '../services/modules/image-field/hostErrors';
import { PLUGIN_ID } from '../config';
import { readTabs, templateRequiredFields, isEmptyValue, isTemplateRequired } from './tabs';

const TEMPLATE_FIELD = 'ltb_attribute_template';
const REQUIRED_MESSAGE = 'This value is required.';

type RelationInput = { connect?: unknown[]; disconnect?: unknown[]; set?: unknown[] };

/** How a relation sent by the admin (`connect`/`disconnect`/`set`) leaves the stored count. */
function relationCount(sent: unknown, stored: unknown): number {
  const before = Number((stored as any)?.count ?? (Array.isArray(stored) ? stored.length : 0)) || 0;
  if (Array.isArray(sent)) return sent.length;
  if (!sent || typeof sent !== 'object') return before;
  const { connect = [], disconnect = [], set } = sent as RelationInput;
  if (Array.isArray(set)) return set.length;
  return before + (Array.isArray(connect) ? connect.length : 0) - (Array.isArray(disconnect) ? disconnect.length : 0);
}

/** The value a field will have: the one sent, else the stored one. */
function resultingValue(attribute: any, name: string, sent: Record<string, unknown>, stored: Record<string, unknown>) {
  const has = Object.prototype.hasOwnProperty.call(sent, name);
  if (attribute?.type === 'relation') {
    return has || stored[name] !== undefined ? { count: relationCount(has ? sent[name] : undefined, stored[name]) } : null;
  }
  return has ? sent[name] : stored[name];
}

/**
 * Document service middleware: the fields required in a template (see `isTemplateRequired`) are
 * checked when Strapi checks `required` — on publish, or on every save of a content type without
 * draft & publish — and only those shown with the document's template. Fails like Strapi does, with
 * a ValidationError naming each field, so the content manager marks them.
 */
export function createTemplateRequiredMiddleware(strapi: any) {
  return async (ctx: any, next: () => Promise<any>): Promise<any> => {
    const contentType = strapi.contentType?.(ctx.uid);
    const tabs = readTabs(contentType?.pluginOptions);
    const attributes: Record<string, any> = contentType?.attributes ?? {};
    if (!contentType || !Object.values(attributes).some(isTemplateRequired)) return next();

    const params = ctx.params ?? {};
    const draftAndPublish = contentType.options?.draftAndPublish !== false;
    const checks =
      ctx.action === 'publish' ||
      ((ctx.action === 'create' || ctx.action === 'update') &&
        (!draftAndPublish || params.status === 'published'));
    if (!checks || (params.locale !== undefined && typeof params.locale !== 'string') || params.locale === '*') {
      return next();
    }

    const sent: Record<string, unknown> = params.data && typeof params.data === 'object' ? params.data : {};
    const documentId: string | undefined = params.documentId;

    // The document stores its template's documentId; tabs and fields name it by its uid, which is
    // the same in every database (schemas travel with the code, templates do not).
    const config: any = strapi.config.get(`plugin::${PLUGIN_ID}`);
    let templateDocumentId: string | null = null;
    if (Object.prototype.hasOwnProperty.call(sent, TEMPLATE_FIELD)) {
      const value = sent[TEMPLATE_FIELD];
      templateDocumentId = typeof value === 'string' && value !== '' ? value : null;
    } else if (documentId) {
      const row = await strapi.db.query(config.uuid.modules.attribute).findOne({
        where: { contentId: documentId, locale: params.locale, state: 'draft' },
      });
      templateDocumentId = row?.templateId ?? null;
    }
    const template: string | null = templateDocumentId
      ? ((await strapi.db.query(config.uuid.modules.template).findOne({ where: { documentId: templateDocumentId } }))
          ?.uid ?? null)
      : null;

    const required = templateRequiredFields(attributes, tabs, template);
    if (required.length === 0) return next();

    let stored: Record<string, unknown> = {};
    if (documentId) {
      const populate = Object.fromEntries(
        required
          .filter((name) => ['relation', 'media', 'component', 'dynamiczone'].includes(attributes[name]?.type))
          .map((name) => [name, attributes[name].type === 'relation' ? { count: true } : true])
      );
      stored =
        (await strapi.documents(ctx.uid).findOne({
          documentId,
          locale: params.locale,
          status: 'draft',
          ...(Object.keys(populate).length ? { populate } : {}),
        })) ?? {};
    }

    const missing = required.filter((name) =>
      isEmptyValue(attributes[name], resultingValue(attributes[name], name, sent, stored))
    );
    if (missing.length) {
      const ValidationError = hostValidationError();
      throw new ValidationError(
        missing.length === 1 ? '1 error occurred' : `${missing.length} errors occurred`,
        {
          errors: missing.map((name) => ({
            path: [name],
            message: REQUIRED_MESSAGE,
            name: 'ValidationError',
            value: null,
          })),
        }
      );
    }
    return next();
  };
}
