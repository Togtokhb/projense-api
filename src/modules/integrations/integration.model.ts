import { Connection, Schema, Types } from 'mongoose'
import { PROVIDERS, Provider } from '../../providers/registry'
import { PROVIDER_ROLES, ProviderRole } from '../../providers/types'
import { EncryptedValue } from '../../shared/crypto'

export type { Provider }

export const CONNECTION_STATUSES = ['connected', 'error', 'disabled'] as const
export type ConnectionStatus = typeof CONNECTION_STATUSES[number]

export interface Integration {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  projectId: Types.ObjectId;
  provider: Provider;
  /** Taken from the provider's definition, never from the request. */
  role: ProviderRole;
  name: string;
  /** Provider-specific, validated by that provider's definition. */
  config: Record<string, unknown>;
  /** Encrypted provider credentials; the shape depends on the provider. */
  credentials: EncryptedValue;
  /**
   * Masked, safe to show. Here it is the start of the username, which says
   * which account the connection signs in as — unlike a model provider's key,
   * where the end is the identifying part.
   */
  credentialHint: string;
  /** Encrypted provider token, reused until it is close to expiring. */
  tokenCache?: EncryptedValue & { expiresAt: Date };
  status: ConnectionStatus;
  lastSyncAt?: Date;
  lastSuccessfulSyncAt?: Date;
  /** Message only: stack traces and credentials must not be persisted here. */
  lastError?: { message: string; at: Date };
  /** Provider-specific record counts, e.g. `{ tasks: 24, actions: 8 }`. */
  stats: Record<string, number>;

  /** Held while a sync runs, so two never overlap on one connection. */
  syncingSince?: Date;

  schedule: {
    enabled: boolean;
    /** Local wall-clock time, in the configured zone. */
    hourLocal: number;
    minuteLocal: number;
    /** The local date a run finished for, successfully or after giving up. */
    lastRunLocalDate?: string;
    lastRunAt?: Date;
    /** Failed attempts so far today; reset once a run gets through. */
    attemptsToday: number;
    /**
     * Which local day `attemptsToday` was counted on.
     *
     * Without it the counter only ever fell back to zero on a success, so a
     * connection that spent yesterday failing began today with its budget
     * already spent and gave up after one attempt. The field the count belongs
     * to has to say which day it is about, or "today" is only true until
     * midnight.
     */
    attemptsLocalDate?: string;
    /** When the next retry becomes due, if the last attempt failed. */
    nextAttemptAt?: Date;
  };

  createdAt: Date;
  updatedAt: Date;
}

const encryptedValue = {
  // Which key wrote it, so one can be replaced without every stored value
  // becoming unreadable at the same moment.
  keyId: { type: String, required: true },
  ciphertext: { type: String, required: true },
  iv: { type: String, required: true },
  authTag: { type: String, required: true }
}

const integrationSchema = new Schema<Integration>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    projectId: { type: Schema.Types.ObjectId, ref: 'Project', required: true },
    provider: { type: String, enum: PROVIDERS, required: true },
    role: { type: String, enum: PROVIDER_ROLES, required: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    config: { type: Schema.Types.Mixed, required: true },
    // Secrets are excluded from queries by default so they cannot reach a
    // response through an oversight.
    credentials: { type: encryptedValue, required: true, select: false },
    credentialHint: { type: String, required: true },
    tokenCache: { type: { ...encryptedValue, expiresAt: Date }, select: false },
    status: { type: String, enum: CONNECTION_STATUSES, default: 'connected' },
    lastSyncAt: { type: Date },
    lastSuccessfulSyncAt: { type: Date },
    lastError: {
      message: { type: String },
      at: { type: Date }
    },
    stats: { type: Schema.Types.Mixed, default: {} },

    syncingSince: { type: Date },

    schedule: {
      // Off until someone chooses a time: switching it on by default would
      // start sending requests to a customer's system that nobody asked for.
      enabled: { type: Boolean, default: false },
      hourLocal: { type: Number, min: 0, max: 23, default: 6 },
      minuteLocal: { type: Number, min: 0, max: 59, default: 0 },
      lastRunLocalDate: { type: String },
      lastRunAt: { type: Date },
      attemptsToday: { type: Number, default: 0 },
      attemptsLocalDate: { type: String },
      nextAttemptAt: { type: Date }
    }
  },
  { timestamps: true, collection: 'integrations' }
)

// One system of each kind per project: one place the work is planned, one
// place the code lives. Two task systems would mean two answers to "how far
// along is it".
integrationSchema.index({ orgId: 1, projectId: 1, role: 1 }, { unique: true })
// The scheduler's own query: which connections are due to run.
integrationSchema.index({ 'schedule.enabled': 1, status: 1 })

export function integrationModel (connection: Connection) {
  return connection.model<Integration>('Integration', integrationSchema)
}
