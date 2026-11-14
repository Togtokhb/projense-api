import { Connection, Schema, Types } from 'mongoose'

/**
 * A credential a person gives to an MCP client such as Claude, valid for
 * `/api/mcp` and nothing else.
 *
 * Stored as a SHA-256 only, like the links in `auth_tokens`: a copy of the
 * database must not be a set of working credentials.
 */
export interface McpToken {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  userId: Types.ObjectId;
  /** What the person called it, so they know which one to revoke. */
  name: string;
  tokenHash: string;
  /** The last characters, which is the part that identifies it. */
  tokenHint: string;
  expiresAt: Date;
  lastUsedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const mcpTokenSchema = new Schema<McpToken>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    tokenHash: { type: String, required: true },
    tokenHint: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    lastUsedAt: { type: Date }
  },
  { timestamps: true, collection: 'mcp_tokens' }
)

mcpTokenSchema.index({ tokenHash: 1 }, { unique: true })
mcpTokenSchema.index({ orgId: 1, userId: 1 })
// Lookups check expiry themselves; this only clears what can never work again.
mcpTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

export function mcpTokenModel (connection: Connection) {
  return connection.model<McpToken>('McpToken', mcpTokenSchema)
}
