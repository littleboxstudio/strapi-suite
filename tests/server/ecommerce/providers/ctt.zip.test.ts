import { describe, expect, it } from 'vitest';
import { crc32, writeZip } from '../../../../server/src/services/modules/ecommerce/providers/carriers/ctt/zip';
import { readZip } from './cttZipReader';

describe('ctt zip writer (STORE, CRC-32)', () => {
  it('CRC-32 of "abc" is 0x352441c2, of nothing 0', () => {
    expect(crc32(Buffer.from('abc'))).toBe(0x352441c2);
    expect(crc32(Buffer.alloc(0))).toBe(0);
    expect(crc32(Buffer.from('The quick brown fox jumps over the lazy dog'))).toBe(0x414fa339);
  });

  it('writes a zip that opens: local header signature, central directory count, contents and CRCs', () => {
    const zip = writeZip(
      [
        { name: 'README.txt', content: 'Olá CTT' },
        { name: '01-em-2-dias-morada/request.xml', content: '<a>1</a>' },
        { name: '01-em-2-dias-morada/response.xml', content: Buffer.from('<b>2</b>') },
      ],
      new Date('2026-12-18T10:30:00Z')
    );
    expect(zip.subarray(0, 4).toString('binary')).toBe('PK\x03\x04');
    const entries = readZip(zip);
    expect(entries.map((e) => e.name)).toEqual([
      'README.txt',
      '01-em-2-dias-morada/request.xml',
      '01-em-2-dias-morada/response.xml',
    ]);
    expect(entries[0].content.toString('utf8')).toBe('Olá CTT');
    expect(entries[2].content.toString('utf8')).toBe('<b>2</b>');
    for (const e of entries) {
      expect(e.method).toBe(0);
      // UTF-8 names (bit 11).
      expect(e.flags & 0x0800).toBe(0x0800);
      expect(e.crc).toBe(crc32(e.content));
    }
  });

  it('stamps the Lisbon wall time in DOS format', () => {
    const zip = writeZip([{ name: 'a.txt', content: 'x' }], new Date('2026-07-01T10:30:10Z'));
    const time = zip.readUInt16LE(10);
    const date = zip.readUInt16LE(12);
    // 11:30:10 WEST.
    expect(time >> 11).toBe(11);
    expect((time >> 5) & 0x3f).toBe(30);
    expect((time & 0x1f) * 2).toBe(10);
    expect((date >> 9) + 1980).toBe(2026);
    expect((date >> 5) & 0x0f).toBe(7);
    expect(date & 0x1f).toBe(1);
  });

  it('an empty archive is just the end record', () => {
    const zip = writeZip([]);
    expect(zip.length).toBe(22);
    expect(readZip(zip)).toEqual([]);
  });
});
