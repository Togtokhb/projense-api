import { Connection, Schema, Types } from 'mongoose'
import { HealthRule } from '../health/health-rules'
import { HEALTH_STATUSES, HealthStatus } from '../../shared/health'
import { LANGUAGES, Language } from '../../shared/language'

/**
 * Where a project is in its life, as somebody states it.
 *
 * Stated rather than worked out: nothing measurable tells a project that has
 * paused from one between phases. Only an `active` project is reported on,
 * while syncing carries on whatever this says.
 */
export const PROJECT_STATUSES = ['planning', 'active', 'completed'] as const
export type ProjectStatus = typeof PROJECT_STATUSES[number]

// Re-exported from the health module, which owns the vocabulary; a project
// that has never been measured is `unknown` rather than presumed healthy.
export { HEALTH_STATUSES as PROJECT_HEALTHS } from '../../shared/health'

export interface Project {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  name: string;
  description?: string;
  status: ProjectStatus;
  startDate?: Date;
  targetDate?: Date;
  managerId?: Types.ObjectId;
  /**
   * A cache of the latest health evaluation, kept here so a portfolio list is
   * one query. The evaluations themselves, with their reasons, live in
   * `health_evaluations` and this can be rebuilt from them.
   */
  health: HealthStatus;
  healthChangedAt?: Date;
  /** Thresholds for this project; the defaults apply when unset. */
  healthRules?: HealthRule[];
  /**
   * Put away, without losing what it was.
   *
   * Not a status, because it does not replace one: a project that is archived
   * was active or finished a moment before, and a status would overwrite that
   * with nothing to restore it from. Archiving answers "should this still be in
   * front of me", which is a different question from how the work is going.
   */
  archived: boolean;
  archivedAt?: Date;
  /**
   * The language reports and summaries are written in. A closed list rather
   * than free text: the value reaches a model prompt, and arbitrary text there
   * is a way to smuggle in instructions.
   */
  reportLanguage: Language;
  /** Which connected model writes this project's summaries. */
  llmId?: Types.ObjectId;
  /** Percentage owned by the intelligence engine, not by the API. */
  progress: number;
  /**
   * What the plan says should be done by now, as a percentage.
   *
   * Kept here for the same reason as `progress`: the portfolio shows a row per
   * project and cannot look up a measurement for each. Absent where nothing
   * dates the work — neither the phases nor the project itself — because a
   * zero would read as "none of it is due yet".
   */
  expectedProgress?: number;
  healthEvaluatedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const projectSchema = new Schema<Project>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    name: { type: String, required: true, trim: true, maxlength: 160 },
    description: { type: String, trim: true, maxlength: 2000 },
    status: { type: String, enum: PROJECT_STATUSES, default: 'planning' },
    startDate: { type: Date },
    targetDate: { type: Date },
    managerId: { type: Schema.Types.ObjectId, ref: 'User' },
    health: { type: String, enum: HEALTH_STATUSES, default: 'unknown' },
    healthChangedAt: { type: Date },
    healthRules: { type: Schema.Types.Mixed },
    archived: { type: Boolean, default: false },
    archivedAt: { type: Date },
    reportLanguage: { type: String, enum: LANGUAGES, default: 'mn' },
    llmId: { type: Schema.Types.ObjectId, ref: 'Llm' },
    progress: { type: Number, min: 0, max: 100, default: 0 },
    expectedProgress: { type: Number, min: 0, max: 100 },
    healthEvaluatedAt: { type: Date }
  },
  { timestamps: true, collection: 'projects' }
)

// Every query is scoped by organization, so orgId leads each index.
projectSchema.index({ orgId: 1, status: 1, updatedAt: -1 })
projectSchema.index({ orgId: 1, name: 1 })

export function projectModel (connection: Connection) {
  return connection.model<Project>('Project', projectSchema)
}
