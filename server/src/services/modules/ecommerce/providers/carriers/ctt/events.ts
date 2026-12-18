import { zonedWallTimeToUtc } from '../../../domain/promotions/time';
import type { DeliveryState } from '../../../domain/deliveryStates';

/**
 * CTT tracking codes (spec 8.2 / 8.3, Ruling 13). The tables are plain data so they are easy to
 * correct after the validation with CTT (spec 12). Pure.
 */

/** Spec 8.2: the CTT events that set a delivery state. Any other event stays in the history only. */
export const CTT_EVENT_STATES: Readonly<Record<string, DeliveryState>> = {
  EMO: 'PRE_ADVISED',
  EMA: 'IN_TRANSIT',
  EMB: 'IN_TRANSIT',
  EMF: 'IN_TRANSIT',
  EMG: 'IN_TRANSIT',
  EDF: 'ON_HOLD',
  EMZ: 'OUT_FOR_DELIVERY',
  EDH: 'AVAILABLE_FOR_PICKUP',
  EMW: 'AVAILABLE_FOR_PICKUP',
  EMH: 'FAILED_ATTEMPT',
  EMI: 'DELIVERED',
  EMM: 'RETURNED',
};

/** The event that confirms the delivery (`markDelivered`). */
export const CTT_DELIVERED_EVENT = 'EMI';

/**
 * Event names, used only when the answer has no `_DescricaoEvento` (EMO comes without one).
 * From "Track and Trace - Eventos, Razões e Situações" 2.1; EMO is not in that document.
 */
export const CTT_EVENT_NAMES: Readonly<Record<string, string>> = {
  EMO: 'Pré-aviso',
  EMN: 'Erro de encaminhamento',
  EDF: 'Objeto parado',
  EMC: 'Expedição internacional',
  EMA: 'Aceitação',
  EMI: 'Entrega conseguida',
  EMH: 'Entrega não conseguida',
  EMB: 'Receção nacional',
  EMD: 'Receção internacional',
  EME: 'Entrada em depósito temporário (alfândega)',
  EMF: 'Expedição nacional',
  EMG: 'Receção no local responsável pela entrega',
  EMJ: 'Chegada à estação de trânsito da permuta',
  EMK: 'Partida da estação de trânsito da permuta',
  EMX: 'Permuta',
  EMY: 'Expedição do local responsável pela aceitação',
  EMW: 'Chegada à estação de depósito',
  EMZ: 'Em distribuição',
  EMT: 'Envio',
  EMR: 'Reimpressão de rótulo',
  EML: 'Saída da alfândega',
  EMP: 'Recolha',
  EMV: 'Devolução',
  EMM: 'Entrega ao remetente',
  EDH: 'Disponível para levantamento',
};

/**
 * EMH (failed delivery) reasons: the "Razões de entrega não conseguida" table of the Track & Trace
 * document (2.2), one meaning per code (spec 8.3), shortened for the customer.
 */
export const EMH_REASONS: Readonly<Record<string, string>> = {
  '10': 'Morada incorreta ou insuficiente',
  '11': 'Ausente',
  '12': 'Destinatário desconhecido na morada',
  '13': 'Recusado',
  '14': 'Pediu segunda entrega',
  '15': 'Destinatário em greve',
  '16': 'Entrega não efetuada',
  '17': 'Erro de encaminhamento',
  '18': 'Objeto danificado',
  '19': 'Artigos proibidos',
  '20': 'Artigos restritos',
  '21': 'Pagamento de taxas ou cobranças',
  '22': 'Objeto não reclamado',
  '23': 'Falecido',
  '24': 'Domicílio ou recetáculo inacessível',
  '25': 'Pediu levantamento na estação',
  '26': 'Feriado local',
  '27': 'Objeto extraviado',
  '28': 'Destinatário mudou-se',
  '29': 'Destinatário tem apartado',
  '45': 'Sem distribuição domiciliária',
  '50': 'Pedido de reexpedição',
  '55': 'Pedido de reencaminhamento',
  '56': 'Sem distribuição domiciliária',
  '57': 'Erro de encaminhamento',
  '58': 'Erro de encaminhamento',
  '59': 'Erro de encaminhamento',
  '60': 'Remessa incompleta',
  '70': 'Pedido do destinatário',
  '99': 'Outros',
};

/**
 * EDF (on hold) reasons with a single meaning. CTT confirmed there is no EDF-specific list (the
 * Eventos_CTT.xlsx repeats the same 169 reason/situation combinations for every event), so it is
 * empty: EDF shows CTT's situation description and "razão <code>" (spec 8.3).
 */
export const EDF_REASONS: Readonly<Record<string, string>> = {};

/**
 * Situations ("Situações", Track & Trace 2.3): only a fallback, the answer carries
 * `_DescricaoSituacao`.
 */
export const SITUATIONS: Readonly<Record<string, string>> = {
  N: 'A aguardar o envio para refugos',
  O: 'Entrega ao domicílio',
  A: 'Em distribuição',
  B: 'Aguarda nova tentativa de entrega',
  C: 'Aguarda notificação do destinatário',
  D: 'Avisado na estação',
  E: 'Devolvido',
  F: 'Reexpedido',
  G: 'Aguarda despacho',
  H: 'Objeto destruído devido à sua natureza',
  I: 'Envio para refugo',
  J: 'Avisado no apartado',
  K: 'Destruído de acordo com as instruções do remetente',
  L: 'Aguarda informação do remetente',
  M: 'Envio ao destinatário',
  U: 'A aguardar o envio para refugos',
};

export const cttEventState = (code: string): DeliveryState | undefined => CTT_EVENT_STATES[code];

/**
 * The reason text of an event, or undefined: EMH → the reason (or "razão <code>"); EDF → the
 * situation description and the reason, e.g. "Aguarda informação do remetente (razão 10)".
 */
export function cttReason(
  code: string,
  reasonCode: string | undefined,
  situation: string | undefined
): string | undefined {
  const reasonOf = (table: Readonly<Record<string, string>>) =>
    reasonCode ? (table[reasonCode] ?? `razão ${reasonCode}`) : undefined;
  if (code === 'EMH') return reasonOf(EMH_REASONS) ?? situation;
  if (code === 'EDF') {
    const reason = reasonOf(EDF_REASONS);
    if (situation && reason) return `${situation} (${reason})`;
    return situation ?? reason;
  }
  return undefined;
}

const CTT_DATE = /^(\d{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2}):(\d{2})$/;

/** `dd-MM-yyyy HH:mm:ss` in Lisbon time (spec 8.1) → UTC ISO; null when it is not one. */
export function lisbonToUtcIso(value: string): string | null {
  const m = CTT_DATE.exec((value ?? '').trim());
  if (!m) return null;
  const [, d, mo, y, h, mi, s] = m;
  if (Number(s) > 59) return null;
  // Lisbon offsets are whole hours: the seconds carry over unchanged.
  const minute = zonedWallTimeToUtc(`${y}-${mo}-${d}T${h}:${mi}`, 'Europe/Lisbon');
  if (!minute) return null;
  return new Date(new Date(minute).getTime() + Number(s) * 1000).toISOString();
}
