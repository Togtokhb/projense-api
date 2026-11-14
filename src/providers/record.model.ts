import { Connection, Model, Schema, Types } from 'mongoose'

/** What a record is called in the system it came from. */
export interface ProviderSourceRef {
  externalId: string;
  externalKey?: string;
  /** When the provider says the record was created and last changed. */
  createdAt?: Date;
  updatedAt?: Date;
}

/**
 * What a provider keeps that the core has no concept for: an AllCall phase,
 * a Jira sprint. Work itself is not here — every provider writes that to
 * `tasks`, in the words they all share.
 *
 * One collection for all providers rather than one each: the tenancy, the
 * source reference and the sync bookkeeping below say the same thing whoever
 * collected them, and a provider added should add a kind rather than a table.
 *
 * `kind` carries the provider's name — `allcall_stage` — because the kinds
 * share a collection and two providers may each have something they call a
 * sprint. Mongoose adds it to every query a discriminator model makes, except
 * an aggregation, which has to say so itself.
 */
export interface ProviderRecord {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  projectId: Types.ObjectId;
  /** The connection that collected it, which is what it belongs to. */
  integrationId: Types.ObjectId;
  kind: string;

  source: ProviderSourceRef;

  firstSeenAt: Date;
  lastSeenAt: Date;
  /** Set when the source stopped returning this record; never deleted outright. */
  missingSince?: Date;
  lastSyncRunId?: Types.ObjectId;
}

const recordSchema = new Schema<ProviderRecord>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    projectId: { type: Schema.Types.ObjectId, required: true },
    integrationId: { type: Schema.Types.ObjectId, required: true },

    // The union of what the kinds reference: some are named by an id alone,
    // others also carry the provider's own timestamps.
    source: {
      externalId: { type: String, required: true },
      externalKey: { type: String },
      createdAt: { type: Date },
      updatedAt: { type: Date }
    },

    firstSeenAt: { type: Date, required: true },
    lastSeenAt: { type: Date, required: true },
    missingSince: { type: Date },
    lastSyncRunId: { type: Schema.Types.ObjectId }
  },
  { collection: 'provider_records', discriminatorKey: 'kind' }
)

// Nothing here names a kind. What makes one of a provider's records unique is
// the provider's own business — an action's id is promised unique only inside
// the task it belongs to — so each declares that on its own discriminator and
// a provider added never edits this file.
recordSchema.index({ orgId: 1, projectId: 1, kind: 1, missingSince: 1 })

/**
 * The shared base on a connection, registered once and reused after.
 *
 * Every provider's discriminators hang from this one model, so the first
 * provider to ask for it registers it and the rest are handed the same one.
 */
export function providerRecordModel (connection: Connection): Model<ProviderRecord> {
  return (connection.models.ProviderRecord as Model<ProviderRecord> | undefined) ??
    connection.model<ProviderRecord>('ProviderRecord', recordSchema)
}
