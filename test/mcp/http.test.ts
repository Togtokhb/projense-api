import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase, signIn } from '../helper'

/** What a Streamable HTTP client sends with every message. */
const PROTOCOL_HEADERS = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream'
}

async function setup (t: any) {
  const app = await build(t)
  await resetDatabase(app)
  const viewer = await signIn(app, { org: 'Alpha', role: 'viewer' })
  await app.models.Project.create({ orgId: viewer.organization._id, name: '112 System' })

  const created = await app.inject({
    method: 'POST',
    url: '/api/mcp-tokens',
    headers: viewer.headers,
    payload: { name: 'Claude' }
  })
  const token: string = created.json().token

  const rpc = (body: Record<string, unknown>, headers: Record<string, string> = { authorization: `Bearer ${token}` }) =>
    app.inject({
      method: 'POST',
      url: '/api/mcp',
      headers: { ...PROTOCOL_HEADERS, ...headers },
      payload: { jsonrpc: '2.0', id: 1, ...body }
    })

  return { app, viewer, token, rpc }
}

const LIST_TOOLS = { method: 'tools/list', params: {} }

test('a client with a token initializes, lists the tools and calls one', async (t) => {
  const { rpc } = await setup(t)

  const init = await rpc({
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } }
  })
  assert.strictEqual(init.statusCode, 200)
  assert.strictEqual(init.json().result.serverInfo.name, 'projense')
  assert.match(init.json().result.instructions, /Projense measures/)

  const tools = await rpc(LIST_TOOLS)
  assert.ok(tools.json().result.tools.some((tool: any) => tool.name === 'list_projects'))

  const called = await rpc({ method: 'tools/call', params: { name: 'list_projects', arguments: {} } })
  const projects = JSON.parse(called.json().result.content[0].text)
  assert.deepStrictEqual(projects.map((project: any) => project.name), ['112 System'])
})

test('using a token marks when it was last used', async (t) => {
  const { app, rpc } = await setup(t)

  await rpc(LIST_TOOLS)

  const stored = await app.models.McpToken.findOne({})
  assert.ok(stored.lastUsedAt instanceof Date)
})

test('without a valid token the server says how to authenticate and nothing else', async (t) => {
  const { app, viewer, rpc } = await setup(t)
  const sessionCookie = `projense_session=${viewer.token}`

  const attempts = [
    await rpc(LIST_TOOLS, {}),
    await rpc(LIST_TOOLS, { authorization: 'Bearer pjs_mcp_not-a-real-token' }),
    // A session is not an MCP token, in a header or in a cookie: a page in
    // somebody's browser must not be able to reach this on their behalf.
    await rpc(LIST_TOOLS, { authorization: `Bearer ${viewer.token}` }),
    await app.inject({
      method: 'POST',
      url: '/api/mcp',
      headers: { ...PROTOCOL_HEADERS, cookie: sessionCookie },
      payload: { jsonrpc: '2.0', id: 1, ...LIST_TOOLS }
    })
  ]

  for (const res of attempts) {
    assert.strictEqual(res.statusCode, 401)
    assert.match(res.headers['www-authenticate'] as string, /^Bearer/)
  }
})

test('a token stops working when it expires, is revoked, or its owner loses access', async (t) => {
  const { app, viewer, token, rpc } = await setup(t)
  const stored = await app.models.McpToken.findOne({})

  const cases: [string, () => Promise<unknown>, () => Promise<unknown>][] = [
    ['expired',
      () => app.models.McpToken.updateOne({ _id: stored._id }, { expiresAt: new Date(Date.now() - 1000) }),
      () => app.models.McpToken.updateOne({ _id: stored._id }, { expiresAt: new Date(Date.now() + 86_400_000) })],
    ['owner disabled',
      () => app.models.User.updateOne({ _id: viewer.user._id }, { status: 'disabled' }),
      () => app.models.User.updateOne({ _id: viewer.user._id }, { status: 'active' })],
    ['password changed after it was issued',
      () => app.models.User.updateOne({ _id: viewer.user._id }, { passwordChangedAt: new Date(stored.createdAt.getTime() + 1) }),
      () => app.models.User.updateOne({ _id: viewer.user._id }, { $unset: { passwordChangedAt: 1 } })]
  ]

  for (const [label, apply, undo] of cases) {
    await apply()
    assert.strictEqual((await rpc(LIST_TOOLS)).statusCode, 401, label)
    await undo()
    assert.strictEqual((await rpc(LIST_TOOLS)).statusCode, 200, `${label}, undone`)
  }

  await app.inject({ method: 'DELETE', url: `/api/mcp-tokens/${stored._id}`, headers: viewer.headers })
  assert.strictEqual((await rpc(LIST_TOOLS, { authorization: `Bearer ${token}` })).statusCode, 401, 'revoked')
})

test('a password changed before the token was made leaves it working', async (t) => {
  const { app, viewer, rpc } = await setup(t)
  await app.models.User.updateOne({ _id: viewer.user._id }, { passwordChangedAt: new Date(Date.now() - 60_000) })

  assert.strictEqual((await rpc(LIST_TOOLS)).statusCode, 200)
})

test('the protocol\'s posts are not written to the audit log', async (t) => {
  const { app, rpc } = await setup(t)
  await app.auditSettled()
  const before = await app.models.AuditLog.countDocuments()

  await rpc(LIST_TOOLS)
  await app.auditSettled()

  assert.strictEqual(await app.models.AuditLog.countDocuments(), before)
})

test('there is no stream to open and no session to end', async (t) => {
  const { app, token } = await setup(t)

  for (const method of ['GET', 'DELETE'] as const) {
    const res = await app.inject({ method, url: '/api/mcp', headers: { authorization: `Bearer ${token}` } })
    assert.strictEqual(res.statusCode, 405, method)
    assert.strictEqual(res.headers.allow, 'POST')
  }
})
