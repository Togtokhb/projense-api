import { HealthEvaluation } from '../../health/health.model'
import { MetricKey } from '../../metrics/metric-catalog'
import { MetricReading } from '../../metrics/metric-window'
import { InsightCandidate } from '../insight.types'

/**
 * A metric's figure for a window, already read the way its kind means it to
 * be. Narrowed from the full reading: a detector is given numbers, and the
 * dates that place them belong to whoever read them.
 */
export type DetectorReading = Pick<MetricReading, 'value' | 'samples'>

/**
 * Everything a detector is allowed to look at.
 *
 * Detectors receive numbers, not collections: they are pure functions, so a
 * finding can be tested by handing over a set of values and reading what comes
 * back — no database, no provider, no clock.
 */
export interface DetectorContext {
  /** The last seven local days. */
  recent: Map<MetricKey, DetectorReading>;
  /** The seven days before those. */
  previous: Map<MetricKey, DetectorReading>;
  health: Pick<HealthEvaluation, 'status' | 'previousStatus' | 'changed' | 'signals'> | null;
}

export interface InsightDetector {
  key: string;
  detect(context: DetectorContext): InsightCandidate[];
}

/** Rounds for display without pretending to more precision than there is. */
export function percent (ratio: number): number {
  return Math.round(ratio * 100)
}

export function hours (value: number): number {
  return Math.round(value)
}
