import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase, signIn } from '../../helper'
import { startStubProvider } from '../../providers/allcall-pms/stub-server'

async function setup (t: any) {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })
  const stub = await startStubProvider()
  t.after(() => stub.close())

  const project = await app.inject({
    url: '/api/projects',
    method: 'POST',
    headers: admin.headers,
    payload: {
      name: '112 System',
      startDate: '2026-08-01T00:00:00.000Z',
      targetDate: '2026-10-01T00:00:00.000Z'
    }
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

  return { app, admin, stub, projectId, sync }
}

test('a sync measures the project as well as collecting it', async (t) => {
  const { app, admin, projectId, sync } = await setup(t)

  const result = await sync()
  assert.ok(JSON.parse(result.payload).counts.metrics > 0)

  const res = await app.inject({ url: `/api/projects/${projectId}/metrics/latest`, headers: admin.headers })
  assert.strictEqual(res.statusCode, 200)

  const body = JSON.parse(res.payload)
  const value = (key: string) => body.items.find((item: any) => item.metricKey === key)?.value

  // The stub returns a heading with one piece of work under it, and two
  // updates reported on the work, one of them already accepted.
  //
  // Both records are stored and only the work is counted: a heading's figures
  // are rolled up from its children, so counting it beside them would count
  // the same work twice.
  assert.strictEqual(await app.models.Task.countDocuments({}), 2)
  assert.strictEqual(value('tasks_total'), 1)
  assert.strictEqual(value('tasks_done'), 0)
  assert.strictEqual(value('pending_actions'), 1)

  // Every number carries the moment it was measured: a figure without its age
  // can be a week old and still look current.
  assert.ok(body.asOf)
})

test('the series can be filtered by key and rejects unknown ones', async (t) => {
  const { app, admin, projectId, sync } = await setup(t)
  await sync()

  const filtered = await app.inject({
    url: `/api/projects/${projectId}/metrics?keys=tasks_total,pending_actions`,
    headers: admin.headers
  })
  const body = JSON.parse(filtered.payload)
  assert.strictEqual(body.total, 2)
  assert.deepStrictEqual(
    body.items.map((item: any) => item.metricKey).sort(),
    ['pending_actions', 'tasks_total']
  )

  const unknown = await app.inject({
    url: `/api/projects/${projectId}/metrics?keys=made_up_metric`,
    headers: admin.headers
  })
  assert.strictEqual(unknown.statusCode, 400)
  assert.match(JSON.parse(unknown.payload).message, /Unknown metric keys/)
})

test('recompute is available to a manager but not a viewer', async (t) => {
  const { app, projectId, sync } = await setup(t)
  await sync()

  const manager = await signIn(app, { org: 'Alpha', role: 'manager' })
  const viewer = await signIn(app, { org: 'Alpha', role: 'viewer' })

  const allowed = await app.inject({
    url: `/api/projects/${projectId}/metrics/recompute`, method: 'POST', headers: manager.headers
  })
  assert.strictEqual(allowed.statusCode, 200)
  const body = JSON.parse(allowed.payload)
  assert.deepStrictEqual(Object.keys(body).sort(), ['metricsWritten', 'periodStart'])
  assert.ok(body.metricsWritten > 0)
  // What it says it wrote is what is stored for that day.
  const rows = await app.models.MetricSnapshot.countDocuments({ periodStart: new Date(body.periodStart) })
  assert.strictEqual(rows, body.metricsWritten)

  const denied = await app.inject({
    url: `/api/projects/${projectId}/metrics/recompute`, method: 'POST', headers: viewer.headers
  })
  assert.strictEqual(denied.statusCode, 403)
})

test('metrics of another organization are not reachable', async (t) => {
  const { app, projectId, sync } = await setup(t)
  await sync()
  const outsider = await signIn(app, { org: 'Beta', role: 'admin' })

  for (const url of [
    `/projects/${projectId}/metrics/latest`,
    `/projects/${projectId}/metrics`
  ]) {
    const res = await app.inject({ url, headers: outsider.headers })
    // Not 403: the API must not confirm that the project exists.
    assert.strictEqual(res.statusCode, 404)
  }

  const recompute = await app.inject({
    url: `/api/projects/${projectId}/metrics/recompute`, method: 'POST', headers: outsider.headers
  })
  assert.strictEqual(recompute.statusCode, 404)
})

test('a project with nothing collected reports no metrics rather than failing', async (t) => {
  const { app, admin } = await setup(t)

  const empty = await app.inject({
    url: '/api/projects', method: 'POST', headers: admin.headers, payload: { name: 'Untouched' }
  })
  const emptyId = JSON.parse(empty.payload).id

  const res = await app.inject({ url: `/api/projects/${emptyId}/metrics/latest`, headers: admin.headers })

  assert.strictEqual(res.statusCode, 200)
  assert.deepStrictEqual(JSON.parse(res.payload), { items: [], asOf: null })
})

test('metrics require authentication', async (t) => {
  const { app, projectId } = await setup(t)

  assert.strictEqual((await app.inject({ url: `/api/projects/${projectId}/metrics/latest` })).statusCode, 401)
})

test('the phases are no longer served on their own', async (t) => {
  const { app, admin, projectId, sync } = await setup(t)
  await sync()

  // They are AllCall's, and only weight its progress figure.
  const res = await app.inject({ url: `/api/projects/${projectId}/stages`, headers: admin.headers })
  assert.strictEqual(res.statusCode, 404)
})

test('a series longer than the limit says so instead of pretending it is whole', async (t) => {
  const { app, admin, projectId, sync } = await setup(t)
  await sync()

  const cut = await app.inject({
    url: `/api/projects/${projectId}/metrics?limit=3`,
    headers: admin.headers
  })

  const body = JSON.parse(cut.payload)

  // A long window is cut at its oldest end, which on a chart is the left edge
  // quietly going missing. Reporting `items.length` as the total would tell a
  // caller the whole series had arrived.
  assert.strictEqual(body.items.length, 3)
  assert.strictEqual(body.limit, 3)
  assert.ok(body.total > 3, `total was ${body.total}`)
})

test('a series that fits reports its own size', async (t) => {
  const { app, admin, projectId, sync } = await setup(t)
  await sync()

  const whole = await app.inject({
    url: `/api/projects/${projectId}/metrics?keys=tasks_total`,
    headers: admin.headers
  })

  const body = JSON.parse(whole.payload)
  assert.strictEqual(body.total, body.items.length)
})

test('rows left behind by a removed metric are not read back', async (t) => {
  const { app, admin, projectId, sync } = await setup(t)
  await sync()

  // Written before `claimed_progress_gap` left the catalogue. The rows stay in
  // the collection, and the response schema has no name for them.
  const latest = await app.models.MetricSnapshot.findOne({ projectId }).sort({ periodStart: -1 }).lean()
  await app.models.MetricSnapshot.create({
    orgId: latest!.orgId,
    projectId: latest!.projectId,
    metricKey: 'claimed_progress_gap',
    kind: 'level',
    unit: 'count',
    value: 50,
    periodStart: latest!.periodStart,
    periodEnd: latest!.periodEnd,
    computedAt: new Date(latest!.computedAt.getTime() + 1000)
  } as any)

  const current = await app.inject({ url: `/api/projects/${projectId}/metrics/latest`, headers: admin.headers })
  assert.strictEqual(current.statusCode, 200, current.payload)
  const currentBody = JSON.parse(current.payload)
  assert.ok(!currentBody.items.some((item: any) => item.metricKey === 'claimed_progress_gap'))
  // Nor does its newer timestamp stand in as the age of the figures shown.
  assert.strictEqual(currentBody.asOf, latest!.computedAt.toISOString())

  const series = await app.inject({ url: `/api/projects/${projectId}/metrics`, headers: admin.headers })
  assert.strictEqual(series.statusCode, 200, series.payload)
  const seriesBody = JSON.parse(series.payload)
  assert.ok(!seriesBody.items.some((item: any) => item.metricKey === 'claimed_progress_gap'))
  // Counted the same way it is read: the old row is not part of the series.
  const stored = await app.models.MetricSnapshot.countDocuments({ projectId })
  assert.strictEqual(seriesBody.total, stored - 1)
  assert.strictEqual(seriesBody.total, seriesBody.items.length)

  // Asked for by name, it is an unknown key like any other.
  const named = await app.inject({
    url: `/api/projects/${projectId}/metrics?keys=claimed_progress_gap`,
    headers: admin.headers
  })
  assert.strictEqual(named.statusCode, 400)
})

test('a named series and a mixed request treat a removed metric correctly', async (t) => {
  const { app, admin, projectId, sync } = await setup(t)
  await sync()

  const latest = await app.models.MetricSnapshot.findOne({ projectId }).sort({ periodStart: -1 }).lean()
  await app.models.MetricSnapshot.create({
    orgId: latest!.orgId,
    projectId: latest!.projectId,
    metricKey: 'activities_reported',
    kind: 'flow',
    unit: 'count',
    value: 4,
    periodStart: latest!.periodStart,
    periodEnd: latest!.periodEnd,
    computedAt: latest!.computedAt
  } as any)

  // Asked for by a key that still exists, the old row is neither returned nor
  // counted in `total`.
  const named = await app.inject({
    url: `/api/projects/${projectId}/metrics?keys=tasks_total,pending_actions`,
    headers: admin.headers
  })
  assert.strictEqual(named.statusCode, 200, named.payload)
  const body = JSON.parse(named.payload)
  const stored = await app.models.MetricSnapshot.countDocuments({
    projectId, metricKey: { $in: ['tasks_total', 'pending_actions'] }
  })
  assert.ok(stored > 0)
  assert.strictEqual(body.total, stored)
  assert.strictEqual(body.items.length, stored)
  assert.ok(body.items.every((item: any) => ['tasks_total', 'pending_actions'].includes(item.metricKey)))

  // A removed key beside a valid one is still a bad request, and names the
  // key that is wrong.
  const mixed = await app.inject({
    url: `/api/projects/${projectId}/metrics?keys=tasks_total,activities_reported`,
    headers: admin.headers
  })
  assert.strictEqual(mixed.statusCode, 400, mixed.payload)
  assert.match(JSON.parse(mixed.payload).message, /activities_reported/)
  assert.doesNotMatch(JSON.parse(mixed.payload).message, /tasks_total/)
})
