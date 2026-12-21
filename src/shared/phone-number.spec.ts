import { describe, expect, it } from '@effect/vitest';
import { Schema } from 'effect';

import {
  CanonicalPhoneNumber,
  isCanonicalPhoneNumber,
  isValidPhoneNumberInput,
  normalizePhoneNumber,
  phoneCallUrl,
  PhoneNumberInput,
  whatsAppUrl,
} from './phone-number';

describe('normalizePhoneNumber', () => {
  it('accepts common spellings of the same German number', () => {
    for (const spelling of [
      '+49 151 00000000',
      '+49-151-00000000',
      '+49 (151) 000 000 00',
      '+49/151/00000000',
      '0049 151 00000000',
      '+49 (0) 151 00000000',
      '+49 0151 00000000',
      '  +49 151 00000000  ',
      '+49.151.00000000',
    ]) {
      expect(normalizePhoneNumber(spelling)).toBe('+4915100000000');
    }
  });

  it.each([
    ['61', '412 000 000', '+61412000000'],
    ['353', '87 000 0000', '+353870000000'],
    ['358', '40 000 0000', '+358400000000'],
  ])('normalizes international spellings for +%s', (code, local, expected) => {
    for (const prefix of ['+', '00']) {
      for (const trunk of ['', '(0) ', '0']) {
        const input = `${prefix}${code} ${trunk}${local}`;
        expect(normalizePhoneNumber(input), input).toBe(expected);
      }
    }
    expect(isValidPhoneNumberInput(`0${local}`)).toBe(false);
  });

  it('removes invisible characters left by pasted contacts', () => {
    expect(normalizePhoneNumber('‪+49 151 00000000‬')).toBe('+4915100000000');
    expect(normalizePhoneNumber('‎+49\u{A0}151\u{200B}00000000')).toBe(
      '+4915100000000',
    );
    expect(normalizePhoneNumber('+49‑151–00000000')).toBe('+4915100000000');
  });

  it('keeps the significant Italian zero with or without parentheses', () => {
    for (const prefix of ['+', '00']) {
      expect(normalizePhoneNumber(`${prefix}39 06 00000000`)).toBe(
        '+390600000000',
      );
      expect(normalizePhoneNumber(`${prefix}39 (0)6 00000000`)).toBe(
        '+390600000000',
      );
    }
  });

  it('is idempotent', () => {
    for (const value of [
      '+49 (0) 151 00000000',
      '0039 06 00000000',
      '+447700900123',
      'not a number',
    ]) {
      const once = normalizePhoneNumber(value);
      expect(normalizePhoneNumber(once)).toBe(once);
    }
  });
});

describe('phone number validation', () => {
  it('accepts normalized international numbers', () => {
    for (const value of [
      '+447700900123',
      '+4915100000000',
      '+390600000000',
      '+1234567',
      '+123456789012345',
    ]) {
      expect(isCanonicalPhoneNumber(value)).toBe(true);
      expect(isValidPhoneNumberInput(value)).toBe(true);
    }
  });

  it('rejects national numbers, letters and out-of-range lengths', () => {
    for (const value of [
      '',
      '0151 00000000',
      '151 00000000',
      '+49 151 CALL ME',
      'abc',
      '+12345',
      '+1234567890123456',
      '+0447700900123',
      '+',
      '++447700900123',
      '+44 7700 900 123 ext 5',
    ]) {
      expect(isValidPhoneNumberInput(value)).toBe(false);
    }
  });

  it('only treats the normalized spelling as canonical', () => {
    expect(isCanonicalPhoneNumber('+44 7700 900123')).toBe(false);
    expect(isCanonicalPhoneNumber('0044 7700 900123')).toBe(false);
    expect(isCanonicalPhoneNumber('+4915100000000')).toBe(true);
    expect(isCanonicalPhoneNumber('+49015100000000')).toBe(false);
  });
});

describe('phone number schemas', () => {
  it('canonicalizes input and rejects values that stay invalid', () => {
    expect(Schema.decodeUnknownSync(PhoneNumberInput)('+44 7700 900 123')).toBe(
      '+447700900123',
    );
    expect(() =>
      Schema.decodeUnknownSync(PhoneNumberInput)('07700 900123'),
    ).toThrow();
  });

  it('only decodes canonical stored values', () => {
    expect(
      Schema.decodeUnknownSync(CanonicalPhoneNumber)('+447700900123'),
    ).toBe('+447700900123');
    expect(() =>
      Schema.decodeUnknownSync(CanonicalPhoneNumber)('+44 7700 900123'),
    ).toThrow();
  });
});

describe('phone number links', () => {
  it('keeps significant zeros and drops optional trunk prefixes in both links', () => {
    for (const [input, expected] of [
      ['+39 (0)6 00000000', '+390600000000'],
      ['0039 (0)6 00000000', '+390600000000'],
      ['+49 (0) 151 00000000', '+4915100000000'],
      ['0044 (0) 7700 900123', '+447700900123'],
    ] as const) {
      const number = Schema.decodeUnknownSync(PhoneNumberInput)(input);
      expect(number).toBe(expected);
      expect(phoneCallUrl(number)).toBe(`tel:${expected}`);
      expect(whatsAppUrl(number)).toBe(`https://wa.me/${expected.slice(1)}`);
    }
  });

  it('builds call and WhatsApp links from the canonical number', () => {
    expect(phoneCallUrl('+447700900123')).toBe('tel:+447700900123');
    expect(whatsAppUrl('+447700900123')).toBe('https://wa.me/447700900123');
  });
});
