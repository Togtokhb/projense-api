import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase, signIn } from '../../helper'
import { changeBetween } from '../../../src/modules/audit/audit-change'

test('only the fields that moved are kept', () => {
  const change = changeBetween(
    { name: 'Нэг', status: 'planning', progress: 20 },
    { name: 'Нэг', status: 'active', progress: 20 }
  )

  // Writing both documents in full would put eleven unchanged values around
  // the one that matters.
  assert.deepStrictEqual(change, { before: { status: 'planning' }, after: { status: 'active' } })
})

test('bookkeeping is left out', () => {
  const change = changeBetween(
    { _id: 'x', __v: 0, createdAt: 'a', updatedAt: 'a', name: 'Нэг' },
    { _id: 'x', __v: 0, createdAt: 'a', updatedAt: 'b', name: 'Хоёр' }
  )

  // `updatedAt` moves on every write and would appear in every entry.
  assert.deepStrictEqual(change, { before: { name: 'Нэг' }, after: { name: 'Хоёр' } })
})

test('a field that was never set stays absent rather than becoming null', () => {
  const change = changeBetween({ name: 'Нэг' }, { name: 'Нэг', targetDate: '2027-10-01' })

  // Never set and set to nothing are different answers, and this codebase
  // relies on the difference: an absent expectation is "not measured", not zero.
  assert.deepStrictEqual(change, { before: {}, after: { targetDate: '2027-10-01' } })
})

test('a request that moved nothing records no change at all', () => {
  assert.strictEqual(changeBetween({ name: 'Нэг' }, { name: 'Нэг' }), undefined)
})

test('a record that is gone keeps its whole last state', () => {
  const change = changeBetween({ name: 'Нэг', enabled: true }, null)

  // The only copy left. A diff against nothing is not a diff.
  assert.deepStrictEqual(change, { before: { name: 'Нэг', enabled: true }, after: null })
})

async function setup (t: any) {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })

  const created = await app.inject({
    method: 'POST', url: '/api/projects', headers: admin.headers, payload: { name: 'Нэг' }
  })
  return { app, admin, projectId: JSON.parse(created.payload).id }
}

test('an edit records what it moved, without any service knowing', async (t) => {
  const { app, admin, projectId } = await setup(t)

  await app.inject({
    method: 'PATCH',
    url: `/api/projects/${projectId}`,
    headers: admin.headers,
    payload: { status: 'active' }
  })
  await app.auditSettled()

  const entry = await app.models.AuditLog.findOne({ action: 'project.updated' })

  assert.deepStrictEqual(entry?.change?.before, { status: 'planning' })
  assert.deepStrictEqual(entry?.change?.after, { status: 'active' })
})

test('the thresholds behind a verdict are recorded when they change', async (t) => {
  const { app, admin, projectId } = await setup(t)

  await app.inject({
    method: 'PUT',
    url: `/api/projects/${projectId}/health-rules`,
    headers: admin.headers,
    payload: {
      rules: [{ signal: 'overdue', metricKey: 'overdue_ratio', op: '>', atRisk: 0.3, critical: 0.5 }]
    }
  })
  await app.auditSettled()

  const entry = await app.models.AuditLog.findOne({ action: 'health_rules.updated' })

  // Thresholds decide every verdict after them. Without this the only record
  // of a loosened rule is the verdicts that stopped firing.
  assert.strictEqual((entry?.change?.after as any).healthRules[0].atRisk, 0.3)
})

test('a credential never reaches the record of it changing', async (t) => {
  const { app, admin } = await setup(t)

  const created = await app.inject({
    method: 'POST',
    url: '/api/llms',
    headers: admin.headers,
    payload: { provider: 'claude', model: 'claude-opus-5', apiKey: 'sk-ant-not-a-real-key' }
  })
  const id = JSON.parse(created.payload).id

  await app.inject({
    method: 'PATCH', url: `/api/llms/${id}`, headers: admin.headers, payload: { status: 'disabled' }
  })
  await app.auditSettled()

  const entries = await app.models.AuditLog.find({})
  const written = JSON.stringify(entries)

  // Both sides come from stored documents, where the key is `select: false` and
  // simply does not come back. The request body is where it lives in plain
  // text, and the request body is never what is diffed.
  assert.ok(!written.includes('sk-ant-not-a-real-key'), 'the key reached the log')
  assert.ok(!written.includes('credentials'), 'the credential field reached the log')
})

test('a refusal records no change', async (t) => {
  const { app, projectId } = await setup(t)
  const viewer = await signIn(app, { org: 'Alpha', role: 'viewer' })

  const refused = await app.inject({
    method: 'PATCH',
    url: `/api/projects/${projectId}`,
    headers: viewer.headers,
    payload: { status: 'active' }
  })
  assert.strictEqual(refused.statusCode, 403)
  await app.auditSettled()

  // Read raw: a nested path reads back as an empty shell on the document even
  // when nothing was ever stored under it, and the claim here is about what was
  // written.
  const entry = await app.models.AuditLog.collection.findOne({ 'actor.userId': viewer.user._id })

  // The attempt is worth recording; a diff of a record against itself is not.
  assert.strictEqual(entry?.action, 'project.updated')
  assert.strictEqual(entry?.change ?? null, null)
})
