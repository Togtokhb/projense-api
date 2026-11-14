import { Connection, Schema, Types } from 'mongoose'
import { MetricKey } from './metric-catalog'
import { MetricKind, MetricUnit } from '../../shared/metric'

/**
 * One measurement, kept so it can be compared with the next one.
 *
 * Tasks only hold the current state: once an update is approved, the fact
 * that three were waiting yesterday is gone. Every trend Projense reports —
 * "26% slower than last week" — reads from here.
 */
export interface MetricSnapshot {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  projectId: Types.ObjectId;

  metricKey: MetricKey;
  kind: MetricKind;
  unit: MetricUnit;
  value: number;

  /**
   * Optional breakdown, for values whose set is open-ended — an organisation
   * name, say. Closed sets such as statuses get their own metric key instead,
   * which keeps the common queries simple.
   */
  dimensions?: Record<string, string>;
  /** The dimensions flattened, so they can take part in the unique index. */
  dimensionKey: string;

  granularity: 'day';
  periodStart: Date;
  periodEnd: Date;
  /** How many records the value was computed from; an average of two is weak evidence. */
  sampleSize?: number;

  computedAt: Date;
  syncRunId?: Types.ObjectId;
}

const metricSchema = new Schema<MetricSnapshot>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    projectId: { type: Schema.Types.ObjectId, required: true },

    metricKey: { type: String, required: true },
    kind: { type: String, enum: ['level', 'flow'], required: true },
    unit: { type: String, enum: ['count', 'ratio', 'hours'], required: true },
    value: { type: Number, required: true },

    dimensions: { type: Schema.Types.Mixed },
    dimensionKey: { type: String, default: '' },

    granularity: { type: String, enum: ['day'], default: 'day' },
    periodStart: { type: Date, required: true },
    periodEnd: { type: Date, required: true },
    sampleSize: { type: Number },

    computedAt: { type: Date, required: true },
    syncRunId: { type: Schema.Types.ObjectId }
  },
  { collection: 'metric_snapshots' }
)

// One row per metric per period: recomputing updates it rather than adding a
// second answer for the same day.
metricSchema.index(
  { orgId: 1, projectId: 1, metricKey: 1, granularity: 1, periodStart: 1, dimensionKey: 1 },
  { unique: true }
)
// The series query behind every chart and comparison.
metricSchema.index({ orgId: 1, projectId: 1, metricKey: 1, periodStart: -1 })

export function metricSnapshotModel (connection: Connection) {
  return connection.model<MetricSnapshot>('MetricSnapshot', metricSchema)
}
