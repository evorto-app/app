import { describe, expect, it } from '@effect/vitest';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

import { encodeRegistrationWorkbook } from './registration-workbook';
import { readRegistrationWorkbook } from './registration-workbook.test-utils';

describe('encodeRegistrationWorkbook', () => {
  it('lets the workbook inspector detect formula elements', () => {
    const parts = unzipSync(encodeRegistrationWorkbook([['Name']]));
    const sheet = 'xl/worksheets/sheet1.xml';
    parts[sheet] = strToU8(strFromU8(parts[sheet]).replace('</c>', '<f/></c>'));

    expect(() => readRegistrationWorkbook(zipSync(parts))).toThrow(
      'Unexpected formula cell',
    );
  });

  it('stores literal text, including formula-like values, and numeric counts', () => {
    const rows = [
      ['Name', 'Label', 'Answer', 'Guests'],
      ['00123', '+ & <custom>', '=1+1', 0],
      ['Élodie', '  spaced  ', 'first\nsecond', 2],
    ];

    expect(readRegistrationWorkbook(encodeRegistrationWorkbook(rows))).toEqual(
      rows,
    );
  });

  it('writes two-letter cell references after column Z', () => {
    const row = Array.from({ length: 35 }, (_, index) => index);
    const parts = unzipSync(encodeRegistrationWorkbook([row]));
    const worksheet = strFromU8(parts['xl/worksheets/sheet1.xml']);

    expect(worksheet).toContain('<c r="Z1" t="n"><v>25</v></c>');
    expect(worksheet).toContain('<c r="AA1" t="n"><v>26</v></c>');
    expect(worksheet).toContain('<c r="AI1" t="n"><v>34</v></c>');
  });

  it('escapes spreadsheet control characters and preserves literal escape markers', () => {
    const values = ['_x000D_', 'left\rright', '_x0041\r', '_x0041\n'];
    const workbook = encodeRegistrationWorkbook([values]);
    const [encoded] = readRegistrationWorkbook(workbook);

    expect(encoded).toEqual([
      '_x005F_x000D_',
      'left_x000D_right',
      '_x005F_x0041_x000D_',
      '_x0041\n',
    ]);
    expect(
      encoded.map((cell) =>
        String(cell).replaceAll(/_x([\da-f]{4})_/giu, (_, hex: string) =>
          String.fromCodePoint(Number.parseInt(hex, 16)),
        ),
      ),
    ).toEqual(values);
  });
});
