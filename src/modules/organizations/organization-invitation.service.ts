import { AuditSink } from '../audit/audit.service'
import { randomBytes } from 'node:crypto'
import { FastifyInstance } from 'fastify'
import { Language } from '../../shared/language'
import { isDuplicateKeyOn } from '../../shared/mongo-errors'
import { hashPassword } from '../../shared/password'
import { slugify } from '../../shared/slug'
import { buildSession } from '../auth/auth.service'
import { mailConfig, resolveChannel } from '../mail'
import { OrganizationInvitation, hashToken } from './organization-invitation.model'
import { setupInvitationHtml, setupInvitationSubject, setupInvitationText } from '../mail/templates/setup-invitation'

/**
 * How long a company has to answer.
 *
 * Longer than a user invitation's week, because this one waits on a contract,
 * a holiday, and being forwarded to somebody's assistant — and because only an
 * operator with server access can issue another. Short enough that a copy
 * sitting in a mail archive next month opens nothing.
 */
const VALID_MS = 14 * 24 * 60 * 60 * 1000

export interface AcceptSetupBody {
  name: string;
  password: string;
}

/**
 * Issues an invitation for an organization that does not exist yet.
 *
 * Nothing but the invitation is written. Creating the organization here would
 * leave a half-built one behind whenever nobody answered, holding its name
 * while it sat there.
 *
 * The name is checked against the organizations that exist, so an operator
 * learns now rather than leaving somebody to discover it while choosing a
 * password.
 */
export async function inviteOrganization (
  fastify: FastifyInstance,
  input: { organizationName: string; email: string; language: Language }
): Promise<{ token: string; email: string }> {
  const email = input.email.toLowerCase().trim()
  const organizationName = input.organizationName.trim()

  const taken = await fastify.models.Organization.findOne({ name: organizationName }).collation({
    locale: 'mn',
    strength: 2
  })
  if (taken) {
    throw fastify.httpErrors.conflict('An organization with that name already exists')
  }

  // Addresses identify an account across the whole product, so somebody who
  // already belongs somewhere cannot also start a second organization.
  const existing = await fastify.models.User.findOne({ email })
  if (existing) throw fastify.httpErrors.conflict('That address already has an account')

  const token = randomBytes(32).toString('base64url')

  // Only the newest works. An operator who reissues has usually lost the first
  // message — but if it was forwarded instead, it should stop opening the door.
  await fastify.models.OrganizationInvitation.deleteMany({ email })

  await fastify.models.OrganizationInvitation.create({
    organizationName,
    email,
    language: input.language,
    tokenHash: hashToken(token),
    expiresAt: new Date(Date.now() + VALID_MS)
  })

  await sendInvitation(fastify, organizationName, email, input.language, token)

  return { token, email }
}

async function sendInvitation (
  fastify: FastifyInstance,
  organizationName: string,
  email: string,
  language: Language,
  token: string
): Promise<void> {
  const config = mailConfig(fastify)
  const { channel, usable } = resolveChannel('email', config)

  if (!usable) {
    // Said rather than logged: an operator running this by hand is standing
    // there, and an invitation nobody receives is worse than a refusal.
    throw fastify.httpErrors.serviceUnavailable('Email is not configured here, so an invitation cannot be delivered')
  }

  const data = {
    organizationName,
    language,
    appUrl: fastify.config.APP_URL,
    token
  }

  await channel.send(
    {
      to: [email],
      subject: setupInvitationSubject(data),
      text: setupInvitationText(data),
      html: setupInvitationHtml(data)
    },
    config
  )
}

/** Reads a token without spending it, so the page can say what it is for. */
export async function readSetupInvitation (fastify: FastifyInstance, token: string) {
  const invitation = await find(fastify, token)

  return { organizationName: invitation.organizationName, email: invitation.email }
}

async function find (fastify: FastifyInstance, token: string): Promise<OrganizationInvitation> {
  const invitation = await fastify.models.OrganizationInvitation.findOne({
    tokenHash: hashToken(token)
  })

  // The same answer for a link that never existed and one already used:
  // neither is worth confirming.
  if (!invitation || invitation.usedAt) {
    throw fastify.httpErrors.notFound('This link is no longer valid')
  }

  if (invitation.expiresAt <= new Date()) {
    // Said plainly, because the remedy differs: this person needs a new link
    // rather than to wonder whether they mistyped one.
    throw fastify.httpErrors.gone('This link has expired. Ask for a new one')
  }

  // Checked here, before the token is spent, because an invitation can be
  // outlived by its own address: somebody invited to start an organization in
  // March may have been added to a different one in April. Discovering it
  // after the token was marked used would burn the link and create nothing,
  // leaving them with neither an account nor a way back in.
  const taken = await fastify.models.User.exists({ email: invitation.email })
  if (taken) {
    throw fastify.httpErrors.conflict('That address already has an account')
  }

  return invitation
}

/**
 * Creates the organization and its first administrator, and signs them in.
 *
 * The invitation is spent before anything is created, and the update is
 * conditional on it still being unused: two requests arriving together cannot
 * both produce an organization.
 *
 * The person supplies their own name. Whoever issued the invitation knew the
 * company and the address, and often not who would answer.
 */
export async function acceptSetupInvitation (
  fastify: FastifyInstance,
  token: string,
  body: AcceptSetupBody,
  audit: AuditSink = () => {}
) {
  const invitation = await find(fastify, token)

  const claimed = await fastify.models.OrganizationInvitation.findOneAndUpdate(
    { _id: invitation._id, usedAt: { $exists: false } },
    { usedAt: new Date() }
  )
  if (!claimed) throw fastify.httpErrors.notFound('This link is no longer valid')

  const organization = await createOrganization(fastify, invitation.organizationName)

  let user
  try {
    user = await fastify.models.User.create({
      orgId: organization._id,
      email: invitation.email,
      passwordHash: await hashPassword(body.password),
      name: body.name,
      language: invitation.language,
      // Assigned by the server, not taken from the request. The first person
      // in an organization administers it, and invites everybody else.
      role: 'admin',
      status: 'active'
    })
  } catch (err) {
    // Without a transaction the organization would otherwise be orphaned.
    await fastify.models.Organization.deleteOne({ _id: organization._id })

    if (isDuplicateKeyOn(err, 'email')) {
      throw fastify.httpErrors.conflict('That address already has an account')
    }
    throw err
  }

  // The first entry an organization ever has, and the only record of how it
  // came into being: there is no route that creates one.
  audit({
    orgId: organization._id,
    actor: { kind: 'user', userId: user._id, email: user.email, role: user.role },
    resource: { id: organization._id, name: organization.name }
  })

  return buildSession(fastify, user)
}

/**
 * Creates the organization.
 *
 * The unique index on the name is the only arbiter: asking whether a name is
 * free before inserting would leave a window in which a concurrent setup
 * claims it between the question and the answer.
 */
async function createOrganization (fastify: FastifyInstance, name: string) {
  try {
    return await fastify.models.Organization.create({ name, slug: slugify(name) || 'org' })
  } catch (err) {
    if (isDuplicateKeyOn(err, 'name')) {
      throw fastify.httpErrors.conflict('An organization with that name already exists')
    }
    throw err
  }
}
