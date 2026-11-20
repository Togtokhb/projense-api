import { test } from 'node:test'
import * as assert from 'node:assert'
import { AIMessage } from '@langchain/core/messages'
import { build, connectLlm, resetDatabase, signIn } from '../../helper'
import { setChatModelFactory } from '../../../src/modules/llms/resolve'

/**
 * A stand-in for a provider: `accepts` decides whether the key is treated as
 * valid, which is how the verification step is exercised without a network
 * call or a real key.
 */
function stubProvider (t: any, accepts = true) {
  const calls: { provider: string; model: string; apiKey: string }[] = []

  setChatModelFactory((request) => {
    calls.push(request)
    return {
      invoke: async () => {
        if (!accepts) throw new Error('401 invalid api key')
        return new AIMessage({ content: 'pong' })
      }
    } as never
  })

  t.after(() => setChatModelFactory(undefined))
  return calls
}

async function setup (t: any) {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })
  return { app, admin }
}

const CLAUDE = { provider: 'claude', model: 'claude-sonnet-5', apiKey: 'sk-ant-api03-secret-value-4f2a' }

test('a connection is stored with the end of its key, never the key itself', async (t) => {
  const { app, admin } = await setup(t)
  stubProvider(t)

  const res = await app.inject({ url: '/api/llms', method: 'POST', headers: admin.headers, payload: CLAUDE })

  assert.strictEqual(res.statusCode, 201)
  const body = JSON.parse(res.payload)
  assert.strictEqual(body.provider, 'claude')
  assert.strictEqual(body.label, 'Anthropic Claude')
  assert.strictEqual(body.model, 'claude-sonnet-5')
  // Every key from a provider starts the same way, so the end is the part that
  // identifies which one is installed.
  assert.strictEqual(body.credentialHint, '…4f2a')
  assert.ok(body.lastTestedAt)

  assert.ok(!res.payload.includes('sk-ant-api03-secret-value-4f2a'))

  const stored = await app.models.Llm.findById(body.id).select('+credentials')
  assert.ok(!JSON.stringify(stored?.credentials).includes('secret-value'))
  assert.ok(stored?.credentials.authTag)
})

test('a key the provider rejects is never stored', async (t) => {
  const { app, admin } = await setup(t)
  stubProvider(t, false)

  const res = await app.inject({ url: '/api/llms', method: 'POST', headers: admin.headers, payload: CLAUDE })

  // Discovering a mistyped key when a report is due is discovering it when
  // nobody is watching.
  assert.strictEqual(res.statusCode, 400)
  assert.match(JSON.parse(res.payload).message, /rejected these details/)
  assert.strictEqual(await app.models.Llm.countDocuments(), 0)
})

test('the key is proven against the model it will be used with', async (t) => {
  const { app, admin } = await setup(t)
  const calls = stubProvider(t)

  await app.inject({
    url: '/api/llms',
    method: 'POST',
    headers: admin.headers,
    payload: { ...CLAUDE, model: 'claude-opus-5' }
  })

  assert.deepStrictEqual(calls, [{
    provider: 'claude',
    model: 'claude-opus-5',
    apiKey: 'sk-ant-api03-secret-value-4f2a'
  }])
})

test('a connection must name its model', async (t) => {
  const { app, admin } = await setup(t)
  stubProvider(t)

  const res = await app.inject({
    url: '/api/llms',
    method: 'POST',
    headers: admin.headers,
    payload: { provider: 'claude', apiKey: CLAUDE.apiKey }
  })

  assert.strictEqual(res.statusCode, 400)
  assert.strictEqual(await app.models.Llm.countDocuments(), 0)
})

test('the same provider and model cannot be connected twice', async (t) => {
  const { app, admin } = await setup(t)
  stubProvider(t)

  await app.inject({ url: '/api/llms', method: 'POST', headers: admin.headers, payload: CLAUDE })
  const again = await app.inject({ url: '/api/llms', method: 'POST', headers: admin.headers, payload: CLAUDE })

  assert.strictEqual(again.statusCode, 409)

  // A different model is a different connection.
  const other = await app.inject({
    url: '/api/llms',
    method: 'POST',
    headers: admin.headers,
    payload: { ...CLAUDE, model: 'claude-opus-5' }
  })
  assert.strictEqual(other.statusCode, 201)
})

test('rotating a key proves the new one first', async (t) => {
  const { app, admin } = await setup(t)
  stubProvider(t)
  const created = await app.inject({ url: '/api/llms', method: 'POST', headers: admin.headers, payload: CLAUDE })
  const { id } = JSON.parse(created.payload)

  setChatModelFactory(() => ({
    invoke: async () => { throw new Error('401 invalid api key') }
  }) as never)

  const rejected = await app.inject({
    url: `/api/llms/${id}`,
    method: 'PATCH',
    headers: admin.headers,
    payload: { apiKey: 'sk-ant-api03-wrong-key-9999' }
  })
  assert.strictEqual(rejected.statusCode, 400)

  // The old key is untouched.
  assert.strictEqual((await app.models.Llm.findById(id))?.credentialHint, '…4f2a')

  stubProvider(t)
  const accepted = await app.inject({
    url: `/api/llms/${id}`,
    method: 'PATCH',
    headers: admin.headers,
    payload: { apiKey: 'sk-ant-api03-new-key-8ab1' }
  })
  assert.strictEqual(JSON.parse(accepted.payload).credentialHint, '…8ab1')
})

test('a connection in use cannot be removed without naming what breaks', async (t) => {
  const { app, admin } = await setup(t)
  stubProvider(t)
  const created = await app.inject({ url: '/api/llms', method: 'POST', headers: admin.headers, payload: CLAUDE })
  const { id } = JSON.parse(created.payload)

  await app.inject({
    url: '/api/projects',
    method: 'POST',
    headers: admin.headers,
    payload: { name: 'Mobile Banking', llmId: id }
  })

  const refused = await app.inject({ url: `/api/llms/${id}`, method: 'DELETE', headers: admin.headers })
  assert.strictEqual(refused.statusCode, 409)
  assert.match(JSON.parse(refused.payload).message, /1 project/)

  const listed = await app.inject({ url: '/api/llms', headers: admin.headers })
  assert.strictEqual(JSON.parse(listed.payload).items[0].usedByProjects, 1)
})

test('a connection nothing uses can be removed', async (t) => {
  const { app, admin } = await setup(t)
  stubProvider(t)
  const created = await app.inject({ url: '/api/llms', method: 'POST', headers: admin.headers, payload: CLAUDE })
  const { id } = JSON.parse(created.payload)

  const res = await app.inject({ url: `/api/llms/${id}`, method: 'DELETE', headers: admin.headers })

  assert.strictEqual(res.statusCode, 200)
  assert.strictEqual(await app.models.Llm.countDocuments(), 0)
})

test('testing reports a key that has stopped working as a result, not an error', async (t) => {
  const { app, admin } = await setup(t)
  stubProvider(t)
  const created = await app.inject({ url: '/api/llms', method: 'POST', headers: admin.headers, payload: CLAUDE })
  const { id } = JSON.parse(created.payload)

  setChatModelFactory(() => ({
    invoke: async () => { throw new Error('401 revoked') }
  }) as never)

  const res = await app.inject({ url: `/api/llms/${id}/test`, method: 'POST', headers: admin.headers })

  assert.strictEqual(res.statusCode, 200)
  assert.strictEqual(JSON.parse(res.payload).ok, false)
  assert.match((await app.models.Llm.findById(id))!.lastError!.message, /revoked/)
})

test('the catalog lists what can be connected', async (t) => {
  const { app, admin } = await setup(t)

  const res = await app.inject({ url: '/api/llms/catalog', headers: admin.headers })

  const providers = JSON.parse(res.payload).items
  assert.deepStrictEqual(providers.map((entry: any) => entry.provider).sort(), ['claude', 'openai'])
  assert.ok(providers.every((entry: any) => entry.defaultModel))
  assert.ok(providers.every((entry: any) => !('suggestedModels' in entry)))
})

test('only an administrator may connect, rotate or remove a model', async (t) => {
  const { app, admin } = await setup(t)
  stubProvider(t)
  const created = await app.inject({ url: '/api/llms', method: 'POST', headers: admin.headers, payload: CLAUDE })
  const { id } = JSON.parse(created.payload)
  const manager = await signIn(app, { org: 'Alpha', role: 'manager' })

  // A key opens an account that costs money.
  for (const call of [
    app.inject({ url: '/api/llms', method: 'POST', headers: manager.headers, payload: CLAUDE }),
    app.inject({ url: `/api/llms/${id}`, method: 'PATCH', headers: manager.headers, payload: { status: 'disabled' } }),
    app.inject({ url: `/api/llms/${id}`, method: 'DELETE', headers: manager.headers }),
    app.inject({ url: `/api/llms/${id}/test`, method: 'POST', headers: manager.headers })
  ]) {
    assert.strictEqual((await call).statusCode, 403)
  }

  // Reading is open, and choosing one for a project is the manager's call.
  assert.strictEqual((await app.inject({ url: '/api/llms', headers: manager.headers })).statusCode, 200)
})

test('another organization can neither see nor use the connection', async (t) => {
  const { app, admin } = await setup(t)
  stubProvider(t)
  const created = await app.inject({ url: '/api/llms', method: 'POST', headers: admin.headers, payload: CLAUDE })
  const { id } = JSON.parse(created.payload)

  const outsider = await signIn(app, { org: 'Beta', role: 'admin' })

  assert.strictEqual(JSON.parse((await app.inject({ url: '/api/llms', headers: outsider.headers })).payload).total, 0)
  assert.strictEqual((await app.inject({ url: `/api/llms/${id}`, headers: outsider.headers })).statusCode, 404)

  // And a project of theirs cannot be pointed at it, which would spend our
  // organization's budget.
  const stolen = await app.inject({
    url: '/api/projects',
    method: 'POST',
    headers: outsider.headers,
    payload: { name: 'Beta project', llmId: id }
  })
  assert.strictEqual(stolen.statusCode, 400)
})

test('a disabled connection is refused when a summary is asked for', async (t) => {
  const { app, admin } = await setup(t)
  const llm = await connectLlm(app, admin.organization._id)
  await app.models.Llm.updateOne({ _id: llm._id }, { status: 'disabled' })

  const project = await app.inject({
    url: '/api/projects',
    method: 'POST',
    headers: admin.headers,
    payload: { name: 'Paused', llmId: llm._id.toHexString() }
  })

  const res = await app.inject({
    url: `/api/projects/${JSON.parse(project.payload).id}/ai-summary/generate`,
    method: 'POST',
    headers: admin.headers,
    payload: {}
  })

  assert.strictEqual(res.statusCode, 503)
  assert.match(JSON.parse(res.payload).message, /disabled/)
})

test('the refusal counts every project, not the few it looked at', async (t) => {
  const { app, admin } = await setup(t)
  stubProvider(t)
  const created = await app.inject({ url: '/api/llms', method: 'POST', headers: admin.headers, payload: CLAUDE })
  const { id } = JSON.parse(created.payload)

  for (let n = 0; n < 7; n++) {
    await app.inject({
      url: '/api/projects',
      method: 'POST',
      headers: admin.headers,
      payload: { name: `Төсөл ${n}`, llmId: id }
    })
  }

  const refused = await app.inject({ url: `/api/llms/${id}`, method: 'DELETE', headers: admin.headers })

  // Seven, not the five a capped lookup would have counted. An administrator
  // who detaches what the message names and tries again has to reach the end.
  assert.strictEqual(refused.statusCode, 409)
  assert.match(JSON.parse(refused.payload).message, /Still used by 7 project/)
})
