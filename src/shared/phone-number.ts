import { Schema, SchemaGetter } from 'effect';

// E.164: a plus sign, the country code, and at most 15 digits in total.
const phoneNumberPattern = /^\+[1-9]\d{6,14}$/;

/**
 * Countries that write national numbers with a leading 0 and never keep it
 * after the country code, so "+49 0151 …" is always meant as "+49 151 …".
 */
const trunkZeroAfterCountryCode = /^(\+(?:31|32|33|41|43|44|46|49))0+/;

/** Brings common spellings of an international number into `+491511234567`. */
export const normalizePhoneNumber = (value: string): string => {
  const compact = value
    .replaceAll('(0)', '')
    .replaceAll(/[\s\p{Cf}\p{Pd}()./]/gu, '');
  const international = compact.startsWith('00')
    ? `+${compact.slice(2)}`
    : compact;
  return international.replace(trunkZeroAfterCountryCode, '$1');
};

export const isCanonicalPhoneNumber = (value: string): boolean =>
  phoneNumberPattern.test(value) && value === normalizePhoneNumber(value);

export const isValidPhoneNumberInput = (value: string): boolean =>
  isCanonicalPhoneNumber(normalizePhoneNumber(value));

export const CanonicalPhoneNumber = Schema.String.check(
  Schema.makeFilter(isCanonicalPhoneNumber, {
    expected: 'a phone number in international format',
  }),
);

export const PhoneNumberInput = Schema.String.pipe(
  Schema.decodeTo(CanonicalPhoneNumber, {
    decode: SchemaGetter.transform(normalizePhoneNumber),
    encode: SchemaGetter.transform((value) => value),
  }),
);

export const phoneCallUrl = (phoneNumber: string): string =>
  `tel:${phoneNumber}`;

/** WhatsApp expects the international number without the plus sign. */
export const whatsAppUrl = (phoneNumber: string): string =>
  `https://wa.me/${phoneNumber.slice(1)}`;
