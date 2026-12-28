import { AuditSink } from '../audit/audit.service'
import { randomBytes } from 'node:crypto'
import { FastifyInstance } from 'fastify'
import { Types } from 'mongoose'
import { mailConfig, resolveChannel } from '../mail'
import { Recipient } from './recipient.model'
import { CreateRecipientBody, ListRecipientsQuery, UpdateRecipientBody } from './recipient.schema'
import {
  verificationHtml,
  verificationSubject,
  verificationText
} from '../mail/templates/subscription'
import { isDuplicateKeyOn } from '../../shared/mongo-errors'
import { DEFAULT_LANGUAGE } from '../../shared/language'

/** A confirmation link is useless once it is old; a month is generous. */
const VERIFICATION_VALID_MS = 30 * 24 * 60 * 60 * 1000

function token (): string {
  return randomBytes(32).toString('base64url')
}

function toObjectId (fastify: FastifyInstance, id: string): Types.ObjectId {
  if (!Types.ObjectId.isValid(id)) throw fastify.httpErrors.notFound('Recipient not found')
  return new Types.ObjectId(id)
}

/** Tokens never appear here: they are what the two public links are made of. */
function toResponse (recipient: Recipient) {
  return {
    id: recipient._id.toHexString(),
    name: recipient.name,
    email: recipient.email,
    title: recipient.title ?? null,
    language: recipient.language ?? DEFAULT_LANGUAGE,
    status: recipient.status,
    verifiedAt: recipient.verifiedAt?.toISOString() ?? null,
    unsubscribedAt: recipient.unsubscribedAt?.toISOString() ?? null,
    createdAt: recipient.createdAt.toISOString()
  }
}

/**
 * Adds an address and asks it to confirm.
 *
 * Nothing reaches it until it does. The person filling in the form is not the
 * person who will read the reports, and a wrong letter would otherwise send a
 * customer's project data to a stranger every week.
 */
export async function createRecipient (
  fastify: FastifyInstance,
  orgId: string,
  addedBy: string,
  body: CreateRecipientBody
) {
  const email = body.email.toLowerCase().trim()

  try {
    const recipient = await fastify.models.Recipient.create({
      orgId,
      name: body.name,
      email,
      title: body.title,
      language: body.language,
      status: 'pending',
      verificationToken: token(),
      verificationSentAt: new Date(),
      unsubscribeToken: token(),
      addedBy
    })

    await sendVerification(fastify, recipient._id)

    return toResponse(recipient)
  } catch (err) {
    // The address, specifically. This collection is also unique on the
    // unsubscribe token, and a collision there is not something to tell
    // somebody their address is already listed.
    if (isDuplicateKeyOn(err, 'email')) {
      throw fastify.httpErrors.conflict('That address is already on the list')
    }
    throw err
  }
}

/** Sends, or resends, the confirmation message. */
export async function sendVerification (fastify: FastifyInstance, id: Types.ObjectId): Promise<void> {
  const recipient = await fastify.models.Recipient
    .findById(id)
    .select('+verificationToken')
  if (!recipient) throw fastify.httpErrors.notFound('Recipient not found')

  if (recipient.status === 'verified') return

  // Scoped to the organization, so the name printed can only be a colleague's.
  const [organization, inviter] = await Promise.all([
    fastify.models.Organization.findById(recipient.orgId),
    fastify.models.User.findOne({ _id: recipient.addedBy, orgId: recipient.orgId }).select('name')
  ])

  const data = {
    name: recipient.name,
    organizationName: organization?.name ?? 'An organization',
    invitedBy: inviter?.name,
    language: recipient.language ?? DEFAULT_LANGUAGE,
    appUrl: fastify.config.APP_URL,
    token: recipient.verificationToken!
  }

  const config = mailConfig(fastify)
  const { channel } = resolveChannel('email', config)

  await channel.send({
    to: [recipient.email],
    subject: verificationSubject(data),
    text: verificationText(data),
    html: verificationHtml(data)
  }, config)
}

export async function resendVerification (fastify: FastifyInstance, orgId: string, id: string) {
  const recipient = await fastify.models.Recipient
    .findOne({ _id: toObjectId(fastify, id), orgId })
  if (!recipient) throw fastify.httpErrors.notFound('Recipient not found')

  if (recipient.status === 'verified') {
    return { sent: false, message: 'This address has already confirmed' }
  }

  // A fresh token, so a link from an older message stops working.
  await fastify.models.Recipient.updateOne(
    { _id: recipient._id },
    { verificationToken: token(), verificationSentAt: new Date(), status: 'pending' }
  )

  await sendVerification(fastify, recipient._id)

  return { sent: true, message: 'A confirmation message has been sent' }
}

/**
 * Confirms an address from the link in the message.
 *
 * Reached without signing in — the recipient has no account — so the token is
 * the whole proof, and it is used once.
 */
export async function verifyByToken (
  fastify: FastifyInstance,
  value: string,
  audit: AuditSink = () => {}
) {
  const recipient = await fastify.models.Recipient
    .findOne({ verificationToken: value })
    .select('+verificationToken')

  if (!recipient) throw fastify.httpErrors.notFound('This link is no longer valid')

  const sentAt = recipient.verificationSentAt?.getTime() ?? 0
  if (Date.now() - sentAt > VERIFICATION_VALID_MS) {
    throw fastify.httpErrors.gone('This link has expired. Ask for a new one')
  }

  await fastify.models.Recipient.updateOne(
    { _id: recipient._id },
    {
      status: 'verified',
      verifiedAt: new Date(),
      // Used once: a link that keeps working is a link that can be replayed.
      $unset: { verificationToken: '', unsubscribedAt: '' }
    }
  )

  // The actor is the reader, who has no account at all. Recorded as such
  // rather than as nobody: a consent given by a person is worth more in the
  // record than an event that appears to have happened on its own.
  audit({
    orgId: recipient.orgId,
    actor: { kind: 'recipient', email: recipient.email },
    resource: { id: recipient._id, name: recipient.name }
  })

  return { confirmed: true, email: recipient.email, language: recipient.language ?? DEFAULT_LANGUAGE }
}

/**
 * Stops the reports, from the link at the bottom of one.
 *
 * The token stays valid for good: it has to work in a message sent months ago,
 * and leaving must never be harder than one click.
 */
export async function unsubscribeByToken (
  fastify: FastifyInstance,
  value: string,
  audit: AuditSink = () => {}
) {
  const recipient = await fastify.models.Recipient
    .findOne({ unsubscribeToken: value })
    .select('+unsubscribeToken')

  if (!recipient) throw fastify.httpErrors.notFound('This link is no longer valid')

  await fastify.models.Recipient.updateOne(
    { _id: recipient._id },
    { status: 'unsubscribed', unsubscribedAt: new Date() }
  )

  // The only answer there will ever be to "why did this person stop getting
  // the report": nothing else in the system records a reader leaving.
  audit({
    orgId: recipient.orgId,
    actor: { kind: 'recipient', email: recipient.email },
    resource: { id: recipient._id, name: recipient.name }
  })

  return { unsubscribed: true, email: recipient.email, language: recipient.language ?? DEFAULT_LANGUAGE }
}

export async function listRecipients (
  fastify: FastifyInstance,
  orgId: string,
  query: ListRecipientsQuery = {}
) {
  const limit = query.limit ?? 50
  const offset = query.offset ?? 0

  const [recipients, total] = await Promise.all([
    fastify.models.Recipient
      .find({ orgId })
      .sort({ createdAt: -1 })
      .skip(offset)
      .limit(limit),
    fastify.models.Recipient.countDocuments({ orgId })
  ])

  return { items: recipients.map(toResponse), total, limit, offset }
}

export async function updateRecipient (
  fastify: FastifyInstance,
  orgId: string,
  id: string,
  body: UpdateRecipientBody
) {
  const recipient = await fastify.models.Recipient.findOneAndUpdate(
    { _id: toObjectId(fastify, id), orgId },
    body,
    { returnDocument: 'after', runValidators: true }
  )
  if (!recipient) throw fastify.httpErrors.notFound('Recipient not found')

  return toResponse(recipient)
}

export async function deleteRecipient (
  fastify: FastifyInstance,
  orgId: string,
  id: string,
  audit: AuditSink = () => {}
) {
  const recipientId = toObjectId(fastify, id)

  // Returns what it removed, so the entry can name the person who was taken
  // off the list. Nothing else will know after this.
  const recipient = await fastify.models.Recipient.findOneAndDelete({ _id: recipientId, orgId })
  if (!recipient) throw fastify.httpErrors.notFound('Recipient not found')

  audit({ resource: { id: recipientId, name: recipient.name } })

  // Rules that named this address stop naming it, rather than keeping an id
  // that resolves to nobody.
  await fastify.models.AlertRule.updateMany(
    { orgId },
    { $pull: { 'recipients.recipientIds': recipientId } }
  )

  return { deleted: true }
}
