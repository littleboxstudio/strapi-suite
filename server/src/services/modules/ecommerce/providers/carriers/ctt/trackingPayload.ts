import { EcommerceCarrierError } from '../../../errors';
import type { CarrierTrackingEvent } from '../types';
import { el, type XmlEl } from './soap';
import { child, children, text, type XmlNode } from './xml';
import { CTT_DELIVERED_EVENT, CTT_EVENT_NAMES, SITUATIONS, cttEventState, cttReason, lisbonToUtcIso } from './events';

/**
 * CTT EventosWS `GetEventosObjectos_V3` (spec 8.1): at most 99 objects per request, at most
 * hourly. Members of `DadosEventos_V3BE` are `_`-prefixed. Pure: nothing here logs, and the
 * receiver's name (`_NomeReceptor`) is never read.
 */
export const CTT_TRACKING_BATCH = 99;

/** `<tem:GetEventosObjectos_V3><tem:ID/><tem:NObjectos><arr:string/>…` (as CTT's sample request). */
export const buildEventsRequest = (authenticationId: string, objects: string[]): XmlEl =>
  el('tem:GetEventosObjectos_V3', [
    el('tem:ID', authenticationId),
    el(
      'tem:NObjectos',
      objects.map((o) => el('arr:string', o))
    ),
  ]);

/** A `_Member` (V3) or `Member` (earlier versions). */
const member = (node: XmlNode | undefined, name: string): XmlNode | undefined =>
  child(node, `_${name}`) ?? child(node, name);
const value = (node: XmlNode | undefined, name: string): string => text(member(node, name));

/** The generic node (code 0, "Nó Genérico") is no place. */
const locationOf = (e: XmlNode): string | undefined => {
  const code = value(e, 'CodigoNoEvento');
  const name = value(e, 'DescricaoNoEvento');
  return name && code !== '0' ? name : undefined;
};

function readEvent(e: XmlNode): CarrierTrackingEvent | null {
  if (value(e, 'Valido') === '0') return null;
  const code = value(e, 'CodigoEvento').toUpperCase();
  const occurredAt = lisbonToUtcIso(value(e, 'DataEvento'));
  if (!code || !occurredAt) return null;
  const reasonCode = value(e, 'CodigoMotivo') || undefined;
  const situationCode = value(e, 'CodigoSituacao') || undefined;
  const situation = value(e, 'DescricaoSituacao') || (situationCode ? SITUATIONS[situationCode] : undefined) || undefined;
  const status = cttEventState(code);
  const reason = cttReason(code, reasonCode, situation);
  const name = value(e, 'DescricaoEvento') || CTT_EVENT_NAMES[code] || code;
  const details = code === 'EDF' ? [reason] : [reason, situation !== reason ? situation : undefined];
  const location = locationOf(e);
  return {
    code,
    description: [name, ...details].filter(Boolean).join(' — '),
    occurredAt,
    delivered: code === CTT_DELIVERED_EVENT,
    ...(status ? { status } : {}),
    ...(reasonCode ? { reasonCode } : {}),
    ...(situationCode ? { situationCode } : {}),
    ...(location ? { location } : {}),
    ...(reason ? { reason } : {}),
  };
}

const HOUR_MS = 3_600_000;

/**
 * Whether `ms` is a Lisbon wall time of the repeated October hour (01:00–01:59 on the last Sunday
 * of October) read as its first occurrence (WEST, UTC+1): 00:00–00:59Z on that day.
 */
const inRepeatedOctoberHour = (ms: number): boolean => {
  const d = new Date(ms);
  return d.getUTCMonth() === 9 && d.getUTCDay() === 0 && d.getUTCDate() + 7 > 31 && d.getUTCHours() === 0;
};

/**
 * CTT dates are Lisbon wall times: in the repeated October hour a later event (by `_Ordem`) reads
 * as the first occurrence and goes backwards. Only then (a step back of at most 1 h, inside that
 * hour) the event gets +1 h (the second occurrence); any other backward step is left as parsed.
 */
function monotonic(events: CarrierTrackingEvent[]): CarrierTrackingEvent[] {
  let previous = -Infinity;
  return events.map((e) => {
    const parsed = new Date(e.occurredAt).getTime();
    let ms = parsed;
    if (ms < previous && previous - ms <= HOUR_MS && inRepeatedOctoberHour(ms)) ms += HOUR_MS;
    previous = ms;
    return ms === parsed ? e : { ...e, occurredAt: new Date(ms).toISOString() };
  });
}

/**
 * The events of each object CTT returned (keyed by `_NObjecto`, upper case), oldest first by
 * `_Ordem`; `_Valido` 0 and undated events are skipped. An answer with errors and no object →
 * `CTT_REQUEST_FAILED` with CTT's messages in `details` (shown in the admin, never logged).
 */
export function readEventsResponse(result: XmlNode): Map<string, CarrierTrackingEvent[]> {
  const out = new Map<string, CarrierTrackingEvent[]>();
  const objects = children(member(result, 'Objectos'), 'DadosObjectos_V3BE');
  for (const o of objects) {
    const code = value(o, 'NObjecto').toUpperCase();
    if (!code) continue;
    const rows = member(o, 'Eventos')?.children ?? [];
    const sorted = rows
      .map((e, i) => ({ e, i, order: Number(value(e, 'Ordem')) }))
      .sort((a, b) => {
        const x = Number.isFinite(a.order) ? a.order : a.i;
        const y = Number.isFinite(b.order) ? b.order : b.i;
        return x - y || a.i - b.i;
      });
    const events = monotonic(sorted.map(({ e }) => readEvent(e)).filter((e): e is CarrierTrackingEvent => e !== null));
    out.set(code, [...(out.get(code) ?? []), ...events]);
  }
  if (!out.size) {
    const errors = (member(result, 'erros') ?? member(result, 'Erros'))?.children.map((c) => text(c)).filter(Boolean) ?? [];
    if (errors.length) {
      throw new EcommerceCarrierError('CTT_REQUEST_FAILED', 'CTT refused the tracking request.', false, errors);
    }
  }
  return out;
}
