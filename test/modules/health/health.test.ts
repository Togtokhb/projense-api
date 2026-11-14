import { test } from 'node:test'
import * as assert from 'node:assert'
import { inLanguage } from '../../../src/shared/language'
import { Types } from 'mongoose'
import { build, resetDatabase, signIn } from '../../helper'
import { evaluateHealth } from '../../../src/modules/health/health.service'

async function setup (t: any) {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })

  const project = await app.models.Project.create({
    orgId: admin.organization._id,
    name: '112 System'
  })

  const scope = { orgId: admin.organization._id, projectId: project._id }
  const at = new Date('2026-09-01T06:00:00Z')

  // Connected to AllCall, so its approval rules are among the project's own.
  await app.models.Integration.create({
    ...scope,
    provider: 'allcall_pms',
    role: 'tasks',
    name: 'PMS',
    config: {},
    credentials: { keyId: 'test', ciphertext: 'x', iv: 'y', authTag: 'z' },
    credentialHint: 'x'
  })

  /** Writes a metric as the collector would, so the engine has something to read. */
  const setMetric = async (metricKey: string, value: number) => {
    await app.models.MetricSnapshot.updateOne(
      { ...scope, metricKey, granularity: 'day', periodStart: new Date('2026-08-31T16:00:00Z'), dimensionKey: '' },
      {
        $set: {
          kind: 'level',
          unit: 'count',
          value,
          periodEnd: new Date('2026-09-01T16:00:00Z'),
          computedAt: at
        }
      },
      { upsert: true }
    )
  }

  const evaluate = () => evaluateHealth(app, { ...scope, at })

  return { app, admin, scope, setMetric, evaluate, at }
}

test('a project with nothing measured is unknown, not healthy', async (t) => {
  const { app, scope, evaluate } = await setup(t)

  const result = await evaluate()

  // Reporting "healthy" for a project nobody has measured is the most
  // misleading answer this system could give.
  assert.strictEqual(result.status, 'unknown')
  assert.deepStrictEqual(result.signals, [])

  const project = await app.models.Project.findById(scope.projectId)
  assert.strictEqual(project?.health, 'unknown')
})

test('a project inside every threshold is healthy', async (t) => {
  const { setMetric, evaluate } = await setup(t)
  await setMetric('overdue_ratio', 0.05)
  await setMetric('oldest_pending_hours', 12)
  await setMetric('pending_actions', 2)

  const result = await evaluate()

  assert.strictEqual(result.status, 'healthy')
  assert.deepStrictEqual(result.signals, [])
})

test('crossing an at-risk threshold names the reason and the number', async (t) => {
  const { setMetric, evaluate } = await setup(t)
  await setMetric('overdue_ratio', 0.15)

  const result = await evaluate()

  assert.strictEqual(result.status, 'at_risk')
  assert.strictEqual(result.signals.length, 1)

  const [signal] = result.signals
  assert.strictEqual(signal.signal, 'overdue')
  assert.strictEqual(signal.severity, 'at_risk')
  // A verdict has to be traceable back to the number that caused it.
  assert.strictEqual(signal.metricKey, 'overdue_ratio')
  assert.strictEqual(signal.value, 0.15)
  assert.strictEqual(signal.threshold, 0.1)
  assert.match(inLanguage(signal.message, 'en'), /15% of tasks/)
  // Written in both when the verdict is reached, not translated later.
  assert.match(inLanguage(signal.message, 'mn'), /Ажлын 15%/)
})

test('the worst signal decides the verdict', async (t) => {
  const { setMetric, evaluate } = await setup(t)
  await setMetric('schedule_variance', -0.15)   // at risk
  await setMetric('overdue_ratio', 0.30)        // critical

  const result = await evaluate()

  assert.strictEqual(result.status, 'critical')
  // Both reasons are kept: the verdict is the worst of them, not a summary that
  // hides the rest.
  assert.strictEqual(result.signals.length, 2)
  assert.deepStrictEqual(
    result.signals.map((signal) => signal.severity).sort(),
    ['at_risk', 'critical']
  )
})

test('a metric that has never been measured is skipped, not treated as zero', async (t) => {
  const { setMetric, evaluate } = await setup(t)
  // schedule_variance would be at risk below -0.1; absent is not the same as 0.
  await setMetric('overdue_ratio', 0.02)

  const result = await evaluate()

  assert.strictEqual(result.status, 'healthy')
  assert.ok(!result.signals.some((signal) => signal.metricKey === 'schedule_variance'))
})

test('the change flag moves only on a real transition', async (t) => {
  const { app, scope, setMetric, evaluate } = await setup(t)
  await setMetric('overdue_ratio', 0.02)

  const first = await evaluate()
  assert.strictEqual(first.status, 'healthy')
  assert.strictEqual(first.changed, true)          // unknown → healthy
  const changedAt = (await app.models.Project.findById(scope.projectId))?.healthChangedAt

  // Same verdict again: alert rules fire on changes, so a timestamp
  // that moved every sync would fire them every sync.
  const second = await evaluate()
  assert.strictEqual(second.changed, false)
  assert.deepStrictEqual(
    (await app.models.Project.findById(scope.projectId))?.healthChangedAt,
    changedAt
  )

  await setMetric('overdue_ratio', 0.30)
  const third = await evaluate()
  assert.strictEqual(third.status, 'critical')
  assert.strictEqual(third.changed, true)
  assert.strictEqual(third.previousStatus, 'healthy')
})

test('re-evaluating the same day replaces the verdict rather than adding one', async (t) => {
  const { app, scope, setMetric, evaluate } = await setup(t)
  await setMetric('overdue_ratio', 0.02)
  await evaluate()

  await setMetric('overdue_ratio', 0.30)
  await evaluate()

  assert.strictEqual(await app.models.HealthEvaluation.countDocuments(scope), 1)
  const evaluation = await app.models.HealthEvaluation.findOne(scope)
  assert.strictEqual(evaluation?.status, 'critical')
})

test('the thresholds in force are stored with the verdict', async (t) => {
  const { app, scope, setMetric, evaluate } = await setup(t)
  await setMetric('overdue_ratio', 0.15)
  await evaluate()

  const evaluation = await app.models.HealthEvaluation.findOne(scope)

  // Thresholds change; without the ones that were used, an old verdict cannot
  // be explained afterwards.
  assert.ok(evaluation!.rulesUsed.length > 0)
  const rule = evaluation!.rulesUsed.find((entry: any) => entry.signal === 'overdue')
  assert.strictEqual(rule.atRisk, 0.1)
})

test('a project can judge itself by a rule of its own', async (t) => {
  const { app, scope, setMetric, evaluate } = await setup(t)
  await setMetric('oldest_pending_hours', 200)

  // A signal the product does not ship. Approval is no longer part of any
  // verdict, and a project that wants it back says so itself — which is why a
  // stored rule is kept on the strength of its metric, not of its name.
  await app.models.Project.updateOne(
    { _id: scope.projectId },
    {
      healthRules: [
        { signal: 'approval_delay', metricKey: 'oldest_pending_hours', op: '>', atRisk: 48, critical: 120 }
      ]
    }
  )

  const result = await evaluate()

  assert.strictEqual(result.status, 'critical')
  // Nothing ships any wording for it, so the sentence falls back to the name
  // and the figure rather than leaving the reason out.
  assert.strictEqual(inLanguage(result.signals[0].message, 'en'), 'approval_delay: 200')
})

test('a disabled rule is ignored', async (t) => {
  const { app, scope, setMetric, evaluate } = await setup(t)
  await setMetric('overdue_ratio', 0.30)

  await app.models.Project.updateOne(
    { _id: scope.projectId },
    {
      healthRules: [
        { signal: 'overdue', metricKey: 'overdue_ratio', op: '>', atRisk: 0.1, critical: 0.25, enabled: false }
      ]
    }
  )

  assert.strictEqual((await evaluate()).status, 'healthy')
})

test('evaluating a project of another organization is refused', async (t) => {
  const { app } = await setup(t)
  const outsider = await signIn(app, { org: 'Beta', role: 'admin' })
  const foreign = await app.models.Project.create({ orgId: outsider.organization._id, name: 'Beta' })

  await assert.rejects(() => evaluateHealth(app, {
    orgId: new Types.ObjectId(),
    projectId: foreign._id
  }))
})

test('re-running a day reports the re-run, not the day', async (t) => {
  const { app, scope, setMetric, evaluate } = await setup(t)
  await setMetric('overdue_ratio', 0.02)

  const first = await evaluate()
  assert.strictEqual(first.status, 'healthy')
  assert.strictEqual(first.changed, true)

  // The same day recomputed — a formula fixed, a threshold edited, a second
  // sync. Nothing about the verdict moves this time, and the row says so.
  const again = await evaluate()
  assert.strictEqual(again.changed, false)

  const row = await app.models.HealthEvaluation.findOne(scope)
  assert.strictEqual(row?.changed, false)
  assert.strictEqual(row?.previousStatus, 'healthy')
  assert.strictEqual(row?.status, 'healthy')

  // Those two fields describe the evaluation that wrote them, which is what
  // the alerts need a moment later. What the day did is a different question,
  // and the next test answers it without storing anything extra.
})

test('the run of daily verdicts is itself the record of what changed when', async (t) => {
  const { app, scope, setMetric } = await setup(t)

  const monday = new Date('2026-09-01T06:00:00Z')
  const tuesday = new Date('2026-09-02T06:00:00Z')

  await setMetric('overdue_ratio', 0.02)
  await evaluateOn(app, scope, monday)
  // Recomputed, so Monday's own row no longer remembers that Monday moved.
  await evaluateOn(app, scope, monday)

  // Tuesday needs its own measurement; the engine reads the latest one.
  await app.models.MetricSnapshot.updateOne(
    { ...scope, metricKey: 'overdue_ratio', granularity: 'day', periodStart: new Date('2026-09-01T16:00:00Z'), dimensionKey: '' },
    { $set: { kind: 'level', unit: 'count', value: 0.30, periodEnd: new Date('2026-09-02T16:00:00Z'), computedAt: tuesday } },
    { upsert: true }
  )
  await evaluateOn(app, scope, tuesday)

  const rows = await app.models.HealthEvaluation.find(scope).sort({ periodStart: 1 })

  // Two days, two rows, however many times either was recomputed.
  assert.strictEqual(rows.length, 2)
  assert.strictEqual(rows[0].status, 'healthy')
  assert.strictEqual(rows[1].status, 'critical')

  // A verdict only moves when it is evaluated, and every evaluation writes a
  // row — so a status that differs from the day before is a change that
  // happened on that day, and nothing had to be stored to say so.
  assert.notStrictEqual(rows[1].status, rows[0].status)
})

function evaluateOn (app: any, scope: any, at: Date) {
  return evaluateHealth(app, { ...scope, at })
}

test('the schedule sentence is worded from the percentages a reader can see', async (t) => {
  const { setMetric, evaluate } = await setup(t)

  // The pair the project screen and the report both round to 20% and 33%.
  // The variance metric is 12.42, so the old wording said 12 while anybody
  // subtracting the two figures in front of them got 13.
  await setMetric('progress_ratio', 0.2029)
  await setMetric('expected_progress_ratio', 0.3271)
  await setMetric('schedule_variance', -0.1242)

  const result = await evaluate()
  const schedule = result.signals.find((signal) => signal.signal === 'schedule')

  assert.match(inLanguage(schedule!.message, 'en'), /13% behind/)
  // The metric itself is untouched: the thresholds are compared against it.
  assert.strictEqual(schedule!.value, -0.1242)
})

test('the sentence holds still while the percentages do', async (t) => {
  const messages: string[] = []

  // Three consecutive days of the same project. Progress never moved and both
  // displayed figures stayed at 20% and 33%; only the expectation crept up
  // inside its own rounding. The old wording read 12, 12, 13 — a slip that
  // never happened.
  for (const expected of [0.3271, 0.3299, 0.3312]) {
    const { setMetric, evaluate } = await setup(t)
    await setMetric('progress_ratio', 0.2029)
    await setMetric('expected_progress_ratio', expected)
    await setMetric('schedule_variance', 0.2029 - expected)

    const result = await evaluate()
    messages.push(inLanguage(result.signals.find((s) => s.signal === 'schedule')!.message, 'en'))
  }

  assert.strictEqual(new Set(messages).size, 1, messages.join(' | '))
})

test('without the two figures the sentence falls back to the metric', async (t) => {
  const { setMetric, evaluate } = await setup(t)

  // A project whose progress was never measured still has to explain itself.
  await setMetric('schedule_variance', -0.1242)

  const result = await evaluate()
  const schedule = result.signals.find((signal) => signal.signal === 'schedule')

  assert.match(inLanguage(schedule!.message, 'en'), /12% behind/)
})

test('the thresholds frozen onto a verdict stay plain objects', async (t) => {
  const { app, scope, setMetric, evaluate } = await setup(t)

  await app.models.Project.findOneAndUpdate(
    { _id: scope.projectId },
    {
      healthRules: [
        { signal: 'overdue', metricKey: 'overdue_ratio', op: '>', atRisk: 0.1, critical: 0.25, enabled: true }
      ]
    }
  )
  await setMetric('overdue_ratio', 0.3)
  await evaluate()

  const raw = await app.models.HealthEvaluation.collection.findOne({ projectId: scope.projectId })

  // The copy is what explains a verdict months later, and it is stored in a
  // field nothing validates: whatever reaches it is kept for good.
  assert.deepStrictEqual(raw?.rulesUsed, [
    { signal: 'overdue', metricKey: 'overdue_ratio', op: '>', atRisk: 0.1, critical: 0.25, enabled: true }
  ])
})

test('a day with nothing measured leaves the last verdict standing', async (t) => {
  const { app, scope, setMetric, evaluate, at } = await setup(t)
  await setMetric('overdue_ratio', 0.3)

  const first = await evaluate()
  assert.strictEqual(first.status, 'critical')

  // The next day, with no measurements: a collection that failed, or a sync
  // that never ran.
  const tomorrow = new Date(at.getTime() + 86_400_000)
  const result = await evaluateHealth(app, { ...scope, at: tomorrow })

  // Nothing is written. The last verdict keeps the date it was reached, which
  // is what a reader needs in order to distrust it — and `unknown` would have
  // sent "health changed" twice over one missed day.
  assert.strictEqual(result.status, 'critical')
  assert.strictEqual(result.changed, false)
  assert.strictEqual(await app.models.HealthEvaluation.countDocuments(scope), 1)
})

test('yesterday is judged on yesterday, not on today', async (t) => {
  const { app, scope, setMetric, evaluate, at } = await setup(t)

  // Yesterday the project was fine; today a quarter of the work is overdue.
  await setMetric('overdue_ratio', 0.3)
  await evaluate()

  const yesterday = new Date(at.getTime() - 86_400_000)
  await app.models.MetricSnapshot.updateOne(
    {
      ...scope,
      metricKey: 'overdue_ratio',
      granularity: 'day',
      periodStart: new Date('2026-08-30T16:00:00Z'),
      dimensionKey: ''
    },
    {
      $set: {
        kind: 'level',
        unit: 'ratio',
        value: 0.02,
        periodEnd: new Date('2026-08-31T16:00:00Z'),
        computedAt: yesterday
      }
    },
    { upsert: true }
  )

  await evaluateHealth(app, { ...scope, at: yesterday })

  // Re-running an old day used to write today's figures into it, quietly
  // rewriting the history the verdict is supposed to explain.
  const stored = await app.models.HealthEvaluation
    .findOne({ ...scope, periodStart: new Date('2026-08-30T16:00:00Z') })

  assert.strictEqual(stored?.status, 'healthy')
  assert.deepStrictEqual(stored?.signals, [])
})

test('a project nobody has ever measured is still unknown', async (t) => {
  const { app, scope, evaluate } = await setup(t)

  const result = await evaluate()

  // Unchanged: with no history at all there is no verdict to leave standing,
  // and calling it healthy would be the most misleading answer available.
  assert.strictEqual(result.status, 'unknown')
  assert.strictEqual(await app.models.HealthEvaluation.countDocuments(scope), 1)
})

test('the verdict is read in the language the caller asks for', async (t) => {
  const { app, admin, scope, setMetric, evaluate } = await setup(t)
  await setMetric('overdue_ratio', 0.4)
  await evaluate()

  const read = (query: string) => app.inject({
    url: `/api/projects/${scope.projectId.toHexString()}/health${query}`,
    headers: admin.headers
  })

  // One value, not an object of languages: the interface draws what it is
  // given, and asks for the language it draws in.
  assert.match(JSON.parse((await read('')).payload).signals[0].message, /хугацаа хэтэрсэн/)
  assert.match(JSON.parse((await read('?language=en')).payload).signals[0].message, /past their due date/)
})
