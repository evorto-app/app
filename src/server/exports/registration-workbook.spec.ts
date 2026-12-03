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

  it('escapes spreadsheet control characters and preserves literal escape markers', () => {
    const workbook = encodeRegistrationWorkbook([['_x000D_', 'left\rright']]);

    expect(readRegistrationWorkbook(workbook)).toEqual([
      ['_x005F_x000D_', 'left_x000D_right'],
    ]);
  });
});
