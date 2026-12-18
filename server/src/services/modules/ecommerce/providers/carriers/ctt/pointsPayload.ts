import { el, type XmlEl } from './soap';
import { find, type XmlNode } from './xml';

/**
 * CTT ReferenciasWS points (Ruling 9, spec 5.1). The answer (`PontoEntregaBE`) carries `Erros`
 * (strings), `DadosAdicionais` and `PontosDeEntrega`: an ADO.NET DataSet (inline schema + diffgram)
 * whose rows are `TBLPontosEntrega`. Column names are XML-encoded (`PuP_x0020_ID`) and their case
 * is not consistent (`Saturday_x0020_Opening_x0020_Time_x0020_1`), so columns are matched by their
 * decoded, lower-cased name. Pure: nothing here logs (rows carry e-mails and phones, never kept).
 */

export type CttPointHours = { day: number; from: string; to: string };
export type CttPointVacation = { from: string; to: string };

export type CttPointRecord = {
  pupId: string;
  /** The PuP ID's first digit: 8 Loja CTT, 9 Posto CTT, 3 Payshop, 4 CTT24H locker, 2 Phone House. */
  type: string;
  name: string;
  street: string;
  postalCode: string;
  city: string;
  latitude: number | null;
  longitude: number | null;
  /** `day` 1 (Monday) … 7 (Sunday); up to two shifts a day; a day without one is closed. */
  openingHours: CttPointHours[];
  vacations: CttPointVacation[];
};

/** `ObterTodosPontosEntrega`: every point (the daily copy). */
export const buildAllPointsRequest = (authenticationId: string): XmlEl =>
  el('tem:ObterTodosPontosEntrega', [el('tem:ID', authenticationId)]);

/** `ObterDadosPontosEntrega` with a filter such as `CODIGOPOSTAL:1000` (members in XSD order). */
export const buildPointsQuery = (authenticationId: string, parametros: string): XmlEl =>
  el('tem:ObterDadosPontosEntrega', [el('tem:ID', authenticationId), el('tem:parametros', parametros)]);

/** `_x0020_` → ' ' (XmlConvert.EncodeName), lower-cased. */
const columnKey = (name: string): string =>
  name.replace(/_x([0-9A-Fa-f]{4})_/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16))).toLowerCase();

/** The member whose decoded name contains `<name>` (WCF auto-properties: `<Erros>k__BackingField`). */
const member = (result: XmlNode, name: string): XmlNode | undefined =>
  result.children.find((c) => {
    const key = columnKey(c.name);
    return key === name.toLowerCase() || key.includes(`<${name.toLowerCase()}>`);
  });

const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

const TIME = /^(\d{1,2}):(\d{2})(?::\d{2})?$/;
const time = (v: string | undefined): string | null => {
  const m = TIME.exec((v ?? '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${m[2]}`;
};

/** `yyyy-MM-dd[Thh…]`, `dd-MM-yyyy` or `dd/MM/yyyy` → `yyyy-MM-dd`; anything else is null. */
const date = (v: string | undefined): string | null => {
  const s = (v ?? '').trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{2})[-/](\d{2})[-/](\d{4})(?:[T ].*)?$/.exec(s);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  return null;
};

const coordinate = (v: string | undefined): number | null => {
  const s = (v ?? '').trim();
  if (s === '') return null;
  const n = Number(s.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};

const ORDINALS = ['first', 'second', 'third', 'fourth'];

function readRow(row: XmlNode): CttPointRecord | null {
  const cols = new Map<string, string>();
  for (const c of row.children) cols.set(columnKey(c.name), c.text.trim());
  const get = (key: string) => cols.get(key) ?? '';

  const pupId = get('pup id');
  const postalCode = get('postalcode');
  if (!/^\d+$/.test(pupId) || !/^\d{4}-\d{3}$/.test(postalCode)) return null;

  const openingHours: CttPointHours[] = [];
  DAYS.forEach((day, i) => {
    for (const shift of [1, 2]) {
      const from = time(cols.get(`${day} opening time ${shift}`));
      const to = time(cols.get(`${day} closing time ${shift}`));
      if (from && to) openingHours.push({ day: i + 1, from, to });
    }
  });

  const vacations: CttPointVacation[] = [];
  for (const ordinal of ORDINALS) {
    const from = date(cols.get(`${ordinal}vacationstart`));
    const to = date(cols.get(`${ordinal}vacationend`));
    if (from && to) vacations.push({ from, to });
  }

  const street = [get('street name'), get('street number')].filter((s) => s !== '').join(' ');
  return {
    pupId,
    type: pupId[0],
    name: get('display name'),
    street,
    postalCode,
    city: get('town'),
    latitude: coordinate(get('latitude')),
    longitude: coordinate(get('longitude')),
    openingHours,
    vacations,
  };
}

/** `i:nil="true"` (any prefix). */
const isNil = (node: XmlNode): boolean =>
  Object.entries(node.attrs).some(([k, v]) => (k === 'nil' || k.endsWith(':nil')) && v.trim() === 'true');

/**
 * Reads an `Obter…PontosEntrega` result: the non-empty `Erros` entries, the valid rows (a PuP ID
 * of digits and a `NNNN-NNN` postal code; the first row of a repeated PuP ID wins) and
 * `hasDataSet`. CTT answers an invalid AuthenticationID with HTTP 200, no `Erros` and a nil
 * `PontosDeEntrega` (sandbox capture): `hasDataSet` is false when that member is absent, nil or
 * has no diffgram. A valid answer always carries the DataSet, even with no rows.
 */
export function readPointsResult(result: XmlNode): {
  errors: string[];
  points: CttPointRecord[];
  hasDataSet: boolean;
} {
  const errors = (member(result, 'Erros')?.children ?? []).map((e) => e.text.trim()).filter((m) => m !== '');
  const dataSet = member(result, 'PontosDeEntrega');
  const diffgram = dataSet && !isNil(dataSet) ? find(dataSet, 'diffgram') : undefined;
  // The diffgram holds the current rows in the DataSet element (`diffgr:before`/`errors` are not rows).
  const tables = (diffgram?.children ?? []).filter((c) => c.name !== 'before' && c.name !== 'errors');
  const points: CttPointRecord[] = [];
  const seen = new Set<string>();
  for (const table of tables) {
    for (const row of table.children) {
      if (row.name !== 'TBLPontosEntrega') continue;
      const point = readRow(row);
      if (!point || seen.has(point.pupId)) continue;
      seen.add(point.pupId);
      points.push(point);
    }
  }
  return { errors, points, hasDataSet: diffgram !== undefined };
}

/**
 * Whether a SOAP answer is a fault (WCF faults, e.g. an `ID` that is not a GUID, come with HTTP
 * 500). A well-formed but invalid AuthenticationID is not a fault: it is a nil DataSet (`hasDataSet`).
 */
export const isSoapFault = (root: XmlNode): boolean => find(root, 'Fault') !== undefined;
