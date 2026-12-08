const path = require('node:path')

const roots = [
  'imports/api/*/server/**/*.js',
  'imports/api/statistics/methods.js',
  'server/APIroutes.js',
  'server/bodyparser.js',
]

function isServerApiSource(filename) {
  const relative = filename.split(path.sep).join('/')
  if (/\.(?:test|spec)s?\.js$/.test(relative)) return false
  return /^(imports\/api\/[^/]+\/server\/.+\.js|imports\/api\/statistics\/methods\.js|server\/(APIroutes|bodyparser)\.js)$/.test(relative)
}

module.exports = { roots, isServerApiSource }
