import { createXlsx } from '@litejs/xlsx'
import { saveAs } from 'file-saver'

// Preserve literal escape sequences and line endings in Excel's ST_Xstring.
function escapeExcelText(value) {
  return typeof value === 'string'
    ? value.replace(/_(?=x[\da-f]{4}_)/gi, '_x005F_')
      // eslint-disable-next-line no-control-regex -- Encode XML control characters.
      .replace(/[\x00-\x08\x0B-\x0D\x0E-\x1F\uFFFE\uFFFF]/g, (character) => `_x${character.charCodeAt(0).toString(16).padStart(4, '0').toUpperCase()}_`)
    : value
}

// eslint-disable-next-line import/prefer-default-export -- Preserve the existing named API.
export async function exportSheetToXlsx(data, sheetName, fileName) {
  const blob = new Blob([await createXlsx({
    formulas: false,
    sheets: [{
      name: sheetName,
      freeze: { rows: 1, cols: 0 },
      data: data.map((row) => row.map(escapeExcelText)),
    }],
  })], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })

  saveAs(blob, fileName)
}
