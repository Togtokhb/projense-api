import { AuditSink } from '../audit/audit.service'
import { FastifyInstance } from 'fastify'
import { buildSession } from '../auth/auth.service'
import { hashPassword, verifyPassword } from '../../shared/password'
import { mailConfig, resolveChannel } from '../mail'
import { peekToken, spendToken } from './auth-token.service'
import { issueToken } from './auth-token.service'
import { User } from './user.model'
import {
  passwordResetHtml,
  passwordResetSubject,
  passwordResetText
} from '../mail/templates/password-reset'
import { ChangePasswordBody, ResetPasswordBody } from './user.schema'
import { DEFAULT_LANGUAGE } from '../../shared/language'

/** The one answer a request to reset a password ever gets. */
const NEUTRAL = {
  message: 'If that address has an account, a link is on its way'
}

/**
 * Sends a reset link, if there is anybody to send it to.
 *
 * The answer is the same either way, and the work either way takes about as
 * long. A different answer for a registered address turns this endpoint into a
 * way to ask which of ten thousand addresses have accounts here — and the
 * addresses are people's work email.
 *
 * An account that is invited or closed gets nothing: one has no password to
 * reset and the other is not meant to be reachable. Neither is said out loud.
 */
export async function requestPasswordReset (
  fastify: FastifyInstance,
  email: string,
  audit: AuditSink = () => {}
): Promise<typeof NEUTRAL> {
  const user = await fastify.models.User.findOne({ email: email.toLowerCase().trim() })

  // Only for an address that exists. The reply is deliberately the same either
  // way, and an entry for every address somebody typed would hand an
  // administrator the list the reply refuses to give.
  if (user) {
    audit({
      orgId: user.orgId,
      actor: { kind: 'anonymous' },
      resource: { id: user._id, name: user.email }
    })
  }

  if (!user || user.status !== 'active') {
    if (user) {
      fastify.log.info(
        { userId: user._id.toHexString(), status: user.status },
        'a password reset was asked for an account that cannot use one'
      )
    }
    return NEUTRAL
  }

  const config = mailConfig(fastify)
  const { channel, usable } = resolveChannel('email', config)

  if (!usable) {
    // Logged rather than returned: telling the caller that mail is broken here
    // would also tell them the address is registered.
    fastify.log.error('a password reset could not be sent: email is not configured')
    return NEUTRAL
  }

  const token = await issueToken(fastify, user, 'password_reset')
  const language = user.language ?? DEFAULT_LANGUAGE

  const data = { name: user.name, language, appUrl: fastify.config.APP_URL, token }

  await channel.send({
    to: [user.email],
    subject: passwordResetSubject(language),
    text: passwordResetText(data),
    html: passwordResetHtml(data)
  }, config)

  return NEUTRAL
}

/** Who the link is for, so the page can say so rather than asking blind. */
export async function readPasswordReset (fastify: FastifyInstance, token: string) {
  const record = await peekToken(fastify, token, 'password_reset')

  const user = await fastify.models.User.findById(record.userId)
  if (!user || user.status !== 'active') {
    throw fastify.httpErrors.notFound('This link is no longer valid')
  }

  return { email: user.email, name: user.name }
}

/**
 * Sets a new password from the link, and signs the person in.
 *
 * `passwordChangedAt` moves, which is what ends every session that was already
 * open: a reset asked for because somebody else got in has to remove them, not
 * merely add a second way in.
 */
export async function resetPassword (
  fastify: FastifyInstance,
  token: string,
  body: ResetPasswordBody,
  audit: AuditSink = () => {}
) {
  const record = await spendToken(fastify, token, 'password_reset')

  const user = await fastify.models.User.findById(record.userId)
  if (!user || user.status !== 'active') {
    throw fastify.httpErrors.notFound('This link is no longer valid')
  }

  const updated = await setPassword(fastify, user, body.password)

  // The actor is the account itself: whoever held the link proved only that
  // they could read its mailbox, which is exactly what this grants.
  audit({
    orgId: user.orgId,
    actor: { kind: 'user', userId: user._id, email: user.email, role: user.role },
    resource: { id: user._id, name: user.email }
  })

  return buildSession(fastify, updated)
}

/**
 * Changes the password of the signed-in user.
 *
 * The current one is asked for even though they are already signed in: a token
 * somebody else is holding must not be enough to take the account away from
 * its owner.
 */
export async function changePassword (
  fastify: FastifyInstance,
  userId: string,
  body: ChangePasswordBody
) {
  const user = await fastify.models.User.findById(userId).select('+passwordHash')
  if (!user) throw fastify.httpErrors.unauthorized('Account is no longer active')

  const matches = user.passwordHash
    ? await verifyPassword(user.passwordHash, body.currentPassword)
    : false

  if (!matches) throw fastify.httpErrors.unauthorized('The current password is not correct')

  const updated = await setPassword(fastify, user, body.password)

  // A new session, because the one this request arrived with is about to stop
  // working along with everybody else's.
  return buildSession(fastify, updated)
}

/**
 * Writes the password and closes the outstanding links and sessions.
 *
 * Any reset link still in an inbox is spent along with it: somebody who has
 * just chosen a password should not have a second, older way to change it
 * sitting in their mail.
 */
async function setPassword (
  fastify: FastifyInstance,
  user: User,
  password: string
): Promise<User> {
  const updated = await fastify.models.User.findOneAndUpdate(
    { _id: user._id },
    {
      passwordHash: await hashPassword(password),
      passwordChangedAt: new Date(),
      status: 'active'
    },
    { returnDocument: 'after' }
  )

  await fastify.models.AuthToken.deleteMany({
    userId: user._id,
    purpose: 'password_reset'
  })

  return updated!
}
