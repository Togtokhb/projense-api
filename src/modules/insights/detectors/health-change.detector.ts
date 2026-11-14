import { Language, Translated, everyLanguage, inLanguage } from '../../../shared/language'
import { DetectorContext, InsightDetector } from './detector.types'
import { InsightCandidate, InsightSeverity } from '../insight.types'

const SEVERITY_BY_STATUS: Record<string, InsightSeverity> = {
  critical: 'high',
  at_risk: 'medium',
  healthy: 'positive',
  unknown: 'low'
}

const RANK: Record<string, number> = { unknown: 0, healthy: 1, at_risk: 2, critical: 3 }

/**
 * Reports the moment a project's health changed, with the reasons that decided
 * it.
 *
 * This is an event rather than a condition: it is true on the day it happens
 * and stops being reported afterwards, which is why it closes on the next run.
 * The state itself remains visible on the project.
 */
const detector: InsightDetector = {
  key: 'health_change',

  detect (context: DetectorContext): InsightCandidate[] {
    const { health } = context
    if (!health?.changed || !health.previousStatus) return []
    // Going from "not measured" to a first verdict is not news about the
    // project, only about the data arriving.
    if (health.previousStatus === 'unknown') return []

    const improved = RANK[health.status] < RANK[health.previousStatus]
    const severity = improved ? 'positive' : SEVERITY_BY_STATUS[health.status] ?? 'medium'

    const body = everyLanguage((language) => {
      // The reasons the verdict already recorded, in the reader's language.
      // They were written when it was reached; nothing is worded again here.
      const reasons = health.signals.map((signal) => inLanguage(signal.message, language))
      const from = statusWord(health.previousStatus, language)
      const to = statusWord(health.status, language)

      if (language === 'mn') {
        return improved
          ? `Төслийн байдал ${from} байснаас ${to} болж сайжирлаа.` +
            (reasons.length > 0 ? ` Хэвээр байгаа нь: ${reasons.join('; ')}.` : ' Ямар ч дохио асаагүй.')
          : `Төслийн байдал ${from} байснаас ${to} боллоо. ` +
            (reasons.length > 0 ? reasons.join('; ') + '.' : 'Ямар ч дохио бүртгэгдээгүй.')
      }

      return improved
        ? `Health improved from ${from} to ${to}.` +
          (reasons.length > 0 ? ` Still open: ${reasons.join('; ')}.` : ' No signals are firing.')
        : `Health moved from ${from} to ${to}. ` +
          (reasons.length > 0 ? reasons.join('; ') + '.' : 'No signal was recorded.')
    })

    return [{
      type: 'health_change',
      // One open health change at a time: a newer transition replaces the last.
      dedupKey: 'health_change',
      severity,
      title: everyLanguage((language) => language === 'mn'
        ? `Төслийн байдал ${statusWord(health.status, language)} боллоо`
        : `Project health is now ${statusWord(health.status, language)}`),
      body,
      suggestedAction: improved
        ? undefined
        : everyLanguage((language) => language === 'mn'
          ? 'Өөрчлөлтийн ард байгаа дохиог нягтлах'
          : 'Review the signals behind the change'),
      evidence: health.signals.map((signal) => ({
        metricKey: signal.metricKey as never,
        to: signal.value,
        threshold: signal.threshold
      }))
    }]
  }
}

export default detector

/** The verdict as a word. `at_risk` is an identifier; nobody says it aloud. */
function statusWord (status: string | undefined, language: Language): string {
  const words: Record<string, Translated> = {
    healthy: { mn: 'хэвийн', en: 'healthy' },
    at_risk: { mn: 'эрсдэлтэй', en: 'at risk' },
    critical: { mn: 'эгзэгтэй', en: 'critical' },
    unknown: { mn: 'тодорхойгүй', en: 'unknown' }
  }

  return status === undefined ? '' : words[status]?.[language] ?? status.replace('_', ' ')
}
