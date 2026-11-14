import { Language } from '../../shared/language'
import {
  HealthRuleDefinition,
  HealthRule as SharedHealthRule,
  HealthStatus,
  SignalContext
} from '../../shared/health'
import { HEALTH_RULES, MetricKey } from '../metrics/metric-catalog'
import { PROVIDER_CATALOGS } from '../../providers/catalogs'

export type { SignalContext }

/** A rule on one of the catalogue's metrics, as a project stores it. */
export type HealthRule = SharedHealthRule<MetricKey>

/** Every rule there is, the core's and each provider's, with its wording. */
const ALL_RULES: readonly HealthRuleDefinition[] = HEALTH_RULES

/**
 * The starting point for a project with these providers connected: every
 * rule the catalogue declares, less the ones on metrics it will never have.
 * Thresholds only; the wording is found by signal when it is needed.
 */
export function defaultHealthRules (providers: readonly string[]): HealthRule[] {
  const connected = new Set(providers)
  const absent = new Set(
    Object.entries(PROVIDER_CATALOGS)
      .filter(([name]) => !connected.has(name))
      .flatMap(([, catalog]) => Object.keys(catalog.metrics))
  )

  return HEALTH_RULES
    .filter((rule) => !absent.has(rule.metricKey))
    .map(({ signal, metricKey, op, atRisk, critical }) => ({ signal, metricKey, op, atRisk, critical }))
}

/**
 * Why a project is where it is, in the language it is being told in.
 *
 * Found by signal, which is named once across the core and every provider. A
 * signal with no wording — a rule somebody stored by hand under a name of
 * their own — still says something rather than being left out: a reason
 * missing from the list would make the verdict look unexplained.
 */
export function signalSentence (
  language: Language,
  signal: string,
  value: number,
  context: SignalContext = {}
): string {
  const rule = ALL_RULES.find((candidate) => candidate.signal === signal)
  return rule?.message[language](value, context) ?? `${signal}: ${value}`
}

/**
 * The sentence the engine stores on a signal. English, because the stored
 * verdict is read by more than one audience; whatever is shown to a reader is
 * worded again in their own language with `signalSentence`.
 */
/** Which of the two thresholds a value has crossed, if either. */
export function severityOf (rule: HealthRule, value: number): 'at_risk' | 'critical' | null {
  const crossed = (threshold: number) => rule.op === '>' ? value > threshold : value < threshold

  if (crossed(rule.critical)) return 'critical'
  if (crossed(rule.atRisk)) return 'at_risk'
  return null
}

/**
 * The worst signal decides. Combining them into a score would produce a second
 * answer that can disagree with the first — "score 72, status critical" — and
 * nobody could say which one to believe.
 */
export function worstOf (severities: ('at_risk' | 'critical')[]): HealthStatus {
  if (severities.includes('critical')) return 'critical'
  if (severities.includes('at_risk')) return 'at_risk'
  return 'healthy'
}
