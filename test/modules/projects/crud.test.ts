import { test } from 'node:test'
import * as assert from 'node:assert'
import { Types } from 'mongoose'
import { build, resetDatabase, signIn } from '../../helper'

test('creates a project scoped to the caller organization', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app)

  const res = await app.inject({
    url: '/api/projects',
    method: 'POST',
    headers: admin.headers,
    payload: { name: 'Mobile Banking App', description: 'Retail app', targetDate: '2026-10-30T00:00:00.000Z' }
  })

  assert.strictEqual(res.statusCode, 201)
  const body = JSON.parse(res.payload)
  assert.strictEqual(body.name, 'Mobile Banking App')
  assert.strictEqual(body.status, 'planning')
  // Nothing has been measured yet, and calling that healthy would be a claim
  // the system cannot support.
  assert.strictEqual(body.health, 'unknown')
  assert.strictEqual(body.progress, 0)

  const stored = await app.models.Project.findById(body.id)
  assert.strictEqual(stored?.orgId.toHexString(), admin.organization._id.toHexString())
})

test('rejects health and progress supplied by the client', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app)

  const res = await app.inject({
    url: '/api/projects',
    method: 'POST',
    headers: admin.headers,
    payload: { name: 'Injected', health: 'critical', progress: 99 }
  })

  assert.strictEqual(res.statusCode, 201)
  const body = JSON.parse(res.payload)
  // Both fields are owned by the intelligence engine and keep their defaults.
  assert.strictEqual(body.health, 'unknown')
  assert.strictEqual(body.progress, 0)
})

test('lists projects with paging and status filtering', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app)

  for (const name of ['One', 'Two', 'Three']) {
    await app.inject({ url: '/api/projects', method: 'POST', headers: admin.headers, payload: { name } })
  }
  await app.inject({
    url: '/api/projects',
    method: 'POST',
    headers: admin.headers,
    payload: { name: 'Running', status: 'active' }
  })

  const all = await app.inject({ url: '/api/projects', headers: admin.headers })
  assert.strictEqual(JSON.parse(all.payload).total, 4)

  const active = await app.inject({ url: '/api/projects?status=active', headers: admin.headers })
  const activeBody = JSON.parse(active.payload)
  assert.strictEqual(activeBody.total, 1)
  assert.strictEqual(activeBody.items[0].name, 'Running')

  const paged = await app.inject({ url: '/api/projects?limit=2&offset=0', headers: admin.headers })
  const pagedBody = JSON.parse(paged.payload)
  assert.strictEqual(pagedBody.items.length, 2)
  assert.strictEqual(pagedBody.total, 4)
})

test('updates and archives a project', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app)

  const created = await app.inject({
    url: '/api/projects',
    method: 'POST',
    headers: admin.headers,
    payload: { name: 'CRM Migration' }
  })
  const { id } = JSON.parse(created.payload)

  const updated = await app.inject({
    url: `/api/projects/${id}`,
    method: 'PATCH',
    headers: admin.headers,
    payload: { name: 'CRM Migration v2', status: 'active' }
  })
  assert.strictEqual(updated.statusCode, 200)
  assert.strictEqual(JSON.parse(updated.payload).name, 'CRM Migration v2')

  const archived = await app.inject({ url: `/api/projects/${id}/archive`, method: 'POST', headers: admin.headers })
  assert.strictEqual(archived.statusCode, 200)
  assert.strictEqual(JSON.parse(archived.payload).archived, true)
  // And the status it was in is still the status it is in.
  assert.strictEqual(JSON.parse(archived.payload).status, 'active')

  // Archiving keeps the record so collected history is not lost.
  assert.strictEqual(await app.models.Project.countDocuments(), 1)
})

test('reports an unknown or malformed id as not found', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app)

  const missing = await app.inject({ url: '/api/projects/507f1f77bcf86cd799439011', headers: admin.headers })
  assert.strictEqual(missing.statusCode, 404)

  const malformed = await app.inject({ url: '/api/projects/not-an-object-id', headers: admin.headers })
  assert.strictEqual(malformed.statusCode, 404)
})

test('rejects a manager from another organization', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha' })
  const outsider = await signIn(app, { org: 'Beta', role: 'manager' })

  const res = await app.inject({
    url: '/api/projects',
    method: 'POST',
    headers: admin.headers,
    payload: { name: 'Cross tenant manager', managerId: outsider.user._id.toHexString() }
  })

  assert.strictEqual(res.statusCode, 400)
  assert.strictEqual(await app.models.Project.countDocuments(), 0)
})

test('a project with no model connected can still be renamed', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app)

  const created = await app.inject({
    url: '/api/projects',
    method: 'POST',
    headers: admin.headers,
    payload: { name: '112 Contact Center' }
  })
  const id = JSON.parse(created.payload).id

  // The whole project as a form sends it back, including the empty model
  // field. Nothing about the model is being changed; the name is.
  const res = await app.inject({
    url: `/api/projects/${id}`,
    method: 'PATCH',
    headers: admin.headers,
    payload: {
      name: '112 Emergency Contact Center',
      description: 'Яаралтай дуудлагын нэгдсэн систем',
      status: 'active',
      startDate: '2026-08-01T00:00:00.000Z',
      targetDate: '2027-10-01T00:00:00.000Z',
      llmId: null
    }
  })

  assert.strictEqual(res.statusCode, 200)
  const body = JSON.parse(res.payload)
  assert.strictEqual(body.name, '112 Emergency Contact Center')
  assert.strictEqual(body.llmId, null)
})

test('sending a field as null empties it; leaving it out changes nothing', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app)

  const created = await app.inject({
    url: '/api/projects',
    method: 'POST',
    headers: admin.headers,
    payload: {
      name: '112 Contact Center',
      description: 'Эхний тайлбар',
      managerId: admin.user._id.toHexString(),
      startDate: '2026-08-01T00:00:00.000Z',
      targetDate: '2027-10-01T00:00:00.000Z'
    }
  })
  assert.strictEqual(created.statusCode, 201)
  const id = JSON.parse(created.payload).id

  // Only the name is mentioned, so everything else stays as it was.
  const renamed = await app.inject({
    url: `/api/projects/${id}`,
    method: 'PATCH',
    headers: admin.headers,
    payload: { name: '112 Emergency Contact Center' }
  })
  assert.strictEqual(renamed.statusCode, 200)
  const afterRename = JSON.parse(renamed.payload)
  assert.strictEqual(afterRename.name, '112 Emergency Contact Center')
  assert.strictEqual(afterRename.description, 'Эхний тайлбар')
  assert.strictEqual(afterRename.managerId, admin.user._id.toHexString())
  assert.ok(afterRename.startDate)

  // Now they are mentioned, as null, which is a request to empty them.
  const cleared = await app.inject({
    url: `/api/projects/${id}`,
    method: 'PATCH',
    headers: admin.headers,
    payload: {
      description: null,
      managerId: null,
      startDate: null,
      targetDate: null,
      llmId: null
    }
  })
  assert.strictEqual(cleared.statusCode, 200)
  const body = JSON.parse(cleared.payload)
  assert.strictEqual(body.description, null)
  assert.strictEqual(body.managerId, null)
  assert.strictEqual(body.startDate, null)
  assert.strictEqual(body.targetDate, null)
  assert.strictEqual(body.llmId, null)
  // The name was not mentioned in that call and survived it.
  assert.strictEqual(body.name, '112 Emergency Contact Center')

  // Removed, not stored blank: a field pointing at nothing is how the empty
  // string reached the driver and failed to cast.
  const stored = await app.models.Project.findById(id)
  assert.strictEqual(stored?.managerId, undefined)
  assert.strictEqual(stored?.startDate, undefined)
})

test('a project can be created with empty fields sent as null', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app)

  const res = await app.inject({
    url: '/api/projects',
    method: 'POST',
    headers: admin.headers,
    payload: {
      name: 'Шинэ төсөл',
      description: null,
      managerId: null,
      startDate: null,
      targetDate: null,
      llmId: null
    }
  })

  assert.strictEqual(res.statusCode, 201)
  const body = JSON.parse(res.payload)
  assert.strictEqual(body.managerId, null)
  assert.strictEqual(body.startDate, null)
})

/**
 * Archiving is a flag of its own, not a status.
 *
 * A status says how the work is going; archiving says whether anybody still
 * wants to see it. Kept as a status, the two answers overwrote each other.
 */
async function archiveSetup (t: any) {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app)
  return { app, headers: admin.headers, organization: admin.organization }
}

test('archiving keeps what the project was saying', async (t) => {
  const { app, headers } = await archiveSetup(t)

  const created = await app.inject({
    method: 'POST', url: '/api/projects', headers, payload: { name: 'Нэг', status: 'active' }
  })
  const id = JSON.parse(created.payload).id

  const archived = await app.inject({ method: 'POST', url: `/api/projects/${id}/archive`, headers })

  // Stored as a status, archiving would have overwritten `active` with nothing
  // to put back — and putting it back is the whole point of being able to undo.
  assert.strictEqual(archived.statusCode, 200)
  assert.strictEqual(archived.json().status, 'active')
  assert.strictEqual(archived.json().archived, true)
  assert.ok(archived.json().archivedAt)
})

test('putting a project back restores nothing, because nothing was taken', async (t) => {
  const { app, headers } = await archiveSetup(t)

  // Anything but the default, so the round trip has something to lose.
  const created = await app.inject({
    method: 'POST', url: '/api/projects', headers, payload: { name: 'Нэг', status: 'completed' }
  })
  const id = JSON.parse(created.payload).id

  await app.inject({ method: 'POST', url: `/api/projects/${id}/archive`, headers })
  const back = await app.inject({ method: 'POST', url: `/api/projects/${id}/unarchive`, headers })

  assert.strictEqual(back.json().status, 'completed')
  assert.strictEqual(back.json().archived, false)
  assert.strictEqual(back.json().archivedAt, null)
})

test('the list leaves archived projects out until they are asked for', async (t) => {
  const { app, headers } = await archiveSetup(t)

  const created = await app.inject({
    method: 'POST', url: '/api/projects', headers, payload: { name: 'Хадгалсан' }
  })
  await app.inject({ method: 'POST', url: '/api/projects', headers, payload: { name: 'Ажиллаж буй' } })
  await app.inject({
    method: 'POST',
    url: `/api/projects/${JSON.parse(created.payload).id}/archive`,
    headers
  })

  const open = await app.inject({ url: '/api/projects', headers })
  // Archiving means "take this out of my way". A list that kept showing them
  // would refuse the only thing the action does.
  assert.deepStrictEqual(open.json().items.map((project: any) => project.name), ['Ажиллаж буй'])
  assert.strictEqual(open.json().total, 1)

  const archivedList = await app.inject({ url: '/api/projects?archived=true', headers })
  assert.deepStrictEqual(archivedList.json().items.map((project: any) => project.name), ['Хадгалсан'])
})

test('a project stored before the flag existed counts as not archived', async (t) => {
  const { app, headers, organization } = await archiveSetup(t)

  // Written straight to the collection, the way the rows already in the
  // database look: no `archived` field at all.
  await app.models.Project.collection.insertOne({
    orgId: organization._id,
    name: 'Хуучин',
    status: 'active',
    health: 'unknown',
    reportLanguage: 'mn',
    progress: 0,
    createdAt: new Date(),
    updatedAt: new Date()
  } as never)

  const open = await app.inject({ url: '/api/projects', headers })

  assert.ok(open.json().items.some((project: any) => project.name === 'Хуучин'))
})

test('a project that never collected anything can be deleted', async (t) => {
  const { app, headers } = await archiveSetup(t)

  const created = await app.inject({
    method: 'POST', url: '/api/projects', headers, payload: { name: 'Андуурч үүсгэсэн' }
  })
  const id = JSON.parse(created.payload).id

  const gone = await app.inject({ method: 'DELETE', url: `/api/projects/${id}`, headers })

  // The case this exists for: nothing behind it, and no reason to sit in a
  // list forever.
  assert.strictEqual(gone.statusCode, 200)
  assert.deepStrictEqual(gone.json(), { deleted: true })
  assert.strictEqual(await app.models.Project.countDocuments({ _id: id }), 0)
})

test('a project with measurements behind it is refused, and says what they are', async (t) => {
  const { app, headers, organization } = await archiveSetup(t)

  const created = await app.inject({
    method: 'POST', url: '/api/projects', headers, payload: { name: '112 Emergency' }
  })
  const id = JSON.parse(created.payload).id

  await app.models.MetricSnapshot.create({
    orgId: organization._id,
    projectId: id,
    metricKey: 'progress_ratio',
    kind: 'level',
    unit: 'ratio',
    value: 0.2,
    dimensionKey: '',
    periodStart: new Date(),
    periodEnd: new Date(),
    computedAt: new Date()
  })

  const refused = await app.inject({ method: 'DELETE', url: `/api/projects/${id}`, headers })

  // A source system answers for today and never for last month, so these
  // cannot be rebuilt. The refusal names them rather than leaving somebody to
  // guess what they were about to lose.
  assert.strictEqual(refused.statusCode, 409)
  assert.match(refused.json().message, /1 measurement/)
  assert.strictEqual(await app.models.Project.countDocuments({ _id: id }), 1)
})

test('work collected for a project is enough to refuse', async (t) => {
  const { app, headers, organization } = await archiveSetup(t)

  const created = await app.inject({
    method: 'POST', url: '/api/projects', headers, payload: { name: 'Татсан' }
  })
  const id = JSON.parse(created.payload).id

  await app.models.Task.create({
    orgId: organization._id,
    projectId: id,
    integrationId: new Types.ObjectId(),
    source: {
      externalId: '1',
      externalKey: '1.1'
    },
    type: 'task',
    title: 'Нэг',
    status: 'todo',
    contentHash: 'hash',
    firstSeenAt: new Date(),
    lastSeenAt: new Date(),
    lastChangedAt: new Date()
  })

  const refused = await app.inject({ method: 'DELETE', url: `/api/projects/${id}`, headers })

  assert.strictEqual(refused.statusCode, 409)
  assert.match(refused.json().message, /1 task/)
})

test('deleting takes the credentials and the rules aimed at it', async (t) => {
  const { app, headers, organization } = await archiveSetup(t)

  const created = await app.inject({
    method: 'POST', url: '/api/projects', headers, payload: { name: 'Холбогдсон' }
  })
  const id = JSON.parse(created.payload).id

  await app.models.Integration.create({
    orgId: organization._id,
    projectId: id,
    provider: 'allcall_pms',
    role: 'tasks',
    name: 'PMS',
    config: {},
    credentials: { keyId: 'test', ciphertext: 'x', iv: 'y', authTag: 'z' },
    credentialHint: 'x'
  })
  await app.models.AlertRule.create({
    orgId: organization._id,
    projectId: id,
    trigger: 'health_changed',
    channel: 'email',
    recipients: { roles: ['admin'], userIds: [], recipientIds: [] }
  })
  // Aimed at every project, so it is nobody's to delete.
  await app.models.AlertRule.create({
    orgId: organization._id,
    trigger: 'digest',
    channel: 'email',
    recipients: { roles: ['admin'], userIds: [], recipientIds: [] }
  })

  const gone = await app.inject({ method: 'DELETE', url: `/api/projects/${id}`, headers })
  assert.strictEqual(gone.statusCode, 200)

  // Credentials must not outlive what they were for, and a rule pointing at a
  // project that is gone would fire against nothing.
  assert.strictEqual(await app.models.Integration.countDocuments(), 0)
  assert.strictEqual(await app.models.AlertRule.countDocuments(), 1)
})

test('a language sent for a project is dropped, not stored', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app)

  // An interface built before the field went away still sends it; that must
  // keep working and change nothing. Its readers decide the language now.
  const created = await app.inject({
    url: '/api/projects',
    method: 'POST',
    headers: admin.headers,
    payload: { name: 'Mobile Banking App', reportLanguage: 'en' }
  })
  assert.strictEqual(created.statusCode, 201)
  assert.ok(!('reportLanguage' in created.json()))

  const id = created.json().id
  const updated = await app.inject({
    url: `/api/projects/${id}`,
    method: 'PATCH',
    headers: admin.headers,
    payload: { name: 'Mobile Banking', reportLanguage: 'en' }
  })
  assert.strictEqual(updated.statusCode, 200)
  assert.strictEqual(updated.json().name, 'Mobile Banking')
  assert.ok(!('reportLanguage' in updated.json()))

  const raw = await app.models.Project.collection.findOne({ _id: new Types.ObjectId(id) })
  assert.ok(raw)
  assert.ok(!('reportLanguage' in raw!), 'the language should not have reached the database')

  // A project stored while the field existed still reads without it.
  await app.models.Project.collection.updateOne({ _id: new Types.ObjectId(id) }, { $set: { reportLanguage: 'en' } })
  const read = await app.inject({ url: `/api/projects/${id}`, headers: admin.headers })
  assert.strictEqual(read.statusCode, 200)
  assert.ok(!('reportLanguage' in read.json()))
})
