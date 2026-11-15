import { test } from 'node:test'
import * as assert from 'node:assert'
import {
  SHARED_KEYS,
  HEALTH_RULES,
  METRIC_KEYS,
  REPORT_ROWS,
  TREND_METRICS
} from '../../../src/modules/metrics/metric-catalog'
import { signalSentence } from '../../../src/modules/health/health-rules'
import { PROVIDERS_REGISTRY } from '../../../src/providers/registry'
import { PROVIDER_CATALOGS } from '../../../src/providers/catalogs'
import { PROVIDER_ROLES } from '../../../src/providers/types'
import { LANGUAGES } from '../../../src/shared/language'

const shared = new Set<string>(SHARED_KEYS)

test('the catalogues the metrics are built from are the ones the registry carries', () => {
  assert.deepStrictEqual(Object.keys(PROVIDER_CATALOGS).sort(), Object.keys(PROVIDERS_REGISTRY).sort())

  for (const [provider, definition] of Object.entries(PROVIDERS_REGISTRY)) {
    assert.ok(PROVIDER_ROLES.includes(definition.role), `${provider} has an unknown role`)
    assert.strictEqual(
      definition.catalog,
      PROVIDER_CATALOGS[provider as keyof typeof PROVIDER_CATALOGS],
      `${provider} carries a catalogue other than the one the metrics are built from`
    )
  }
})

test("a provider's metrics are its own, not ones every provider or the core measures", () => {
  for (const [provider, catalog] of Object.entries(PROVIDER_CATALOGS)) {
    assert.deepStrictEqual(
      Object.keys(catalog.metrics).filter((key) => shared.has(key)),
      [],
      `${provider} defines a shared metric as its own`
    )
  }
})

test('signals are named once across the core and every provider', () => {
  const signals = HEALTH_RULES.map((rule) => rule.signal)

  assert.deepStrictEqual(signals.filter((signal, index) => signals.indexOf(signal) !== index), [])
})

test('the core rules only ever name metrics every project has', () => {
  assert.deepStrictEqual(HEALTH_RULES.filter((rule) => !shared.has(rule.metricKey)), [])
})

test('every metric in the catalogue is measured by someone', () => {
  const claimed = new Set<string>([
    ...shared,
    ...Object.values(PROVIDER_CATALOGS).flatMap((catalog) => Object.keys(catalog.metrics))
  ])

  assert.deepStrictEqual(METRIC_KEYS.filter((key) => !claimed.has(key)), [])
})

test("every provider's metrics reach the merged catalogue", () => {
  // The merge names each provider a line at a time, because spreading them
  // from a loop would lose the literal keys `MetricKey` is built from. A
  // provider added to the registry and left out of that merge measures into
  // nothing: its rows have no definition to read a unit from, and the API
  // refuses the keys it sends.
  for (const [provider, catalog] of Object.entries(PROVIDER_CATALOGS)) {
    for (const key of Object.keys(catalog.metrics)) {
      assert.ok(METRIC_KEYS.includes(key as never), `${provider} defines ${key}, which the catalogue never merges`)
    }
  }
})

test('no two providers claim the same metric key', () => {
  const claimed = Object.entries(PROVIDER_CATALOGS)
    .flatMap(([provider, catalog]) => Object.keys(catalog.metrics).map((key) => [key, provider] as const))

  // The merge is a spread, so a second provider's version of a key quietly
  // replaces the first — two different things measured under one name, and
  // one of the two definitions never read.
  const seen = new Map<string, string>()
  for (const [key, provider] of claimed) {
    const first = seen.get(key)
    assert.strictEqual(first, undefined, `${provider} and ${first} both define ${key}`)
    seen.set(key, provider)
  }
})

test('AllCall measures the approval flow on top of the shared metrics', () => {
  assert.deepStrictEqual(
    Object.keys(PROVIDER_CATALOGS.allcall_pms.metrics).sort(),
    ['oldest_pending_hours', 'pending_actions']
  )
})

test('every rule, the core\'s and each provider\'s, is worded in every language', () => {
  for (const rule of HEALTH_RULES) {
    const mn = signalSentence('mn', rule.signal, 52)
    const en = signalSentence('en', rule.signal, 52)

    // Worded, not the fallback of name and figure.
    assert.notStrictEqual(mn, `${rule.signal}: 52`, `${rule.signal} has no Mongolian wording`)
    assert.notStrictEqual(en, `${rule.signal}: 52`, `${rule.signal} has no English wording`)
    assert.notStrictEqual(mn, en, `${rule.signal} says the same thing in both languages`)
  }
})

test('the engine stores the English sentence, and a rule with no wording still says something', () => {
  assert.strictEqual(
    signalSentence('en', 'overdue', 0.15),
    '15% of tasks are past their due date'
  )
  assert.strictEqual(signalSentence('mn', 'overdue', 0.15), 'Ажлын 15% нь хугацаа хэтэрсэн')
  assert.strictEqual(signalSentence('mn', 'made_up', 3), 'made_up: 3')
})

test('every watched metric words itself in every language', () => {
  // A metric is watched because it carries wording, so there is no list to
  // fall out of step with — but the wording still has to use what it is given.
  for (const metric of TREND_METRICS) {
    for (const language of LANGUAGES) {
      const sentence = metric.title[language]('1', '2', true)
      assert.ok(sentence.includes('1') && sentence.includes('2'), `${metric.key} drops its figures`)
    }
  }
})

test('the report shows the metrics that asked to be shown, in catalogue order', () => {
  assert.deepStrictEqual(
    REPORT_ROWS.map((row) => row.key),
    ['tasks_overdue', 'tasks_due_soon', 'tasks_start_overdue', 'pending_actions', 'oldest_pending_hours']
  )

  // Measured and kept, but not put in front of a reader: the report is the few
  // numbers somebody is asked to hold.
  assert.ok(!REPORT_ROWS.some((row) => row.key === 'tasks_total'))
})
