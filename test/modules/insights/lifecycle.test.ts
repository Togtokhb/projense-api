import { test } from 'node:test'
import * as assert from 'node:assert'
import { inLanguage } from '../../../src/shared/language'
import { build, resetDatabase, signIn } from '../../helper'
import { detectInsights } from '../../../src/modules/insights/insight.service'
import { DETECTORS } from '../../../src/modules/insights/detectors'

async function setup (t: any) {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })

  const project = await app.models.Project.create({
    orgId: admin.organization._id,
    name: '112 System'
  })

  const scope = { orgId: admin.organization._id, projectId: project._id }
  const periodStart = new Date('2026-08-31T16:00:00Z')

  const setMetric = async (metricKey: string, value: number, dayOffset = 0) => {
    const start = new Date(periodStart.getTime() + dayOffset * 86_400_000)
    await app.models.MetricSnapshot.updateOne(
      { ...scope, metricKey, granularity: 'day', periodStart: start, dimensionKey: '' },
      {
        $set: {
          kind: 'level',
          unit: 'count',
          value,
          periodEnd: new Date(start.getTime() + 86_400_000),
          computedAt: start
        }
      },
      { upsert: true }
    )
  }

  /**
   * A week at one level and the week after at another, ending on `day`.
   *
   * The windows are read back from the moment of detection, six in the
   * morning: the seven local days up to and including `day` are the recent
   * week, the seven before them the previous one.
   */
  const setTrend = async (metricKey: string, before: number, after: number, day = 0) => {
    for (let offset = day - 13; offset <= day - 7; offset++) await setMetric(metricKey, before, offset)
    for (let offset = day - 6; offset <= day; offset++) await setMetric(metricKey, after, offset)
  }

  const setHealth = async (status: string, previousStatus: string, day = 0) => {
    const start = new Date(periodStart.getTime() + day * 86_400_000)
    await app.models.HealthEvaluation.create({
      ...scope,
      status,
      previousStatus,
      changed: true,
      signals: [],
      periodStart: start,
      evaluatedAt: start
    })
  }

  const detect = (at = new Date('2026-09-01T06:00:00Z')) => detectInsights(app, { ...scope, at })

  return { app, admin, scope, setMetric, setTrend, setHealth, detect, project }
}

test('a finding is raised once and not repeated the next day', async (t) => {
  const { app, scope, setTrend, detect } = await setup(t)
  await setTrend('tasks_overdue', 10, 40)

  const first = await detect()
  assert.strictEqual(first.opened, 1)

  // Measured again on the second day. A detector reads the days it is
  // examining, so a problem that is still true has to still be written down.
  await setTrend('tasks_overdue', 10, 40, 1)

  // The same problem tomorrow is the same finding, a day older — not a second
  // item in the morning report.
  const second = await detect(new Date('2026-09-02T06:00:00Z'))
  assert.strictEqual(second.opened, 0)
  assert.strictEqual(second.continued, 1)

  assert.strictEqual(await app.models.Insight.countDocuments({ ...scope, status: 'open' }), 1)
  const insight = await app.models.Insight.findOne(scope)
  assert.strictEqual(insight?.occurrences, 2)
  // The day it started is what makes "waiting since Monday" possible.
  assert.strictEqual(insight?.detectedAt.toISOString(), '2026-09-01T06:00:00.000Z')
  assert.strictEqual(insight?.lastSeenAt.toISOString(), '2026-09-02T06:00:00.000Z')
})

test('the wording follows the latest numbers while the finding stays the same', async (t) => {
  const { app, scope, setHealth, detect } = await setup(t)
  await setHealth('at_risk', 'healthy')
  await detect()

  await setHealth('critical', 'at_risk', 1)
  await detect(new Date('2026-09-02T06:00:00Z'))

  const insight = await app.models.Insight.findOne({ ...scope, status: 'open' })
  assert.match(inLanguage(insight!.title, 'en'), /now critical/)
  // It got worse, and the severity says so without opening a second item.
  assert.strictEqual(insight?.severity, 'high')
  assert.strictEqual(await app.models.Insight.countDocuments(scope), 1)
})

test('a finding closes when it stops being true', async (t) => {
  const { app, scope, setTrend, detect } = await setup(t)
  await setTrend('tasks_overdue', 10, 40)
  await detect()

  // The overdue work was caught up on, and the week has levelled out.
  await setTrend('tasks_overdue', 40, 40, 2)
  const result = await detect(new Date('2026-09-03T06:00:00Z'))

  assert.strictEqual(result.resolved, 1)
  const insight = await app.models.Insight.findOne(scope)
  assert.strictEqual(insight?.status, 'resolved')
  assert.ok(insight?.resolvedAt instanceof Date)
})

test('the same problem returning later is a new finding, not an overwrite', async (t) => {
  const { app, scope, setTrend, detect } = await setup(t)
  await setTrend('tasks_overdue', 10, 40)
  await detect()

  await setTrend('tasks_overdue', 40, 40, 2)
  await detect(new Date('2026-09-03T06:00:00Z'))

  await setTrend('tasks_overdue', 40, 90, 19)
  const result = await detect(new Date('2026-09-20T06:00:00Z'))

  assert.strictEqual(result.opened, 1)
  // Two records: the episode in September and the new one, both keeping their
  // own dates.
  assert.strictEqual(await app.models.Insight.countDocuments(scope), 2)
  assert.strictEqual(await app.models.Insight.countDocuments({ ...scope, status: 'open' }), 1)
})

test('the number raised at once is capped so a report stays readable', async (t) => {
  const { app, scope, detect } = await setup(t)

  // The detectors left can propose at most five findings between them — one
  // health change and a trend for each of four watched metrics — which is
  // exactly the cap. A detector of the test's own supplies more, so the cap
  // is actually reached rather than assumed.
  const severities = ['positive', 'low', 'high', 'medium', 'high', 'low', 'medium'] as const
  DETECTORS.push({
    key: 'test_flood',
    detect: () => severities.map((severity, index) => ({
      type: 'metric_trend',
      dedupKey: `test_flood:${index}`,
      severity,
      title: { mn: `Олдвор ${index}`, en: `Finding ${index}` },
      body: { mn: 'Тестээс гаргасан.', en: 'Raised by the test.' },
      evidence: []
    }))
  })
  t.after(() => { DETECTORS.pop() })

  const result = await detect()

  assert.strictEqual(result.opened, 5)

  // The most serious ones are the ones that got through.
  const raised = await app.models.Insight.find({ ...scope, status: 'open' })
  assert.deepStrictEqual(
    raised.map((insight: any) => insight.severity).sort(),
    ['high', 'high', 'low', 'medium', 'medium']
  )
})

test('evidence points at metrics a reader can look up', async (t) => {
  const { app, scope, setTrend, detect } = await setup(t)
  await setTrend('tasks_overdue', 10, 40)
  await detect()

  const insight = await app.models.Insight.findOne(scope)
  assert.ok(insight!.evidence.length > 0)

  for (const entry of insight!.evidence) {
    // Every claim resolves to stored measurements with the same values.
    for (const value of [entry.from, entry.to]) {
      const measurement = await app.models.MetricSnapshot.findOne({ ...scope, metricKey: entry.metricKey, value })
      assert.ok(measurement, `no measurement of ${value} for ${entry.metricKey}`)
    }
  }
})

test('a healthy, quiet project produces nothing at all', async (t) => {
  const { app, scope, setMetric, setTrend, detect } = await setup(t)
  await setMetric('pending_actions', 0)
  await setTrend('tasks_overdue', 10, 11)

  const result = await detect()

  assert.strictEqual(result.opened, 0)
  assert.strictEqual(await app.models.Insight.countDocuments(scope), 0)
})
