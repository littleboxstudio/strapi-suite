import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import {
  buildCloseShipment,
  buildCreateShipment,
  cttInvoiceDate,
  cttPhone,
  readCloseShipment,
  readCreateShipment,
  type CttAuth,
  type CttParty,
  type CttShipmentInput,
} from '../../../../server/src/services/modules/ecommerce/providers/carriers/ctt/shipmentPayload';
import { serialize, type XmlEl } from '../../../../server/src/services/modules/ecommerce/providers/carriers/ctt/soap';
import { child, children, find, parseXml, text, type XmlNode } from '../../../../server/src/services/modules/ecommerce/providers/carriers/ctt/xml';
import { EU_COUNTRIES, isExtraEu, isIntraEu } from '../../../../server/src/services/modules/ecommerce/domain/euCountries';
import { EcommerceCarrierError } from '../../../../server/src/services/modules/ecommerce/errors';

const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', 'ctt', name), 'utf8');
const ZERO = '00000000-0000-0000-0000-000000000000';
const PDF_B64 =
  'JVBERi0xLjQKMSAwIG9iajw8L1R5cGUvQ2F0YWxvZy9QYWdlcyAyIDAgUj4+ZW5kb2JqCjIgMCBvYmo8PC9UeXBlL1BhZ2VzL0tpZHNbXS9Db3VudCAwPj5lbmRvYmoKdHJhaWxlcjw8L1Jvb3QgMSAwIFI+PgolJUVPRgo=';

const auth: CttAuth = {
  authenticationId: ZERO,
  userId: ZERO,
  clientId: '0000000000',
  contractId: '0000000000',
  distributionChannel: 99,
};

const sender: CttParty = {
  name: 'Loja Teste',
  contactName: 'Expedição',
  address: 'Rua do Céu 3',
  postalCode: '2410-498',
  city: 'Leiria',
  country: 'PT',
  phone: '210000000',
  mobilePhone: '910000000',
  email: 'loja@example.com',
};

const receiver: CttParty = {
  name: 'Maria Cliente',
  contactName: 'Maria Cliente',
  address: 'Rua do Teste 1, 2.º Esq.',
  postalCode: '3200-999',
  city: 'Lousã',
  country: 'PT',
  mobilePhone: '912345678',
  email: 'maria@example.com',
};

const input = (over: Partial<CttShipmentInput> = {}): CttShipmentInput => ({
  serviceId: 'PARA_AMANHA',
  productCode: 'EMSF056.01',
  reference: 'LB-SHP-42',
  weightGrams: 1000,
  parcels: 1,
  sender,
  receiver,
  ...over,
});

/** Builds, serialises and parses back, so the tests read what is sent. */
const sent = (body: XmlEl): XmlNode => parseXml(serialize(body));
const names = (n: XmlNode) => n.children.map((c) => c.name);
const build = (over: Partial<CttShipmentInput> = {}) => sent(buildCreateShipment(input(over), auth, 'req-1'));
const shipment = (root: XmlNode) => child(find(root, 'ShipmentCTT')!, 'ShipmentCTT')!;

describe('buildCreateShipment', () => {
  it('writes the CreateShipmentInput in XSD order with the auth fields', () => {
    const root = build();
    const input = find(root, 'Input')!;
    expect(names(input)).toEqual(['AuthenticationID', 'DeliveryNote', 'RequestID', 'UserID']);
    expect(text(input, 'RequestID')).toBe('req-1');
    const note = child(input, 'DeliveryNote')!;
    expect(names(note)).toEqual(['ClientId', 'ContractId', 'DistributionChannelId', 'ShipmentCTT', 'SubProductId']);
    expect(text(note, 'DistributionChannelId')).toBe('99');
    expect(text(note, 'SubProductId')).toBe('EMSF056.01');
    expect(names(shipment(root))).toEqual(['HasSenderInformation', 'ReceiverData', 'SenderData', 'ShipmentData', 'SpecialServices']);
    expect(text(shipment(root), 'HasSenderInformation')).toBe('true');
  });

  it('uses the expected prefixes and never sends ? placeholders', () => {
    const xml = serialize(buildCreateShipment(input({ serviceId: 'PARA_AMANHA_PONTO', point: { id: '8810363', name: 'Loja CTT', address: 'Rua 1', postalCode: '3200-999', city: 'Lousã' } }), auth));
    expect(xml.startsWith('<tem:CreateShipment><tem:Input><ctt:AuthenticationID>')).toBe(true);
    expect(xml).toContain('<ctt1:ReceiverData><ctt1:Address>');
    expect(xml).toContain('<ctt1:DeliveryPoint><ctt2:Code>8810363</ctt2:Code>');
    expect(xml).not.toMatch(/>\?</);
    expect(text(find(parseXml(xml), 'Input')!, 'RequestID')).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('splits a PT postal code into PTZipCode4 / PTZipCode3', () => {
    const r = find(build(), 'ReceiverData')!;
    expect(text(r, 'PTZipCode4')).toBe('3200');
    expect(text(r, 'PTZipCode3')).toBe('999');
    expect(text(r, 'PTZipCodeLocation')).toBe('Lousã');
    expect(child(r, 'NonPTZipCode')).toBeUndefined();
    expect(text(r, 'Type')).toBe('Receiver');
    expect(text(find(build(), 'SenderData')!, 'Type')).toBe('Sender');
    expect(text(find(build(), 'SenderData')!, 'PTZipCode4')).toBe('2410');
  });

  it('PT postal code with leading zeros is sent as integers', () => {
    const r = find(build({ receiver: { ...receiver, postalCode: '1000-010' } }), 'ReceiverData')!;
    expect(text(r, 'PTZipCode4')).toBe('1000');
    expect(text(r, 'PTZipCode3')).toBe('10');
  });

  it('a DE receiver gets NonPTZipCode / NonPTZipCodeLocation', () => {
    const r = find(
      build({
        serviceId: 'EMS_ECONOMY',
        receiver: { ...receiver, country: 'DE', postalCode: '10115', city: 'Berlin' },
        abroad: { exportType: 'Permanent', upuCode: 'Goods', declaredValueCents: 2500 },
      }),
      'ReceiverData'
    )!;
    expect(text(r, 'NonPTZipCode')).toBe('10115');
    expect(text(r, 'NonPTZipCodeLocation')).toBe('Berlin');
    expect(text(r, 'Country')).toBe('DE');
    expect(child(r, 'PTZipCode4')).toBeUndefined();
    expect(child(r, 'PTZipCode3')).toBeUndefined();
  });

  it('cuts long texts to the CTT limits', () => {
    const r = find(
      build({
        receiver: { ...receiver, address: 'A'.repeat(120), name: 'N'.repeat(80), city: 'C'.repeat(70), email: 'e'.repeat(250) },
        observations: 'O'.repeat(70),
        reference: 'LB-SHP-1234567890123456789',
      }),
      'ShipmentCTT'
    )!;
    const rd = find(r, 'ReceiverData')!;
    expect(text(rd, 'Address')).toHaveLength(100);
    expect(text(rd, 'Name')).toHaveLength(60);
    expect(text(rd, 'City')).toHaveLength(50);
    expect(text(rd, 'PTZipCodeLocation')).toHaveLength(50);
    expect(text(rd, 'Email')).toHaveLength(200);
    const sd = find(r, 'ShipmentData')!;
    expect(text(sd, 'Observations')).toHaveLength(50);
    expect(text(sd, 'ClientReference')).toBe('LB-SHP-12345678901234');
  });

  it('formats phones as E.164 (9 PT digits get +351)', () => {
    const r = find(build(), 'ReceiverData')!;
    expect(text(r, 'MobilePhone')).toBe('+351912345678');
    expect(child(r, 'Phone')).toBeUndefined();
    expect(cttPhone('912345678', 'PT')).toBe('+351912345678');
    expect(cttPhone('+351 912 345 678', 'PT')).toBe('+351912345678');
    expect(cttPhone('00 41 79 909 12 19', 'CH')).toBe('+41799091219');
    expect(cttPhone('+49 (30) 1234-5678', 'DE')).toBe('+493012345678');
    expect(cttPhone('', 'PT')).toBe('');
    expect(cttPhone(undefined, 'PT')).toBe('');
    expect(cttPhone('+1234567890123456789012', 'PT')).toHaveLength(20);
  });

  describe('receiver phones (CTT: a PT mobile goes only in MobilePhone, a landline only in Phone)', () => {
    const rd = (over: Partial<CttParty>, extra: Partial<CttShipmentInput> = {}) =>
      find(build({ receiver: { ...receiver, phone: undefined, mobilePhone: undefined, ...over }, ...extra }), 'ReceiverData')!;
    const abroad = { exportType: 'Permanent', upuCode: 'Goods', declaredValueCents: 100 };

    it('the same PT mobile in both fields → MobilePhone only (no Phone element)', () => {
      const r = rd({ phone: '+351910000000', mobilePhone: '+351910000000' });
      expect(text(r, 'MobilePhone')).toBe('+351910000000');
      expect(child(r, 'Phone')).toBeUndefined();
    });

    it.each(['210000000', '+351 210 000 000', '300000000'])('a PT landline %j in both fields → Phone only', (n) => {
      const r = rd({ phone: n, mobilePhone: n });
      expect(text(r, 'Phone')).toBe(cttPhone(n, 'PT'));
      expect(child(r, 'MobilePhone')).toBeUndefined();
    });

    it('a PT landline given only as mobilePhone still goes to Phone', () => {
      const r = rd({ mobilePhone: '220000000' });
      expect(text(r, 'Phone')).toBe('+351220000000');
      expect(child(r, 'MobilePhone')).toBeUndefined();
    });

    it.each(['808000000', '+44 20 7946 0000', '+34 600 000 000'])('a PT receiver with another number %j → MobilePhone only', (n) => {
      const r = rd({ phone: n, mobilePhone: n });
      expect(text(r, 'MobilePhone')).toBe(cttPhone(n, 'PT'));
      expect(child(r, 'Phone')).toBeUndefined();
    });

    it('a PT landline and a PT mobile → Phone and MobilePhone each with its own', () => {
      const r = rd({ phone: '912345678', mobilePhone: '210000000' });
      expect(text(r, 'Phone')).toBe('+351210000000');
      expect(text(r, 'MobilePhone')).toBe('+351912345678');
    });

    it('no number → neither element', () => {
      const r = rd({});
      expect(child(r, 'Phone')).toBeUndefined();
      expect(child(r, 'MobilePhone')).toBeUndefined();
    });

    it.each([
      ['CH', '8001', '+41440000000'],
      ['US', '10001', '+12120000000'],
      ['DE', '10115', '+4930000000'],
    ])('a %s receiver → MobilePhone only, even with a landline-looking number', (country, postalCode, n) => {
      const r = rd({ country, postalCode, city: 'X', phone: n, mobilePhone: n }, { serviceId: 'EMS_ECONOMY', abroad });
      expect(text(r, 'MobilePhone')).toBe(n);
      expect(child(r, 'Phone')).toBeUndefined();
      const onlyPhone = rd({ country, postalCode, city: 'X', phone: n }, { serviceId: 'EMS_ECONOMY', abroad });
      expect(text(onlyPhone, 'MobilePhone')).toBe(n);
      expect(child(onlyPhone, 'Phone')).toBeUndefined();
    });

    it('a point receiver follows the same rule (the customer mobile only)', () => {
      const r = rd(
        { phone: '910000000', mobilePhone: '910000000' },
        { serviceId: 'EM_2_DIAS_PONTO', point: { id: '8810363', name: 'Loja', address: 'Rua 1', postalCode: '3200-999', city: 'Lousã' } }
      );
      expect(text(r, 'MobilePhone')).toBe('+351910000000');
      expect(child(r, 'Phone')).toBeUndefined();
    });

    it('the sender is unchanged: Phone and MobilePhone as configured', () => {
      const s = find(build(), 'SenderData')!;
      expect(text(s, 'Phone')).toBe('+351210000000');
      expect(text(s, 'MobilePhone')).toBe('+351910000000');
      const same = find(build({ sender: { ...sender, phone: '910000000', mobilePhone: '910000000' } }), 'SenderData')!;
      expect(text(same, 'Phone')).toBe('+351910000000');
      expect(text(same, 'MobilePhone')).toBe('+351910000000');
    });
  });

  it('a bare 9-digit number of a non-PT party gets no +351', () => {
    expect(cttPhone('799091219', 'CH')).toBe('+799091219');
    const r = find(
      build({
        serviceId: 'EMS_ECONOMY',
        receiver: { ...receiver, country: 'CH', postalCode: '5430', city: 'Wettingen', mobilePhone: '799091219' },
        abroad: { exportType: 'Permanent', upuCode: 'Goods', declaredValueCents: 100 },
      }),
      'ReceiverData'
    )!;
    expect(text(r, 'MobilePhone')).toBe('+799091219');
    expect(text(r, 'MobilePhone').startsWith('+351')).toBe(false);
  });

  it.each(['3200999x', '320-999', '', 'ABCD-EFG'])('a PT party with postal code %j → INVALID_POSTAL_CODE', (postalCode) => {
    expect(() => buildCreateShipment(input({ receiver: { ...receiver, postalCode } }), auth)).toThrow(
      expect.objectContaining({ code: 'INVALID_POSTAL_CODE' })
    );
    expect(() => buildCreateShipment(input({ sender: { ...sender, postalCode } }), auth)).toThrow(
      expect.objectContaining({ code: 'INVALID_POSTAL_CODE' })
    );
  });

  it('a PT postal code without the hyphen is accepted', () => {
    const r = find(build({ receiver: { ...receiver, postalCode: '3200999' } }), 'ReceiverData')!;
    expect(text(r, 'PTZipCode4')).toBe('3200');
    expect(child(r, 'NonPTZipCode')).toBeUndefined();
  });

  it.each([
    [{ id: '8810363', name: 'Loja' }],
    [{ id: '8810363', name: 'Loja', address: 'Rua 1', postalCode: '3200-999' }],
    [{ id: '8810363', name: 'Loja', address: 'Rua 1', city: 'Lousã' }],
    [{ id: '8810363', name: 'Loja', postalCode: '3200-999', city: 'Lousã' }],
    [{ id: '8810363', name: 'Loja', address: '  ', postalCode: '3200-999', city: 'Lousã' }],
  ])('a point without its address, postal code or city → PICKUP_POINT_INVALID (%#)', (point) => {
    expect(() => buildCreateShipment(input({ serviceId: 'PARA_AMANHA_PONTO', point }), auth)).toThrow(
      expect.objectContaining({ code: 'PICKUP_POINT_INVALID' })
    );
  });

  it('a point service without a point → PICKUP_POINT_REQUIRED', () => {
    expect(() => buildCreateShipment(input({ serviceId: 'EM_2_DIAS_PONTO' }), auth)).toThrow(
      expect.objectContaining({ code: 'PICKUP_POINT_REQUIRED' })
    );
  });

  it('ReceiverData comes out alphabetically even when the party is given out of order', () => {
    const shuffled = {
      email: 'x@example.com',
      phone: '210000000',
      country: 'PT',
      postalCode: '4000-123',
      name: 'Z',
      mobilePhone: '912345678',
      city: 'Porto',
      contactName: 'Z C',
      address: 'Rua 1',
    } as CttParty;
    const r = find(build({ receiver: shuffled }), 'ReceiverData')!;
    expect(names(r)).toEqual([
      'Address',
      'City',
      'ContactName',
      'Country',
      'Email',
      'MobilePhone',
      'Name',
      'PTZipCode3',
      'PTZipCode4',
      'PTZipCodeLocation',
      'Phone',
      'Type',
    ]);
  });

  it('writes ShipmentData in XSD order: grams, quantity, AT code, IsDevolution', () => {
    const sd = find(build({ weightGrams: 0.4, parcels: 3, atCode: 'AT123' }), 'ShipmentData')!;
    expect(names(sd)).toEqual(['ATCode', 'ClientReference', 'IsDevolution', 'Quantity', 'Weight']);
    expect(text(sd, 'Weight')).toBe('1');
    expect(text(sd, 'Quantity')).toBe('3');
    expect(text(sd, 'IsDevolution')).toBe('false');
    expect(text(sd, 'ClientReference')).toBe('LB-SHP-42');
    expect(text(find(build({ weightGrams: 1234.6, parcels: undefined }), 'ShipmentData')!, 'Weight')).toBe('1235');
    expect(text(find(build({ parcels: undefined }), 'ShipmentData')!, 'Quantity')).toBe('1');
    expect(text(find(build({ parcels: 250 }), 'ShipmentData')!, 'Quantity')).toBe('99');
  });

  it.each(['PARA_AMANHA', 'EM_2_DIAS'] as const)('home %s has MultipleHomeDelivery and no DeliveryPoint', (serviceId) => {
    const ss = find(build({ serviceId }), 'SpecialServices')!;
    const services = children(ss, 'SpecialService');
    expect(services).toHaveLength(1);
    expect(names(services[0])).toEqual(['MultipleHomeDelivery', 'SpecialServiceType']);
    const mhd = child(services[0], 'MultipleHomeDelivery')!;
    expect(names(mhd)).toEqual(['AttemptsNumber', 'InNonDeliveryCase']);
    expect(text(mhd, 'AttemptsNumber')).toBe('1');
    expect(text(mhd, 'InNonDeliveryCase')).toBe('PostOfficeNotiffied');
    expect(text(services[0], 'SpecialServiceType')).toBe('MultipleHomeDelivery');
    expect(find(ss, 'DeliveryPoint')).toBeUndefined();
  });

  it.each([
    ['4000005', 'ParcelLocker'],
    ['8810363', 'PostOffice'],
  ])('point %s → DeliveryPoint type %s', (id, type) => {
    const root = build({
      serviceId: 'EM_2_DIAS_PONTO',
      productCode: 'EMSF057.01',
      point: { id, name: 'Ponto CTT Lousã', address: 'Praça Cândido dos Reis 5', postalCode: '3200-999', city: 'Lousã' },
    });
    const ss = find(root, 'SpecialServices')!;
    const services = children(ss, 'SpecialService');
    expect(services).toHaveLength(1);
    expect(names(services[0])).toEqual(['DeliveryPoint', 'SpecialServiceType']);
    const dp = child(services[0], 'DeliveryPoint')!;
    expect(names(dp)).toEqual(['Code', 'Name', 'Type']);
    expect(text(dp, 'Code')).toBe(id);
    expect(text(dp, 'Name')).toBe('Ponto CTT Lousã');
    expect(text(dp, 'Type')).toBe(type);
    expect(text(services[0], 'SpecialServiceType')).toBe('DeliveryPoint');
    expect(find(ss, 'MultipleHomeDelivery')).toBeUndefined();

    const r = find(root, 'ReceiverData')!;
    expect(text(r, 'ContactName')).toBe('Ponto CTT Lousã');
    expect(text(r, 'Address')).toBe('Praça Cândido dos Reis 5');
    expect(text(r, 'Name')).toBe('Maria Cliente');
    expect(text(r, 'MobilePhone')).toBe('+351912345678');
    expect(text(r, 'Email')).toBe('maria@example.com');
  });

  it('abroad intra-EU adds ExportType, UPUCode and DeclaredValue (no CustomsData)', () => {
    const sd = find(
      build({
        serviceId: 'EMS_INTERNACIONAL',
        productCode: 'EMSF001.02',
        receiver: { ...receiver, country: 'DE', postalCode: '10115', city: 'Berlin' },
        abroad: { exportType: 'Permanent', upuCode: 'Goods', declaredValueCents: 2550 },
      }),
      'ShipmentData'
    )!;
    expect(names(sd)).toEqual(['ClientReference', 'DeclaredValue', 'ExportType', 'IsDevolution', 'Quantity', 'UPUCode', 'Weight']);
    expect(text(sd, 'DeclaredValue')).toBe('25.50');
    expect(text(sd, 'ExportType')).toBe('Permanent');
    expect(text(sd, 'UPUCode')).toBe('Goods');
    expect(find(build({ abroad: undefined }), 'SpecialServices')).toBeTruthy();
  });

  it('abroad has no MultipleHomeDelivery', () => {
    const root = build({
      serviceId: 'EMS_ECONOMY',
      receiver: { ...receiver, country: 'DE', postalCode: '10115', city: 'Berlin' },
      abroad: { exportType: 'Permanent', upuCode: 'Goods', declaredValueCents: 100 },
    });
    expect(find(root, 'SpecialServices')).toBeUndefined();
  });

  it('CH with customs: one item per line, kg with 3 decimals, totals, GiveBack', () => {
    const root = build({
      serviceId: 'EMS_ECONOMY',
      productCode: 'ENCF008.02',
      receiver: { ...receiver, country: 'CH', postalCode: '5430', city: 'Wettingen' },
      abroad: {
        exportType: 'Permanent',
        upuCode: 'Goods',
        declaredValueCents: 4000,
        customs: {
          nonDeliveryCase: 'GiveBack',
          invoiceNumber: '1001',
          invoiceDate: '2026-10-22T12:00:00',
          items: [
            { detail: 'Livro de fotografia com capa dura e muitas páginas ilustradas', hsCode: '490199', originCountry: 'PT', quantity: 1, valueCents: 1000, weightGrams: 250 },
            { detail: 'T-shirt', hsCode: '6109100010', originCountry: 'BD', quantity: 2, valueCents: 3000, weightGrams: 400 },
          ],
        },
      },
    });
    const sd = find(root, 'ShipmentData')!;
    expect(names(sd)).toEqual([
      'ClientReference',
      'CustomsData',
      'DeclaredValue',
      'ExportType',
      'IsDevolution',
      'Quantity',
      'UPUCode',
      'Weight',
    ]);
    const cd = child(sd, 'CustomsData')!;
    expect(names(cd)).toEqual([
      'ComercialInvoice',
      'CustomsItemsData',
      'CustomsTotalItems',
      'CustomsTotalValue',
      'CustomsTotalWeight',
      'InvoiceDate',
      'NonDeliveryCase',
      'SachetDocumentation',
      'VATExportDeclaration',
      'VATRate',
    ]);
    const items = children(child(cd, 'CustomsItemsData')!, 'CustomsItemsData');
    expect(items).toHaveLength(2);
    expect(names(items[0])).toEqual(['Currency', 'Detail', 'HarmonizedCode', 'ItemNumber', 'OriginCountry', 'Quantity', 'Value', 'Weight']);
    expect(text(items[0], 'Currency')).toBe('EUR');
    expect(text(items[0], 'Detail')).toHaveLength(50);
    expect(text(items[0], 'HarmonizedCode')).toBe('490199');
    expect(text(items[0], 'ItemNumber')).toBe('1');
    expect(text(items[0], 'Weight')).toBe('0.250');
    expect(text(items[0], 'Value')).toBe('10.00');
    expect(text(items[1], 'ItemNumber')).toBe('2');
    expect(text(items[1], 'OriginCountry')).toBe('BD');
    expect(text(items[1], 'Quantity')).toBe('2');
    expect(text(items[1], 'Weight')).toBe('0.400');
    expect(text(cd, 'CustomsTotalItems')).toBe('3');
    expect(text(cd, 'CustomsTotalValue')).toBe('40.00');
    expect(text(cd, 'CustomsTotalWeight')).toBe('0.650');
    expect(text(cd, 'NonDeliveryCase')).toBe('GiveBack');
    expect(text(cd, 'ComercialInvoice')).toBe('1001');
    expect(text(cd, 'InvoiceDate')).toBe('2026-10-22T12:00:00');
    // The element name is CTT's spelling (one m).
    expect(serialize(buildCreateShipment(input({
      serviceId: 'EMS_ECONOMY',
      receiver: { ...receiver, country: 'CH', postalCode: '5430', city: 'Wettingen' },
      abroad: { exportType: 'Permanent', upuCode: 'Goods', declaredValueCents: 100, customs: { nonDeliveryCase: 'GiveBack', invoiceNumber: 'X', invoiceDate: '2026-10-22T12:00:00', items: [] } },
    }), auth))).toContain('<ctt1:CustomsData><ctt1:ComercialInvoice>X</ctt1:ComercialInvoice>');
  });

  it('the commercial invoice number is cut to 30 characters', () => {
    const cd = find(
      build({
        serviceId: 'EMS_ECONOMY',
        receiver: { ...receiver, country: 'CH', postalCode: '5430', city: 'Wettingen' },
        abroad: {
          exportType: 'Permanent',
          upuCode: 'Goods',
          declaredValueCents: 100,
          customs: { nonDeliveryCase: 'GiveBack', invoiceNumber: '9'.repeat(40), invoiceDate: '2026-10-22T12:00:00', items: [] },
        },
      }),
      'CustomsData'
    )!;
    expect(text(cd, 'ComercialInvoice')).toBe('9'.repeat(30));
  });

  it('cttInvoiceDate is the Lisbon wall time, yyyy-MM-ddTHH:mm:ss', () => {
    expect(cttInvoiceDate('2026-12-18T10:00:00.000Z')).toBe('2026-12-18T10:00:00');
    expect(cttInvoiceDate('2026-07-01T23:30:05Z')).toBe('2026-07-02T00:30:05');
    expect(cttInvoiceDate(new Date('2026-03-29T00:59:59Z'))).toBe('2026-03-29T00:59:59');
    expect(cttInvoiceDate(new Date('2026-03-29T01:00:00Z'))).toBe('2026-03-29T02:00:00');
  });
});

describe('buildCloseShipment', () => {
  it('writes one Shipment2Close per shipment in XSD order', () => {
    const root = sent(
      buildCloseShipment(
        [
          { first: 'DA016349385PT', last: 'DA016349385PT', product: 'EMSF056.01' },
          { first: 'DA1PT', last: 'DA3PT', product: 'EMSF057.01' },
        ],
        auth,
        'req-2'
      )
    );
    const inp = find(root, 'Input')!;
    expect(names(inp)).toEqual([
      'AuthenticationID',
      'ClientId',
      'ContractId',
      'DistributionChannel',
      'ListOfShipmentToClose',
      'RequestID',
      'UserID',
    ]);
    expect(text(inp, 'DistributionChannel')).toBe('99');
    const list = children(child(inp, 'ListOfShipmentToClose')!, 'Shipment2Close');
    expect(list).toHaveLength(2);
    expect(names(list[1])).toEqual(['FirstObjectCode', 'LastObjectCode', 'SubProductCode']);
    expect(text(list[1], 'FirstObjectCode')).toBe('DA1PT');
    expect(text(list[1], 'LastObjectCode')).toBe('DA3PT');
    expect(text(list[1], 'SubProductCode')).toBe('EMSF057.01');
    const xml = serialize(buildCloseShipment([{ first: 'A', last: 'A', product: 'P' }], auth));
    expect(xml).toContain('<tem:CloseShipment><tem:Input><ctt:AuthenticationID>');
    expect(xml).toContain('<ctt:Shipment2Close><ctt:FirstObjectCode>A</ctt:FirstObjectCode>');
  });
});

describe('readCreateShipment / readCloseShipment', () => {
  const result = (name: string, op: string) => find(parseXml(fixture(name)), `${op}Result`)!;

  it('reads the Para Amanhã objects and guide', () => {
    expect(readCreateShipment(result('create-para-amanha.response.xml', 'CreateShipment'))).toEqual({
      firstObject: 'DA016349385PT',
      lastObject: 'DA016349385PT',
      guide: { filename: 'OIB.pdf', base64: PDF_B64 },
    });
    expect(Buffer.from(PDF_B64, 'base64').toString('latin1').startsWith('%PDF-')).toBe(true);
  });

  it('a Failure result throws CTT_REQUEST_FAILED with details', () => {
    let err: EcommerceCarrierError | undefined;
    try {
      readCreateShipment(result('create-failure.response.xml', 'CreateShipment'));
    } catch (e) {
      err = e as EcommerceCarrierError;
    }
    expect(err?.code).toBe('CTT_REQUEST_FAILED');
    expect(err?.details).toEqual(['Código postal inválido', 'Peso & volumes inválidos']);
  });

  it('the EW0224 refusal (UPU code) reaches details word for word', () => {
    const msg = "For the selected product and destination country, only the UPUCode 'Documents' is allowed";
    const node = find(
      parseXml(
        `<R><ErrorsList><ErrorData><Code>1</Code><ErrorCode>EW0224</ErrorCode><Message>${msg.replace(/'/g, '&apos;')}</Message></ErrorData></ErrorsList><ShipmentData/><Status>Failure</Status></R>`
      ),
      'R'
    )!;
    let err: EcommerceCarrierError | undefined;
    try {
      readCreateShipment(node);
    } catch (e) {
      err = e as EcommerceCarrierError;
    }
    expect(err?.code).toBe('CTT_REQUEST_FAILED');
    expect(err?.uncertain).toBe(false);
    expect(err?.details).toEqual([msg]);
  });

  it('a Success without FirstObject is uncertain', () => {
    const node = find(parseXml('<R><ErrorsList/><ShipmentData/><Status>Success</Status></R>'), 'R')!;
    let err: EcommerceCarrierError | undefined;
    try {
      readCreateShipment(node);
    } catch (e) {
      err = e as EcommerceCarrierError;
    }
    expect(err?.code).toBe('CTT_REQUEST_FAILED');
    expect(err?.uncertain).toBe(true);
  });

  it.each([
    ['create', () => readCreateShipment(find(parseXml('<R><ErrorsList/></R>'), 'R')!)],
    ['close', () => readCloseShipment(find(parseXml('<R><ErrorsList/></R>'), 'R')!)],
  ])('a %s result without Status is uncertain', (_, read) => {
    expect(read).toThrow(expect.objectContaining({ code: 'CTT_REQUEST_FAILED', uncertain: true }));
  });

  it('a Success without a document has guide null', () => {
    const node = find(
      parseXml('<R><ShipmentData><ShipmentDataOutput><FirstObject>X1PT</FirstObject></ShipmentDataOutput></ShipmentData><Status>Success</Status></R>'),
      'R'
    )!;
    expect(readCreateShipment(node)).toEqual({ firstObject: 'X1PT', lastObject: 'X1PT', guide: null });
  });

  it('reads only the first certificate of the close', () => {
    // The fixture has the certificate twice (original and duplicate): one is kept.
    expect(readCloseShipment(result('close-para-amanha.response.xml', 'CloseShipment'))).toEqual({
      certificates: [{ filename: 'certificado-1.pdf', base64: PDF_B64 }],
    });
    const none = find(parseXml('<R><DocumentsList/><Status>Success</Status></R>'), 'R')!;
    expect(readCloseShipment(none)).toEqual({ certificates: [] });
  });

  it('a close of several products: one certificate per product, each duplicated → every distinct one, in order', () => {
    // CTT sandbox, 2026-12-18: 8 Files named CA1, 4 distinct (one per product), each twice.
    const pdf = (n: number) => Buffer.from(`%PDF-1.4 certificado produto ${n}`).toString('base64');
    const order = [1, 1, 2, 2, 3, 3, 4, 4];
    const docs = order
      .map((n, i) => `<DocumentData><File>${i === 3 ? pdf(n).replace(/(.{8})/, '$1\n') : pdf(n)}</File><FileName>CA1</FileName></DocumentData>`)
      .join('');
    const node = find(parseXml(`<R><DocumentsList>${docs}</DocumentsList><ErrorsList/><Status>Success</Status></R>`), 'R')!;
    expect(readCloseShipment(node)).toEqual({
      certificates: [1, 2, 3, 4].map((n) => ({ filename: `certificado-${n}.pdf`, base64: pdf(n) })),
    });
  });
});

describe('EU countries', () => {
  it('lists the 27 member states', () => {
    expect(EU_COUNTRIES).toHaveLength(27);
    expect(new Set(EU_COUNTRIES).size).toBe(27);
    expect(EU_COUNTRIES).toContain('DE');
    expect(EU_COUNTRIES).toContain('GR');
    expect(EU_COUNTRIES).not.toContain('CH');
    expect(EU_COUNTRIES).not.toContain('GB');
  });

  it('PT is domestic: neither intra nor extra EU', () => {
    expect(isIntraEu('PT')).toBe(false);
    expect(isExtraEu('PT')).toBe(false);
    expect(isIntraEu('de')).toBe(true);
    expect(isExtraEu('CH')).toBe(true);
    expect(isExtraEu('US')).toBe(true);
    expect(isExtraEu('ES')).toBe(false);
  });
});
