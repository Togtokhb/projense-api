import { test } from 'node:test'
import * as assert from 'node:assert'
import { Types } from 'mongoose'
import { build, resetDatabase, signIn } from '../../helper'
import { startStubProvider } from '../../providers/allcall-pms/stub-server'
import { defaultHealthRules } from '../../../src/modules/health/health-rules'
import { evaluateHealth } from '../../../src/modules/health/health.service'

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

  return { app, admin, projectId, sync }
}

test('a sync produces a verdict along with the numbers', async (t) => {
  const { app, admin, projectId, sync } = await setup(t)

  await sync()

  const res = await app.inject({ url: `/api/projects/${projectId}/health`, headers: admin.headers })
  assert.strictEqual(res.statusCode, 200)

  const body = JSON.parse(res.payload)
  // The stub's data is half finished with an update waiting, against a plan
  // that is already a month in.
  assert.ok(['healthy', 'at_risk', 'critical'].includes(body.status))
  assert.ok(body.evaluatedAt)
  assert.ok(Array.isArray(body.rules) && body.rules.length > 0)

  // Every reason carries the metric and the number behind it.
  for (const signal of body.signals) {
    assert.ok(signal.metricKey)
    assert.strictEqual(typeof signal.value, 'number')
    assert.ok(signal.message.length > 0)
  }
})

test('the project list carries the verdict for a portfolio view', async (t) => {
  const { app, admin, sync } = await setup(t)
  await sync()

  const res = await app.inject({ url: '/api/projects', headers: admin.headers })
  const [project] = JSON.parse(res.payload).items

  // A portfolio screen shows a status per project; reading it from the project
  // keeps that one query rather than one per row.
  assert.ok(['healthy', 'at_risk', 'critical'].includes(project.health))
})

test('a manager can change the thresholds and see the verdict follow', async (t) => {
  const { app, admin, projectId, sync } = await setup(t)
  await sync()
  const manager = await signIn(app, { org: 'Alpha', role: 'manager' })

  // One rule, set so that anything at all is critical.
  const strict = await app.inject({
    url: `/api/projects/${projectId}/health-rules`,
    method: 'PUT',
    headers: manager.headers,
    payload: {
      rules: [
        { signal: 'overdue', metricKey: 'overdue_ratio', op: '>', atRisk: -1, critical: -1 }
      ]
    }
  })
  assert.strictEqual(strict.statusCode, 200)
  assert.strictEqual(JSON.parse(strict.payload).rules.length, 1)

  // The verdict follows at the next evaluation, which only a sync performs:
  // the saved thresholds are what it reads.
  const verdict = await evaluateHealth(app, {
    orgId: admin.organization._id,
    projectId: new Types.ObjectId(projectId)
  })
  assert.strictEqual(verdict.status, 'critical')

  // An empty list restores the defaults.
  const restored = await app.inject({
    url: `/api/projects/${projectId}/health-rules`,
    method: 'PUT',
    headers: manager.headers,
    payload: { rules: [] }
  })
  assert.ok(JSON.parse(restored.payload).rules.length > 1)
})

test('the verdict says so when the data behind it has gone old', async (t) => {
  const { app, admin, projectId, sync } = await setup(t)
  await sync()

  const fresh = await app.inject({ url: `/api/projects/${projectId}/health`, headers: admin.headers })
  assert.strictEqual(fresh.json().stale, false)

  // Pushed past the threshold without re-evaluating anything: how old the data
  // is is asked when somebody looks, not written into the verdict.
  await app.models.Integration.updateOne(
    { projectId },
    { lastSuccessfulSyncAt: new Date(Date.now() - 50 * 3_600_000) }
  )

  const old = await app.inject({ url: `/api/projects/${projectId}/health`, headers: admin.headers })
  assert.strictEqual(old.json().stale, true)
  // The verdict itself has not moved; only the caveat on it.
  assert.strictEqual(old.json().status, fresh.json().status)
})

test('thresholds in the wrong order are rejected', async (t) => {
  const { app, admin, projectId } = await setup(t)

  const res = await app.inject({
    url: `/api/projects/${projectId}/health-rules`,
    method: 'PUT',
    headers: admin.headers,
    payload: {
      // Critical easier to cross than at-risk would make every at-risk signal
      // critical instead.
      rules: [{ signal: 'overdue', metricKey: 'overdue_ratio', op: '>', atRisk: 0.5, critical: 0.1 }]
    }
  })

  assert.strictEqual(res.statusCode, 400)
  assert.match(JSON.parse(res.payload).message, /beyond the at-risk one/)
})

test('a rule naming a metric that does not exist is rejected', async (t) => {
  const { app, admin, projectId } = await setup(t)

  const res = await app.inject({
    url: `/api/projects/${projectId}/health-rules`,
    method: 'PUT',
    headers: admin.headers,
    payload: { rules: [{ signal: 'invented', metricKey: 'made_up_metric', op: '>', atRisk: 1, critical: 2 }] }
  })

  assert.strictEqual(res.statusCode, 400)
})

test('duplicate signals are rejected', async (t) => {
  const { app, admin, projectId } = await setup(t)

  const res = await app.inject({
    url: `/api/projects/${projectId}/health-rules`,
    method: 'PUT',
    headers: admin.headers,
    payload: {
      rules: [
        { signal: 'overdue', metricKey: 'overdue_ratio', op: '>', atRisk: 0.1, critical: 0.2 },
        { signal: 'overdue', metricKey: 'progress_ratio', op: '<', atRisk: 0.5, critical: 0.2 }
      ]
    }
  })

  assert.strictEqual(res.statusCode, 400)
  assert.match(JSON.parse(res.payload).message, /Duplicate signals/)
})

test('a viewer can read the verdict but not change the thresholds', async (t) => {
  const { app, projectId, sync } = await setup(t)
  await sync()
  const viewer = await signIn(app, { org: 'Alpha', role: 'viewer' })

  const read = await app.inject({ url: `/api/projects/${projectId}/health`, headers: viewer.headers })
  assert.strictEqual(read.statusCode, 200)

  const write = await app.inject({
    url: `/api/projects/${projectId}/health-rules`,
    method: 'PUT',
    headers: viewer.headers,
    payload: { rules: [] }
  })
  assert.strictEqual(write.statusCode, 403)
})

test('another organization cannot reach the verdict or the thresholds', async (t) => {
  const { app, projectId, sync } = await setup(t)
  await sync()
  const outsider = await signIn(app, { org: 'Beta', role: 'admin' })

  assert.strictEqual(
    (await app.inject({ url: `/api/projects/${projectId}/health`, headers: outsider.headers })).statusCode,
    404
  )
  assert.strictEqual(
    (await app.inject({
      url: `/api/projects/${projectId}/health-rules`,
      method: 'PUT',
      headers: outsider.headers,
      payload: { rules: [] }
    })).statusCode,
    404
  )
})

test('a rule read back always says whether it is enabled', async (t) => {
  const { app, admin, projectId } = await setup(t)

  const defaults = await app.inject({
    url: `/api/projects/${projectId}/health`, headers: admin.headers
  })

  // Stored without the field when nobody has switched it off, but never sent
  // that way: an absent boolean is easy to read as `false`, which would mark
  // every rule behind the verdict as disabled.
  for (const rule of defaults.json().rules) {
    assert.strictEqual(typeof rule.enabled, 'boolean', rule.signal)
    assert.strictEqual(rule.enabled, true, rule.signal)
  }

  // One switched off, one left out. Both come back stated.
  const written = await app.inject({
    url: `/api/projects/${projectId}/health-rules`,
    method: 'PUT',
    headers: admin.headers,
    payload: {
      rules: [
        { signal: 'overdue', metricKey: 'overdue_ratio', op: '>', atRisk: 0.1, critical: 0.25 },
        {
          signal: 'approval_backlog',
          metricKey: 'oldest_pending_hours',
          op: '>',
          atRisk: 48,
          critical: 120,
          enabled: false
        }
      ]
    }
  })

  assert.strictEqual(written.statusCode, 200)
  assert.deepStrictEqual(
    written.json().rules.map((rule: any) => [rule.signal, rule.enabled]),
    [['overdue', true], ['approval_backlog', false]]
  )

  // And the same on the way out of the verdict.
  const read = await app.inject({
    url: `/api/projects/${projectId}/health`, headers: admin.headers
  })
  assert.deepStrictEqual(
    read.json().rules.map((rule: any) => [rule.signal, rule.enabled]),
    [['overdue', true], ['approval_backlog', false]]
  )
})

test('a stored rule on a metric that has since been removed is left out', async (t) => {
  const { app, admin, projectId, sync } = await setup(t)
  await sync()

  // Saved while `claimed_progress_gap` still existed. The field is not checked
  // on the way back out of the database, so the rule is still stored.
  await app.models.Project.updateOne({ _id: projectId }, {
    $set: {
      healthRules: [
        { signal: 'overdue', metricKey: 'overdue_ratio', op: '>', atRisk: 0.1, critical: 0.25 },
        { signal: 'claimed', metricKey: 'claimed_progress_gap', op: '>', atRisk: 50, critical: 200 }
      ]
    }
  })

  // And measured today, before the release that removed it: a figure far past
  // the rule's threshold, so the rule would fire if it were still read.
  const today = await app.models.MetricSnapshot.findOne({ projectId }).sort({ periodStart: -1 }).lean()
  await app.models.MetricSnapshot.create({
    orgId: today!.orgId,
    projectId: today!.projectId,
    metricKey: 'claimed_progress_gap',
    kind: 'level',
    unit: 'count',
    value: 500,
    periodStart: today!.periodStart,
    periodEnd: today!.periodEnd,
    computedAt: today!.computedAt
  } as any)

  const res = await app.inject({ url: `/api/projects/${projectId}/health`, headers: admin.headers })

  assert.strictEqual(res.statusCode, 200, res.payload)
  assert.deepStrictEqual(res.json().rules.map((rule: any) => rule.signal), ['overdue'])

  const evaluated = await evaluateHealth(app, {
    orgId: admin.organization._id,
    projectId: new Types.ObjectId(projectId)
  })
  assert.ok(!evaluated.signals.some((signal) => signal.signal === 'claimed'))

  // Nor is it recorded as one of the thresholds the verdict was reached by.
  const stored = await app.models.HealthEvaluation.findOne({ projectId }).sort({ periodStart: -1 }).lean()
  assert.deepStrictEqual(stored!.rulesUsed.map((rule: any) => rule.signal), ['overdue'])
})

test('a project whose every stored rule has been removed is judged by the defaults', async (t) => {
  const { app, admin, projectId, sync } = await setup(t)
  await sync()

  await app.models.Project.updateOne({ _id: projectId }, {
    $set: {
      healthRules: [
        { signal: 'claimed', metricKey: 'claimed_progress_gap', op: '>', atRisk: 50, critical: 200 }
      ]
    }
  })

  // The project is connected to AllCall, so its defaults include AllCall's own.
  const defaults = defaultHealthRules(['allcall_pms']).map((rule) => rule.signal)

  // Judged by nothing, the project would read as healthy whatever its numbers
  // said. Left with no rules, it is a project that never set any.
  const res = await app.inject({ url: `/api/projects/${projectId}/health`, headers: admin.headers })
  assert.strictEqual(res.statusCode, 200, res.payload)
  assert.deepStrictEqual(res.json().rules.map((rule: any) => rule.signal), defaults)

  await evaluateHealth(app, {
    orgId: admin.organization._id,
    projectId: new Types.ObjectId(projectId)
  })

  const stored = await app.models.HealthEvaluation.findOne({ projectId }).sort({ periodStart: -1 }).lean()
  assert.deepStrictEqual(stored!.rulesUsed.map((rule: any) => rule.signal), defaults)
})

test("a project with no provider is judged by the core's rules alone", async (t) => {
  const { app, admin } = await setup(t)
  const created = await app.inject({
    url: '/api/projects', method: 'POST', headers: admin.headers, payload: { name: 'Холболтгүй' }
  })
  const id = JSON.parse(created.payload).id

  const res = await app.inject({ url: `/api/projects/${id}/health`, headers: admin.headers })

  assert.deepStrictEqual(
    res.json().rules.map((rule: any) => rule.signal),
    ['overdue', 'schedule']
  )
})

test('a connected provider adds no rules of its own', async (t) => {
  const { app, admin, projectId } = await setup(t)

  const res = await app.inject({ url: `/api/projects/${projectId}/health`, headers: admin.headers })

  // AllCall measures its approval step and reports on it, but whether an
  // update is waiting on somebody is not a verdict on the project.
  assert.deepStrictEqual(
    res.json().rules.map((rule: any) => rule.signal),
    ['overdue', 'schedule']
  )
})
