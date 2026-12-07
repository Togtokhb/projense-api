import { test } from 'node:test'
import * as assert from 'node:assert'
import { build } from '../helper'

test('root route describes the service', async (t) => {
  // Asked for explicitly: the default is off, and a local .env turns it on,
  // so without this the test passes on a developer machine and fails in CI.
  const app = await build(t, { DOCS_ENABLED: 'true' })

  const res = await app.inject({ url: '/api/' })

  assert.strictEqual(res.statusCode, 200)
  const body = JSON.parse(res.payload)
  assert.strictEqual(body.name, 'Projense')
  assert.ok(typeof body.version === 'string' && body.version.length > 0)
  assert.strictEqual(body.docs, '/api/docs')

  // The link has to lead somewhere: it once pointed at a path nothing served.
  const docs = await app.inject({ url: body.docs })
  assert.ok(docs.statusCode < 400, `${body.docs} answered ${docs.statusCode}`)
})
