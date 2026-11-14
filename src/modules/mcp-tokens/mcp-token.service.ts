import { randomBytes } from 'node:crypto'
import { FastifyInstance } from 'fastify'
import { Types } from 'mongoose'
import { McpToken } from './mcp-token.model'
import { CreateMcpTokenBody } from './mcp-token.schema'
import { hashToken } from '../users/auth-token.model'
import { ROLES, Role } from '../users/user.model'
import { AuditSink } from '../audit/audit.service'

/** Recognisable to secret scanners, and to a person reading a config file. */
const PREFIX = 'pjs_mcp_'

const DEFAULT_LIFETIME_DAYS = 90

/** How stale `lastUsedAt` may be, so a busy client is not a write per call. */
const LAST_USED_RESOLUTION_MS = 60_000

/** Who a valid token speaks for. */
export interface McpTokenCaller {
  tokenId: Types.ObjectId;
  orgId: Types.ObjectId;
  userId: Types.ObjectId;
  role: Role;
}

function toObjectId (fastify: FastifyInstance, id: string): Types.ObjectId {
  if (!Types.ObjectId.isValid(id)) throw fastify.httpErrors.notFound('MCP token not found')
  return new Types.ObjectId(id)
}

function toResponse (token: McpToken) {
  return {
    id: token._id.toHexString(),
    name: token.name,
    tokenHint: token.tokenHint,
    expiresAt: token.expiresAt.toISOString(),
    lastUsedAt: token.lastUsedAt?.toISOString() ?? null,
    createdAt: token.createdAt.toISOString()
  }
}

export async function createMcpToken (
  fastify: FastifyInstance,
  caller: { orgId: string; userId: string },
  body: CreateMcpTokenBody
) {
  const token = `${PREFIX}${randomBytes(32).toString('base64url')}`
  const days = body.expiresInDays ?? DEFAULT_LIFETIME_DAYS

  const saved = await fastify.models.McpToken.create({
    orgId: caller.orgId,
    userId: caller.userId,
    name: body.name,
    tokenHash: hashToken(token),
    tokenHint: token.slice(-4),
    expiresAt: new Date(Date.now() + days * 86_400_000)
  })

  return { ...toResponse(saved), token }
}

/** A person's own tokens. Nobody else's are listed, an administrator's included. */
export async function listMcpTokens (fastify: FastifyInstance, caller: { orgId: string; userId: string }) {
  const tokens = await fastify.models.McpToken
    .find({ orgId: caller.orgId, userId: caller.userId, expiresAt: { $gt: new Date() } })
    .sort({ createdAt: -1 })

  return { items: tokens.map(toResponse), total: tokens.length }
}

export async function revokeMcpToken (
  fastify: FastifyInstance,
  caller: { orgId: string; userId: string },
  id: string,
  audit: AuditSink = () => {}
) {
  const tokenId = toObjectId(fastify, id)
  const token = await fastify.models.McpToken.findOneAndDelete({
    _id: tokenId,
    orgId: caller.orgId,
    userId: caller.userId
  })
  if (!token) throw fastify.httpErrors.notFound('MCP token not found')

  // The reply says only that it worked; once the row is gone this entry is the
  // only thing that knows which token it was.
  audit({ resource: { id: tokenId, name: token.name } })

  return { deleted: true }
}

/**
 * The caller behind a token, or nothing.
 *
 * The account is read on every call, as `authenticate` does for a session: a
 * token must stop working the moment its owner is disabled or demoted to a
 * role this application does not know, and when the password changes — a
 * reset is how somebody takes back an account, and it has to take back the
 * tokens too.
 */
export async function authenticateMcpToken (
  models: FastifyInstance['models'],
  token: string
): Promise<McpTokenCaller | null> {
  if (!token.startsWith(PREFIX)) return null

  const now = new Date()
  const stored = await models.McpToken.findOne({ tokenHash: hashToken(token), expiresAt: { $gt: now } })
  if (!stored) return null

  const user = await models.User
    .findOne({ _id: stored.userId, orgId: stored.orgId })
    .select('role status passwordChangedAt')

  if (!user || user.status !== 'active' || !ROLES.includes(user.role)) return null
  if (user.passwordChangedAt && user.passwordChangedAt > stored.createdAt) return null

  if (!stored.lastUsedAt || now.getTime() - stored.lastUsedAt.getTime() > LAST_USED_RESOLUTION_MS) {
    await models.McpToken.updateOne({ _id: stored._id }, { lastUsedAt: now })
  }

  return { tokenId: stored._id, orgId: stored.orgId, userId: stored.userId, role: user.role }
}
