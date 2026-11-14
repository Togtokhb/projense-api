import { Types } from 'mongoose'
import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase, signIn } from '../../helper'
import { startStubProvider, StubProvider } from '../../providers/allcall-pms/stub-server'
import { makeTicker, tick } from '../../../src/plugins/scheduler'
import { claimSync } from '../../../src/modules/integrations/sync/lock.service'

async function setup (t: any, stubOptions = {}) {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })
  const stub: StubProvider = await startStubProvider(stubOptions)
  t.after(() => stub.close())

  const project = await app.inject({
    url: '/api/projects', method: 'POST', headers: admin.headers, payload: { name: '112 System' }
  })

  const created = await app.inject({
    url: '/api/integrations',
    method: 'POST',
    headers: admin.headers,
    payload: {
      projectId: JSON.parse(project.payload).id,
      provider: 'allcall_pms',
      name: '112 Task API',
      config: { baseUrl: stub.baseUrl },
      credentials: { username: 'tester', password: 'secret' }
    }
  })

  const integration = JSON.parse(created.payload)
  return { app, admin, stub, integration }
}

// 06:00 in Ulaanbaatar is 22:00 UTC the day before.
const AT_0600_LOCAL = new Date('2026-09-01T22:00:00Z')
const AT_0500_LOCAL = new Date('2026-09-01T21:00:00Z')

test('a new integration is not scheduled until someone chooses a time', async (t) => {
  const { integration } = await setup(t)

  // Switching it on by default would start calling a customer's system that
  // nobody asked to be called.
  assert.strictEqual(integration.schedule.enabled, false)
  assert.strictEqual(integration.schedule.timeZone, 'Asia/Ulaanbaatar')
})

test('a manager can set the daily time', async (t) => {
  const { app, integration } = await setup(t)
  const manager = await signIn(app, { org: 'Alpha', role: 'manager' })

  const res = await app.inject({
    url: `/api/integrations/${integration.id}/schedule`,
    method: 'PUT',
    headers: manager.headers,
    payload: { enabled: true, hourLocal: 6, minuteLocal: 30 }
  })

  assert.strictEqual(res.statusCode, 200)
  const body = JSON.parse(res.payload)
  assert.strictEqual(body.enabled, true)
  assert.strictEqual(body.hourLocal, 6)
  assert.strictEqual(body.minuteLocal, 30)
  assert.strictEqual(body.attemptsToday, 0)
})

test('an impossible time is rejected', async (t) => {
  const { app, admin, integration } = await setup(t)

  for (const payload of [
    { enabled: true, hourLocal: 24, minuteLocal: 0 },
    { enabled: true, hourLocal: 6, minuteLocal: 60 },
    { enabled: true, hourLocal: -1, minuteLocal: 0 }
  ]) {
    const res = await app.inject({
      url: `/api/integrations/${integration.id}/schedule`, method: 'PUT', headers: admin.headers, payload
    })
    assert.strictEqual(res.statusCode, 400, JSON.stringify(payload))
  }
})

test('a viewer cannot change the schedule, and another organization cannot see it', async (t) => {
  const { app, integration } = await setup(t)
  const viewer = await signIn(app, { org: 'Alpha', role: 'viewer' })
  const outsider = await signIn(app, { org: 'Beta', role: 'admin' })
  const payload = { enabled: true, hourLocal: 6, minuteLocal: 0 }

  const denied = await app.inject({
    url: `/api/integrations/${integration.id}/schedule`, method: 'PUT', headers: viewer.headers, payload
  })
  assert.strictEqual(denied.statusCode, 403)

  const foreign = await app.inject({
    url: `/api/integrations/${integration.id}/schedule`, method: 'PUT', headers: outsider.headers, payload
  })
  assert.strictEqual(foreign.statusCode, 404)
})

test('the tick runs a connection once its local time has come', async (t) => {
  const { app, admin, integration } = await setup(t)
  await app.inject({
    url: `/api/integrations/${integration.id}/schedule`,
    method: 'PUT',
    headers: admin.headers,
    payload: { enabled: true, hourLocal: 6, minuteLocal: 0 }
  })

  // An hour early: nothing should happen.
  assert.strictEqual(await tick(app, AT_0500_LOCAL), 0)
  assert.strictEqual(await app.models.SyncRun.countDocuments(), 0)

  assert.strictEqual(await tick(app, AT_0600_LOCAL), 1)

  const run = await app.models.SyncRun.findOne({})
  assert.strictEqual(run?.trigger, 'scheduled')
  assert.strictEqual(run?.status, 'success')
  assert.ok(await app.models.Task.countDocuments() > 0)
})

test('the tick runs at most once a day', async (t) => {
  const { app, admin, integration } = await setup(t)
  await app.inject({
    url: `/api/integrations/${integration.id}/schedule`,
    method: 'PUT',
    headers: admin.headers,
    payload: { enabled: true, hourLocal: 6, minuteLocal: 0 }
  })

  await tick(app, AT_0600_LOCAL)
  // Later the same local day: already done.
  assert.strictEqual(await tick(app, new Date('2026-09-02T05:00:00Z')), 0)
  assert.strictEqual(await app.models.SyncRun.countDocuments(), 1)

  // The next local day it runs again.
  assert.strictEqual(await tick(app, new Date('2026-09-02T22:00:00Z')), 1)
  assert.strictEqual(await app.models.SyncRun.countDocuments(), 2)
})

test('a window missed while the server was down is picked up late', async (t) => {
  const { app, admin, integration } = await setup(t)
  await app.inject({
    url: `/api/integrations/${integration.id}/schedule`,
    method: 'PUT',
    headers: admin.headers,
    payload: { enabled: true, hourLocal: 6, minuteLocal: 0 }
  })

  // Nothing ran at 06:00; the process only came back at 11:00 local.
  const late = new Date('2026-09-02T03:00:00Z')
  assert.strictEqual(await tick(app, late), 1)
  assert.strictEqual(await app.models.SyncRun.countDocuments(), 1)
})

test('a disabled schedule is never started', async (t) => {
  const { app, admin, integration } = await setup(t)
  await app.inject({
    url: `/api/integrations/${integration.id}/schedule`,
    method: 'PUT',
    headers: admin.headers,
    payload: { enabled: false, hourLocal: 6, minuteLocal: 0 }
  })

  assert.strictEqual(await tick(app, AT_0600_LOCAL), 0)
})

test('the scheduled run still happens after a manual one, and that is the cost', async (t) => {
  const { app, admin, integration } = await setup(t)
  // Midnight, so the schedule is due at any point in the current local day and
  // the manual run below is followed straight away by the scheduled one.
  await app.inject({
    url: `/api/integrations/${integration.id}/schedule`,
    method: 'PUT',
    headers: admin.headers,
    payload: { enabled: true, hourLocal: 0, minuteLocal: 0 }
  })

  const manual = await app.inject({
    url: `/api/integrations/${integration.id}/sync`, method: 'POST', headers: admin.headers
  })
  assert.strictEqual(JSON.parse(manual.payload).status, 'success')

  // Two reads of the customer's system close together, which is the price of
  // the scheduled time meaning what it says. A run by hand answers "I need the
  // figures now"; the schedule answers "what did the day end up looking like",
  // and one cannot stand in for the other.
  assert.strictEqual(await tick(app), 1)
  assert.strictEqual(await app.models.SyncRun.countDocuments({ trigger: 'scheduled' }), 1)

  // And once it has run, the day is closed.
  assert.strictEqual(await tick(app), 0)
})

test('the tick skips a connection whose sync is already running', async (t) => {
  const { app, admin, integration } = await setup(t)
  await app.inject({
    url: `/api/integrations/${integration.id}/schedule`,
    method: 'PUT',
    headers: admin.headers,
    payload: { enabled: true, hourLocal: 6, minuteLocal: 0 }
  })

  const connection = await app.models.Integration.findById(integration.id)
  await claimSync(app, connection!._id, connection!.orgId)

  // The claim is held, so the scheduled run cannot start and is left for the
  // next tick rather than overlapping.
  await tick(app, AT_0600_LOCAL)
  assert.strictEqual(await app.models.SyncRun.countDocuments({ status: { $ne: 'running' } }), 0)
})

test('a tick that outlasts its minute is not joined by the next one', async (t) => {
  // The timer fires every minute whether or not the previous tick has
  // finished. Sending the reports holds no claim of its own, so two overlapping
  // ticks could ask the model for the same week's summary twice before either
  // had recorded a delivery.
  let asked = 0
  let release: (rules: unknown[]) => void = () => {}
  const firstAnswer = new Promise<unknown[]>((resolve) => { release = resolve })

  const stub = {
    config: { TIMEZONE: 'Asia/Ulaanbaatar' },
    log: { warn () {}, error () {} },
    models: {
      AlertRule: {
        find () {
          asked++
          return firstAnswer
        }
      },
      Integration: {
        find: () => ({ limit: async () => [] })
      }
    }
  } as any

  const ticker = makeTicker(stub)

  ticker()
  ticker()
  assert.strictEqual(asked, 1, 'the second tick should have been skipped')

  release([])
  // Let the first tick finish and clear the guard.
  await new Promise((resolve) => setTimeout(resolve, 10))

  ticker()
  assert.strictEqual(asked, 2, 'a tick after the previous one finished should run')

  assert.ok(t)
})

test('an archived project is not synced, and comes back when it is not', async (t) => {
  const { app, admin, integration } = await setup(t)

  await app.inject({
    url: `/api/integrations/${integration.id}/schedule`,
    method: 'PUT',
    headers: admin.headers,
    payload: { enabled: true, hourLocal: 6, minuteLocal: 0 }
  })

  // The way a project is closed: archived, its collected history kept.
  const archived = await app.inject({
    url: `/api/projects/${integration.projectId}/archive`,
    method: 'POST',
    headers: admin.headers
  })
  assert.strictEqual(archived.statusCode, 200)

  // Nobody is watching it, so nothing is fetched for it — and a customer's
  // system stops being called every morning for a project that is finished.
  assert.strictEqual(await tick(app, AT_0600_LOCAL), 0)

  const restored = await app.inject({
    url: `/api/projects/${integration.projectId}/unarchive`,
    method: 'POST',
    headers: admin.headers
  })
  assert.strictEqual(restored.statusCode, 200)

  // The schedule was never touched, so bringing the project back is all it
  // takes. Switching the connection off instead would have left somebody to
  // remember to switch it on again.
  assert.strictEqual(await tick(app, AT_0600_LOCAL), 1)
})

test('an archived project does not use up a place in the tick', async (t) => {
  const { app, admin, integration } = await setup(t)

  await app.inject({
    url: `/api/integrations/${integration.id}/schedule`,
    method: 'PUT',
    headers: admin.headers,
    payload: { enabled: true, hourLocal: 6, minuteLocal: 0 }
  })
  await app.inject({
    url: `/api/projects/${integration.projectId}/archive`,
    method: 'POST',
    headers: admin.headers
  })

  await tick(app, AT_0600_LOCAL)

  // Skipped before anything was claimed or recorded: no run, and the schedule
  // is untouched, so it is not marked as having run today either.
  assert.strictEqual(await app.models.SyncRun.countDocuments({}), 0)
  const stored = await app.models.Integration.findById(integration.id)
  assert.strictEqual(stored?.schedule.lastRunLocalDate, undefined)
  assert.strictEqual(stored?.schedule.enabled, true)
})

test('a sync run by hand does not stand in for the scheduled one', async (t) => {
  const { app, admin, integration } = await setup(t)

  await app.inject({
    url: `/api/integrations/${integration.id}/schedule`,
    method: 'PUT',
    headers: admin.headers,
    payload: { enabled: true, hourLocal: 6, minuteLocal: 0 }
  })

  // Somebody refreshes the figures during the day.
  const manual = await app.inject({
    url: `/api/integrations/${integration.id}/sync`, method: 'POST', headers: admin.headers
  })
  assert.strictEqual(JSON.parse(manual.payload).status, 'success')

  // A scheduled time is chosen for what it captures, and an afternoon refresh
  // does not capture the end of the day. So the day is still open.
  const stored = await app.models.Integration.findById(integration.id)
  assert.strictEqual(stored?.schedule.lastRunLocalDate, undefined)
  assert.ok(stored?.lastSyncAt, 'the run itself is still recorded on the connection')

  assert.strictEqual(await tick(app, AT_0600_LOCAL), 1)
})

test('a sync run by hand clears a backoff it has just disproved', async (t) => {
  const { app, admin, integration } = await setup(t)

  await app.models.Integration.updateOne(
    { _id: integration.id },
    {
      $set: {
        'schedule.enabled': true,
        'schedule.attemptsToday': 2,
        'schedule.nextAttemptAt': new Date('2026-09-02T00:00:00Z')
      }
    }
  )

  await app.inject({
    url: `/api/integrations/${integration.id}/sync`, method: 'POST', headers: admin.headers
  })

  // The wait was asked for because the connection looked broken. It is not.
  const stored = await app.models.Integration.findById(integration.id)
  assert.strictEqual(stored?.schedule.attemptsToday, 0)
  assert.strictEqual(stored?.schedule.nextAttemptAt, undefined)
})

test('the connections waiting longest go first when more are due than fit', async (t) => {
  const { app, admin } = await setup(t)

  // More than one tick will start, each belonging to its own project because a
  // connection is unique per project and provider. They point nowhere: the
  // question here is which ones are picked up, not what they fetch.
  const made: { id: Types.ObjectId; waitedSince: Date }[] = []

  for (let n = 0; n < 12; n++) {
    const project = await app.models.Project.create({
      orgId: admin.organization._id,
      name: `Төсөл ${n}`
    })

    // Written most-recently-run first, so the order rows happen to be stored in
    // is the opposite of the order they should be picked up in. Inserting them
    // the other way round would let an unsorted query pass by luck.
    const waitedSince = new Date(Date.now() - (n + 1) * 86_400_000)

    const connection = await app.models.Integration.create({
      orgId: admin.organization._id,
      projectId: project._id,
      provider: 'allcall_pms',
      role: 'tasks',
      name: `Холболт ${n}`,
      config: { baseUrl: 'http://127.0.0.1:1/Task/api/v1' },
      credentials: { keyId: 'test', ciphertext: 'x', iv: 'y', authTag: 'z' },
      credentialHint: 'x',
      schedule: { enabled: true, hourLocal: 6, minuteLocal: 0, lastRunAt: waitedSince }
    })

    made.push({ id: connection._id, waitedSince })
  }

  await tick(app, AT_0600_LOCAL)

  const started = new Set(
    (await app.models.SyncRun.find({}, { integrationId: 1 }))
      .map((run: { integrationId: Types.ObjectId }) => run.integrationId.toHexString())
  )

  // Without an order the database returns whichever rows it finds first, and
  // the same ones win every minute: a connection at the back can go the whole
  // day without being looked at.
  const oldest = [...made].sort((a, b) => a.waitedSince.getTime() - b.waitedSince.getTime())

  for (const { id } of oldest.slice(0, 10)) {
    assert.ok(started.has(id.toHexString()), 'a connection that had waited longer was passed over')
  }
  for (const { id } of oldest.slice(10)) {
    assert.ok(!started.has(id.toHexString()), 'a connection that had just run took a place')
  }
})
