import assert from 'node:assert/strict'
import { parseCspAllowedOrigins, applyCspAllowedOrigins } from '../../imports/utils/csp.js'

describe('Additional CSP origins', function () {
  it('leaves the default policy unchanged for an empty setting', function () {
    assert.deepEqual(parseCspAllowedOrigins(' \n\t'), [])
    applyCspAllowedOrigins('', {})
  })

  it('normalizes and deduplicates per-directive HTTPS host sources', function () {
    const value = 'WWW.EXAMPLE.TEST\r\nscript https://www.example.test/\nimage https://*.images.example.test\nconnect api.example.test:8443'
    assert.deepEqual(parseCspAllowedOrigins(value), [
      { type: 'script', origin: 'https://www.example.test' },
      { type: 'image', origin: 'https://*.images.example.test' },
      { type: 'connect', origin: 'https://api.example.test:8443' },
    ])
    const applied = []
    applyCspAllowedOrigins(value, {
      allowScriptOrigin: origin => applied.push(['script', origin]),
      allowImageOrigin: origin => applied.push(['image', origin]),
      allowConnectOrigin: origin => applied.push(['connect', origin]),
    })
    assert.deepEqual(applied, [
      ['script', 'https://www.example.test'],
      ['image', 'https://*.images.example.test'],
      ['connect', 'https://api.example.test:8443'],
    ])
  })

  it('rejects invalid sources before applying any policy changes', function () {
    const invalid = [
      true, null, 123, '*', 'script https:', 'http://example.test', 'script https://*.example.test',
      'image https://*', 'connect https://*.test', 'script https://example.test/path',
      'script https://example.test:0', 'script https://example.test:65536',
      'script https://example.test?query=value', 'script https://example.test#fragment',
      'frame https://example.test', 'script https://example.test; img-src *',
      'script data:', "script 'unsafe-inline'", 'script https://example.test@other.test',
    ]
    for (const value of invalid) assert.throws(() => parseCspAllowedOrigins(value))
    const applied = []
    assert.throws(() => applyCspAllowedOrigins('https://good.example.test\nframe https://bad.example.test', {
      allowScriptOrigin: origin => applied.push(origin),
    }))
    assert.deepEqual(applied, [])
    assert.throws(() => parseCspAllowedOrigins('x'.repeat(10001)))
  })
})
