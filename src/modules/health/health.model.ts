import { Connection, Schema, Types } from 'mongoose'
import { Translated } from '../../shared/language'
import { HealthRule } from './health-rules'
import { HEALTH_STATUSES, HealthStatus } from '../../shared/health'

export interface HealthSignal {
  signal: string;
  severity: 'at_risk' | 'critical';
  metricKey: string;
  value: number;
  threshold: number;
  /**
   * The reason in every language, written when the verdict was reached — the
   * moment the figures behind the wording are at hand. Older records hold a
   * plain English string.
   */
  message: Translated | string;
}

/**
 * One verdict, with the reasons behind it and the thresholds it was measured
 * against.
 *
 * Keeping `rulesUsed` matters: thresholds change, and without them a verdict
 * from three months ago cannot be explained any more.
 */
export interface HealthEvaluation {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  projectId: Types.ObjectId;

  status: HealthStatus;
  /** What the project held immediately before the evaluation that wrote this. */
  previousStatus?: HealthStatus;
  /** Whether that evaluation moved the verdict. */
  changed: boolean;
  signals: HealthSignal[];
  rulesUsed: HealthRule[];

  granularity: 'day';
  periodStart: Date;
  evaluatedAt: Date;
  syncRunId?: Types.ObjectId;
}

const signalSchema = new Schema<HealthSignal>({
  signal: { type: String, required: true },
  severity: { type: String, enum: ['at_risk', 'critical'], required: true },
  metricKey: { type: String, required: true },
  value: { type: Number, required: true },
  threshold: { type: Number, required: true },
  // Mixed rather than one path per language: records written before this
  // held a plain string, and they still read.
  message: { type: Schema.Types.Mixed, required: true }
}, { _id: false })

const evaluationSchema = new Schema<HealthEvaluation>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    projectId: { type: Schema.Types.ObjectId, required: true },

    status: { type: String, enum: HEALTH_STATUSES, required: true },
    previousStatus: { type: String, enum: HEALTH_STATUSES },
    changed: { type: Boolean, default: false },

    signals: { type: [signalSchema], default: [] },
    rulesUsed: { type: Schema.Types.Mixed, default: [] },

    granularity: { type: String, enum: ['day'], default: 'day' },
    periodStart: { type: Date, required: true },
    evaluatedAt: { type: Date, required: true },
    syncRunId: { type: Schema.Types.ObjectId }
  },
  { collection: 'health_evaluations' }
)

// One verdict per project per day: re-evaluating replaces it rather than piling
// up a row per sync.
evaluationSchema.index({ orgId: 1, projectId: 1, granularity: 1, periodStart: 1 }, { unique: true })
evaluationSchema.index({ orgId: 1, projectId: 1, periodStart: -1 })
// The query behind "which projects changed state", for alerts.
evaluationSchema.index({ orgId: 1, changed: 1, evaluatedAt: -1 })

export function healthEvaluationModel (connection: Connection) {
  return connection.model<HealthEvaluation>('HealthEvaluation', evaluationSchema)
}
