import { strFromU8, unzipSync } from 'fflate';
import { Window } from 'happy-dom';

const worksheetPath = 'xl/worksheets/sheet1.xml';

/** Inspects the cell types in a generated XLSX without a spreadsheet app. */
export const readRegistrationWorkbook = (bytes: Uint8Array) => {
  const entries = unzipSync(bytes);
  const worksheet = entries[worksheetPath];
  if (
    !worksheet ||
    Object.keys(entries).filter((name) =>
      /^xl\/worksheets\/[^/]+\.xml$/u.test(name),
    ).length !== 1
  ) {
    throw new Error(
      'Expected exactly one worksheet in the registration workbook',
    );
  }

  const window = new Window();
  try {
    const document = new window.DOMParser().parseFromString(
      strFromU8(worksheet),
      'application/xml',
    );
    if (document.querySelector('f')) {
      throw new Error('Unexpected formula cell in the registration workbook');
    }

    return Array.from(
      document.querySelectorAll('worksheet > sheetData > row'),
      (row) =>
        Array.from(row.querySelectorAll(':scope > c'), (cell) => {
          const type = cell.getAttribute('t');
          if (type === 'inlineStr') {
            const text = cell.querySelector(':scope > is > t')?.textContent;
            if (text !== null && text !== undefined) return text;
          } else if (type === 'n') {
            const value = cell.querySelector(':scope > v')?.textContent?.trim();
            if (value && Number.isFinite(Number(value))) return Number(value);
          }
          throw new Error(
            `Unexpected registration workbook cell: ${cell.getAttribute('r')}`,
          );
        }),
    );
  } finally {
    window.close();
  }
};
