import { AuditSink } from '../audit/audit.service'
import { FastifyInstance } from 'fastify'
import { Types } from 'mongoose'
import { buildSession } from '../auth/auth.service'
import { hashPassword } from '../../shared/password'
import { mailConfig, resolveChannel } from '../mail'
import { issueToken, peekToken, spendToken } from './auth-token.service'
import { ROLES, Role, User } from './user.model'
import { invitationHtml, invitationSubject, invitationText, roleLabel } from '../mail/templates/invitation'
import { AcceptInvitationBody, InviteUserBody, ListUsersQuery, UpdateUserBody, UserResponse } from './user.schema'
import { isDuplicateKeyOn } from '../../shared/mongo-errors'
import { DEFAULT_LANGUAGE } from '../../shared/language'

function toResponse (user: User): UserResponse {
  return {
    id: user._id.toHexString(),
    email: user.email,
    name: user.name,
    role: user.role,
    status: user.status,
    language: user.language ?? DEFAULT_LANGUAGE,
    lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
    createdAt: user.createdAt.toISOString()
  }
}

function toObjectId (fastify: FastifyInstance, id: string): Types.ObjectId {
  if (!Types.ObjectId.isValid(id)) throw fastify.httpErrors.notFound('User not found')
  return new Types.ObjectId(id)
}

/**
 * Whether one role may hand out another.
 *
 * Roles are listed strongest first, so a lower index is more powerful. An
 * administrator may create administrators — there is nothing above that to
 * withhold — while a manager may create managers and viewers, and a viewer
 * nothing at all.
 */
function canGrant (actor: Role, granted: Role): boolean {
  return ROLES.indexOf(granted) >= ROLES.indexOf(actor)
}

function assertCanGrant (fastify: FastifyInstance, actor: Role, granted: Role) {
  if (!canGrant(actor, granted)) {
    throw fastify.httpErrors.forbidden(`A ${actor} cannot give somebody the ${granted} role`)
  }
}

/**
 * There is deliberately no check that an organization keeps an administrator.
 *
 * The two rules above already make it impossible. Nobody may change their own
 * role or close their own account, and nobody below `admin` may touch one — so
 * the last administrator cannot be removed by anybody, including themselves.
 *
 * A count taken before the write would add nothing to that, and would not
 * close the one gap that remains: two administrators demoting each other in
 * the same instant both read the same count and both proceed. Closing that
 * needs a transaction, and a check that never fires and does not work where it
 * would matter is worse than none — it advertises a protection that is not
 * there.
 */

/** The user being acted on, or a 404 for one belonging to somebody else. */
async function findInOrg (fastify: FastifyInstance, orgId: string, id: string): Promise<User> {
  const user = await fastify.models.User.findOne({ _id: toObjectId(fastify, id), orgId })
  if (!user) throw fastify.httpErrors.notFound('User not found')

  return user
}

/**
 * Adds somebody to an organization and asks them to set a password.
 *
 * No password is created here, and none is sent. The account exists in the
 * `invited` state, which `authenticate` already refuses, until the person
 * follows the link and chooses one — so a password is known only to its owner,
 * and never travels through a channel Projense does not control.
 */
export async function inviteUser (
  fastify: FastifyInstance,
  actor: { orgId: string; sub: string; role: Role },
  body: InviteUserBody
) {
  assertCanGrant(fastify, actor.role, body.role)

  // Asked before anything is written: an account nobody can be told about is
  // worse than a refusal, because it looks as though the invitation went out.
  const config = mailConfig(fastify)
  if (!resolveChannel('email', config).usable) {
    throw fastify.httpErrors.serviceUnavailable('Email is not configured here, so an invitation cannot be delivered')
  }

  const email = body.email.toLowerCase().trim()

  let user: User
  try {
    user = await fastify.models.User.create({
      orgId: actor.orgId,
      email,
      name: body.name,
      role: body.role,
      language: body.language,
      status: 'invited',
      invitedBy: actor.sub
    })
  } catch (err) {
    if (isDuplicateKeyOn(err, 'email')) {
      // Addresses are unique across the product, so this covers somebody who
      // already belongs to another organization as well.
      throw fastify.httpErrors.conflict('That address already has an account')
    }
    throw err
  }

  await sendInvitation(fastify, user, new Types.ObjectId(actor.sub))

  return { user: toResponse(user), invitationSent: true }
}

/** Issues a fresh link and sends it, retiring any earlier one. */
async function sendInvitation (fastify: FastifyInstance, user: User, createdBy?: Types.ObjectId): Promise<void> {
  const [organization, inviter] = await Promise.all([
    fastify.models.Organization.findById(user.orgId),
    user.invitedBy ? fastify.models.User.findById(user.invitedBy) : null
  ])

  const token = await issueToken(fastify, user, 'invitation', createdBy)
  const language = user.language ?? DEFAULT_LANGUAGE

  const data = {
    name: user.name,
    organizationName: organization?.name ?? 'An organization',
    invitedBy: inviter?.name ?? organization?.name ?? 'An administrator',
    roleLabel: roleLabel(user.role, language),
    language,
    appUrl: fastify.config.APP_URL,
    token
  }

  fastify.log.debug({ data }, 'aaaa')

  const config = mailConfig(fastify)
  const { channel } = resolveChannel('email', config)

  await channel.send(
    {
      to: [user.email],
      subject: invitationSubject(data),
      text: invitationText(data),
      html: invitationHtml(data)
    },
    config
  )
}

export async function reinviteUser (
  fastify: FastifyInstance,
  actor: { orgId: string; sub: string; role: Role },
  id: string
) {
  const user = await findInOrg(fastify, actor.orgId, id)

  if (user.status !== 'invited') {
    throw fastify.httpErrors.conflict('This person has already set a password')
  }

  // The earlier link stops working: if it was not lost but forwarded, it
  // should not stay open.
  await sendInvitation(fastify, user, new Types.ObjectId(actor.sub))

  return { user: toResponse(user), invitationSent: true }
}

export async function listUsers (
  fastify: FastifyInstance,
  orgId: string,
  query: ListUsersQuery = {}
) {
  const limit = query.limit ?? 200
  const offset = query.offset ?? 0

  const [users, total] = await Promise.all([
    fastify.models.User.find({ orgId }).sort({ createdAt: 1 }).skip(offset).limit(limit),
    fastify.models.User.countDocuments({ orgId })
  ])

  return { items: users.map(toResponse), total, limit, offset }
}

export async function updateUser (
  fastify: FastifyInstance,
  actor: { orgId: string; sub: string; role: Role },
  id: string,
  body: UpdateUserBody
) {
  const user = await findInOrg(fastify, actor.orgId, id)

  if (body.role && body.role !== user.role) {
    if (user._id.toHexString() === actor.sub) {
      // Not a permission question but a footgun: the only role worth giving
      // yourself is one you already have, and the only one worth taking away
      // is the one keeping you able to undo it.
      throw fastify.httpErrors.forbidden('You cannot change your own role')
    }

    assertCanGrant(fastify, actor.role, body.role)
    // Somebody who could not create this role must not be able to take it
    // away either.
    assertCanGrant(fastify, actor.role, user.role)
  }

  const updated = await fastify.models.User.findOneAndUpdate({ _id: user._id, orgId: actor.orgId }, body, {
    returnDocument: 'after',
    runValidators: true
  })

  return toResponse(updated!)
}

/**
 * Closes an account without removing it.
 *
 * Deleting it would leave a project pointing at a manager who no longer exists,
 * an alert recipient added by nobody, and a year of history attributed to
 * an id that resolves to nothing. `authenticate` reads the stored status on
 * every request, so this takes effect on the next one rather than when the
 * token expires.
 */
export async function setUserStatus (
  fastify: FastifyInstance,
  actor: { orgId: string; sub: string; role: Role },
  id: string,
  status: 'active' | 'disabled'
) {
  const user = await findInOrg(fastify, actor.orgId, id)

  if (user._id.toHexString() === actor.sub) {
    throw fastify.httpErrors.forbidden('You cannot change your own access')
  }

  assertCanGrant(fastify, actor.role, user.role)

  if (status === 'active' && user.status === 'invited') {
    // There is no password to sign in with; the invitation is the way in.
    throw fastify.httpErrors.conflict('This person has not accepted their invitation yet')
  }

  const updated = await fastify.models.User.findOneAndUpdate(
    { _id: user._id, orgId: actor.orgId },
    { status },
    { returnDocument: 'after' }
  )

  return toResponse(updated!)
}

/** What the page behind an invitation link may show, before anybody signs in. */
export async function readInvitation (fastify: FastifyInstance, token: string) {
  const record = await peekToken(fastify, token, 'invitation')

  const [user, organization] = await Promise.all([
    fastify.models.User.findById(record.userId),
    fastify.models.Organization.findById(record.orgId)
  ])

  if (!user || user.status !== 'invited') {
    throw fastify.httpErrors.notFound('This link is no longer valid')
  }

  return {
    name: user.name,
    email: user.email,
    role: user.role,
    organizationName: organization?.name ?? ''
  }
}

/**
 * Sets the password and signs the person in.
 *
 * They are given a session rather than sent to the sign-in page: they have just
 * proved the address is theirs and chosen the password, which is more than a
 * sign-in establishes. Asking them to type it again straight away teaches
 * nothing and loses people.
 */
export async function acceptInvitation (
  fastify: FastifyInstance,
  token: string,
  body: AcceptInvitationBody,
  audit: AuditSink = () => {}
) {
  const record = await spendToken(fastify, token, 'invitation')

  const user = await fastify.models.User.findById(record.userId)
  if (!user || user.status !== 'invited') {
    throw fastify.httpErrors.notFound('This link is no longer valid')
  }

  const updated = await fastify.models.User.findOneAndUpdate(
    { _id: user._id },
    { passwordHash: await hashPassword(body.password), status: 'active' },
    { returnDocument: 'after' }
  )

  audit({
    orgId: updated!.orgId,
    actor: { kind: 'user', userId: updated!._id, email: updated!.email, role: updated!.role },
    resource: { id: updated!._id, name: updated!.email }
  })

  return buildSession(fastify, updated!)
}
