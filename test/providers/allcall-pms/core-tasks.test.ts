import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase, signIn } from '../../helper'
import { startStubProvider, StubOptions, StubProvider } from './stub-server'

/**
 * What the provider hands the core.
 *
 * The provider's own records are tested beside this; these are about the one
 * collection the rest of Projense reads, and the three things only a sync can
 * work out: the normalized fields, the link to a parent stored in the same
 * pass, and the day work was finished.
 */
async function setup (t: any, stubOptions: Pick<StubOptions, 'stages' | 'actions'> = {}) {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })
  const stub: StubProvider = await startStubProvider(stubOptions)
  t.after(() => stub.close())

  const project = await app.inject({
    url: '/api/projects', method: 'POST', headers: admin.headers, payload: { name: '112 System' }
  })
  const projectId = JSON.parse(project.payload).id

  const integration = await app.inject({
    url: '/api/integrations',
    method: 'POST',
    headers: admin.headers,
    payload: {
      projectId,
      provider: 'allcall_pms',
      name: '112 Task API',
      config: { baseUrl: stub.baseUrl },
      credentials: { username: 'tester', password: 'secret' }
    }
  })
  const integrationId = JSON.parse(integration.payload).id

  const sync = () => app.inject({
    url: `/api/integrations/${integrationId}/sync`, method: 'POST', headers: admin.headers
  })

  return { app, admin, stub, projectId, integrationId, sync }
}

test('a sync writes the work into the core collection', async (t) => {
  const { app, sync, projectId } = await setup(t)
  await sync()

  const tasks = await app.models.Task.find({}).sort({ 'source.externalKey': 1 })
  assert.strictEqual(tasks.length, 2)

  const work = tasks.find((task: any) => task.source.externalKey === '3.4')
  assert.strictEqual(work?.projectId.toHexString(), projectId)
  assert.strictEqual(work?.title, 'Database Architecture')
  assert.strictEqual(work?.status, 'in_progress')
  assert.strictEqual(work?.type, 'task')
  assert.strictEqual(work?.isContainer, false)
  assert.strictEqual(work?.dueDate?.toISOString().slice(0, 10), '2026-08-20')

  // The heading is stored too, and says so: the counts leave it out rather
  // than the collection.
  const heading = tasks.find((task: any) => task.source.externalKey === '3')
  assert.strictEqual(heading?.isContainer, true)
})

test('what the core keeps is not what the provider keeps', async (t) => {
  const { app, sync } = await setup(t)
  await sync()

  const work = await app.models.Task.findOne({ 'source.externalKey': '3.4' })
  const stored = work?.toObject() as Record<string, unknown>

  // A provider's own ideas stay in its own records.
  for (const field of ['pendingCount', 'deliverable', 'plannedStatus', 'sourceStatus', 'path']) {
    assert.ok(!(field in stored), `${field} should not be on the core record`)
  }
})

test('a parent stored in the same pass is linked by id', async (t) => {
  const { app, sync } = await setup(t)
  await sync()

  const heading = await app.models.Task.findOne({ 'source.externalKey': '3' })
  const work = await app.models.Task.findOne({ 'source.externalKey': '3.4' })

  assert.strictEqual(work?.source.parentExternalId, '1')
  assert.strictEqual(work?.parentId?.toHexString(), heading?._id.toHexString())
  // Nothing above the heading, so nothing to point at.
  assert.strictEqual(heading?.parentId, undefined)
})

test('work is named with the phase it sits in, which is not its parent', async (t) => {
  const { app, sync } = await setup(t, { stages: [{ id: 7, name: 'II үе шат', weight_percent: 100 }] })
  await sync()

  const work = await app.models.Task.findOne({ 'source.externalKey': '3.4' })
  const heading = await app.models.Task.findOne({ 'source.externalKey': '3' })

  // A phase is not work, so it is named rather than linked to: the parent is
  // the heading directly above, the container is the phase around both.
  assert.strictEqual(work?.source.containerExternalId, '7')
  assert.strictEqual(work?.source.parentExternalId, '1')
  assert.strictEqual(heading?.source.containerExternalId, '7')

  // The division within the phase travels too, by name.
  assert.strictEqual(work?.source.groupLabel, 'Architecture & Technical Design')
})

test('work is datestamped when its hundred per cent was accepted', async (t) => {
  const { app, sync } = await setup(t, {
    actions: {
      3: [],
      3.4: [
        {
          id: 5,
          user_id: 3,
          user_name: 'Батбэх',
          type: 'PROGRESS_CHANGED',
          progress_percent: 100,
          created_at: '2026-08-30T13:24:13.000Z',
          workflow_status: 'APPROVED',
          reviewed_at: '2026-09-02T04:10:00.000Z',
          files: []
        }
      ]
    }
  })

  await sync()

  const work = await app.models.Task.findOne({ 'source.externalKey': '3.4' })
  assert.strictEqual(work?.completedAt?.toISOString(), '2026-09-02T04:10:00.000Z')
})

test('work still waiting on a decision carries no finish date', async (t) => {
  // Reported is not accepted: a hundred per cent nobody has approved says the
  // work was offered as done, not that it is.
  const { app, sync } = await setup(t, {
    actions: {
      3: [],
      3.4: [{
        id: 5,
        type: 'PROGRESS_CHANGED',
        progress_percent: 100,
        created_at: '2026-08-30T13:24:13.000Z',
        workflow_status: 'PENDING',
        files: []
      }]
    }
  })

  await sync()

  const work = await app.models.Task.findOne({ 'source.externalKey': '3.4' })
  assert.strictEqual(work?.completedAt, undefined)
})

test('the latest acceptance decides the date, and a missing decision time falls back to the report', async (t) => {
  const { app, sync } = await setup(t, {
    actions: {
      3: [],
      3.4: [
        {
          id: 4,
          type: 'PROGRESS_CHANGED',
          progress_percent: 100,
          created_at: '2026-08-30T13:23:53.000Z',
          workflow_status: 'APPROVED',
          reviewed_at: '2026-08-31T09:00:00.000Z',
          files: []
        },
        // Accepted again later: the later decision is the one that stands.
        {
          id: 5,
          type: 'PROGRESS_CHANGED',
          progress_percent: 100,
          created_at: '2026-09-04T08:00:00.000Z',
          workflow_status: 'APPROVED',
          reviewed_at: '2026-09-06T10:30:00.000Z',
          files: []
        }
      ]
    }
  })

  await sync()

  const work = await app.models.Task.findOne({ 'source.externalKey': '3.4' })
  assert.strictEqual(work?.completedAt?.toISOString(), '2026-09-06T10:30:00.000Z')
})

test('an acceptance with no decision time falls back to when it was reported', async (t) => {
  const { app, sync } = await setup(t, {
    actions: {
      3: [],
      3.4: [{
        id: 4,
        type: 'PROGRESS_CHANGED',
        progress_percent: 100,
        created_at: '2026-08-30T13:23:53.000Z',
        workflow_status: 'APPROVED',
        files: []
      }]
    }
  })

  await sync()

  const work = await app.models.Task.findOne({ 'source.externalKey': '3.4' })
  assert.strictEqual(work?.completedAt?.toISOString(), '2026-08-30T13:23:53.000Z')
})

test('part of the work accepted is not the work finished', async (t) => {
  const { app, sync } = await setup(t, {
    actions: {
      3: [],
      3.4: [{
        id: 4,
        type: 'PROGRESS_CHANGED',
        progress_percent: 60,
        created_at: '2026-08-30T13:23:53.000Z',
        workflow_status: 'APPROVED',
        reviewed_at: '2026-08-31T09:00:00.000Z',
        files: []
      }]
    }
  })

  await sync()

  const work = await app.models.Task.findOne({ 'source.externalKey': '3.4' })
  assert.strictEqual(work?.completedAt, undefined)
})

test('syncing twice changes nothing', async (t) => {
  const { app, sync } = await setup(t)
  await sync()

  const before = await app.models.Task.find({}).sort({ 'source.externalId': 1 }).lean()
  await sync()
  const after = await app.models.Task.find({}).sort({ 'source.externalId': 1 }).lean()

  assert.strictEqual(after.length, before.length)
  for (let i = 0; i < before.length; i++) {
    assert.strictEqual(after[i]._id.toHexString(), before[i]._id.toHexString())
    assert.strictEqual(after[i].contentHash, before[i].contentHash)
    // Seen again, but not changed again.
    assert.strictEqual(
      after[i].lastChangedAt.getTime(),
      before[i].lastChangedAt.getTime(),
      'a second sync must not look like a change'
    )
  }
})

test('work the source stops sending is marked in the core collection too', async (t) => {
  const { app, stub, sync } = await setup(t)
  await sync()

  stub.removeTask('3.4')
  await sync()

  const gone = await app.models.Task.findOne({ 'source.externalKey': '3.4' })
  assert.ok(gone?.missingSince instanceof Date, 'the dropped task should be marked, not deleted')

  const kept = await app.models.Task.findOne({ 'source.externalKey': '3' })
  assert.strictEqual(kept?.missingSince, undefined)
})
