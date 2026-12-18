import { afterEach, describe, expect, it, vi } from 'vitest';
import { countdown, hexToBytes, shortAddress, toHex, xlm } from './format';

describe('shortAddress', () => {
  const key = 'GBWZ7KVO3WOCKT5UIC4TOXP32YWKAUGQ7X7ESVRWLII6SQ4J5FJZPPFI';

  it('keeps the head and the tail and drops the middle', () => {
    expect(shortAddress(key, 4)).toBe('GBWZ7...PPFI');
  });

  it('leaves short strings alone', () => {
    expect(shortAddress('GABC')).toBe('GABC');
    expect(shortAddress('')).toBe('');
  });
});

describe('toHex', () => {
  it('pads each byte to two characters', () => {
    expect(toHex(new Uint8Array([0, 15, 255]))).toBe('000fff');
  });

  it('returns an empty string for nothing', () => {
    expect(toHex(undefined)).toBe('');
  });
});

describe('xlm', () => {
  it('reads stroops as whole coins', () => {
    expect(xlm(25_0000000n)).toBe('25 XLM');
  });

  it('rounds to two decimals', () => {
    expect(xlm(12_345_678n)).toBe('1.23 XLM');
  });
});

describe('hexToBytes', () => {
  it('turns a 32 byte hex string into bytes', () => {
    const bytes = hexToBytes('ff'.repeat(32));
    expect(bytes).toHaveLength(32);
    expect(bytes[0]).toBe(255);
  });

  it('accepts a 0x prefix', () => {
    expect(hexToBytes(`0x${'ab'.repeat(32)}`)[1]).toBe(0xab);
  });

  it('refuses anything that is not 32 bytes of hex', () => {
    expect(() => hexToBytes('abcd')).toThrow(/32-byte/);
    expect(() => hexToBytes('zz'.repeat(32))).toThrow(/32-byte/);
  });
});

describe('countdown', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('counts days and hours for a distant deadline', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-18T12:00:00Z'));
    const now = Math.floor(Date.now() / 1000);
    expect(countdown(now + 3 * 86400 + 4 * 3600)).toBe('3d 4h');
  });

  it('counts hours and minutes inside a day', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-18T12:00:00Z'));
    const now = Math.floor(Date.now() / 1000);
    expect(countdown(now + 2 * 3600 + 90)).toBe('2h 1m');
  });

  it('says passed once the deadline is behind us', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-18T12:00:00Z'));
    const now = Math.floor(Date.now() / 1000);
    expect(countdown(now - 1)).toBe('passed');
    expect(countdown(now)).toBe('passed');
  });
});
