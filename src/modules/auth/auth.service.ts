import { AuditSink } from '../audit/audit.service'
import { FastifyInstance } from 'fastify'
import { Types } from 'mongoose'
import { Organization } from '../organizations/organization.model'
import { User } from '../users/user.model'
import { hashPassword, verifyPassword } from '../../shared/password'
import { PublicUser, LoginBody } from './auth.schema'
import { DEFAULT_LANGUAGE } from '../../shared/language'

/**
 * A precomputed hash of a random value. Login verifies against it when no user
 * matches, so a missing account costs the same time as a wrong password and
 * cannot be distinguished by timing.
 */
let decoyHash: string | undefined

async function getDecoyHash (): Promise<string> {
  decoyHash = decoyHash ?? await hashPassword(new Types.ObjectId().toHexString())
  return decoyHash
}

export function toPublicUser (user: User, organization: Organization): PublicUser {
  return {
    id: user._id.toHexString(),
    email: user.email,
    name: user.name,
    role: user.role,
    language: user.language ?? DEFAULT_LANGUAGE,
    organization: {
      id: organization._id.toHexString(),
      name: organization.name,
      slug: organization.slug
    }
  }
}

/**
 * A signed-in session for a user who has just proved who they are.
 *
 * Shared with the invitation flow: somebody who has just set their password
 * has proved both that the address is theirs and that they know the password,
 * which is more than a sign-in establishes.
 */
export async function buildSession (fastify: FastifyInstance, user: User) {
  const organization = await fastify.models.Organization.findById(user.orgId)
  if (!organization) {
    fastify.log.error({ userId: user._id, orgId: user.orgId }, 'user references a missing organization')
    throw fastify.httpErrors.unauthorized('Invalid email or password')
  }

  return {
    token: signToken(fastify, user),
    user: toPublicUser(user, organization)
  }
}

export async function login (fastify: FastifyInstance, body: LoginBody, audit: AuditSink = () => {}) {
  const email = body.email.toLowerCase().trim()
  const user = await fastify.models.User.findOne({ email }).select('+passwordHash')

  // An invited account has no password yet. It is compared against the decoy
  // like an unknown address, so the time taken says nothing about whether the
  // address is registered, invited, or unknown.
  const matches = user?.passwordHash
    ? await verifyPassword(user.passwordHash, body.password)
    : await verifyPassword(await getDecoyHash(), body.password)

  // One message for every failure: the caller learns nothing about which
  // addresses are registered or whether an account is disabled.
  if (!user || !matches || user.status !== 'active') {
    // Recorded only when the address belongs to somebody. An unknown address
    // has no organization to file the attempt under, and looking one up to
    // invent a home for it would turn the log into a way to ask which
    // addresses are registered. What is left is the entry that matters: a real
    // account somebody is failing to get into.
    if (user) {
      audit({
        action: 'auth.login_failed',
        orgId: user.orgId,
        resource: { id: user._id, name: user.email }
      })
    }

    throw fastify.httpErrors.unauthorized('Invalid email or password')
  }

  const organization = await fastify.models.Organization.findById(user.orgId)
  if (!organization) {
    fastify.log.error({ userId: user._id, orgId: user.orgId }, 'user references a missing organization')
    throw fastify.httpErrors.unauthorized('Invalid email or password')
  }

  await fastify.models.User.updateOne({ _id: user._id }, { lastLoginAt: new Date() })

  audit({
    orgId: user.orgId,
    actor: { kind: 'user', userId: user._id, email: user.email, role: user.role },
    resource: { id: user._id, name: user.email }
  })

  return {
    token: signToken(fastify, user),
    user: toPublicUser(user, organization)
  }
}

export async function currentUser (fastify: FastifyInstance, userId: string): Promise<PublicUser> {
  const user = await fastify.models.User.findById(userId)
  if (!user || user.status !== 'active') {
    throw fastify.httpErrors.unauthorized('Account is no longer active')
  }

  const organization = await fastify.models.Organization.findById(user.orgId)
  if (!organization) {
    throw fastify.httpErrors.unauthorized('Account is no longer active')
  }

  return toPublicUser(user, organization)
}

export function signToken (fastify: FastifyInstance, user: User): string {
  return fastify.jwt.sign({
    sub: user._id.toHexString(),
    orgId: user.orgId.toHexString(),
    role: user.role,
    pwd: user.passwordChangedAt?.getTime() ?? 0
  })
}
