import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase, signIn } from '../../helper'

/**
 * An entry that says only "somebody changed a project" is close to useless: the
 * reader still has to go and find out which one. The name is taken from the
 * reply where there is one, and handed over by the service where there is not.
 */
async function setup (t: any) {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })
  return { app, admin }
}

test('a created record is named, and so is its identifier', async (t) => {
  const { app, admin } = await setup(t)

  const created = await app.inject({
    method: 'POST', url: '/api/projects', headers: admin.headers, payload: { name: '112 Emergency' }
  })
  await app.auditSettled()

  const entry = await app.models.AuditLog.findOne({ action: 'project.created' })

  // A POST has no `:id` in its path, so without reading the reply there would
  // be no record of what was made.
  assert.strictEqual(entry?.resource.id?.toHexString(), JSON.parse(created.payload).id)
  assert.strictEqual(entry?.resource.name, '112 Emergency')
})

test('an updated record carries the name it has after the change', async (t) => {
  const { app, admin } = await setup(t)

  const created = await app.inject({
    method: 'POST', url: '/api/projects', headers: admin.headers, payload: { name: 'Хуучин нэр' }
  })
  const id = JSON.parse(created.payload).id

  await app.inject({
    method: 'PATCH', url: `/api/projects/${id}`, headers: admin.headers, payload: { name: 'Шинэ нэр' }
  })
  await app.auditSettled()

  const entry = await app.models.AuditLog.findOne({ action: 'project.updated' })

  assert.strictEqual(entry?.resource.name, 'Шинэ нэр')
})

test('a removed record is named by the service, since the reply cannot', async (t) => {
  const { app, admin } = await setup(t)

  const added = await app.inject({
    method: 'POST',
    url: '/api/recipients',
    headers: admin.headers,
    payload: { name: 'Б. Ганбаатар', email: 'ganbaatar@example.mn', language: 'mn' }
  })
  const id = JSON.parse(added.payload).id

  const removed = await app.inject({
    method: 'DELETE', url: `/api/recipients/${id}`, headers: admin.headers
  })
  assert.strictEqual(removed.statusCode, 200)
  await app.auditSettled()

  const entry = await app.models.AuditLog.findOne({ action: 'recipient.removed' })

  // The reply says only that it worked. After this the entry is the only thing
  // that knows who was taken off the list.
  assert.strictEqual(entry?.resource.name, 'Б. Ганбаатар')
  assert.strictEqual(entry?.resource.id?.toHexString(), id)
})

test('a reply with nothing to take from it still leaves an entry', async (t) => {
  const { app, admin } = await setup(t)

  const created = await app.inject({
    method: 'POST', url: '/api/projects', headers: admin.headers, payload: { name: 'Нэг' }
  })
  const id = JSON.parse(created.payload).id

  await app.inject({
    method: 'PUT',
    url: `/api/projects/${id}/health-rules`,
    headers: admin.headers,
    payload: { rules: [] }
  })
  await app.auditSettled()

  const entry = await app.models.AuditLog.findOne({ action: 'health_rules.updated' })

  // A set of thresholds is not a record with a name. The entry says what was
  // asked for and on which project, which is what it is for.
  assert.strictEqual(entry?.resource.id?.toHexString(), id)
  assert.strictEqual(entry?.resource.name ?? null, null)
})
