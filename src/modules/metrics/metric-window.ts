import { Model, Types } from 'mongoose'
import { MetricSnapshot } from './metric.model'
import { METRIC_KEYS, MetricKey, metricDefinition } from './metric-catalog'

/** One metric's figure for a window, with what places it in time. */
export interface MetricReading {
  /**
   * The figure as the metric is meant to be read: a level where the window
   * left it, a flow at the rate it ran across the window.
   */
  value: number;
  /** Days measured in the window; seven is a full week. */
  samples: number;
  /** The local day the newest row in the window describes. */
  periodStart: Date;
  /** When that row was computed. */
  computedAt: Date;
}

interface WindowRow {
  _id: MetricKey;
  last: number;
  average: number;
  samples: number;
  periodStart: Date;
  computedAt: Date;
}

/**
 * Every metric's figure for one window, or the latest of all time when no
 * window is given.
 *
 * The single reader of `metric_snapshots`: the weekly report and the MCP
 * tools answer the same question with the same number by construction,
 * rather than by each repeating the rules below.
 */
export async function metricsInWindow (
  snapshots: Model<MetricSnapshot>,
  scope: { orgId: Types.ObjectId; projectId: Types.ObjectId },
  window?: { from: Date; to: Date }
): Promise<Map<MetricKey, MetricReading>> {
  const rows = await snapshots.aggregate<WindowRow>([
    {
      $match: {
        // Named rather than spread: callers hold wider scope objects, and a
        // stray field reaching `$match` silently matches nothing.
        orgId: scope.orgId,
        projectId: scope.projectId,
        // A removed metric's old rows are history, not part of any answer.
        metricKey: { $in: METRIC_KEYS },
        ...(window ? { periodStart: { $gte: window.from, $lt: window.to } } : {})
      }
    },
    { $sort: { periodStart: -1 } },
    {
      $group: {
        _id: '$metricKey',
        last: { $first: '$value' },
        average: { $avg: '$value' },
        samples: { $sum: 1 },
        periodStart: { $first: '$periodStart' },
        computedAt: { $first: '$computedAt' }
      }
    }
  ])

  return new Map(rows.map((row): [MetricKey, MetricReading] => [row._id, {
    // A flow is a rate, so over a window it is the average of its days; a
    // level is simply where the window left it. With no window there is no
    // span to average over, and the newest day stands for both.
    value: window && metricDefinition(row._id).kind === 'flow' ? row.average : row.last,
    samples: row.samples,
    periodStart: row.periodStart,
    computedAt: row.computedAt
  }]))
}
