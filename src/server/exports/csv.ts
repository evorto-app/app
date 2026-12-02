const UTF8_BOM = '﻿';
const LINE_BREAK = '\r\n';
const FORMULA_TRIGGER_CHARACTERS = new Set([
  '\t',
  '\n',
  '\r',
  '+',
  '-',
  '－',
  '=',
  '@',
  '＠',
  '＋',
  '＝',
]);

/**
 * Neutralises spreadsheet formula injection: a cell that starts with a formula
 * trigger character gets a leading apostrophe so Excel and friends show it as
 * text instead of evaluating it.
 */
export const guardCsvCell = (cell: string): string =>
  cell.length > 0 && FORMULA_TRIGGER_CHARACTERS.has(cell.charAt(0))
    ? `'${cell}`
    : cell;

const quoteCsvCell = (cell: string): string =>
  /["\n\r,;\t]/u.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;

/**
 * The optional separator directive tells spreadsheet applications to use commas
 * even when the system's list separator differs.
 */
export const encodeCsv = (
  rows: readonly (readonly string[])[],
  { declareSeparator = false } = {},
): string =>
  UTF8_BOM +
  (declareSeparator ? `sep=,${LINE_BREAK}` : '') +
  rows
    .map(
      (row) =>
        row.map((cell) => quoteCsvCell(guardCsvCell(cell))).join(',') +
        LINE_BREAK,
    )
    .join('');
