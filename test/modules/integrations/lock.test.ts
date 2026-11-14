import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase, signIn } from '../../helper'
import { startStubProvider, StubProvider } from '../../providers/allcall-pms/stub-server'
import { claimSync, releaseSync } from '../../../src/modules/integrations/sync/lock.service'
import { tick } from '../../../src/plugins/scheduler'
import { localDateKey } from '../../../src/shared/time'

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

  return { app, admin, stub, integration: JSON.parse(created.payload) }
}

test('only one claim on a connection succeeds', async (t) => {
  const { app, integration } = await setup(t)
  const connection = await app.models.Integration.findById(integration.id)

  const claim = await claimSync(app, connection!._id, connection!.orgId)
  assert.ok(claim)
  // Storing compares what was fetched against what is stored, so a second
  // run would disagree with the first about what is new and what is missing.
  assert.strictEqual(await claimSync(app, connection!._id, connection!.orgId), null)

  await releaseSync(app, connection!._id, claim)
  assert.ok(await claimSync(app, connection!._id, connection!.orgId))
})

test('a sync is refused while another is running', async (t) => {
  const { app, admin, integration } = await setup(t)
  const connection = await app.models.Integration.findById(integration.id)
  await claimSync(app, connection!._id, connection!.orgId)

  const res = await app.inject({
    url: `/api/integrations/${integration.id}/sync`, method: 'POST', headers: admin.headers
  })

  assert.strictEqual(res.statusCode, 409)
  assert.match(JSON.parse(res.payload).message, /already running/)
  // Nothing was started, so no half-written run is left behind.
  assert.strictEqual(await app.models.SyncRun.countDocuments(), 0)
})

test('a claim left by a crashed process is taken over after a while', async (t) => {
  const { app, admin, integration } = await setup(t)

  // A process that died mid-run would otherwise block the connection for good.
  await app.models.Integration.updateOne(
    { _id: integration.id },
    { syncingSince: new Date(Date.now() - 31 * 60 * 1000) }
  )

  const res = await app.inject({
    url: `/api/integrations/${integration.id}/sync`, method: 'POST', headers: admin.headers
  })

  assert.strictEqual(res.statusCode, 200)
  assert.strictEqual(JSON.parse(res.payload).status, 'success')
})

test('the claim is released whether the sync succeeds or fails', async (t) => {
  const { app, admin, integration, stub } = await setup(t)

  await app.inject({ url: `/api/integrations/${integration.id}/sync`, method: 'POST', headers: admin.headers })
  let connection = await app.models.Integration.findById(integration.id)
  assert.strictEqual(connection?.syncingSince, undefined)

  await stub.close()
  const failed = await app.inject({
    url: `/api/integrations/${integration.id}/sync`, method: 'POST', headers: admin.headers
  })
  assert.strictEqual(JSON.parse(failed.payload).status, 'failed')

  connection = await app.models.Integration.findById(integration.id)
  // A failure that left the claim behind would block every later run.
  assert.strictEqual(connection?.syncingSince, undefined)
})

test('the integration reports whether a sync is in flight', async (t) => {
  const { app, admin, integration } = await setup(t)
  const connection = await app.models.Integration.findById(integration.id)

  const claim = await claimSync(app, connection!._id, connection!.orgId)
  const busy = await app.inject({ url: `/api/integrations/${integration.id}`, headers: admin.headers })
  assert.strictEqual(JSON.parse(busy.payload).syncing, true)

  await releaseSync(app, connection!._id, claim!)
  const idle = await app.inject({ url: `/api/integrations/${integration.id}`, headers: admin.headers })
  assert.strictEqual(JSON.parse(idle.payload).syncing, false)
})

test('a failure that may clear up is retried later the same day', async (t) => {
  const { app, admin, integration, stub } = await setup(t)
  await app.inject({
    url: `/api/integrations/${integration.id}/schedule`,
    method: 'PUT',
    headers: admin.headers,
    payload: { enabled: true, hourLocal: 0, minuteLocal: 0 }
  })

  await stub.close()
  await tick(app)

  const connection = await app.models.Integration.findById(integration.id)
  assert.strictEqual(connection?.schedule.attemptsToday, 1)
  assert.ok(connection?.schedule.nextAttemptAt instanceof Date)
  // The day is not written off yet, so the next attempt can still complete it.
  assert.strictEqual(connection?.schedule.lastRunLocalDate, undefined)

  // The backoff has not elapsed, so an immediate tick does nothing.
  assert.strictEqual(await tick(app), 0)
})

test('a failure that will repeat identically is not retried', async (t) => {
  const { app, admin, integration } = await setup(t)
  await app.inject({
    url: `/api/integrations/${integration.id}/schedule`,
    method: 'PUT',
    headers: admin.headers,
    payload: { enabled: true, hourLocal: 0, minuteLocal: 0 }
  })

  // Wrong credentials will be just as wrong in two hours, and retrying them
  // only piles up failed logins in the customer's system.
  const stub = await startStubProvider({ password: 'rotated' })
  t.after(() => stub.close())
  await app.models.Integration.updateOne(
    { _id: integration.id },
    { 'config.baseUrl': stub.baseUrl }
  )

  await tick(app)

  const connection = await app.models.Integration.findById(integration.id)
  assert.ok(connection?.schedule.lastRunLocalDate)
  assert.strictEqual(connection?.schedule.nextAttemptAt, undefined)
  assert.strictEqual(connection?.status, 'error')

  // Nothing more today.
  assert.strictEqual(await tick(app), 0)
})

test('retries stop after three attempts', async (t) => {
  const { app, admin, integration, stub } = await setup(t)
  await app.inject({
    url: `/api/integrations/${integration.id}/schedule`,
    method: 'PUT',
    headers: admin.headers,
    payload: { enabled: true, hourLocal: 0, minuteLocal: 0 }
  })
  await stub.close()

  for (let attempt = 1; attempt <= 3; attempt++) {
    // Clear the backoff so the next attempt is due immediately.
    await app.models.Integration.updateOne(
      { _id: integration.id },
      { $unset: { 'schedule.nextAttemptAt': '' } }
    )
    assert.strictEqual(await tick(app), 1, `attempt ${attempt} should run`)
  }

  const connection = await app.models.Integration.findById(integration.id)
  assert.strictEqual(connection?.schedule.attemptsToday, 3)
  assert.ok(connection?.schedule.lastRunLocalDate)

  // The budget is spent; the connection waits for tomorrow.
  await app.models.Integration.updateOne(
    { _id: integration.id },
    { $unset: { 'schedule.nextAttemptAt': '' } }
  )
  assert.strictEqual(await tick(app), 0)
})

test("yesterday's failures do not spend today's budget", async (t) => {
  const { app, admin, integration } = await setup(t)

  await app.inject({
    url: `/api/integrations/${integration.id}/schedule`,
    method: 'PUT',
    headers: admin.headers,
    payload: { enabled: true, hourLocal: 0, minuteLocal: 0 }
  })

  // A connection that spent yesterday failing and gave up. The count is left
  // behind on purpose, so the Integrations view can still show it.
  await app.models.Integration.updateOne(
    { _id: integration.id },
    {
      $set: {
        'schedule.attemptsToday': 3,
        'schedule.attemptsLocalDate': '2026-08-31',
        'schedule.lastRunLocalDate': '2026-08-31'
      }
    }
  )

  // Something the sync will trip over, so today's first attempt fails too.
  await app.models.Integration.updateOne(
    { _id: integration.id },
    { 'config.baseUrl': 'http://127.0.0.1:9' }
  )

  assert.strictEqual(await tick(app), 1)

  const connection = await app.models.Integration.findById(integration.id)

  // One attempt made today, not a fourth on top of yesterday's three — and a
  // retry is waiting, rather than the day being written off on the first try.
  assert.strictEqual(connection?.schedule.attemptsToday, 1)
  assert.strictEqual(connection?.schedule.attemptsLocalDate, localDateKey(new Date(), app.config.TIMEZONE))
  assert.ok(connection?.schedule.nextAttemptAt instanceof Date)
  assert.strictEqual(connection?.schedule.lastRunLocalDate, '2026-08-31')
})

test('a run that gets through clears the count and the day it belonged to', async (t) => {
  const { app, integration } = await setup(t)

  await app.models.Integration.updateOne(
    { _id: integration.id },
    {
      $set: {
        'schedule.enabled': true,
        'schedule.hourLocal': 0,
        'schedule.minuteLocal': 0,
        'schedule.attemptsToday': 2,
        'schedule.attemptsLocalDate': '2026-08-31'
      }
    }
  )

  assert.strictEqual(await tick(app), 1)

  const connection = await app.models.Integration.findById(integration.id)
  assert.strictEqual(connection?.schedule.attemptsToday, 0)
  assert.strictEqual(connection?.schedule.attemptsLocalDate, undefined)
})

test('a run that lost its claim cannot release the one that replaced it', async (t) => {
  const { app, integration } = await setup(t)
  const connection = await app.models.Integration.findById(integration.id)

  // A run that started half an hour ago and is still going: a large tenant,
  // where storing read every record the connection has ever produced.
  const overran = new Date(Date.now() - 31 * 60 * 1000)
  const first = await claimSync(app, connection!._id, connection!.orgId, overran)
  assert.ok(first)

  // Another instance ticks, sees a claim past the stale window, and takes it.
  const second = await claimSync(app, connection!._id, connection!.orgId)
  assert.ok(second)

  // The first run finally finishes and gives the connection back.
  await releaseSync(app, connection!._id, first)

  // It must not have given back somebody else's. Unsetting the field here
  // would let a third run start beside the second, and the two would mark each
  // other's records as missing — the overlap this lock exists to prevent.
  const stored = await app.models.Integration.findById(integration.id)
  assert.strictEqual(stored?.syncingSince?.getTime(), second.getTime())
  assert.strictEqual(await claimSync(app, connection!._id, connection!.orgId), null)
})

test('the run that holds the claim can still give it back', async (t) => {
  const { app, integration } = await setup(t)
  const connection = await app.models.Integration.findById(integration.id)

  const claim = await claimSync(app, connection!._id, connection!.orgId)
  await releaseSync(app, connection!._id, claim!)

  const stored = await app.models.Integration.findById(integration.id)
  assert.strictEqual(stored?.syncingSince, undefined)
})
