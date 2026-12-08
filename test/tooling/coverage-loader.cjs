const path = require('node:path')
const { createInstrumenter } = require('istanbul-lib-instrument')

module.exports = function instrument(source, inputSourceMap) {
  const relativePath = path.relative(this.rootContext, this.resourcePath).split(path.sep).join('/')
  const instrumenter = createInstrumenter({ esModules: true, produceSourceMap: true })
  const code = instrumenter.instrumentSync(source, relativePath, inputSourceMap)
  this.callback(null, code, instrumenter.lastSourceMap())
}
