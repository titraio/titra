import { writeFileSync } from 'node:fs'

after(function () {
  const output = process.env.TITRA_COVERAGE_RAW
  if (output) {
    if (!globalThis.__coverage__) throw new Error('No instrumented server modules were loaded')
    writeFileSync(output, JSON.stringify(globalThis.__coverage__))
  }
})
