import './detailprint.css'

function append(parent, tag, value) {
  const element = document.createElement(tag)
  if (value !== undefined) element.textContent = value
  parent.append(element)
  return element
}

export default function printTimeReport({
  title, dates, total, columns, rows,
}) {
  const report = document.createElement('section')
  report.id = 'titra-print-report'
  const heading = append(report, 'header')
  append(heading, 'h1', title)
  append(heading, 'p', dates)
  append(heading, 'p', total)

  const table = append(report, 'table')
  const header = append(append(table, 'thead'), 'tr')
  columns.forEach((column) => {
    append(header, 'th', column).scope = 'col'
  })
  const body = append(table, 'tbody')
  rows.forEach((values) => {
    const row = append(body, 'tr')
    values.forEach((value) => append(row, 'td', value))
  })

  const cleanup = () => {
    window.removeEventListener('afterprint', cleanup)
    if (!report.isConnected) return
    report.remove()
    document.body.classList.remove('titra-printing-report')
  }
  window.addEventListener('afterprint', cleanup)
  document.body.append(report)
  document.body.classList.add('titra-printing-report')
  try {
    window.print()
  } catch (error) {
    cleanup()
    throw error
  }
  return cleanup
}
