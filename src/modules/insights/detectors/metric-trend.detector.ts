import { DetectorContext, DetectorReading, InsightDetector, percent } from './detector.types'
import { MetricKey, TREND_METRICS, metricDefinition } from '../../metrics/metric-catalog'
import { MetricDefinition, MetricUnit, TrendMetric } from '../../../shared/metric'
import { Language, everyLanguage } from '../../../shared/language'
import { InsightCandidate } from '../insight.types'

/**
 * Metrics whose direction of travel is worth reporting on its own, the core's
 * and each provider's alike. A project without a provider's metrics simply has
 * nothing stored under them, and they are passed over.
 */
const WATCHED: TrendMetric<MetricKey>[] = TREND_METRICS

/** Relative change below this is ordinary movement, not a trend. */
const RELATIVE_THRESHOLD = 0.25

/**
 * Absolute floors, so a move from one to two is not reported at all — the only
 * thing between a metric that rests at zero and a finding every time it
 * twitches. Every unit, so a new one without a floor is a compile error.
 */
const ABSOLUTE_FLOOR: Record<MetricUnit, number> = { count: 2, hours: 4, ratio: 0.05 }

/** At least this many measurements in each window before a comparison means anything. */
const MIN_SAMPLES = 3

/**
 * Compares the last seven days with the seven before them, each metric read
 * the way its kind means it to be — the rule the weekly report follows, so one
 * email's figures and findings cannot contradict each other.
 *
 * Nothing is reported until both windows have enough measurements: a trend
 * claimed from two days would be the invention this is here to replace.
 */
const detector: InsightDetector = {
  key: 'metric_trend',

  detect (context: DetectorContext): InsightCandidate[] {
    const candidates: InsightCandidate[] = []

    for (const watched of WATCHED) {
      const metricKey = watched.key
      const recent = context.recent.get(metricKey)
      const previous = context.previous.get(metricKey)

      if (!recent || !previous) continue
      if (recent.samples < MIN_SAMPLES || previous.samples < MIN_SAMPLES) continue

      const definition = metricDefinition(metricKey)
      const to = recent.value
      const from = previous.value
      const move = to - from

      if (Math.abs(move) < ABSOLUTE_FLOOR[definition.unit]) continue

      // A percentage of nothing is not a percentage. A move away from zero is
      // left to the floor above to judge and stated in its own numbers, rather
      // than divided by zero and reported as a rise of infinity per cent.
      const change = from === 0 ? undefined : move / Math.abs(from)
      if (change !== undefined && Math.abs(change) < RELATIVE_THRESHOLD) continue

      const rising = move > 0
      const good = definition.direction === 'up_is_good'
        ? rising
        : definition.direction === 'down_is_good' ? !rising : null

      candidates.push({
        type: 'metric_trend',
        // Direction is part of the identity: a rise and a later fall are
        // different findings, and the first should close when the second opens.
        dedupKey: `metric_trend:${metricKey}:${rising ? 'up' : 'down'}`,
        severity: good === null ? 'low' : good ? 'positive' : 'medium',
        title: everyLanguage((language) => watched.title[language](
          written(definition, language, from),
          written(definition, language, to),
          rising
        )),
        body: everyLanguage((language) => body(definition, language, recent, previous)),
        evidence: [{
          metricKey,
          from: round(from),
          to: round(to),
          ...(change === undefined ? {} : { change: Math.round(change * 100) / 100 })
        }]
      })
    }

    return candidates
  }
}

/**
 * The figure as a reader says it, and never as a relative percentage. This
 * product also reports shares — "32% of tasks are overdue" — so one sign would
 * carry two meanings in a single message.
 */
function written (definition: MetricDefinition, language: Language, value: number): string {
  if (definition.unit === 'ratio') return `${percent(value)}%`
  if (definition.unit === 'hours') return language === 'mn' ? `${round(value)} цаг` : `${round(value)} hours`

  return `${round(value)}`
}

function body (
  definition: MetricDefinition,
  language: Language,
  recent: DetectorReading,
  previous: DetectorReading
): string {
  // The wording differs by kind even though the figure no longer does: a
  // level is where the week ended, a flow is what it averaged.
  const level = definition.kind === 'level'
  const now = written(definition, language, recent.value)
  const before = written(definition, language, previous.value)

  if (language === 'mn') {
    return level
      ? `Сүүлийн долоо хоногийн эцэст ${now}, өмнөх долоо хоногийн эцэст ${before} байв.`
      : `Сүүлийн долоо хоногт дунджаар ${now}, өмнөх долоо хоногт ${before}.`
  }

  return level
    ? `Stood at ${now} at the end of the last seven days against ${before} at the end of ` +
      'the seven before.'
    : `Averaged ${now} over the last seven days against ${before} in the seven before.`
}

function round (value: number): number {
  return Math.round(value * 100) / 100
}

export default detector
