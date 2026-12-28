import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, connectLlm, resetDatabase, signIn } from '../../helper'
import { setChatModelFactory } from '../../../src/modules/llms/resolve'
import { ScriptedChatModel } from './fake-model'
import { DEFAULT_LANGUAGE } from '../../../src/shared/language'

async function setup (t: any, options: { llm?: boolean } = {}) {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })

  const llm = options.llm === false ? undefined : await connectLlm(app, admin.organization._id)

  const created = await app.inject({
    url: '/api/projects',
    method: 'POST',
    headers: admin.headers,
    payload: { name: '112 System', ...(llm ? { llmId: llm._id.toHexString() } : {}) }
  })
  const project = JSON.parse(created.payload)

  await app.models.MetricSnapshot.create({
    orgId: admin.organization._id,
    projectId: project.id,
    metricKey: 'pending_actions',
    kind: 'level',
    unit: 'count',
    value: 2,
    dimensionKey: '',
    // Today's, because validation only accepts measurements from inside the
    // period the summary covers.
    periodStart: new Date(),
    periodEnd: new Date(Date.now() + 24 * 60 * 60 * 1000),
    computedAt: new Date()
  })

  const fake = new ScriptedChatModel([{
    final: {
      headline: 'Хоёр шинэчлэлт хүлээгдэж байна',
      summary: 'Батлалт хүлээж буй хоёр шинэчлэлт байна.',
      severity: 'attention',
      drivers: [{ metricKey: 'pending_actions', to: 2, note: 'waiting' }]
    }
  }])
  setChatModelFactory(() => fake as never)
  t.after(() => setChatModelFactory(undefined))

  return { app, admin, project }
}

test('a project has no language of its own: its readers do', async (t) => {
  const { app, admin, project } = await setup(t)

  assert.strictEqual(project.reportLanguage, undefined)

  // Dropped rather than refused, like any field the body does not declare, so
  // an interface still sending it keeps working and changes nothing.
  const ignored = await app.inject({
    url: `/api/projects/${project.id}`,
    method: 'PATCH',
    headers: admin.headers,
    payload: { reportLanguage: 'en' }
  })
  assert.strictEqual(ignored.statusCode, 200)
  assert.strictEqual(JSON.parse(ignored.payload).reportLanguage, undefined)
})

test('generating stores the summary with what it was based on', async (t) => {
  const { app, admin, project } = await setup(t)

  const res = await app.inject({
    url: `/api/projects/${project.id}/ai-summary/generate`,
    method: 'POST',
    headers: admin.headers,
    payload: {}
  })

  assert.strictEqual(res.statusCode, 200)
  const body = JSON.parse(res.payload)

  assert.strictEqual(body.validated, true)
  assert.strictEqual(body.language, 'mn')
  // The answer records which model wrote it, so it stays explainable after the
  // connection is changed or removed.
  assert.strictEqual(body.provider, 'claude')
  assert.strictEqual(body.model, 'claude-sonnet-5')
  assert.strictEqual(body.drivers[0].metricKey, 'pending_actions')
  // The tools consulted are recorded, so an answer can be retraced later.
  assert.ok(Array.isArray(body.toolCalls))
  // Empty here, and present either way: a reader has to be able to tell "every
  // claim held" from "the field is missing".
  assert.deepStrictEqual(body.rejected, [])

  const stored = await app.inject({ url: `/api/projects/${project.id}/ai-summary`, headers: admin.headers })
  assert.strictEqual(JSON.parse(stored.payload).id, body.id)
})

test('a refused claim is stored with the summary, not only logged', async (t) => {
  const { app, admin, project } = await setup(t)

  // The project has `pending_actions` and nothing else, so the second claim
  // rests on a metric nobody measured.
  setChatModelFactory(() => new ScriptedChatModel([{
    final: {
      headline: 'Хоёр шинэчлэлт хүлээгдэж байна',
      summary: 'Батлалт хүлээж буй хоёр шинэчлэлт байна.',
      severity: 'attention',
      drivers: [
        { metricKey: 'pending_actions', to: 2, note: 'waiting' },
        { metricKey: 'tasks_overdue', to: 7, note: 'overdue' }
      ]
    }
  }]) as never)

  await app.inject({
    url: `/api/projects/${project.id}/ai-summary/generate`,
    method: 'POST',
    headers: admin.headers,
    payload: {}
  })

  const stored = await app.inject({
    url: `/api/projects/${project.id}/ai-summary`, headers: admin.headers
  })
  const body = JSON.parse(stored.payload)

  assert.strictEqual(body.validated, false)
  // Read back from storage rather than from the reply that wrote it: the
  // reader who opens the project a day later is the one who needs to know.
  assert.deepStrictEqual(body.rejected, [
    { metricKey: 'tasks_overdue', from: null, to: 7, reason: 'not_measured' }
  ])
})

test('a project with no summary reports nothing rather than failing', async (t) => {
  const { app, admin, project } = await setup(t)

  const res = await app.inject({ url: `/api/projects/${project.id}/ai-summary`, headers: admin.headers })

  assert.strictEqual(res.statusCode, 200)
  assert.strictEqual(JSON.parse(res.payload), null)
})

test('generating needs a manager; reading does not', async (t) => {
  const { app, project } = await setup(t)
  const viewer = await signIn(app, { org: 'Alpha', role: 'viewer' })

  const read = await app.inject({ url: `/api/projects/${project.id}/ai-summary`, headers: viewer.headers })
  assert.strictEqual(read.statusCode, 200)

  const generate = await app.inject({
    url: `/api/projects/${project.id}/ai-summary/generate`,
    method: 'POST',
    headers: viewer.headers,
    payload: {}
  })
  assert.strictEqual(generate.statusCode, 403)
})

test('another organization can neither read nor generate', async (t) => {
  const { app, project } = await setup(t)
  const outsider = await signIn(app, { org: 'Beta', role: 'admin' })

  assert.strictEqual(
    (await app.inject({ url: `/api/projects/${project.id}/ai-summary`, headers: outsider.headers })).statusCode,
    404
  )
  assert.strictEqual(
    (await app.inject({
      url: `/api/projects/${project.id}/ai-summary/generate`,
      method: 'POST',
      headers: outsider.headers,
      payload: {}
    })).statusCode,
    404
  )
})

test('without a connected model the endpoint says so and nothing else breaks', async (t) => {
  const { app, admin, project } = await setup(t, { llm: false })

  const res = await app.inject({
    url: `/api/projects/${project.id}/ai-summary/generate`,
    method: 'POST',
    headers: admin.headers,
    payload: {}
  })

  assert.strictEqual(res.statusCode, 503)
  assert.match(JSON.parse(res.payload).message, /No model is selected/)

  // The rest of the product is unaffected.
  const health = await app.inject({ url: `/api/projects/${project.id}/health`, headers: admin.headers })
  assert.strictEqual(health.statusCode, 200)
})

test('the project page shows the summary written in the default language', async (t) => {
  const { app, admin, project } = await setup(t)

  const summary = (language: string, headline: string, generatedAt: Date) => app.models.AiSummary.create({
    orgId: admin.organization._id,
    projectId: project.id,
    headline,
    summary: headline,
    drivers: [],
    severity: 'neutral',
    language,
    provider: 'claude',
    model: 'claude-sonnet-5',
    toolCalls: [],
    validated: true,
    periodDays: 7,
    generatedAt
  })

  const older = await summary('mn', 'Монгол дүгнэлт', new Date(Date.now() - 60_000))
  // Newer, but written for an English reader's report, not for the interface.
  await summary('en', 'English summary', new Date())

  const res = await app.inject({ url: `/api/projects/${project.id}/ai-summary`, headers: admin.headers })
  const body = JSON.parse(res.payload)

  assert.strictEqual(body.id, older._id.toHexString())
  assert.strictEqual(body.language, DEFAULT_LANGUAGE)
})

test('a project summarised only for an English reader shows nothing on its page', async (t) => {
  const { app, admin, project } = await setup(t)

  await app.models.AiSummary.create({
    orgId: admin.organization._id,
    projectId: project.id,
    headline: 'English summary',
    summary: 'English summary',
    drivers: [],
    severity: 'neutral',
    language: 'en',
    provider: 'claude',
    model: 'claude-sonnet-5',
    toolCalls: [],
    validated: true,
    periodDays: 7,
    generatedAt: new Date()
  })

  const res = await app.inject({ url: `/api/projects/${project.id}/ai-summary`, headers: admin.headers })
  assert.strictEqual(res.statusCode, 200)
  assert.strictEqual(JSON.parse(res.payload), null)
})
