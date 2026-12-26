import { expect } from 'chai'
import { enabled, waitFor } from './browser-helpers.js'

export async function captureExport(selector, matches) {
  const original = URL.createObjectURL
  let blob
  URL.createObjectURL = function captureFile(file) {
    if (matches(file)) blob = file
    return original.call(this, file)
  }
  try {
    enabled(selector).click()
    await waitFor(() => expect(blob, 'exported browser file').to.be.an.instanceof(Blob))
    return blob
  } finally {
    URL.createObjectURL = original
  }
}

// Read the single worksheet from the real generated ZIP without adding a test package.
export async function worksheetRows(blob) {
  const data = await blob.arrayBuffer()
  const view = new DataView(data)
  let end = data.byteLength - 22
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end -= 1
  expect(end, 'ZIP end of central directory').to.be.at.least(0)
  const count = view.getUint16(end + 10, true)
  let pos = view.getUint32(end + 16, true)
  const decoder = new TextDecoder()
  const documents = {}
  for (let i = 0; i < count; i += 1) {
    expect(view.getUint32(pos, true)).to.equal(0x02014b50)
    const length = view.getUint16(pos + 28, true)
    const name = decoder.decode(new Uint8Array(data, pos + 46, length))
    if (name === 'xl/worksheets/sheet1.xml' || name === 'xl/sharedStrings.xml') {
      const method = view.getUint16(pos + 10, true)
      const size = view.getUint32(pos + 20, true)
      const local = view.getUint32(pos + 42, true)
      expect(view.getUint32(local, true)).to.equal(0x04034b50)
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true)
      const entry = blob.slice(start, start + size)
      expect([0, 8]).to.include(method)
      const xml = method === 0 ? await entry.text()
        : await new Response(entry.stream().pipeThrough(new DecompressionStream('deflate-raw'))).text()
      const doc = new DOMParser().parseFromString(xml, 'application/xml')
      expect(doc.querySelector('parsererror')).to.equal(null)
      documents[name] = doc
    }
    pos += 46 + length + view.getUint16(pos + 30, true) + view.getUint16(pos + 32, true)
  }
  const sheet = documents['xl/worksheets/sheet1.xml']
  expect(sheet, 'sheet in Excel file').to.be.an.instanceof(Document)
  const strings = [...(documents['xl/sharedStrings.xml']?.querySelectorAll('si') ?? [])]
  return [...sheet.querySelectorAll('row')].map(row => {
    const values = []
    for (const cell of row.querySelectorAll('c')) {
      const column = cell.getAttribute('r')?.match(/^[A-Z]+/)?.[0]
      expect(column, 'Excel coordinate').to.be.a('string')
      const index = [...column].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0) - 1
      while (values.length < index) values.push('')
      const value = cell.querySelector('is t, v')?.textContent ?? ''
      values[index] = cell.getAttribute('t') === 's' ? strings[Number(value)]?.textContent : value
    }
    return values
  })
}
