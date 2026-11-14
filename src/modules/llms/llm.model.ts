import { Connection, Schema, Types } from 'mongoose'
import { LLM_PROVIDERS, LlmProvider } from './providers/types'
import { EncryptedValue } from '../../shared/crypto'

/**
 * A model provider an organization has connected, with its key.
 *
 * The connection is the unit a project points at: provider, model and key
 * together. Two models means two connections, which keeps the project's choice
 * a single decision rather than three.
 *
 * There is no default. A project either names a connection or the summary
 * feature says so plainly — picking one on the user's behalf would spend their
 * money on a model they did not choose.
 */
export interface Llm {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;

  provider: LlmProvider;
  model: string;

  /** Encrypted `{ apiKey }`. */
  credentials: EncryptedValue;
  /** The last characters of the key, which is the part that identifies it. */
  credentialHint: string;

  status: 'active' | 'disabled';
  lastTestedAt?: Date;
  /** Message only: a key must never end up in an error field. */
  lastError?: { message: string; at: Date };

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

const llmSchema = new Schema<Llm>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },

    provider: { type: String, enum: LLM_PROVIDERS, required: true },
    model: { type: String, required: true, trim: true, maxlength: 100 },

    // Excluded from queries by default, so a key cannot reach a response
    // through an oversight.
    credentials: { type: encryptedValue, required: true, select: false },
    credentialHint: { type: String, required: true },

    status: { type: String, enum: ['active', 'disabled'], default: 'active' },
    lastTestedAt: { type: Date },
    lastError: {
      message: { type: String },
      at: { type: Date }
    }
  },
  { timestamps: true, collection: 'llms' }
)

// Provider and model identify a connection: a second key for the same model is
// a case nobody has needed yet, and would want a name to tell them apart.
llmSchema.index({ orgId: 1, provider: 1, model: 1 }, { unique: true })

export function llmConnectionModel (connection: Connection) {
  return connection.model<Llm>('Llm', llmSchema)
}
