import { readFileSync } from 'fs';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CTT_TRACKING_BATCH,
  buildEventsRequest,
  readEventsResponse,
} from '../../../../server/src/services/modules/ecommerce/providers/carriers/ctt/trackingPayload';
import {
  CTT_EVENT_STATES,
  EMH_REASONS,
  lisbonToUtcIso,
} from '../../../../server/src/services/modules/ecommerce/providers/carriers/ctt/events';
import { serialize } from '../../../../server/src/services/modules/ecommerce/providers/carriers/ctt/soap';
import { find, parseXml } from '../../../../server/src/services/modules/ecommerce/providers/carriers/ctt/xml';
import { cttExpressoAdapter } from '../../../../server/src/services/modules/ecommerce/providers/carriers/cttExpresso';
import { EcommerceCarrierError } from '../../../../server/src/services/modules/ecommerce/errors';

const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', 'ctt', name), 'utf8');
const resultOf = (xml: string) => find(parseXml(xml), 'GetEventosObjectos_V3Result')!;

const GUID = '00000000-0000-0000-0000-000000000000';
const rt = {
  config: { baseUrl: 'https://ctt.test/Pool', clientId: '0000000000', contractId: '0000000000' },
  secrets: { authenticationId: GUID, userId: GUID },
};

type Ev = {
  code: string;
  date: string;
  valido?: string;
  motivo?: string;
  situacao?: string;
  descSituacao?: string;
  desc?: string;
  no?: string;
  descNo?: string;
  ordem?: number;
};

/** A GetEventosObjectos_V3 answer in CTT's shape (one object per entry). */
const answer = (objects: Record<string, Ev[]>, erros: string[] = []) => {
  const ev = (e: Ev, i: number) => `<a:DadosEventos_V3BE>
      <a:_CodigoEvento>${e.code}</a:_CodigoEvento>
      ${e.motivo ? `<a:_CodigoMotivo>${e.motivo}</a:_CodigoMotivo>` : '<a:_CodigoMotivo/>'}
      <a:_CodigoNoEvento>${e.no ?? '8811496'}</a:_CodigoNoEvento>
      ${e.situacao ? `<a:_CodigoSituacao>${e.situacao}</a:_CodigoSituacao>` : '<a:_CodigoSituacao/>'}
      <a:_DataEvento>${e.date}</a:_DataEvento>
      <a:_DescricaoEvento>${e.desc ?? ''}</a:_DescricaoEvento>
      <a:_DescricaoNoEvento>${e.descNo ?? 'C.O. LOURES - MARL'}</a:_DescricaoNoEvento>
      ${e.descSituacao ? `<a:_DescricaoSituacao>${e.descSituacao}</a:_DescricaoSituacao>` : '<a:_DescricaoSituacao/>'}
      <a:_NomeReceptor>Maria Receptora</a:_NomeReceptor>
      <a:_Ordem>${e.ordem ?? i + 1}</a:_Ordem>
      <a:_PesoReal>0</a:_PesoReal>
      <a:_Valido>${e.valido ?? '1'}</a:_Valido>
    </a:DadosEventos_V3BE>`;
  const objs = Object.entries(objects)
    .map(
      ([code, evs]) => `<a:DadosObjectos_V3BE>
        <a:_DataCriacao>09-05-2024 14:10:04</a:_DataCriacao>
        <a:_Eventos>${evs.map(ev).join('')}</a:_Eventos>
        <a:_NObjecto>${code}</a:_NObjecto><a:_NRelable/><a:_NRemessa>${code}</a:_NRemessa>
      </a:DadosObjectos_V3BE>`
    )
    .join('');
  const errs = erros.length
    ? `<a:_erros xmlns:b="http://schemas.microsoft.com/2003/10/Serialization/Arrays">${erros
        .map((m) => `<b:string>${m}</b:string>`)
        .join('')}</a:_erros>`
    : '<a:_erros i:nil="true"/>';
  return `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>
    <GetEventosObjectos_V3Response xmlns="http://tempuri.org/">
    <GetEventosObjectos_V3Result xmlns:a="http://schemas.datacontract.org/2004/07/BusinessEntities" xmlns:i="http://www.w3.org/2001/XMLSchema-instance">
    ${Object.keys(objects).length ? `<a:_Objectos>${objs}</a:_Objectos>` : '<a:_Objectos i:nil="true"/>'}
    ${errs}
    </GetEventosObjectos_V3Result></GetEventosObjectos_V3Response></s:Body></s:Envelope>`;
};

const xmlResponse = (status: number, body: string) =>
  ({ status, ok: status >= 200 && status < 300, text: async () => body }) as unknown as Response;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('lisbonToUtcIso', () => {
  it('reads dd-MM-yyyy HH:mm:ss as Lisbon time (summer and winter)', () => {
    expect(lisbonToUtcIso('09-05-2024 14:29:00')).toBe('2024-05-09T13:29:00.000Z');
    expect(lisbonToUtcIso('15-01-2024 10:05:07')).toBe('2024-01-15T10:05:07.000Z');
  });

  it('gives null for anything else', () => {
    for (const v of ['', '2024-05-09 14:29:00', '32-01-2024 10:00:00', '09-05-2024', 'x']) {
      expect(lisbonToUtcIso(v)).toBeNull();
    }
  });
});

describe('CTT event → delivery state (spec 8.2)', () => {
  it('maps exactly the table', () => {
    expect(CTT_EVENT_STATES).toEqual({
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
    });
    expect(EMH_REASONS['11']).toBe('Ausente');
  });
});

describe('buildEventsRequest', () => {
  it('writes ID then NObjectos as arr:string', () => {
    expect(serialize(buildEventsRequest(GUID, ['FC1PT', 'FC2PT']))).toBe(
      `<tem:GetEventosObjectos_V3><tem:ID>${GUID}</tem:ID><tem:NObjectos><arr:string>FC1PT</arr:string><arr:string>FC2PT</arr:string></tem:NObjectos></tem:GetEventosObjectos_V3>`
    );
  });
});

describe('readEventsResponse', () => {
  it('reads the sample answer: states, Lisbon dates, delivery, location', () => {
    const map = readEventsResponse(resultOf(fixture('eventos-v3.response.xml')));
    expect([...map.keys()].sort()).toEqual(['FC842201861PT', 'FC842201875PT']);
    const evs = map.get('FC842201861PT')!;
    expect(evs.map((e) => [e.code, e.status])).toEqual([
      ['EMO', 'PRE_ADVISED'],
      ['EMB', 'IN_TRANSIT'],
      ['EMZ', 'OUT_FOR_DELIVERY'],
      ['EMI', 'DELIVERED'],
    ]);
    const emi = evs[3];
    expect(emi).toMatchObject({
      occurredAt: '2024-05-09T13:29:00.000Z',
      delivered: true,
      description: 'Entrega Conseguida',
      location: 'C.O. LOURES - MARL',
    });
    expect(evs.filter((e) => e.delivered)).toHaveLength(1);
    // EMO has no description in the answer and the generic node (code 0) is no location.
    expect(evs[0].description).not.toBe('');
    expect(evs[0].location).toBeUndefined();
    // The receiver's name is never kept.
    expect(JSON.stringify([...map.values()])).not.toContain('TESTE');
  });

  it('EMH with reason 11 → FAILED_ATTEMPT with the reason "Ausente" and the codes as received', () => {
    const map = readEventsResponse(
      resultOf(
        answer({
          OB1PT: [
            {
              code: 'EMH',
              date: '10-05-2024 11:00:00',
              motivo: '11',
              situacao: 'B',
              descSituacao: 'Aguarda nova tentativa de entrega',
              desc: 'Entrega não conseguida',
            },
          ],
        })
      )
    );
    const [e] = map.get('OB1PT')!;
    expect(e).toMatchObject({
      code: 'EMH',
      status: 'FAILED_ATTEMPT',
      reason: 'Ausente',
      reasonCode: '11',
      situationCode: 'B',
      delivered: false,
      occurredAt: '2024-05-10T10:00:00.000Z',
    });
    expect(e.description).toContain('Entrega não conseguida');
    expect(e.description).toContain('Ausente');
    expect(JSON.stringify(e)).not.toContain('Receptora');
  });

  it('EMH with an unknown reason → "razão <code>"', () => {
    const map = readEventsResponse(resultOf(answer({ OB1PT: [{ code: 'EMH', date: '10-05-2024 11:00:00', motivo: '77' }] })));
    expect(map.get('OB1PT')![0].reason).toBe('razão 77');
  });

  it('EDF → ON_HOLD with the CTT situation description and the reason code (no reason catalogue)', () => {
    const map = readEventsResponse(
      resultOf(
        answer({
          OB1PT: [
            {
              code: 'EDF',
              date: '10-05-2024 11:00:00',
              motivo: '10',
              situacao: 'L',
              descSituacao: 'Aguarda informação do remetente',
            },
          ],
        })
      )
    );
    const [e] = map.get('OB1PT')!;
    expect(e).toMatchObject({ status: 'ON_HOLD', reasonCode: '10', situationCode: 'L' });
    expect(e.reason).toBe('Aguarda informação do remetente (razão 10)');
  });

  it('skips _Valido 0, maps the remaining codes, keeps unmapped events without a state', () => {
    const map = readEventsResponse(
      resultOf(
        answer({
          OB1PT: [
            { code: 'EMA', date: '09-05-2024 09:00:00' },
            { code: 'EMZ', date: '09-05-2024 10:00:00', valido: '0' },
            { code: 'EMF', date: '09-05-2024 10:30:00' },
            { code: 'EMG', date: '09-05-2024 11:00:00' },
            { code: 'EMW', date: '09-05-2024 12:00:00' },
            { code: 'EDH', date: '09-05-2024 12:30:00' },
            { code: 'EMX', date: '09-05-2024 12:40:00', desc: 'Permuta' },
            { code: 'EMM', date: '09-05-2024 13:00:00' },
            { code: 'EMB', date: 'not a date' },
          ],
        })
      )
    );
    const evs = map.get('OB1PT')!;
    expect(evs.map((e) => [e.code, e.status ?? null])).toEqual([
      ['EMA', 'IN_TRANSIT'],
      ['EMF', 'IN_TRANSIT'],
      ['EMG', 'IN_TRANSIT'],
      ['EMW', 'AVAILABLE_FOR_PICKUP'],
      ['EDH', 'AVAILABLE_FOR_PICKUP'],
      ['EMX', null],
      ['EMM', 'RETURNED'],
    ]);
    expect(evs.every((e) => e.delivered === false)).toBe(true);
  });

  it('the repeated October hour: a later event that reads earlier gets +1 h (last Sunday of October)', () => {
    const map = readEventsResponse(
      resultOf(
        answer({
          OB1PT: [
            { code: 'EMB', date: '27-10-2024 01:50:00', ordem: 1 },
            { code: 'EMZ', date: '27-10-2024 01:10:00', ordem: 2 },
            { code: 'EMI', date: '27-10-2024 03:00:00', ordem: 3 },
          ],
        })
      )
    );
    expect(map.get('OB1PT')!.map((e) => e.occurredAt)).toEqual([
      '2024-10-27T00:50:00.000Z',
      '2024-10-27T01:10:00.000Z',
      '2024-10-27T03:00:00.000Z',
    ]);
  });

  it('an out-of-order pair on an ordinary date is left as parsed (3 h and 30 min back)', () => {
    const map = readEventsResponse(
      resultOf(
        answer({
          OB1PT: [
            { code: 'EMB', date: '12-11-2024 13:00:00', ordem: 1 },
            { code: 'EMZ', date: '12-11-2024 10:00:00', ordem: 2 },
          ],
          OB2PT: [
            { code: 'EMB', date: '12-11-2024 13:00:00', ordem: 1 },
            { code: 'EMZ', date: '12-11-2024 12:30:00', ordem: 2 },
          ],
          // On the October day, outside the repeated hour: unchanged too.
          OB3PT: [
            { code: 'EMB', date: '27-10-2024 10:30:00', ordem: 1 },
            { code: 'EMZ', date: '27-10-2024 10:00:00', ordem: 2 },
          ],
        })
      )
    );
    expect(map.get('OB1PT')!.map((e) => e.occurredAt)).toEqual(['2024-11-12T13:00:00.000Z', '2024-11-12T10:00:00.000Z']);
    expect(map.get('OB2PT')!.map((e) => e.occurredAt)).toEqual(['2024-11-12T13:00:00.000Z', '2024-11-12T12:30:00.000Z']);
    expect(map.get('OB3PT')!.map((e) => e.occurredAt)).toEqual(['2024-10-27T10:30:00.000Z', '2024-10-27T10:00:00.000Z']);
  });

  it('the March gap needs no correction (last Sunday of March)', () => {
    const map = readEventsResponse(
      resultOf(
        answer({
          OB1PT: [
            { code: 'EMB', date: '31-03-2024 00:59:00', ordem: 1 },
            { code: 'EMZ', date: '31-03-2024 02:01:00', ordem: 2 },
          ],
        })
      )
    );
    expect(map.get('OB1PT')!.map((e) => e.occurredAt)).toEqual(['2024-03-31T00:59:00.000Z', '2024-03-31T01:01:00.000Z']);
  });

  it('orders the events by _Ordem', () => {
    const map = readEventsResponse(
      resultOf(
        answer({
          OB1PT: [
            { code: 'EMZ', date: '09-05-2024 10:00:00', ordem: 3 },
            { code: 'EMO', date: '09-05-2024 08:00:00', ordem: 1 },
            { code: 'EMB', date: '09-05-2024 09:00:00', ordem: 2 },
          ],
        })
      )
    );
    expect(map.get('OB1PT')!.map((e) => e.code)).toEqual(['EMO', 'EMB', 'EMZ']);
  });

  it('an answer with only errors → CTT_REQUEST_FAILED with the messages in details', () => {
    let err: any;
    try {
      readEventsResponse(resultOf(answer({}, ['Falhou a autenticação do cliente'])));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(EcommerceCarrierError);
    expect(err).toMatchObject({ code: 'CTT_REQUEST_FAILED', details: ['Falhou a autenticação do cliente'] });
  });

  it('an empty answer without errors is an empty map', () => {
    expect(readEventsResponse(resultOf(answer({}))).size).toBe(0);
  });
});

describe('cttExpressoAdapter tracking', () => {
  it('track posts GetEventosObjectos_V3 to EventosWS (read) and returns the object events', async () => {
    const fetchFn = vi.fn(async () => xmlResponse(200, fixture('eventos-v3.response.xml')));
    vi.stubGlobal('fetch', fetchFn);
    const events = await cttExpressoAdapter.track!(
      { externalId: 'FC842201861PT', trackingCode: 'FC842201861PT' },
      rt,
      { timeoutMs: 5000 }
    );
    expect(events.map((e) => e.code)).toEqual(['EMO', 'EMB', 'EMZ', 'EMI']);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, any];
    expect(url).toBe('https://ctt.test/Pool/EventosWS.svc');
    expect(init.headers.SOAPAction).toBe('"http://tempuri.org/IEventosWS/GetEventosObjectos_V3"');
    expect(init.body).toContain('<arr:string>FC842201861PT</arr:string>');
  });

  it('track of an object CTT does not return gives no events', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => xmlResponse(200, answer({}))));
    expect(await cttExpressoAdapter.track!({ externalId: 'X1PT', trackingCode: null }, rt)).toEqual([]);
  });

  it('a network failure is a plain (not uncertain) CTT_REQUEST_FAILED', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('down');
    }));
    const err: any = await cttExpressoAdapter.track!({ externalId: 'X1PT', trackingCode: null }, rt).catch((e) => e);
    expect(err).toMatchObject({ code: 'CTT_REQUEST_FAILED', uncertain: false });
  });

  it('trackMany batches at most 99 objects per request and merges the answers', async () => {
    expect(CTT_TRACKING_BATCH).toBe(99);
    const bodies: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: any) => {
        bodies.push(init.body);
        const codes = [...String(init.body).matchAll(/<arr:string>([^<]+)<\/arr:string>/g)].map((m) => m[1]);
        return xmlResponse(
          200,
          answer(Object.fromEntries(codes.map((c) => [c, [{ code: 'EMB', date: '09-05-2024 09:00:00' }]])))
        );
      })
    );
    const codes = Array.from({ length: 150 }, (_, i) => `OB${i}PT`);
    const { events: map, failed } = await cttExpressoAdapter.trackMany([...codes, 'OB0PT', ' '], rt, { timeoutMs: 5000 });
    expect(bodies).toHaveLength(2);
    expect(bodies.map((b) => (b.match(/<arr:string>/g) ?? []).length)).toEqual([99, 51]);
    expect(map.size).toBe(150);
    expect(map.get('OB149PT')![0].status).toBe('IN_TRANSIT');
    expect(failed).toEqual([]);
  });

  /** Answers EMB for every requested object; the `failing` calls (1-based) answer HTTP 500. */
  const batchFetch = (failing: number[]) => {
    let call = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: any) => {
        call++;
        if (failing.includes(call)) return xmlResponse(500, 'oops');
        const codes = [...String(init.body).matchAll(/<arr:string>([^<]+)<\/arr:string>/g)].map((m) => m[1]);
        return xmlResponse(
          200,
          answer(Object.fromEntries(codes.map((c) => [c, [{ code: 'EMB', date: '09-05-2024 09:00:00' }]])))
        );
      })
    );
  };

  it('trackMany: a failed batch does not stop the others (3 batches, the 2nd fails)', async () => {
    batchFetch([2]);
    const codes = Array.from({ length: 250 }, (_, i) => `OB${i}PT`);
    const { events, failed } = await cttExpressoAdapter.trackMany(codes, rt, { timeoutMs: 5000 });
    expect(events.size).toBe(99 + 52);
    expect(events.has('OB0PT')).toBe(true);
    expect(events.has('OB98PT')).toBe(true);
    expect(events.has('OB99PT')).toBe(false);
    expect(events.has('OB198PT')).toBe(true);
    expect(events.has('OB249PT')).toBe(true);
    expect(failed).toEqual([{ codes: codes.slice(99, 198), error: 'CTT_REQUEST_FAILED' }]);
  });

  it('trackMany: every batch failing → CTT_REQUEST_FAILED with the failed batches in details', async () => {
    batchFetch([1, 2]);
    const codes = Array.from({ length: 120 }, (_, i) => `OB${i}PT`);
    const err: any = await cttExpressoAdapter.trackMany(codes, rt).catch((e) => e);
    expect(err).toBeInstanceOf(EcommerceCarrierError);
    expect(err).toMatchObject({ code: 'CTT_REQUEST_FAILED', uncertain: false });
    expect(err.details).toEqual([
      { codes: codes.slice(0, 99), error: 'CTT_REQUEST_FAILED' },
      { codes: codes.slice(99), error: 'CTT_REQUEST_FAILED' },
    ]);
  });

  it('trackMany without objects calls nothing', async () => {
    const fetchFn = vi.fn();
    vi.stubGlobal('fetch', fetchFn);
    const none = await cttExpressoAdapter.trackMany([], rt);
    expect(none.events.size).toBe(0);
    expect(none.failed).toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('refuses without an AuthenticationID (CARRIER_NOT_CONFIGURED) before calling CTT', async () => {
    const fetchFn = vi.fn();
    vi.stubGlobal('fetch', fetchFn);
    const err: any = await cttExpressoAdapter
      .trackMany(['X1PT'], { config: rt.config, secrets: {} })
      .catch((e) => e);
    expect(err).toMatchObject({ code: 'CARRIER_NOT_CONFIGURED' });
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
