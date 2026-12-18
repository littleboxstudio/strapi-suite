import { button, details, greeting, heading, itemList, layout, paragraph } from './layout';

/**
 * "Delivery update" (spec 9): one generic e-mail for every carrier and delivery state; only
 * `delivery.statusTitle` and `delivery.statusDescription` change with the state.
 */
export const en = {
  subject: '{{delivery.statusTitle}}: your order {{order.reference}} - {{store.name}}',
  html: layout(
    'Delivery update for your order {{order.reference}}: {{delivery.statusTitle}}.',
    [
      heading('{{delivery.statusTitle}}'),
      greeting('en'),
      paragraph('There is news about the delivery of your order <strong>{{order.reference}}</strong>.'),
      paragraph('{{delivery.statusDescription}}'),
      itemList('shipment.items', 'In this shipment'),
      details([
        { label: 'Carrier', value: '{{shipment.carrier}}', when: 'shipment.carrier' },
        { label: 'Tracking code', value: '{{shipment.trackingCode}}', when: 'shipment.trackingCode' },
      ]),
      button('shipment.trackingUrl', 'Track your package'),
    ].join('\n'),
    'en'
  ),
};

export const pt = {
  subject: '{{delivery.statusTitle}}: a sua encomenda {{order.reference}} - {{store.name}}',
  html: layout(
    'Atualização da entrega da sua encomenda {{order.reference}}: {{delivery.statusTitle}}.',
    [
      heading('{{delivery.statusTitle}}'),
      greeting('pt'),
      paragraph('Há novidades sobre a entrega da sua encomenda <strong>{{order.reference}}</strong>.'),
      paragraph('{{delivery.statusDescription}}'),
      itemList('shipment.items', 'Neste envio'),
      details([
        { label: 'Transportadora', value: '{{shipment.carrier}}', when: 'shipment.carrier' },
        { label: 'Código de seguimento', value: '{{shipment.trackingCode}}', when: 'shipment.trackingCode' },
      ]),
      button('shipment.trackingUrl', 'Seguir a encomenda'),
    ].join('\n'),
    'pt'
  ),
};
