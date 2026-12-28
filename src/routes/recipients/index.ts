import { FastifyPluginAsync } from 'fastify'
import {
  CreateRecipientBody,
  PublicLinkResponse,
  ListRecipientsQuery,
  RecipientListResponse,
  RecipientParams,
  RecipientResponse,
  ResendVerificationResponse,
  TokenParams,
  UpdateRecipientBody
} from '../../modules/recipients/recipient.schema'
import {
  createRecipient,
  deleteRecipient,
  listRecipients,
  resendVerification,
  unsubscribeByToken,
  updateRecipient,
  verifyByToken
} from '../../modules/recipients/recipient.service'
import { PUBLIC } from '../../shared/openapi'
import { DEFAULT_LANGUAGE, Language } from '../../shared/language'

/** Read by the person the address belongs to, so in the language they chose. */
const PUBLIC_MESSAGES: Record<Language, { verified: string; unsubscribed: string }> = {
  mn: {
    verified: 'Баталгаажлаа. Тайлан, мэдэгдлийг энэ хаягаар хүлээн авна.',
    unsubscribed: 'Боллоо. Энэ хаяг руу цаашид тайлан, мэдэгдэл илгээхгүй.'
  },
  en: {
    verified: 'Confirmed. Reports and notifications will arrive at this address.',
    unsubscribed: 'Done. Nothing more will be sent to this address.'
  }
}

// Read after the link has done its work: a language the table lacks must not
// turn a confirmation that happened into an error page.
function publicMessages (language: Language) {
  return PUBLIC_MESSAGES[language] ?? PUBLIC_MESSAGES[DEFAULT_LANGUAGE]
}

/**
 * Addresses that receive reports without having an account: a CEO, a sector
 * head, a customer's sponsor.
 *
 * Two of these routes carry no authentication at all. They are reached from a
 * link in a message by someone who has no account to sign in to, and the token
 * in the link is the whole proof.
 */
const recipients: FastifyPluginAsync = async (fastify): Promise<void> => {
  const canRead = fastify.authorize('viewer')
  const canManage = fastify.authorize('manager')

  fastify.post('/', {
    config: {
      audit: { action: 'recipient.added', resource: 'recipient' },
      // Every address added is mailed at once, to an address the caller chose.
      rateLimit: { max: 20, timeWindow: '10 minutes' }
    },
    onRequest: canManage,
    schema: { tags: ['Recipients'], body: CreateRecipientBody, response: { 201: RecipientResponse } }
  }, async (request, reply) => {
    const created = await createRecipient(
      fastify,
      request.user.orgId,
      request.user.sub,
      request.body as CreateRecipientBody
    )
    return reply.code(201).send(created)
  })

  fastify.get('/', {
    onRequest: canRead,
    schema: {
      tags: ['Recipients'],
      querystring: ListRecipientsQuery,
      response: { 200: RecipientListResponse }
    }
  }, async (request) => {
    return listRecipients(fastify, request.user.orgId, request.query as ListRecipientsQuery)
  })

  fastify.patch('/:id', {
    config: { audit: { action: 'recipient.updated', resource: 'recipient' } },
    onRequest: canManage,
    schema: { tags: ['Recipients'], params: RecipientParams, body: UpdateRecipientBody, response: { 200: RecipientResponse } }
  }, async (request) => {
    return updateRecipient(
      fastify,
      request.user.orgId,
      (request.params as RecipientParams).id,
      request.body as UpdateRecipientBody
    )
  })

  fastify.post('/:id/resend', {
    onRequest: canManage,
    config: {
      audit: { action: 'recipient.verification_resent', resource: 'recipient' },
      rateLimit: { max: 5, timeWindow: '10 minutes' }
    },
    schema: { tags: ['Recipients'], params: RecipientParams, response: { 200: ResendVerificationResponse } }
  }, async (request) => {
    return resendVerification(fastify, request.user.orgId, (request.params as RecipientParams).id)
  })

  fastify.delete('/:id', {
    config: { audit: { action: 'recipient.removed', resource: 'recipient' } },
    onRequest: canManage,
    schema: {
      tags: ['Recipients'],
      params: RecipientParams,
      response: { 200: { type: 'object', properties: { deleted: { type: 'boolean' } } } }
    }
  }, async (request) => {
    return deleteRecipient(fastify, request.user.orgId, (request.params as RecipientParams).id, request.audit)
  })

  // No authentication below: the reader has no account. Rate limited because
  // the token is the only thing standing between a guess and a change.
  //
  // Under `/recipients` like everything else in this file. The address a reader
  // clicks is a page of the interface, not this — so nothing is gained by a
  // shorter path here, and `/alerts/verify` did not say what it verified.
  fastify.get('/verify/:token', {
    config: {
      // A GET that changes state, reached from a link in an email. The audit
      // check only insists on a name for the methods that change things, so
      // this one is named by hand: it is the only record of a confirmation.
      audit: { action: 'recipient.verified', resource: 'recipient' },
      rateLimit: { max: 20, timeWindow: '10 minutes' }
    },
    schema: {
      tags: ['Recipients'],
      summary: 'Confirm an address from the link in its invitation',
      // Followed by someone with no account at all; the token is the proof.
      ...PUBLIC,
      params: TokenParams,
      response: { 200: PublicLinkResponse }
    }
  }, async (request) => {
    const { language } = await verifyByToken(fastify, (request.params as TokenParams).token, request.audit)
    return { ok: true, message: publicMessages(language).verified }
  })

  fastify.get('/unsubscribe/:token', {
    config: {
      // Named by hand for the same reason: the only record of why somebody
      // stopped receiving reports.
      audit: { action: 'recipient.unsubscribed', resource: 'recipient' },
      rateLimit: { max: 20, timeWindow: '10 minutes' }
    },
    schema: {
      tags: ['Recipients'],
      summary: 'Stop the reports, from the link at the bottom of one',
      ...PUBLIC,
      params: TokenParams,
      response: { 200: PublicLinkResponse }
    }
  }, async (request) => {
    const { language } = await unsubscribeByToken(fastify, (request.params as TokenParams).token, request.audit)
    return { ok: true, message: publicMessages(language).unsubscribed }
  })
}

export default recipients
