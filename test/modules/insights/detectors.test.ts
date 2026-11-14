import { test } from 'node:test'
import * as assert from 'node:assert'
import { DETECTORS } from '../../../src/modules/insights/detectors'
import { DetectorContext } from '../../../src/modules/insights/detectors/detector.types'
import healthChange from '../../../src/modules/insights/detectors/health-change.detector'
import metricTrend from '../../../src/modules/insights/detectors/metric-trend.detector'

/** Detectors are pure functions, so a finding is tested with numbers alone. */
function context (overrides: Partial<DetectorContext> = {}): DetectorContext {
  return {
    recent: new Map(),
    previous: new Map(),
    health: null,
    ...overrides
  } as DetectorContext
}

const reading = (value: number, samples = 7) => ({ value, samples })

test('health changes are reported with the reasons behind them', async () => {
  const [found] = healthChange.detect(context({
    health: {
      status: 'at_risk',
      previousStatus: 'healthy',
      changed: true,
      signals: [{
        signal: 'approval_backlog',
        severity: 'at_risk',
        metricKey: 'oldest_pending_hours',
        value: 52,
        threshold: 48,
        message: 'The longest-waiting update has been waiting 52 hours'
      }]
    } as any
  }))

  assert.strictEqual(found.severity, 'medium')
  assert.match(found.title.en, /at risk/)
  assert.match(found.body.en, /52 hours/)
  assert.strictEqual(found.evidence[0].metricKey, 'oldest_pending_hours')
})

test('an improvement is reported as good news', async () => {
  const [found] = healthChange.detect(context({
    health: { status: 'healthy', previousStatus: 'critical', changed: true, signals: [] } as any
  }))

  // The product is meant to report improvement, not only trouble.
  assert.strictEqual(found.severity, 'positive')
  assert.match(found.body.en, /improved/)
})

test('a first verdict is not reported as a change', async () => {
  const found = healthChange.detect(context({
    health: { status: 'healthy', previousStatus: 'unknown', changed: true, signals: [] } as any
  }))

  // News about the data arriving, not about the project.
  assert.deepStrictEqual(found, [])
})

test('an unchanged verdict produces nothing', async () => {
  const found = healthChange.detect(context({
    health: { status: 'at_risk', previousStatus: 'at_risk', changed: false, signals: [] } as any
  }))

  assert.deepStrictEqual(found, [])
})

test('a trend needs two full windows before it is claimed', async () => {
  const found = metricTrend.detect(context({
    recent: new Map([['pending_actions', reading(40, 2)]] as any),
    previous: new Map([['pending_actions', reading(18, 7)]] as any)
  }))

  // Two measurements is not a week; claiming a trend from it would be invention.
  assert.deepStrictEqual(found, [])
})

test('a worsening trend is reported against the previous week', async () => {
  const [found] = metricTrend.detect(context({
    recent: new Map([['pending_actions', reading(42)]] as any),
    previous: new Map([['pending_actions', reading(19)]] as any)
  }))

  assert.strictEqual(found.severity, 'medium')
  assert.match(found.title.en, /rose from 19 to 42/)
  assert.strictEqual(found.evidence[0].from, 19)
  assert.strictEqual(found.evidence[0].to, 42)
  assert.strictEqual(found.dedupKey, 'metric_trend:pending_actions:up')
})

test('an improving trend is reported as good news', async () => {
  const [found] = metricTrend.detect(context({
    recent: new Map([['tasks_overdue', reading(2)]] as any),
    previous: new Map([['tasks_overdue', reading(9)]] as any)
  }))

  assert.strictEqual(found.severity, 'positive')
  assert.match(found.title.en, /fell from 9 to 2/)
})

test('each metric writes its own sentence rather than filling in a shared one', async () => {
  const [overdue] = metricTrend.detect(context({
    recent: new Map([['tasks_overdue', reading(2)]] as any),
    previous: new Map([['tasks_overdue', reading(9)]] as any)
  }))
  const [waiting] = metricTrend.detect(context({
    recent: new Map([['pending_actions', reading(19)]] as any),
    previous: new Map([['pending_actions', reading(14)]] as any)
  }))

  assert.strictEqual(overdue.title.mn, 'Хугацаа хэтэрсэн ажил 9 байснаа 2 болж буурлаа')
  assert.strictEqual(waiting.title.mn, 'Батлалт хүлээж буй ажил 14 байснаа 19 болж өслөө')

  // Each opens with its own words. Borrowing a name into one frame forced
  // every metric into the same grammar, and the name itself into a shape that
  // read as a heading nowhere else.
  assert.strictEqual(overdue.title.en, 'Overdue work fell from 9 to 2 over the last week')
  assert.strictEqual(waiting.title.en, 'Work waiting for approval rose from 14 to 19 over the last week')
})

test('a share is worded as a percentage, not as the ratio behind it', async () => {
  const [found] = metricTrend.detect(context({
    recent: new Map([['progress_ratio', reading(0.24)]] as any),
    previous: new Map([['progress_ratio', reading(0.1)]] as any)
  }))

  assert.strictEqual(found.title.mn, 'Төслийн явц 10% байснаа 24% болж өслөө')
})

test('a move away from zero is stated in its own numbers', async () => {
  const [found] = metricTrend.detect(context({
    recent: new Map([['pending_actions', reading(9, 5)]] as any),
    previous: new Map([['pending_actions', reading(0, 7)]] as any)
  }))

  // Dividing by zero would put "Infinity%" in the title and a number JSON
  // cannot carry into the evidence, so nothing is divided.
  assert.match(found.title.en, /rose from 0 to 9/)
  assert.doesNotMatch(found.title.en, /%/)
  assert.strictEqual(found.evidence[0].change, undefined)
  assert.strictEqual(found.evidence[0].from, 0)
  assert.strictEqual(found.evidence[0].to, 9)
})

test('two windows that both measured nothing report nothing', async () => {
  const found = metricTrend.detect(context({
    recent: new Map([['pending_actions', reading(0)]] as any),
    previous: new Map([['pending_actions', reading(0)]] as any)
  }))

  // Zero over zero is NaN, and NaN is smaller than no threshold it is given.
  assert.deepStrictEqual(found, [])
})

test('a share is written as a share at both ends', async () => {
  const [found] = metricTrend.detect(context({
    recent: new Map([['progress_ratio', reading(0.26)]] as any),
    previous: new Map([['progress_ratio', reading(0.2)]] as any)
  }))

  // "rose 30%" beside "26% of the work is done" would be one sign carrying two
  // meanings in a single report.
  assert.match(found.title.en, /from 20% to 26%/)
})

test('a large percentage of a tiny number is not a trend', async () => {
  const found = metricTrend.detect(context({
    // One to two is a 100% rise and means nothing.
    recent: new Map([['tasks_overdue', reading(2)]] as any),
    previous: new Map([['tasks_overdue', reading(1)]] as any)
  }))

  assert.deepStrictEqual(found, [])
})

test('ordinary movement is left alone', async () => {
  const found = metricTrend.detect(context({
    recent: new Map([['pending_actions', reading(21)]] as any),
    previous: new Map([['pending_actions', reading(19)]] as any)
  }))

  assert.deepStrictEqual(found, [])
})

test('only the health and trend detectors are asked', async () => {
  // The approval-backlog and data-quality detectors were removed with the
  // metrics they read; the backlog is still judged by the health rules.
  assert.deepStrictEqual(DETECTORS.map((detector) => detector.key), ['health_change', 'metric_trend'])
})
