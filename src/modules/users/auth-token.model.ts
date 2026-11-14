import { createHash } from 'node:crypto'
import { Connection, Schema, Types } from 'mongoose'

export const TOKEN_PURPOSES = ['invitation', 'password_reset'] as const
export type TokenPurpose = typeof TOKEN_PURPOSES[number]

/**
 * A single-use link that grants access to an account.
 *
 * The token itself is never stored — only its SHA-256. This is the difference
 * between these and the tokens on `recipients`, which are kept as
 * they are: the worst a leaked unsubscribe token allows is that somebody stops
 * receiving a report, while one of these sets a password. A copy of the
 * database must not be a set of keys to every account in it.
 *
 * Hashing needs no salt or work factor here. These are 32 random bytes, not a
 * password: there is nothing to guess and nothing to look up in a table.
 */
export interface AuthToken {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  userId: Types.ObjectId;
  purpose: TokenPurpose;
  tokenHash: string;
  expiresAt: Date;
  /** Set the moment it is used, so a second attempt finds it spent. */
  usedAt?: Date;
  createdBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const authTokenSchema = new Schema<AuthToken>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    userId: { type: Schema.Types.ObjectId, required: true },
    purpose: { type: String, enum: TOKEN_PURPOSES, required: true },
    tokenHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date },
    createdBy: { type: Schema.Types.ObjectId }
  },
  { timestamps: true, collection: 'auth_tokens' }
)

// The lookup behind every link. Unique, so the same hash cannot exist twice.
authTokenSchema.index({ tokenHash: 1 }, { unique: true })
// Superseding an outstanding invitation means finding it first.
authTokenSchema.index({ userId: 1, purpose: 1 })
// Spent and expired rows are of no use to anybody; Mongo removes them. Deleted
// an hour after expiry rather than on the dot, so a request that arrives just
// as one lapses is told it expired rather than that it never existed.
authTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 3600 })

/** What is stored for a token, and what an incoming one is compared against. */
export function hashToken (token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function authTokenModel (connection: Connection) {
  return connection.model<AuthToken>('AuthToken', authTokenSchema)
}
