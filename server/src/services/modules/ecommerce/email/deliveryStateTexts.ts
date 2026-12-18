/**
 * Customer-facing title and description of each generic delivery state (spec 9, Ruling 15), per
 * language. Carrier-agnostic: no carrier wording. Pure.
 */
import type { DeliveryState } from '../domain/deliveryStates';

type Lang = 'en' | 'pt';
type Text = { title: string; description: string };

const TEXTS: Record<Lang, Record<DeliveryState, Text>> = {
  en: {
    PRE_ADVISED: {
      title: 'Shipment registered',
      description: 'The carrier has registered your shipment and will collect it soon.',
    },
    IN_TRANSIT: {
      title: 'In transit',
      description: 'Your shipment is on its way.',
    },
    OUT_FOR_DELIVERY: {
      title: 'Out for delivery',
      description: 'Your shipment is out for delivery and should arrive today.',
    },
    AVAILABLE_FOR_PICKUP: {
      title: 'Available for pickup',
      description: 'Your shipment is waiting for you at the pickup point.',
    },
    FAILED_ATTEMPT: {
      title: 'Not delivered',
      description: 'The carrier tried to deliver your shipment but could not.',
    },
    ON_HOLD: {
      title: 'On hold',
      description: 'Your shipment is on hold with the carrier.',
    },
    DELIVERED: {
      title: 'Delivered',
      description: 'Your shipment was delivered.',
    },
    RETURNED: {
      title: 'Returned to sender',
      description: 'Your shipment is being returned to the store. We will contact you.',
    },
  },
  pt: {
    PRE_ADVISED: {
      title: 'Envio registado',
      description: 'A transportadora registou o seu envio e vai recolhê-lo em breve.',
    },
    IN_TRANSIT: {
      title: 'Em trânsito',
      description: 'O seu envio está a caminho.',
    },
    OUT_FOR_DELIVERY: {
      title: 'Em distribuição',
      description: 'O seu envio saiu para entrega e deverá chegar hoje.',
    },
    AVAILABLE_FOR_PICKUP: {
      title: 'Disponível para levantamento',
      description: 'O seu envio está à sua espera no ponto de levantamento.',
    },
    FAILED_ATTEMPT: {
      title: 'Não entregue',
      description: 'A transportadora tentou entregar o seu envio, mas não foi possível.',
    },
    ON_HOLD: {
      title: 'Em espera',
      description: 'O seu envio está retido na transportadora.',
    },
    DELIVERED: {
      title: 'Entregue',
      description: 'O seu envio foi entregue.',
    },
    RETURNED: {
      title: 'Devolvido ao remetente',
      description: 'O seu envio está a ser devolvido à loja. Iremos contactá-lo.',
    },
  },
};

const langOf = (locale: string | null | undefined): Lang => (/^pt(-|_|$)/i.test(locale ?? '') ? 'pt' : 'en');

/**
 * The state's title and description in the locale's language (English when not Portuguese).
 * The carrier's reason is appended only in Portuguese: carrier reasons reach the generic payload as
 * Portuguese text with no language marker (`SHIPMENT_STATUS_CHANGED.reason`), so other languages
 * leave it out rather than mix languages.
 */
export function deliveryStateText(
  state: DeliveryState,
  locale: string | null | undefined,
  reason: string | null | undefined
): Text {
  const lang = langOf(locale);
  const base = TEXTS[lang][state];
  const why = typeof reason === 'string' ? reason.trim() : '';
  if (!why || lang !== 'pt') return { ...base };
  return { title: base.title, description: `${base.description} Motivo: ${why.replace(/\.$/, '')}.` };
}
