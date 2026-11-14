import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase, signIn } from '../../helper'

async function setup (t: any) {
  const app = await build(t)
  await resetDatabase(app)
  const viewer = await signIn(app, { org: 'Alpha', role: 'viewer' })
  return { app, viewer }
}

async function create (app: any, headers: Record<string, string>, body: Record<string, unknown> = { name: 'Claude Desktop' }) {
  return app.inject({ method: 'POST', url: '/api/mcp-tokens', headers, payload: body })
}

test('a token is shown once, and only its hash is kept', async (t) => {
  const { app, viewer } = await setup(t)

  const res = await create(app, viewer.headers)

  assert.strictEqual(res.statusCode, 201)
  const created = res.json()
  assert.match(created.token, /^pjs_mcp_[A-Za-z0-9_-]{43}$/)
  assert.strictEqual(created.tokenHint, created.token.slice(-4))

  const stored = await app.models.McpToken.findById(created.id).lean()
  assert.ok(!JSON.stringify(stored).includes(created.token))

  const listed = await app.inject({ method: 'GET', url: '/api/mcp-tokens', headers: viewer.headers })
  assert.strictEqual(listed.json().total, 1)
  assert.ok(!listed.body.includes(created.token))
})

test('a token lasts ninety days unless asked otherwise, and only for a lifetime offered', async (t) => {
  const { app, viewer } = await setup(t)
  const day = 86_400_000

  const standard = (await create(app, viewer.headers)).json()
  const long = (await create(app, viewer.headers, { name: 'CI', expiresInDays: 365 })).json()
  const odd = await create(app, viewer.headers, { name: 'Odd', expiresInDays: 7 })

  assert.ok(Math.abs(Date.parse(standard.expiresAt) - Date.now() - 90 * day) < 60_000)
  assert.ok(Math.abs(Date.parse(long.expiresAt) - Date.now() - 365 * day) < 60_000)
  assert.strictEqual(odd.statusCode, 400)
})

test('nobody sees or revokes another person\'s token, an administrator included', async (t) => {
  const { app, viewer } = await setup(t)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })
  const created = (await create(app, viewer.headers)).json()

  const listed = await app.inject({ method: 'GET', url: '/api/mcp-tokens', headers: admin.headers })
  const revoked = await app.inject({ method: 'DELETE', url: `/api/mcp-tokens/${created.id}`, headers: admin.headers })

  assert.strictEqual(listed.json().total, 0)
  assert.strictEqual(revoked.statusCode, 404)
  assert.ok(await app.models.McpToken.exists({ _id: created.id }))
})

test('revoking removes the token and names it in the audit log', async (t) => {
  const { app, viewer } = await setup(t)
  const created = (await create(app, viewer.headers)).json()

  const res = await app.inject({ method: 'DELETE', url: `/api/mcp-tokens/${created.id}`, headers: viewer.headers })
  await app.auditSettled()

  assert.strictEqual(res.statusCode, 200)
  assert.strictEqual(await app.models.McpToken.exists({ _id: created.id }), null)

  const entries = await app.models.AuditLog.find({}).sort({ at: 1 }).lean()
  assert.deepStrictEqual(entries.map((entry: any) => entry.action), ['mcp_token.created', 'mcp_token.revoked'])
  assert.strictEqual(entries[1].resource.name, 'Claude Desktop')
  // The credential itself never reaches the log.
  assert.ok(!JSON.stringify(entries).includes(created.token))
})
