import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase, signIn } from '../../helper'

async function setup (t: any) {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })
  return { app, admin }
}

test('a project created leaves one entry naming who did it', async (t) => {
  const { app, admin } = await setup(t)

  const created = await app.inject({
    method: 'POST',
    url: '/api/projects',
    headers: admin.headers,
    payload: { name: 'Шинэ төсөл' }
  })
  assert.strictEqual(created.statusCode, 201)

  await app.auditSettled()

  const entry = await app.models.AuditLog.findOne({ orgId: admin.organization._id })

  assert.strictEqual(entry?.action, 'project.created')
  assert.strictEqual(entry?.resource.type, 'project')
  assert.strictEqual(entry?.actor.kind, 'user')
  assert.strictEqual(entry?.actor.userId?.toHexString(), admin.user._id.toHexString())
  assert.strictEqual(entry?.actor.role, 'admin')
  // The pattern, not the filled-in path: two entries for the same endpoint have
  // to group together however many ids passed through it.
  assert.strictEqual(entry?.request.route, '/api/projects')
  assert.strictEqual(entry?.request.statusCode, 201)
})

test('a refused action is recorded, not only an allowed one', async (t) => {
  const { app } = await setup(t)
  const viewer = await signIn(app, { org: 'Alpha', role: 'viewer' })

  const refused = await app.inject({
    method: 'POST',
    url: '/api/projects',
    headers: viewer.headers,
    payload: { name: 'Зөвшөөрөлгүй' }
  })
  assert.strictEqual(refused.statusCode, 403)

  // What somebody tried and could not do is often the entry worth having.
  await app.auditSettled()
  const entry = await app.models.AuditLog.findOne({ 'actor.userId': viewer.user._id })

  assert.strictEqual(entry?.action, 'project.created')
  assert.strictEqual(entry?.request.statusCode, 403)
})

test('reading changes nothing and writes nothing', async (t) => {
  const { app, admin } = await setup(t)

  await app.inject({ method: 'GET', url: '/api/projects', headers: admin.headers })

  // A log that grows on every page view buries the actions in it.
  await app.auditSettled()
  assert.strictEqual(await app.models.AuditLog.countDocuments(), 0)
})

test('the entry names the record acted on', async (t) => {
  const { app, admin } = await setup(t)

  const created = await app.inject({
    method: 'POST',
    url: '/api/projects',
    headers: admin.headers,
    payload: { name: 'Нэртэй төсөл' }
  })
  const id = JSON.parse(created.payload).id

  await app.inject({
    method: 'PATCH',
    url: `/api/projects/${id}`,
    headers: admin.headers,
    payload: { status: 'active' }
  })

  await app.auditSettled()

  const entry = await app.models.AuditLog.findOne({ action: 'project.updated' })

  // Taken from the path, so "what happened to this project" is one query.
  assert.strictEqual(entry?.resource.id?.toHexString(), id)
})

test('one organization cannot see another one\'s record', async (t) => {
  const { app, admin } = await setup(t)
  const other = await signIn(app, { org: 'Beta', role: 'admin' })

  await app.inject({
    method: 'POST', url: '/api/projects', headers: admin.headers, payload: { name: 'Alpha-гийн' }
  })
  await app.inject({
    method: 'POST', url: '/api/projects', headers: other.headers, payload: { name: 'Beta-гийн' }
  })

  await app.auditSettled()

  const mine = await app.models.AuditLog.find({ orgId: admin.organization._id })

  assert.strictEqual(mine.length, 1)
  assert.strictEqual(mine[0].resource.name, 'Alpha-гийн')
})
