import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import {
  cttPickupPhone,
  buildNewOfferPickUp,
  CTT_PICKUP_PERIODS,
  pickupPeriodCode,
  readNewOfferPickUp,
  type CttPickupInput,
} from '../../../../server/src/services/modules/ecommerce/providers/carriers/ctt/pickupPayload';
import type { CttAuth } from '../../../../server/src/services/modules/ecommerce/providers/carriers/ctt/shipmentPayload';
import { CTT_NS, envelope, serialize, type XmlEl } from '../../../../server/src/services/modules/ecommerce/providers/carriers/ctt/soap';
import { child, children, find, parseXml, text, type XmlNode } from '../../../../server/src/services/modules/ecommerce/providers/carriers/ctt/xml';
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

const input = (over: Partial<CttPickupInput> = {}): CttPickupInput => ({
  reference: 'LB-PCK-7',
  date: '2026-12-21',
  period: '10-13',
  contactName: 'Rita Expedição',
  phone: '210 000 000',
  email: 'loja@example.com',
  heightCm: 30,
  lengthCm: 40,
  widthCm: 20,
  objectCodes: ['DA016349385PT', 'DA016349386PT'],
  pickupAddress: {
    name: 'Loja Teste',
    address: 'Rua do Céu 3',
    postalCode: '2410-098',
    city: 'Leiria',
    country: 'PT',
    phone: '210000000',
    mobilePhone: '910000000',
    email: 'loja@example.com',
  },
  ...over,
});

const sent = (body: XmlEl): XmlNode => parseXml(serialize(body));
const names = (n: XmlNode) => n.children.map((c) => c.name);
const pickUpData = (root: XmlNode) => find(root, 'PickUpData')!;

describe('buildNewOfferPickUp (contextualised pickup, Ruling 12)', () => {
  it('writes Input and PickUpData in XSD order', () => {
    const root = sent(buildNewOfferPickUp(input(), auth));
    expect(names(find(root, 'Input')!)).toEqual(['AuthenticationID', 'PickUpData']);
    expect(text(find(root, 'Input'), 'AuthenticationID')).toBe(ZERO);
    expect(names(pickUpData(root))).toEqual([
      'BiggerObjectHeight',
      'BiggerObjectLenght',
      'BiggerObjectWidth',
      'ClientData',
      'ClientRef',
      'Date',
      'PickUpPeriod',
      'PickupAddress',
      'ShipmentList',
      'TotalObjects',
      'TotalWeight',
      'TransportDocument',
    ]);
  });

  it('fills the values: sizes, client data, reference, date, period, address and objects', () => {
    const data = pickUpData(sent(buildNewOfferPickUp(input(), auth)));
    expect(text(data, 'BiggerObjectHeight')).toBe('30');
    expect(text(data, 'BiggerObjectLenght')).toBe('40');
    expect(text(data, 'BiggerObjectWidth')).toBe('20');
    // CTT: "HeavierObjectWeight must be null or 0"; its sample has no element.
    expect(child(data, 'HeavierObjectWeight')).toBeUndefined();
    expect(text(data, 'ClientRef')).toBe('LB-PCK-7');
    expect(text(data, 'Date')).toBe('2026-12-21');
    expect(text(data, 'PickUpPeriod')).toBe('EMSE037.01.60');
    expect(text(data, 'TotalObjects')).toBe('0');
    expect(text(data, 'TotalWeight')).toBe('0');
    expect(text(data, 'TransportDocument')).toBe('0');

    const client = child(data, 'ClientData')!;
    expect(names(client)).toEqual(['ClientID', 'ContactName', 'ContractID', 'Email', 'Phone', 'RequestedBy']);
    expect(text(client, 'ClientID')).toBe('0000000000');
    expect(text(client, 'ContractID')).toBe('0000000000');
    expect(text(client, 'ContactName')).toBe('Rita Expedição');
    expect(text(client, 'RequestedBy')).toBe('Rita Expedição');
    expect(text(client, 'Phone')).toBe('210000000');

    const address = child(data, 'PickupAddress')!;
    expect(names(address)).toEqual([
      'Address',
      'CP3',
      'CP4',
      'City',
      'Contact',
      'Country',
      'Email',
      'MobilePhone',
      'Name',
      'Phone',
    ]);
    expect(text(address, 'CP4')).toBe('2410');
    expect(text(address, 'CP3')).toBe('098');
    expect(text(address, 'Name')).toBe('Loja Teste');
    expect(text(address, 'Contact')).toBe('Rita Expedição');
    expect(text(address, 'Country')).toBe('PT');

    expect(children(child(data, 'ShipmentList'), 'string').map((n) => n.text)).toEqual([
      'DA016349385PT',
      'DA016349386PT',
    ]);
  });

  describe('phones (CTT EW0074: PT numbers as 9 national digits, landline in Phone, mobile in MobilePhone)', () => {
    const party = (phone?: string, mobilePhone?: string) => ({ ...input().pickupAddress, phone, mobilePhone });
    const build = (over: Partial<CttPickupInput>) => {
      const data = pickUpData(sent(buildNewOfferPickUp(input(over), auth)));
      return { client: child(data, 'ClientData')!, address: child(data, 'PickupAddress')! };
    };

    it('strips +351 / 00351 / 351 and spaces from PT numbers', () => {
      const { client, address } = build({ phone: '+351 210 000 000', pickupAddress: party('00351220000000', '+351910000000') });
      expect(text(client, 'Phone')).toBe('210000000');
      expect(text(address, 'Phone')).toBe('210000000');
      expect(text(address, 'MobilePhone')).toBe('910000000');
      const bare = build({ phone: '351210000000', pickupAddress: party(undefined, '351 960 000 000') });
      expect(text(bare.client, 'Phone')).toBe('210000000');
      expect(text(bare.address, 'MobilePhone')).toBe('960000000');
    });

    it('a mobile typed as the contact phone goes to MobilePhone, the sender landline to Phone', () => {
      const { client, address } = build({ phone: '+351910000000', pickupAddress: party('+351210000000', undefined) });
      expect(text(client, 'Phone')).toBe('910000000');
      expect(text(address, 'Phone')).toBe('210000000');
      expect(text(address, 'MobilePhone')).toBe('910000000');
    });

    it('a mobile only: PickupAddress has MobilePhone and no Phone; ClientData.Phone has the mobile', () => {
      const { client, address } = build({ phone: '', pickupAddress: party(undefined, '+351 960 000 000') });
      expect(text(client, 'Phone')).toBe('960000000');
      expect(text(address, 'MobilePhone')).toBe('960000000');
      expect(child(address, 'Phone')).toBeUndefined();
    });

    it('a landline only: PickupAddress has Phone and no MobilePhone', () => {
      const { client, address } = build({ phone: '+351300000000', pickupAddress: party(undefined, undefined) });
      expect(text(client, 'Phone')).toBe('300000000');
      expect(text(address, 'Phone')).toBe('300000000');
      expect(child(address, 'MobilePhone')).toBeUndefined();
    });

    it('cttPickupPhone: national form for PT, foreign numbers as typed', () => {
      expect(cttPickupPhone('+351 210 000 000')).toBe('210000000');
      expect(cttPickupPhone('00351 910 000 000')).toBe('910000000');
      expect(cttPickupPhone('351910000000')).toBe('910000000');
      expect(cttPickupPhone('210 000 000')).toBe('210000000');
      expect(cttPickupPhone('+44 20 7946 0000')).toBe('+442079460000');
      expect(cttPickupPhone('')).toBe('');
      expect(cttPickupPhone(undefined)).toBe('');
    });

    it('the same mobile in every field is sent once per element, never as Phone', () => {
      const { client, address } = build({ phone: '910000000', pickupAddress: party('910000000', '910000000') });
      expect(text(client, 'Phone')).toBe('910000000');
      expect(text(address, 'MobilePhone')).toBe('910000000');
      expect(child(address, 'Phone')).toBeUndefined();
    });
  });

  it('declares the PickUp and Arrays namespaces', () => {
    const xml = envelope(CTT_NS, buildNewOfferPickUp(input(), auth));
    expect(xml).toContain('xmlns:ctt3="http://schemas.datacontract.org/2004/07/CTTExpressoWS.Models.PickUp"');
    expect(xml).toContain('<tem:NewOfferPickUp><tem:Input><ctt3:AuthenticationID>');
    expect(xml).toContain('<ctt3:ShipmentList><arr:string>DA016349385PT</arr:string>');
  });

  it('maps every period; the whole day sends no PickUpPeriod', () => {
    expect(CTT_PICKUP_PERIODS).toEqual(['ALL_DAY', '08-10', '10-13', '13-16', '16-19', '19-22']);
    expect(CTT_PICKUP_PERIODS.map(pickupPeriodCode)).toEqual([
      null,
      'EMSE036.01.60',
      'EMSE037.01.60',
      'EMSE038.01.60',
      'EMSE039.01.60',
      'EMSE040.01.60',
    ]);
    const data = pickUpData(sent(buildNewOfferPickUp(input({ period: 'ALL_DAY' }), auth)));
    expect(child(data, 'PickUpPeriod')).toBeUndefined();
  });

  it('refuses a pickup address whose postal code is not NNNN-NNN', () => {
    const bad = input({ pickupAddress: { ...input().pickupAddress, postalCode: '2410' } });
    expect(() => buildNewOfferPickUp(bad, auth)).toThrow(EcommerceCarrierError);
    try {
      buildNewOfferPickUp(bad, auth);
    } catch (err) {
      expect((err as EcommerceCarrierError).code).toBe('INVALID_POSTAL_CODE');
    }
  });
});

describe('readNewOfferPickUp', () => {
  const result = (xml: string) => find(parseXml(xml), 'NewOfferPickUpResult')!;
  const FIXTURE = fixture('pickup-contextualizada.response.xml');

  it('reads the pickup id and the certificate once (CTT sends it twice)', () => {
    expect(readNewOfferPickUp(result(FIXTURE))).toEqual({
      pickupId: '35837/26',
      proposedDate: null,
      certificates: [{ filename: 'certificado-1.pdf', base64: PDF_B64 }],
    });
  });

  it('several distinct certificates (one per product), duplicated → each once, in order', () => {
    const other = Buffer.from('%PDF-1.4 outro produto').toString('base64');
    const doc = (b64: string) => `<b:DocumentData><b:File>${b64}</b:File><b:FileName>CertAceit.pdf</b:FileName></b:DocumentData>`;
    const xml = FIXTURE.replace(
      /<a:DocumentList([^>]*)>[\s\S]*<\/a:DocumentList>/,
      `<a:DocumentList$1>${doc(PDF_B64)}${doc(PDF_B64)}${doc(other)}${doc(other)}</a:DocumentList>`
    );
    expect(readNewOfferPickUp(result(xml)).certificates).toEqual([
      { filename: 'certificado-1.pdf', base64: PDF_B64 },
      { filename: 'certificado-2.pdf', base64: other },
    ]);
  });

  it('NewPickUpDate is read as the proposed date (yyyy-MM-dd)', () => {
    const xml = FIXTURE.replace('<a:NewPickUpDate i:nil="true"/>', '<a:NewPickUpDate>2026-12-22T00:00:00</a:NewPickUpDate>');
    expect(readNewOfferPickUp(result(xml)).proposedDate).toBe('2026-12-22');
  });

  it('Failure → CTT_REQUEST_FAILED with the ErrorList messages and the proposed date', () => {
    const xml = FIXTURE.replace('<a:Status>Success</a:Status>', '<a:Status>Failure</a:Status>')
      .replace(
        /<a:ErrorList([^>]*)\/>/,
        '<a:ErrorList$1><b:ErrorData><b:Code>1</b:Code><b:Message>Hora de corte ultrapassada</b:Message></b:ErrorData></a:ErrorList>'
      )
      .replace('<a:NewPickUpDate i:nil="true"/>', '<a:NewPickUpDate>2026-12-22T00:00:00</a:NewPickUpDate>');
    let err: any;
    try {
      readNewOfferPickUp(result(xml));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(EcommerceCarrierError);
    expect(err.code).toBe('CTT_REQUEST_FAILED');
    expect(err.uncertain).toBe(false);
    expect(err.details).toEqual(['Hora de corte ultrapassada', { proposedDate: '2026-12-22' }]);
  });

  it('no Status is uncertain (a write)', () => {
    const xml = FIXTURE.replace('<a:Status>Success</a:Status>', '');
    let err: any;
    try {
      readNewOfferPickUp(result(xml));
    } catch (e) {
      err = e;
    }
    expect(err.code).toBe('CTT_REQUEST_FAILED');
    expect(err.uncertain).toBe(true);
  });
});
