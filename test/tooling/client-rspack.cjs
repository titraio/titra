const path = require('node:path')
const { isClientSource } = require('./client-coverage-scope.cjs')

const appRoot = path.resolve(__dirname, '../..')

module.exports = (config) => ({
  ...config,
  module: {
    ...config.module,
    rules: [{
      test: resource => isClientSource(path.relative(appRoot, resource)),
      enforce: 'pre',
      use: [path.resolve(__dirname, 'coverage-loader.cjs')],
    }, ...config.module.rules],
  },
})
