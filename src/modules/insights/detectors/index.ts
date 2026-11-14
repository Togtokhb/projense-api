import { InsightDetector } from './detector.types'
import healthChange from './health-change.detector'
import metricTrend from './metric-trend.detector'

/**
 * Every detector in the order they are asked. Adding a finding means adding a
 * file and one entry here; nothing in the service changes.
 */
export const DETECTORS: InsightDetector[] = [
  healthChange,
  metricTrend
]
