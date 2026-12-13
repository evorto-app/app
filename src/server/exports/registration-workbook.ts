import { strToU8, zipSync } from 'fflate';

const xmlDeclaration =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const spreadsheetNamespace =
  'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const officeRelationshipNamespace =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageNamespace = 'http://schemas.openxmlformats.org/package/2006';

export const registrationWorkbookContentType =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const workbookParts = {
  '[Content_Types].xml': strToU8(
    `${xmlDeclaration}<Types xmlns="${packageNamespace}/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
    </Types>`,
  ),
  '_rels/.rels': strToU8(
    `${xmlDeclaration}<Relationships xmlns="${packageNamespace}/relationships">
      <Relationship Id="rId1" Type="${officeRelationshipNamespace}/officeDocument" Target="xl/workbook.xml"/>
    </Relationships>`,
  ),
  'xl/_rels/workbook.xml.rels': strToU8(
    `${xmlDeclaration}<Relationships xmlns="${packageNamespace}/relationships">
      <Relationship Id="rId1" Type="${officeRelationshipNamespace}/worksheet" Target="worksheets/sheet1.xml"/>
    </Relationships>`,
  ),
  'xl/workbook.xml': strToU8(
    `${xmlDeclaration}<workbook xmlns="${spreadsheetNamespace}" xmlns:r="${officeRelationshipNamespace}">
      <sheets><sheet name="Registrations" sheetId="1" r:id="rId1"/></sheets>
    </workbook>`,
  ),
};

const columnName = (index: number) => {
  let name = '';
  for (
    let column = index + 1;
    column > 0;
    column = Math.floor((column - 1) / 26)
  ) {
    name = String.fromCodePoint(65 + ((column - 1) % 26)) + name;
  }
  return name;
};

// Preserve XML-forbidden characters and carriage returns using ST_Xstring.
const escapedSpreadsheetCharacters =
  /(?![\t\n])[\p{Cc}\p{Cs}\u{FFFE}\u{FFFF}]/gu;
// A character encoded below also introduces a leading underscore.
const literalSpreadsheetEscapeStart = new RegExp(
  String.raw`_(?=x[\da-f]{4}(?:_|${escapedSpreadsheetCharacters.source}))`,
  'giu',
);

const escapeText = (value: string) =>
  value
    // Reserve SpreadsheetML's escape syntax for characters we encode.
    .replaceAll(literalSpreadsheetEscapeStart, '_x005F_')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll(escapedSpreadsheetCharacters, (character) => {
      const code = (character.codePointAt(0) ?? 0)
        .toString(16)
        .padStart(4, '0');
      return `_x${code.toUpperCase()}_`;
    });

export const encodeRegistrationWorkbook = (
  rows: readonly (readonly (number | string)[])[],
) => {
  const columns = Array.from({ length: rows[0]?.length ?? 0 }, (_, index) =>
    columnName(index),
  );
  const sheetRows = rows.map((row, index) => {
    const rowNumber = index + 1;
    const cells = row.map((value, column) => {
      const ref = `${columns[column]}${rowNumber}`;
      return typeof value === 'number'
        ? `<c r="${ref}" t="n"><v>${value}</v></c>`
        : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeText(value)}</t></is></c>`;
    });
    return `<row r="${rowNumber}">${cells.join('')}</row>`;
  });
  const worksheet = `${xmlDeclaration}<worksheet xmlns="${spreadsheetNamespace}"><sheetData>${sheetRows.join('')}</sheetData></worksheet>`;

  return zipSync({
    ...workbookParts,
    'xl/worksheets/sheet1.xml': strToU8(worksheet),
  });
};
