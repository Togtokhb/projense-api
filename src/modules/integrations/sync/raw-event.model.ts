import { Connection, Schema, Types } from 'mongoose'

/**
 * Provider payloads exactly as received. Keeping them separate from what the
 * provider stores from them means a mapping bug can be fixed and replayed
 * without fetching everything again.
 *
 * One document per record rather than one per response: a few thousand tasks
 * with their actions and file details would exceed the 16 MB a single
 * document can hold, and the failure would come before anything was stored.
 *
 * One document per record *for good*, overwritten on each sync rather than
 * appended to. Replaying a mapping needs what the provider says now, not what
 * it said on every morning since — and appending meant a task nobody had
 * touched in a month was stored thirty times over. The collection is now the
 * size of what the connection holds, not of how often it has been read.
 */
export interface RawEvent {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  integrationId: Types.ObjectId;
  syncRunId: Types.ObjectId;
  kind: 'task';
  externalId: string;
  payload: unknown;
  fetchedAt: Date;
}

const rawEventSchema = new Schema<RawEvent>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    integrationId: { type: Schema.Types.ObjectId, required: true },
    syncRunId: { type: Schema.Types.ObjectId, required: true },
    kind: { type: String, enum: ['task'], required: true },
    externalId: { type: String, required: true },
    payload: { type: Schema.Types.Mixed, required: true },
    fetchedAt: { type: Date, required: true }
  },
  { collection: 'raw_events' }
)

// One row per record, which is what makes the overwrite an overwrite.
rawEventSchema.index({ orgId: 1, integrationId: 1, kind: 1, externalId: 1 }, { unique: true })
// A replay buffer, not an archive: expire after 90 days. `fetchedAt` moves on
// every sync, so a record the source still sends never expires and one it has
// stopped sending leaves on its own.
rawEventSchema.index({ fetchedAt: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60 })

export function rawEventModel (connection: Connection) {
  return connection.model<RawEvent>('RawEvent', rawEventSchema)
}
