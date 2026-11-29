/**
 * The zone catalog: the known, shipping-relevant regions of some countries, with the postal-code
 * rules that place an address in one of them. Maintained with the plugin (never editable through the
 * API) and versioned by GEO_CATALOG_VERSION.
 *
 * Within a country the regions never overlap: a `rest` region takes every valid code the others do
 * not match, so a code always resolves to at most one region (exactly one when there is a `rest`).
 *
 * Sources: postal formats follow Google libaddressinput (Apache 2.0); PT, ES, IT, FR and GB prefixes
 * from the national postal operators (CTT, Correos, Poste Italiane, La Poste, Royal Mail); US states
 * and territories from the USPS three-digit ZIP prefixes. Region ids are stable and independent of
 * the (translated) names. A well-formed code is not proof that it exists.
 */

export const GEO_CATALOG_VERSION = '2026-11-29';

export type GeoRegion = {
  /** Stable id, e.g. 'PT-MADEIRA', 'US-CA'. */
  id: string;
  /** ISO 3166-1 alpha-2. */
  country: string;
  /** ISO 3166-2 when one matches the region, else null. */
  subdivision: string | null;
  names: { en: string; pt: string };
};

/** Inclusive ranges on the country's comparison key (same length strings). */
type PostalRule = { prefixes: string[] } | { ranges: [string, string][] } | { rest: true };

type RegionDef = GeoRegion & { match: PostalRule };

type CountryDef = {
  /** Valid shape of a normalized code. */
  pattern: RegExp;
  /** Upper-cased, trimmed input → the canonical form (may still fail `pattern`). */
  normalize: (raw: string) => string;
  /** What prefix/range rules compare against. */
  key: (normalized: string) => string;
  regions: RegionDef[];
};

const digits = (s: string) => s.replace(/\D/g, '');

const fiveDigits = {
  pattern: /^\d{5}$/,
  normalize: (raw: string) => raw.replace(/[\s-]/g, ''),
  key: (n: string) => n,
};

const r = (
  country: string,
  id: string,
  subdivision: string | null,
  en: string,
  pt: string,
  match: PostalRule
): RegionDef => ({ id, country, subdivision, names: { en, pt }, match });

const prefixes = (...list: string[]): PostalRule => ({ prefixes: list });
const REST: PostalRule = { rest: true };

/** US: [from, to] three-digit ZIP prefixes, inclusive (or five-digit bounds when given as 5 chars). */
const zip = (...spans: [string, string][]): PostalRule => ({
  ranges: spans.map(([from, to]) => [from.padEnd(5, '0'), to.padEnd(5, '9')] as [string, string]),
});

const US_STATES: [string, string, string, [string, string][]][] = [
  ['AL', 'Alabama', 'Alabama', [['350', '369']]],
  ['AK', 'Alaska', 'Alasca', [['995', '999']]],
  ['AZ', 'Arizona', 'Arizona', [['850', '865']]],
  ['AR', 'Arkansas', 'Arkansas', [['716', '729']]],
  ['CA', 'California', 'Califórnia', [['900', '961']]],
  ['CO', 'Colorado', 'Colorado', [['800', '816']]],
  ['CT', 'Connecticut', 'Connecticut', [['060', '069']]],
  ['DE', 'Delaware', 'Delaware', [['197', '199']]],
  ['DC', 'District of Columbia', 'Distrito de Colúmbia', [['200', '200'], ['202', '205'], ['569', '569']]],
  ['FL', 'Florida', 'Flórida', [['320', '339'], ['341', '349']]],
  ['GA', 'Georgia', 'Geórgia', [['300', '319'], ['398', '399']]],
  ['HI', 'Hawaii', 'Havai', [['96700', '96798'], ['96800', '96899']]],
  ['ID', 'Idaho', 'Idaho', [['832', '838']]],
  ['IL', 'Illinois', 'Illinois', [['600', '629']]],
  ['IN', 'Indiana', 'Indiana', [['460', '479']]],
  ['IA', 'Iowa', 'Iowa', [['500', '528']]],
  ['KS', 'Kansas', 'Kansas', [['660', '679']]],
  ['KY', 'Kentucky', 'Kentucky', [['400', '427']]],
  ['LA', 'Louisiana', 'Luisiana', [['700', '714']]],
  ['ME', 'Maine', 'Maine', [['039', '049']]],
  ['MD', 'Maryland', 'Maryland', [['206', '219']]],
  ['MA', 'Massachusetts', 'Massachusetts', [['010', '027'], ['055', '055']]],
  ['MI', 'Michigan', 'Michigan', [['480', '499']]],
  ['MN', 'Minnesota', 'Minnesota', [['550', '567']]],
  ['MS', 'Mississippi', 'Mississípi', [['386', '397']]],
  ['MO', 'Missouri', 'Missúri', [['630', '658']]],
  ['MT', 'Montana', 'Montana', [['590', '599']]],
  ['NE', 'Nebraska', 'Nebrasca', [['680', '693']]],
  ['NV', 'Nevada', 'Nevada', [['889', '898']]],
  ['NH', 'New Hampshire', 'Nova Hampshire', [['030', '038']]],
  ['NJ', 'New Jersey', 'Nova Jérsia', [['070', '089']]],
  ['NM', 'New Mexico', 'Novo México', [['870', '884']]],
  ['NY', 'New York', 'Nova Iorque', [['005', '005'], ['100', '149']]],
  ['NC', 'North Carolina', 'Carolina do Norte', [['270', '289']]],
  ['ND', 'North Dakota', 'Dakota do Norte', [['580', '588']]],
  ['OH', 'Ohio', 'Ohio', [['430', '459']]],
  ['OK', 'Oklahoma', 'Oklahoma', [['730', '732'], ['734', '749']]],
  ['OR', 'Oregon', 'Oregon', [['970', '979']]],
  ['PA', 'Pennsylvania', 'Pensilvânia', [['150', '196']]],
  ['RI', 'Rhode Island', 'Rhode Island', [['028', '029']]],
  ['SC', 'South Carolina', 'Carolina do Sul', [['290', '299']]],
  ['SD', 'South Dakota', 'Dakota do Sul', [['570', '577']]],
  ['TN', 'Tennessee', 'Tennessee', [['370', '385']]],
  ['TX', 'Texas', 'Texas', [['733', '733'], ['750', '799'], ['885', '885']]],
  ['UT', 'Utah', 'Utah', [['840', '847']]],
  ['VT', 'Vermont', 'Vermont', [['050', '054'], ['056', '059']]],
  ['VA', 'Virginia', 'Virgínia', [['201', '201'], ['220', '246']]],
  ['WA', 'Washington', 'Washington', [['980', '994']]],
  ['WV', 'West Virginia', 'Virgínia Ocidental', [['247', '268']]],
  ['WI', 'Wisconsin', 'Wisconsin', [['530', '549']]],
  ['WY', 'Wyoming', 'Wyoming', [['820', '831']]],
  ['PR', 'Puerto Rico', 'Porto Rico', [['006', '007'], ['009', '009']]],
  ['VI', 'U.S. Virgin Islands', 'Ilhas Virgens Americanas', [['008', '008']]],
  ['GU', 'Guam', 'Guam', [['96910', '96932']]],
  ['AS', 'American Samoa', 'Samoa Americana', [['96799', '96799']]],
  ['MP', 'Northern Mariana Islands', 'Ilhas Marianas do Norte', [['96950', '96952']]],
];

const DEFS: Record<string, CountryDef> = {
  PT: {
    pattern: /^\d{4}-\d{3}$/,
    normalize: (raw) => {
      const d = digits(raw);
      return d.length === 7 ? `${d.slice(0, 4)}-${d.slice(4)}` : raw.replace(/\s/g, '');
    },
    key: (n) => n.slice(0, 2),
    regions: [
      r('PT', 'PT-CONTINENTAL', null, 'Mainland Portugal', 'Portugal Continental', REST),
      r('PT', 'PT-MADEIRA', 'PT-30', 'Madeira', 'Madeira', prefixes('90', '91', '92', '93', '94')),
      r('PT', 'PT-AZORES', 'PT-20', 'Azores', 'Açores', prefixes('95', '96', '97', '98', '99')),
    ],
  },
  ES: {
    ...fiveDigits,
    key: (n) => n.slice(0, 2),
    regions: [
      r('ES', 'ES-PENINSULA', null, 'Mainland Spain', 'Espanha Continental', REST),
      r('ES', 'ES-BALEARES', 'ES-IB', 'Balearic Islands', 'Ilhas Baleares', prefixes('07')),
      r('ES', 'ES-CANARIAS', 'ES-CN', 'Canary Islands', 'Ilhas Canárias', prefixes('35', '38')),
      r('ES', 'ES-CEUTA', 'ES-CE', 'Ceuta', 'Ceuta', prefixes('51')),
      r('ES', 'ES-MELILLA', 'ES-ML', 'Melilla', 'Melilla', prefixes('52')),
    ],
  },
  IT: {
    ...fiveDigits,
    key: (n) => n.slice(0, 2),
    regions: [
      r('IT', 'IT-CONTINENTAL', null, 'Mainland Italy', 'Itália Continental', REST),
      r('IT', 'IT-SICILIA', 'IT-82', 'Sicily', 'Sicília', prefixes('90', '91', '92', '93', '94', '95', '96', '97', '98')),
      r('IT', 'IT-SARDEGNA', 'IT-88', 'Sardinia', 'Sardenha', prefixes('07', '08', '09')),
    ],
  },
  FR: {
    ...fiveDigits,
    key: (n) => n.slice(0, 2),
    regions: [
      r('FR', 'FR-METROPOLITAN', null, 'Mainland France', 'França Continental', REST),
      r('FR', 'FR-CORSE', 'FR-20R', 'Corsica', 'Córsega', prefixes('20')),
    ],
  },
  GB: {
    pattern: /^[A-Z]{1,2}\d[A-Z\d]? \d[A-Z]{2}$/,
    normalize: (raw) => {
      const compact = raw.replace(/\s/g, '');
      return compact.length > 3 ? `${compact.slice(0, -3)} ${compact.slice(-3)}` : compact;
    },
    key: (n) => n,
    regions: [
      r('GB', 'GB-GREAT-BRITAIN', null, 'Great Britain', 'Grã-Bretanha', REST),
      r('GB', 'GB-NORTHERN-IRELAND', 'GB-NIR', 'Northern Ireland', 'Irlanda do Norte', prefixes('BT')),
    ],
  },
  US: {
    pattern: /^\d{5}(-\d{4})?$/,
    normalize: (raw) => raw.replace(/\s/g, ''),
    key: (n) => n.slice(0, 5),
    regions: US_STATES.map(([code, en, pt, spans]) => r('US', `US-${code}`, `US-${code}`, en, pt, zip(...spans))),
  },
};

/** The countries the catalog has zones for. */
export const CATALOG_COUNTRIES: readonly string[] = Object.keys(DEFS);

const publicRegion = (def: RegionDef): GeoRegion => ({
  id: def.id,
  country: def.country,
  subdivision: def.subdivision,
  names: def.names,
});

const PUBLIC: Record<string, GeoRegion[]> = Object.fromEntries(
  Object.entries(DEFS).map(([code, def]) => [code, def.regions.map(publicRegion)])
);
const BY_ID = new Map<string, GeoRegion>(Object.values(PUBLIC).flat().map((g) => [g.id, g]));

/** The catalog entry of a country, or null when it has no zones (whole territory only). */
export function catalogCountry(code: string): { code: string; regions: GeoRegion[] } | null {
  const c = String(code ?? '').toUpperCase();
  return PUBLIC[c] ? { code: c, regions: PUBLIC[c] } : null;
}

export function catalogRegion(id: string): GeoRegion | null {
  return BY_ID.get(id) ?? null;
}

/** The zones of a country in catalog order; [] when it has none. */
export function regionsOf(country: string): GeoRegion[] {
  return PUBLIC[String(country ?? '').toUpperCase()] ?? [];
}

/** Trimmed, upper-cased and put in the country's canonical form; null when empty. */
export function normalizePostalCode(country: string, raw: string | null | undefined): string | null {
  const value = String(raw ?? '').trim().toUpperCase();
  if (!value) return null;
  const def = DEFS[String(country ?? '').toUpperCase()];
  return def ? def.normalize(value) : value;
}

/** For the resolver: the country's rules (null when it has no catalog zones). */
export function countryRules(country: string): CountryDef | null {
  return DEFS[String(country ?? '').toUpperCase()] ?? null;
}

export type { CountryDef, RegionDef, PostalRule };
