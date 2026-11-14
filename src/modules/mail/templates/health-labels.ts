import { Language } from '../../../shared/language'
import { HealthStatus } from '../../../shared/health'

/**
 * The verdict in a word.
 *
 * Kept here rather than in each template, because the weekly report and the
 * message announcing a change have to call the same state the same thing —
 * somebody who reads both should not have to work out that they agree.
 */
export const HEALTH_LABELS: Record<Language, Record<HealthStatus, string>> = {
  mn: {
    healthy: 'Хэвийн',
    at_risk: 'Эрсдэлтэй',
    critical: 'Ноцтой',
    // Not a failure: a project nobody has measured has no verdict, and calling
    // it healthy would be a guess presented as a fact.
    unknown: 'Тодорхойгүй'
  },
  en: {
    healthy: 'Healthy',
    at_risk: 'At risk',
    critical: 'Critical',
    unknown: 'Unknown'
  }
}
