import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase, signIn } from '../../helper'
import { startStubProvider, StubProvider } from '../../providers/allcall-pms/stub-server'
import { computeMetrics } from '../../../src/modules/metrics/collector.service'

async function setup (t: any, stubOptions = {}) {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })
  const stub: StubProvider = await startStubProvider(stubOptions)
  t.after(() => stub.close())

  const project = await app.inject({
    url: '/api/projects',
    method: 'POST',
    headers: admin.headers,
    payload: { name: '112 System' }
  })

  const integration = await app.inject({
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

  return { app, admin, stub, integration: JSON.parse(integration.payload) }
}

test('a sync stores every payload and reports what it collected', async (t) => {
  const { app, admin, integration } = await setup(t)

  const res = await app.inject({
    url: `/api/integrations/${integration.id}/sync`,
    method: 'POST',
    headers: admin.headers
  })

  assert.strictEqual(res.statusCode, 200)
  const body = JSON.parse(res.payload)
  assert.strictEqual(body.status, 'success')
  assert.strictEqual(body.counts.tasks, 2)
  assert.strictEqual(body.counts.actions, 2)
  assert.strictEqual(body.counts.tasksStored, 2)
  assert.strictEqual(body.counts.actionsStored, 2)

  // One document per record, not one per response: a few thousand tasks with
  // their actions would exceed what a single document can hold, and the
  // failure would come before anything was stored.
  assert.strictEqual(await app.models.RawEvent.countDocuments(), 2)

  // The payload is the node with the context it was found in, so a mapping fix
  // can be replayed without walking the tree again.
  const stored = await app.models.RawEvent.findOne({ kind: 'task', externalId: '3.4' })
  assert.strictEqual((stored?.payload as any).node.actions.length, 2)
  assert.strictEqual((stored?.payload as any).stageExternalId, '1')
  assert.strictEqual((stored?.payload as any).groupLabel, 'Architecture & Technical Design')
  assert.strictEqual((stored?.payload as any).parentExternalId, '1')
})

test('an unreachable provider marks the connection as failed', async (t) => {
  const { app, admin, integration, stub } = await setup(t)
  await stub.close()

  const res = await app.inject({
    url: `/api/integrations/${integration.id}/sync`,
    method: 'POST',
    headers: admin.headers
  })

  assert.strictEqual(JSON.parse(res.payload).status, 'failed')

  const connection = await app.models.Integration.findById(integration.id)
  assert.strictEqual(connection?.status, 'error')
  assert.ok(connection?.lastError?.message)
})

test('the provider token is cached encrypted and reused by the next sync', async (t) => {
  const { app, admin, integration, stub } = await setup(t)

  await app.inject({ url: `/api/integrations/${integration.id}/sync`, method: 'POST', headers: admin.headers })
  const afterFirst = stub.loginCount()

  await app.inject({ url: `/api/integrations/${integration.id}/sync`, method: 'POST', headers: admin.headers })

  assert.strictEqual(afterFirst, 1)
  assert.strictEqual(stub.loginCount(), 1)

  const stored = await app.models.Integration
    .findById(integration.id)
    .select('+tokenCache')
  assert.ok(stored?.tokenCache?.ciphertext)
  // The token is not readable from the database.
  assert.ok(!JSON.stringify(stored?.tokenCache).includes('token-1'))
})

test('sync runs are recorded and listed newest first', async (t) => {
  const { app, admin, integration } = await setup(t)

  await app.inject({ url: `/api/integrations/${integration.id}/sync`, method: 'POST', headers: admin.headers })
  await app.inject({ url: `/api/integrations/${integration.id}/sync`, method: 'POST', headers: admin.headers })

  const res = await app.inject({ url: `/api/integrations/${integration.id}/sync-runs`, headers: admin.headers })
  const body = JSON.parse(res.payload)

  assert.strictEqual(body.total, 2)
  assert.strictEqual(body.items[0].status, 'success')
  assert.ok(body.items[0].durationMs >= 0)
  assert.ok(body.items[0].startedAt >= body.items[1].startedAt)
})

test('testing a connection reports success and failure as results', async (t) => {
  const { app, admin, integration } = await setup(t)

  const ok = await app.inject({
    url: `/api/integrations/${integration.id}/test`,
    method: 'POST',
    headers: admin.headers
  })
  assert.strictEqual(JSON.parse(ok.payload).ok, true)

  // Point the connection at a port nothing is listening on.
  await app.models.Integration.updateOne(
    { _id: integration.id },
    { 'config.baseUrl': 'http://127.0.0.1:1/Task/api/v1' }
  )

  const failed = await app.inject({
    url: `/api/integrations/${integration.id}/test`,
    method: 'POST',
    headers: admin.headers
  })
  assert.strictEqual(failed.statusCode, 200)
  assert.strictEqual(JSON.parse(failed.payload).ok, false)

  const connection = await app.models.Integration.findById(integration.id)
  assert.strictEqual(connection?.status, 'error')
})

test('testing a disabled connection does not switch it back on', async (t) => {
  const { app, admin, integration } = await setup(t)
  await app.models.Integration.updateOne({ _id: integration.id }, { status: 'disabled' })

  const ok = await app.inject({
    url: `/api/integrations/${integration.id}/test`,
    method: 'POST',
    headers: admin.headers
  })
  assert.strictEqual(JSON.parse(ok.payload).ok, true)
  assert.strictEqual((await app.models.Integration.findById(integration.id))?.status, 'disabled')

  await app.models.Integration.updateOne(
    { _id: integration.id },
    { 'config.baseUrl': 'http://127.0.0.1:1/Task/api/v1' }
  )

  const failed = await app.inject({
    url: `/api/integrations/${integration.id}/test`,
    method: 'POST',
    headers: admin.headers
  })
  assert.strictEqual(JSON.parse(failed.payload).ok, false)

  // The failure is still recorded, so whoever is about to re-enable it can see why not to.
  const connection = await app.models.Integration.findById(integration.id)
  assert.strictEqual(connection?.status, 'disabled')
  assert.ok(connection?.lastError?.message)

  // And a sync stays refused.
  const sync = await app.inject({
    url: `/api/integrations/${integration.id}/sync`, method: 'POST', headers: admin.headers
  })
  assert.strictEqual(sync.statusCode, 409)
})

test('a run that did not complete does not look like a fresh read', async (t) => {
  const { app, admin, integration } = await setup(t)
  await app.inject({ url: `/api/integrations/${integration.id}/sync`, method: 'POST', headers: admin.headers })

  const after = await app.models.Integration.findById(integration.id)
  const firstSuccess = after?.lastSuccessfulSyncAt

  // A later stage fails from here on. The fetch still works, so records were
  // collected — but the pipeline did not finish.
  const original = app.models.MetricSnapshot.bulkWrite
  app.models.MetricSnapshot.bulkWrite = () => { throw new Error('measuring failed') }
  t.after(() => { app.models.MetricSnapshot.bulkWrite = original })

  const broken = await app.inject({
    url: `/api/integrations/${integration.id}/sync`, method: 'POST', headers: admin.headers
  })
  const body = JSON.parse(broken.payload)

  assert.strictEqual(body.status, 'partial')

  const connection = await app.models.Integration.findById(integration.id)
  // The data-freshness signal reads this: a connection whose storing has
  // been broken for a week must not look as though it were read this morning.
  assert.deepStrictEqual(connection?.lastSuccessfulSyncAt, firstSuccess)
  assert.ok(connection!.lastSyncAt! > firstSuccess!)
  assert.ok(connection?.lastError?.message)
})

test('buffering the payloads is not allowed to stop the rest of the run', async (t) => {
  const { app, admin, integration } = await setup(t)

  // The payloads cannot be buffered from here on.
  const original = app.models.RawEvent.bulkWrite
  app.models.RawEvent.bulkWrite = () => { throw new Error('buffer unavailable') }
  t.after(() => { app.models.RawEvent.bulkWrite = original })

  const res = await app.inject({
    url: `/api/integrations/${integration.id}/sync`, method: 'POST', headers: admin.headers
  })
  const body = JSON.parse(res.payload)

  // The payloads are in memory, so the tasks can still be stored: losing the
  // replay buffer is a warning, not a reason to throw away the fetch.
  assert.strictEqual(body.status, 'success')
  assert.ok(body.warnings.some((warning: any) => warning.scope === 'raw'))
  assert.strictEqual(body.counts.tasksStored, 2)
  assert.ok(await app.models.Task.countDocuments() > 0)
})

test('disconnecting keeps the collected records but marks them as no longer arriving', async (t) => {
  const { app, admin, integration } = await setup(t)
  await app.inject({ url: `/api/integrations/${integration.id}/sync`, method: 'POST', headers: admin.headers })

  const projectId = (await app.models.Task.findOne({}))!.projectId

  const res = await app.inject({
    url: `/api/integrations/${integration.id}`, method: 'DELETE', headers: admin.headers
  })

  const body = JSON.parse(res.payload)
  assert.strictEqual(body.tasksMarkedMissing, 2)
  assert.strictEqual(body.actionsMarkedMissing, 2)
  assert.ok(body.rawEventsRemoved > 0)

  // Nothing is lost: the history behind past measurements is still there.
  assert.strictEqual(await app.models.Task.countDocuments(), 2)
  for (const item of await app.models.Task.find({})) {
    assert.ok(item.missingSince instanceof Date)
  }

  // And with the connection gone nothing is measured from them: no figure,
  // rather than a zero nobody counted.
  const orgId = (await app.models.Task.findOne({}))!.orgId
  const measurements = await computeMetrics(app, { orgId, projectId })
  assert.ok(!measurements.some((measurement) => measurement.key === 'tasks_total'))
})

test('the run history can be paged, and says how much of it there is', async (t) => {
  const { app, admin, integration } = await setup(t)

  for (let n = 0; n < 4; n++) {
    await app.inject({
      url: `/api/integrations/${integration.id}/sync`, method: 'POST', headers: admin.headers
    })
  }

  const page = await app.inject({
    url: `/api/integrations/${integration.id}/sync-runs?limit=2`, headers: admin.headers
  })
  const body = JSON.parse(page.payload)

  // Four runs, two on this page. Reporting two as the total is what the
  // "N runs so far" line underneath used to be built from.
  assert.strictEqual(body.items.length, 2)
  assert.strictEqual(body.total, 4)
  assert.strictEqual(body.limit, 2)
  assert.strictEqual(body.offset, 0)

  const next = await app.inject({
    url: `/api/integrations/${integration.id}/sync-runs?limit=2&offset=2`, headers: admin.headers
  })
  const second = JSON.parse(next.payload)
  assert.strictEqual(second.items.length, 2)
  assert.strictEqual(second.total, 4)

  // Newest first, and no run appears on both pages.
  const ids = [...body.items, ...second.items].map((run: any) => run.id)
  assert.strictEqual(new Set(ids).size, 4)
})

test('a stored address that now points inside is refused before anything is fetched', async (t) => {
  const { app, admin, integration } = await setup(t)

  // The address passed the guard when the connection was saved. Changed here
  // the way DNS would change it: the configuration an administrator wrote is
  // untouched, and the name behind it now resolves somewhere internal.
  await app.models.Integration.updateOne(
    { _id: integration.id },
    { 'config.baseUrl': 'http://169.254.169.254/Task/api/v1' }
  )

  const res = await app.inject({
    url: `/api/integrations/${integration.id}/sync`, method: 'POST', headers: admin.headers
  })

  // The metadata service hands out credentials for the deployment itself, so
  // "an administrator can aim a sync at it" is a tenancy boundary, not a bug
  // in someone's configuration.
  const body = JSON.parse(res.payload)
  assert.strictEqual(body.status, 'failed')
  // The metadata address is refused unconditionally, not as "a private network
  // an operator could permit" — no allow-list entry opens it.
  assert.match(body.errors[0].message, /not permitted/)

  // Refused before the request was made, not after it came back.
  assert.strictEqual(await app.models.SyncRun.countDocuments({ status: 'success' }), 0)
  assert.strictEqual(await app.models.RawEvent.countDocuments(), 0)
})

test('syncing twice leaves one buffered payload per record, not two', async (t) => {
  const { app, admin, integration } = await setup(t)

  const run = () => app.inject({
    url: `/api/integrations/${integration.id}/sync`, method: 'POST', headers: admin.headers
  })

  await run()
  const afterFirst = await app.models.RawEvent.countDocuments()
  assert.ok(afterFirst > 0)

  await run()
  await run()

  // A replay needs what the provider says now. Appending stored a task nobody
  // had touched in a month once for every morning it was read — thirty copies
  // of one unchanged record.
  assert.strictEqual(await app.models.RawEvent.countDocuments(), afterFirst)
})

test('a buffered payload follows the provider rather than piling up beside it', async (t) => {
  const { app, admin, integration, stub } = await setup(t)

  const run = () => app.inject({
    url: `/api/integrations/${integration.id}/sync`, method: 'POST', headers: admin.headers
  })

  await run()
  const before = await app.models.RawEvent.findOne({ externalId: '3.4' })
  assert.ok(before)

  stub.setStatus('3.4', 'DONE')
  await run()

  const after = await app.models.RawEvent.findOne({ externalId: '3.4' })

  // Same row, new contents: the buffer says what the source says today.
  assert.strictEqual(after?._id.toHexString(), before!._id.toHexString())
  assert.strictEqual((after?.payload as { node?: { status?: string } })?.node?.status, 'DONE')
  assert.ok(after!.fetchedAt > before!.fetchedAt)
})
