const { execFileSync } = require('node:child_process')
const { readFileSync } = require('node:fs')
const { isDeepStrictEqual } = require('node:util')

const before = execFileSync('git', ['show', `${process.argv[2]}:package.json`], { encoding: 'utf8' })
const after = readFileSync('package.json', 'utf8')
const metadata = contents => JSON.parse(contents).apidoc ?? null

console.log(!isDeepStrictEqual(metadata(before), metadata(after)))
