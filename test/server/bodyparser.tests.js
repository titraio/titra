import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { getBuffer, getJson, getText } from '../../server/bodyparser.js'

function request(body, headers = {}) {
  const stream = Readable.from([Buffer.from(body)])
  stream.headers = headers
  return stream
}

describe('HTTP request bodies (server)', function () {
  it('decodes UTF-8 JSON and allows cached re-reads of the same stream', async function () {
    const req = request('{"name":"Österreich"}', { 'content-type': 'application/json; charset=utf-8' })
    assert.deepEqual(await getJson(req), { name: 'Österreich' })
    assert.equal(await getText(req), '{"name":"Österreich"}')
  })

  it('returns a Buffer without a declared charset', async function () {
    assert.deepEqual(await getBuffer(request('plain body')), Buffer.from('plain body'))
  })

  it('rejects invalid JSON and rejects a body larger than the requested limit', async function () {
    await assert.rejects(() => getJson(request('{invalid')), { message: 'Invalid JSON' })
    await assert.rejects(() => getText(request('large body'), { limit: 3 }), /entity too large/)
  })
})
