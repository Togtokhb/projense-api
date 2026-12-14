import { Connection, Schema, Types } from 'mongoose'

export const SYNC_STATUSES = ['running', 'success', 'partial', 'failed'] as const
export type SyncStatus = typeof SYNC_STATUSES[number]

export interface SyncRun {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  projectId: Types.ObjectId;
  integrationId: Types.ObjectId;
  trigger: 'manual' | 'scheduled';
  status: SyncStatus;
  startedAt: Date;
  finishedAt?: Date;
  durationMs?: number;
  /** Provider-specific record counts, e.g. `{ tasks: 24, details: 24, actions: 8 }`. */
  counts: Record<string, number>;
  /** A stage that failed: the run is at best partial. */
  errors: { scope: string; message: string }[];
  /**
   * Something incomplete that is not a failure — records the mapping could not
   * read, a payload that could not be buffered. The run still counts as
   * successful, so a provider with one unrecognised status does not leave the
   * connection looking permanently stale.
   */
  warnings: { scope: string; message: string }[];
}

const syncRunSchema = new Schema<SyncRun>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    projectId: { type: Schema.Types.ObjectId, required: true },
    integrationId: { type: Schema.Types.ObjectId, required: true },
    trigger: { type: String, enum: ['manual', 'scheduled'], default: 'manual' },
    status: { type: String, enum: SYNC_STATUSES, default: 'running' },
    startedAt: { type: Date, required: true },
    finishedAt: { type: Date },
    durationMs: { type: Number },
    counts: { type: Schema.Types.Mixed, default: {} },
    errors: [{ scope: String, message: String }],
    warnings: [{ scope: String, message: String }]
  },
  {
    collection: 'sync_runs',
    // `errors` is a stored field and part of the public API; renaming it would
    // need a data migration. It is only read and written as a plain path.
    suppressReservedKeysWarning: true
  }
)

syncRunSchema.index({ orgId: 1, integrationId: 1, startedAt: -1 })

export function syncRunModel (connection: Connection) {
  return connection.model<SyncRun>('SyncRun', syncRunSchema)
}
