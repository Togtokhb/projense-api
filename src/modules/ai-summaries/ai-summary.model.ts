import { Connection, Schema, Types } from 'mongoose'
import { LANGUAGES, Language } from '../../shared/language'

/** One claim the summary makes, tied to the measurement behind it. */
export interface SummaryDriver {
  metricKey: string;
  from?: number;
  to: number;
  note: string;
}

export const REJECTION_REASONS = [
  /**
   * The catalogue has no such metric. Told apart from the one below because
   * the remedy differs: this is a metric the product has stopped keeping,
   * while that one sends somebody looking for a collector that failed.
   */
  'not_a_metric',
  /** The metric was not measured at all in the period the summary covers. */
  'not_measured',
  /** The figure matched no measurement in that period. */
  'value_not_measured',
  /** The figure it was compared against matched none. */
  'comparison_not_measured'
] as const
export type RejectionReason = typeof REJECTION_REASONS[number]

/**
 * A claim that could not be matched against a measurement, kept rather than
 * only logged. Without it a reader sees eight numbers above one piece of
 * evidence with no way to tell which of the eight failed.
 */
export interface RejectedDriver {
  metricKey: string;
  from?: number;
  to: number;
  reason: RejectionReason;
}

/**
 * A generated summary, kept with everything needed to judge it later: which
 * model wrote it, which tools it consulted, and the language it was asked for.
 *
 * The language is stored because a project's setting can change: without it, a
 * Mongolian summary sitting under an English setting looks like a bug.
 */
export interface AiSummary {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  projectId: Types.ObjectId;

  headline: string;
  summary: string;
  drivers: SummaryDriver[];
  /** The claims that did not survive the check. Empty when every one did. */
  rejected: RejectedDriver[];
  severity: 'positive' | 'neutral' | 'attention';

  language: Language;
  provider: string;
  model: string;
  /** The connection used, so an answer stays explainable after it is removed. */
  llmId?: Types.ObjectId;
  toolCalls: string[];
  /** Whether every claim was matched against a stored measurement. */
  validated: boolean;
  periodDays: number;
  generatedAt: Date;
}

const driverSchema = new Schema<SummaryDriver>({
  metricKey: { type: String, required: true },
  from: { type: Number },
  to: { type: Number, required: true },
  note: { type: String, required: true }
}, { _id: false })

const rejectedSchema = new Schema<RejectedDriver>({
  metricKey: { type: String, required: true },
  from: { type: Number },
  to: { type: Number, required: true },
  reason: { type: String, enum: REJECTION_REASONS, required: true }
}, { _id: false })

const summarySchema = new Schema<AiSummary>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    projectId: { type: Schema.Types.ObjectId, required: true },

    headline: { type: String, required: true },
    summary: { type: String, required: true },
    drivers: { type: [driverSchema], default: [] },
    rejected: { type: [rejectedSchema], default: [] },
    severity: { type: String, enum: ['positive', 'neutral', 'attention'], required: true },

    language: { type: String, enum: LANGUAGES, required: true },
    provider: { type: String, required: true },
    model: { type: String, required: true },
    llmId: { type: Schema.Types.ObjectId },
    toolCalls: { type: [String], default: [] },
    validated: { type: Boolean, default: false },
    periodDays: { type: Number, default: 7 },
    generatedAt: { type: Date, required: true }
  },
  { collection: 'ai_summaries' }
)

summarySchema.index({ orgId: 1, projectId: 1, generatedAt: -1 })

export function aiSummaryModel (connection: Connection) {
  return connection.model<AiSummary>('AiSummary', summarySchema)
}
