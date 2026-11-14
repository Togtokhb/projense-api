import { MetricKey } from '../metrics/metric-catalog'
import { Translated } from '../../shared/language'

export const INSIGHT_SEVERITIES = ['positive', 'low', 'medium', 'high'] as const
export type InsightSeverity = typeof INSIGHT_SEVERITIES[number]

export const INSIGHT_TYPES = [
  'health_change',
  'metric_trend'
] as const
export type InsightType = typeof INSIGHT_TYPES[number]

/**
 * The numbers behind a finding.
 *
 * Every insight has to be traceable to measurements a reader can look up
 * themselves; a claim without them is the "generic AI-generated text that has
 * no connection to actual data" this system is meant to avoid.
 */
export interface InsightEvidence {
  metricKey: MetricKey;
  /** The earlier value, when the finding is about a change. */
  from?: number;
  to: number;
  /** Relative change from `from` to `to`, e.g. 0.26 for a 26% rise. */
  change?: number;
  /** The threshold crossed, when the finding is about one. */
  threshold?: number;
}

/** What a detector produces; the service decides whether it is new. */
export interface InsightCandidate {
  type: InsightType;
  /**
   * Identity of the finding, not of the occurrence: the same problem seen
   * again tomorrow carries the same key and does not become a second insight.
   */
  dedupKey: string;
  severity: InsightSeverity;
  /**
   * Written in every language the moment the finding is made, because that is
   * the moment everything it describes is at hand. A reader picks one.
   */
  title: Translated;
  body: Translated;
  suggestedAction?: Translated;
  evidence: InsightEvidence[];
}

/** Order used when more findings appear than one run is allowed to raise. */
export const SEVERITY_RANK: Record<InsightSeverity, number> = {
  high: 3,
  medium: 2,
  low: 1,
  positive: 0
}
