import { test } from 'node:test'
import * as assert from 'node:assert'
import { DETECTORS } from '../../../src/modules/insights/detectors'
import { DetectorContext } from '../../../src/modules/insights/detectors/detector.types'
import healthChange from '../../../src/modules/insights/detectors/health-change.detector'
import metricTrend from '../../../src/modules/insights/detectors/metric-trend.detector'
import { TREND_METRICS, metricDefinition } from '../../../src/modules/metrics/metric-catalog'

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

test('the body says what the move means instead of repeating the title', async () => {
  const [found] = metricTrend.detect(context({
    recent: new Map([['tasks_overdue', reading(0)]] as any),
    previous: new Map([['tasks_overdue', reading(23)]] as any)
  }))
  const meaning = metricDefinition('tasks_overdue').trend!.meaning

  // The figures live in the title and the evidence; the body is what they mean.
  assert.strictEqual(found.title.mn, 'Хугацаа хэтэрсэн ажил 23 байснаа 0 болж буурлаа')
  assert.strictEqual(found.title.en, 'Overdue work fell from 23 to 0 over the last week')
  assert.strictEqual(found.body.mn, meaning.mn(false))
  assert.strictEqual(found.body.en, meaning.en(false))
  for (const language of ['mn', 'en'] as const) {
    assert.doesNotMatch(found.body[language], /\d/, language)
    assert.doesNotMatch(found.body[language], /долоо хоногийн эцэст|end of the/, language)
  }
  assert.deepStrictEqual(found.evidence, [{ metricKey: 'tasks_overdue', from: 23, to: 0, change: -1 }])
  assert.strictEqual(found.dedupKey, 'metric_trend:tasks_overdue:down')
})

test('a rise and a fall of the same metric mean different things', async () => {
  const [falling] = metricTrend.detect(context({
    recent: new Map([['tasks_overdue', reading(2)]] as any),
    previous: new Map([['tasks_overdue', reading(9)]] as any)
  }))
  const [rising] = metricTrend.detect(context({
    recent: new Map([['tasks_overdue', reading(9)]] as any),
    previous: new Map([['tasks_overdue', reading(2)]] as any)
  }))

  assert.notStrictEqual(rising.body.mn, falling.body.mn)
  assert.notStrictEqual(rising.body.en, falling.body.en)
})

test('every watched metric explains its move in each language and direction', async () => {
  const watched = TREND_METRICS.map((metric) => metric.key)
  for (const key of ['progress_ratio', 'tasks_overdue', 'tasks_start_overdue', 'tasks_undated', 'pending_actions']) {
    assert.ok(watched.includes(key as any), key)
  }

  // Low and high far enough apart to clear every unit's floor and the relative threshold.
  const span = { count: [10, 30], hours: [10, 30], ratio: [0.2, 0.6] } as const

  for (const key of watched) {
    const [low, high] = span[metricDefinition(key).unit]
    const move = (from: number, to: number) => {
      const found = metricTrend.detect(context({
        recent: new Map([[key, reading(to)]]),
        previous: new Map([[key, reading(from)]])
      }))
      assert.strictEqual(found.length, 1, key)
      return found[0]
    }
    const rising = move(low, high)
    const falling = move(high, low)

    for (const found of [rising, falling]) {
      for (const language of ['mn', 'en'] as const) {
        assert.ok(found.body[language].trim().length > 0, `${key} ${language}`)
        assert.doesNotMatch(found.body[language], /\d/, `${key} ${language}`)
      }
      // A copy-paste would leave one language reading the other's sentence.
      assert.notStrictEqual(found.body.mn, found.body.en, key)
    }
    assert.notStrictEqual(rising.body.mn, falling.body.mn, key)
    assert.notStrictEqual(rising.body.en, falling.body.en, key)
  }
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
