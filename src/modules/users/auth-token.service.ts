import { randomBytes } from 'node:crypto'
import { FastifyInstance } from 'fastify'
import { Types } from 'mongoose'
import { AuthToken, TokenPurpose, hashToken } from './auth-token.model'

/** How long each kind of link stays usable. */
export const TOKEN_LIFETIME_MS: Record<TokenPurpose, number> = {
  // An invitation is an ordinary piece of correspondence: long enough to
  // survive a holiday, short enough that a forwarded message is not a standing
  // key to the organization.
  invitation: 7 * 24 * 60 * 60 * 1000,
  // Asked for and acted on within minutes. Anything longer is a window.
  password_reset: 60 * 60 * 1000
}

/**
 * Issues a link, and quietly retires any earlier one for the same purpose.
 *
 * Only the newest works. Somebody who asks to be invited again has usually
 * lost the first message — but if they did not, the old link is in an inbox
 * somewhere, and it should stop opening the door.
 */
export async function issueToken (
  fastify: FastifyInstance,
  user: { _id: Types.ObjectId; orgId: Types.ObjectId },
  purpose: TokenPurpose,
  createdBy?: Types.ObjectId
): Promise<string> {
  const token = randomBytes(32).toString('base64url')
  const now = new Date()

  await fastify.models.AuthToken.deleteMany({ userId: user._id, purpose })

  await fastify.models.AuthToken.create({
    orgId: user.orgId,
    userId: user._id,
    purpose,
    tokenHash: hashToken(token),
    expiresAt: new Date(now.getTime() + TOKEN_LIFETIME_MS[purpose]),
    createdBy
  })

  // The only time the token itself exists. It is sent, and never stored.
  return token
}

/**
 * Spends a token, returning the account it belongs to.
 *
 * Marked used before the caller does anything with it, and the update is
 * conditional on it still being unused: two requests arriving together cannot
 * both succeed.
 */
export async function spendToken (
  fastify: FastifyInstance,
  token: string,
  purpose: TokenPurpose
): Promise<AuthToken> {
  const record = await fastify.models.AuthToken.findOne({
    tokenHash: hashToken(token),
    purpose
  })

  // The same answer for a token that never existed, one already used and one
  // belonging to a different kind of link: none of them is worth confirming.
  if (!record) throw fastify.httpErrors.notFound('This link is no longer valid')
  if (record.usedAt) throw fastify.httpErrors.notFound('This link is no longer valid')

  if (record.expiresAt <= new Date()) {
    // Said plainly, because the remedy is different: the person needs a new
    // link rather than to wonder whether they mistyped one.
    throw fastify.httpErrors.gone('This link has expired. Ask for a new one')
  }

  const claimed = await fastify.models.AuthToken.findOneAndUpdate(
    { _id: record._id, usedAt: { $exists: false } },
    { usedAt: new Date() }
  )
  if (!claimed) throw fastify.httpErrors.notFound('This link is no longer valid')

  return record
}

/** Reads a token without spending it, for a page that only has to show who invited whom. */
export async function peekToken (
  fastify: FastifyInstance,
  token: string,
  purpose: TokenPurpose
): Promise<AuthToken> {
  const record = await fastify.models.AuthToken.findOne({
    tokenHash: hashToken(token),
    purpose
  })

  if (!record || record.usedAt) throw fastify.httpErrors.notFound('This link is no longer valid')
  if (record.expiresAt <= new Date()) {
    throw fastify.httpErrors.gone('This link has expired. Ask for a new one')
  }

  return record
}
