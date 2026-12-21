const { readFileSync } = require('node:fs')

function coverageBadge(summary) {
  const { covered, total, pct } = summary?.total?.lines ?? {}
  if (!Number.isSafeInteger(covered) || !Number.isSafeInteger(total)
    || total <= 0 || covered < 0 || covered > total
    || !Number.isFinite(pct) || pct < 0 || pct > 100) {
    throw new Error('Expected a non-empty Server API line coverage summary')
  }

  return {
    schemaVersion: 1,
    label: 'Server API coverage',
    message: `${pct}% lines`,
    color: 'brightgreen',
  }
}

if (require.main === module) {
  const summary = JSON.parse(readFileSync(process.argv[2], 'utf8'))
  console.log(`coverage_badge=${JSON.stringify(coverageBadge(summary))}`)
}

module.exports = { coverageBadge }
