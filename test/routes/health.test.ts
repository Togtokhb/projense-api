import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, signIn } from '../helper'

test('health route reports service status', async (t) => {
  const app = await build(t)

  const res = await app.inject({ url: '/api/health' })

  assert.strictEqual(res.statusCode, 200)
  const body = JSON.parse(res.payload)
  assert.strictEqual(body.status, 'ok')
  assert.strictEqual(body.db, 'up')
  assert.ok(typeof body.uptime === 'number')
})

test('boot fails when the database is unreachable', async (t) => {
  await assert.rejects(() => build(t, { MONGODB_URI: 'mongodb://127.0.0.1:1/projense_unreachable' }))
})

test('a malformed identifier is reported as not found, not as a server error', async (t) => {
  const app = await build(t)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })

  // A cast error would come back as a 500 carrying the internal model and
  // field names, and would answer differently from every other endpoint.
  for (const url of [
    '/integrations/not-an-id/sync',
    '/integrations/not-an-id',
    '/projects/not-an-id',
    '/projects/not-an-id/health',
    '/llms/not-an-id'
  ]) {
    const res = await app.inject({ url, method: url.endsWith('/sync') ? 'POST' : 'GET', headers: admin.headers })
    assert.strictEqual(res.statusCode, 404, url)
  }
})
