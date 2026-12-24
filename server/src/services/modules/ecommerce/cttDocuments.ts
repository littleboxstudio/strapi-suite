import type { Core } from '@strapi/strapi';
import { PLUGIN_ID, LtbConfigs } from '../../../config';

export type CttDocumentKind = 'GUIDE' | 'CERTIFICATE';

export type CttDocumentInput = {
  kind: CttDocumentKind;
  filename: string;
  /** The PDF as CTT sends it (Base64). */
  base64: string;
  shipmentId?: number | null;
  handoverId?: number | null;
  /** A certificate: the CTT services (ids) of its product, when known; empty otherwise. */
  services?: string[];
};

/**
 * CTT Expresso documents (Ruling 6, spec 6.3): the shipment guides and the close certificates, kept
 * in a private module table (never the Media Library: its files are public and a guide has personal
 * data). Only the label/certificate download reads `content`; nothing here logs it.
 */
const EcommerceCttDocumentService = ({ strapi }: { strapi: Core.Strapi }) => {
  const uid = () => {
    const config: LtbConfigs = strapi.config.get(`plugin::${PLUGIN_ID}`);
    return config.uuid.modules.ecommerce.cttDocument;
  };
  const idOrNull = (v: unknown): number | null =>
    typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null;

  return {
    /** Stores a document and returns its id (the shipment's `labelRef` is `ctt-doc:<id>`). */
    async save(input: CttDocumentInput): Promise<number> {
      const row = await strapi.db.query(uid()).create({
        data: {
          kind: input.kind,
          filename: input.filename,
          content: input.base64.replace(/\s+/g, ''),
          shipment: idOrNull(input.shipmentId),
          handover: idOrNull(input.handoverId),
          ...(input.services?.length ? { services: input.services } : {}),
        },
      });
      return row.id as number;
    },

    /**
     * The document's bytes, or null when there is no such document. `scope` restricts the read (a
     * label download passes `{ kind: 'GUIDE', shipmentId }`): a document of another kind or
     * shipment is null.
     */
    async read(
      id: number,
      scope: { kind?: CttDocumentKind; shipmentId?: number; handoverId?: number } = {}
    ): Promise<{ filename: string; content: Buffer } | null> {
      if (idOrNull(id) === null) return null;
      const row = await strapi.db.query(uid()).findOne({ where: { id } });
      if (!row || typeof row.content !== 'string' || !row.content) return null;
      if (scope.kind !== undefined && row.kind !== scope.kind) return null;
      if (scope.shipmentId !== undefined && Number(row.shipment) !== scope.shipmentId) return null;
      if (scope.handoverId !== undefined && Number(row.handover) !== scope.handoverId) return null;
      return { filename: String(row.filename ?? ''), content: Buffer.from(row.content, 'base64') };
    },
  };
};

export default EcommerceCttDocumentService;
