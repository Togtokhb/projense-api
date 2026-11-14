import { Connection, Schema, Types } from 'mongoose'
import { Translated } from '../../shared/language'
import {
  INSIGHT_SEVERITIES,
  INSIGHT_TYPES,
  InsightEvidence,
  InsightSeverity,
  InsightType
} from './insight.types'

/**
 * A finding worth telling somebody about.
 *
 * An insight opens when it is first detected, stays open while it remains true,
 * and closes when it stops being true. That is what keeps a daily report from
 * repeating the same sentence every morning, and it makes "this has been true
 * for six days" answerable.
 */
export interface Insight {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  projectId: Types.ObjectId;

  type: InsightType;
  dedupKey: string;
  severity: InsightSeverity;

  /** See `InsightCandidate`. Older records hold a plain string. */
  title: Translated | string;
  body: Translated | string;
  suggestedAction?: Translated | string;
  evidence: InsightEvidence[];

  status: 'open' | 'resolved';
  detectedAt: Date;
  lastSeenAt: Date;
  resolvedAt?: Date;
  /** How many runs have seen this finding still true. */
  occurrences: number;
  syncRunId?: Types.ObjectId;
}

const evidenceSchema = new Schema<InsightEvidence>({
  metricKey: { type: String, required: true },
  from: { type: Number },
  to: { type: Number, required: true },
  change: { type: Number },
  threshold: { type: Number }
}, { _id: false })

const insightSchema = new Schema<Insight>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    projectId: { type: Schema.Types.ObjectId, required: true },

    type: { type: String, enum: INSIGHT_TYPES, required: true },
    dedupKey: { type: String, required: true },
    severity: { type: String, enum: INSIGHT_SEVERITIES, required: true },

    // Mixed rather than a sub-schema with one path per language: records
    // written before this held a plain string, and they still read.
    title: { type: Schema.Types.Mixed, required: true },
    body: { type: Schema.Types.Mixed, required: true },
    suggestedAction: { type: Schema.Types.Mixed },
    evidence: { type: [evidenceSchema], default: [] },

    status: { type: String, enum: ['open', 'resolved'], default: 'open' },
    detectedAt: { type: Date, required: true },
    lastSeenAt: { type: Date, required: true },
    resolvedAt: { type: Date },
    occurrences: { type: Number, default: 1 },
    syncRunId: { type: Schema.Types.ObjectId }
  },
  { collection: 'insights' }
)

// One open insight per finding, while resolved ones stay as history: the same
// problem returning months later is a new occurrence, not an overwrite.
insightSchema.index(
  { orgId: 1, projectId: 1, dedupKey: 1 },
  { unique: true, partialFilterExpression: { status: 'open' } }
)
insightSchema.index({ orgId: 1, projectId: 1, status: 1, severity: 1, detectedAt: -1 })

export function insightModel (connection: Connection) {
  return connection.model<Insight>('Insight', insightSchema)
}
