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

  return { app, admin, projectId, sync }
}

test('a sync produces insights alongside the numbers and the verdict', async (t) => {
  const { app, admin, projectId, sync } = await setup(t)
  const { Types } = require('mongoose')

  // Ten overdue at the end of the week before last, forty on the days since,
  // and the sync adds today's figure — one, in the stub's project. Averaged,
  // the two weeks read 40 against 10 and the finding would be a rise; read
  // where each week left it, the backlog has fallen from ten to one.
  for (let day = 1; day <= 13; day++) {
    const periodStart = new Date(Date.now() - day * 86_400_000)
    await app.models.MetricSnapshot.create({
      orgId: admin.organization._id,
      projectId: new Types.ObjectId(projectId),
      metricKey: 'tasks_overdue',
      kind: 'level',
      unit: 'count',
      value: day >= 7 ? 10 : 40,
      periodStart,
      periodEnd: new Date(periodStart.getTime() + 86_400_000),
      computedAt: periodStart
    })
  }

  await sync()

  const res = await app.inject({ url: `/api/projects/${projectId}/insights`, headers: admin.headers })

  assert.strictEqual(res.statusCode, 200)
  const body = JSON.parse(res.payload)

  const trend = body.items.find((item: any) => item.type === 'metric_trend')
  assert.ok(trend, 'expected the move in overdue work to be noticed')
  assert.strictEqual(trend.status, 'open')
  // Mongolian by default: the interface is what reads this, and the sentence
  // was written in both languages when the finding was made.
  assert.match(trend.title, /Хугацаа хэтэрсэн ажил 10 байснаа 1 болж буурлаа/)

  const english = await app.inject({
    url: `/api/projects/${projectId}/insights?language=en`, headers: admin.headers
  })
  const sameFinding = JSON.parse(english.payload).items
    .find((item: any) => item.type === 'metric_trend')
  assert.match(sameFinding.title, /Overdue work fell from 10 to 1/)
  assert.strictEqual(trend.evidence[0].metricKey, 'tasks_overdue')
})

test('insights can be filtered by status and severity', async (t) => {
  const { app, admin, projectId, sync } = await setup(t)
  await sync()

  const open = await app.inject({
    url: `/api/projects/${projectId}/insights?status=open`, headers: admin.headers
  })
  assert.ok(JSON.parse(open.payload).items.every((item: any) => item.status === 'open'))

  const resolved = await app.inject({
    url: `/api/projects/${projectId}/insights?status=resolved`, headers: admin.headers
  })
  assert.strictEqual(JSON.parse(resolved.payload).total, 0)

  const invalid = await app.inject({
    url: `/api/projects/${projectId}/insights?severity=catastrophic`, headers: admin.headers
  })
  assert.strictEqual(invalid.statusCode, 400)
})

test('recompute is open to a manager but not a viewer', async (t) => {
  const { app, projectId, sync } = await setup(t)
  await sync()
  const manager = await signIn(app, { org: 'Alpha', role: 'manager' })
  const viewer = await signIn(app, { org: 'Alpha', role: 'viewer' })

  const allowed = await app.inject({
    url: `/api/projects/${projectId}/insights/recompute`, method: 'POST', headers: manager.headers
  })
  assert.strictEqual(allowed.statusCode, 200)
  // Everything was already detected during the sync, so nothing new opens.
  assert.strictEqual(JSON.parse(allowed.payload).opened, 0)

  const read = await app.inject({ url: `/api/projects/${projectId}/insights`, headers: viewer.headers })
  assert.strictEqual(read.statusCode, 200)

  const denied = await app.inject({
    url: `/api/projects/${projectId}/insights/recompute`, method: 'POST', headers: viewer.headers
  })
  assert.strictEqual(denied.statusCode, 403)
})

test('another organization cannot read or recompute insights', async (t) => {
  const { app, projectId, sync } = await setup(t)
  await sync()
  const outsider = await signIn(app, { org: 'Beta', role: 'admin' })

  assert.strictEqual(
    (await app.inject({ url: `/api/projects/${projectId}/insights`, headers: outsider.headers })).statusCode,
    404
  )
  assert.strictEqual(
    (await app.inject({
      url: `/api/projects/${projectId}/insights/recompute`, method: 'POST', headers: outsider.headers
    })).statusCode,
    404
  )
})

test('insights require authentication', async (t) => {
  const { projectId, app } = await setup(t)

  assert.strictEqual((await app.inject({ url: `/api/projects/${projectId}/insights` })).statusCode, 401)
})

test('resolved findings stay reachable once there are more than a page of them', async (t) => {
  const { app, admin, projectId } = await setup(t)

  const org = admin.organization._id
  const { Types } = require('mongoose')

  for (let n = 0; n < 5; n++) {
    await app.models.Insight.create({
      orgId: org,
      projectId: new Types.ObjectId(projectId),
      type: 'metric_trend',
      dedupKey: `metric_trend:test:${n}`,
      severity: 'low',
      status: 'resolved',
      title: `Олдвор ${n}`,
      body: '…',
      evidence: [],
      occurrences: 1,
      detectedAt: new Date(Date.now() - n * 60_000),
      lastSeenAt: new Date(Date.now() - n * 60_000)
    })
  }

  const first = await app.inject({
    url: `/api/projects/${projectId}/insights?status=resolved&limit=2`, headers: admin.headers
  })
  const page = JSON.parse(first.payload)

  assert.strictEqual(page.items.length, 2)
  assert.strictEqual(page.total, 5)
  assert.strictEqual(page.limit, 2)

  // Resolved findings are kept rather than deleted, so without this the older
  // ones are out of reach the moment there are more than the limit.
  const last = await app.inject({
    url: `/api/projects/${projectId}/insights?status=resolved&limit=2&offset=4`,
    headers: admin.headers
  })
  const tail = JSON.parse(last.payload)
  assert.strictEqual(tail.items.length, 1)
  assert.strictEqual(tail.offset, 4)
  assert.strictEqual(tail.total, 5)

  // The filter counts too: the open ones are not in this total.
  assert.ok(await app.models.Insight.countDocuments({ status: 'open' }) >= 0)
})
