import { FastifyInstance } from 'fastify'
import { Types } from 'mongoose'
import { ListDeliveriesQuery } from './delivery.schema'

/**
 * Reading what was actually sent.
 *
 * Its own file for the same reason as the schema beside it: a rule is a setting
 * somebody changes, a delivery is a thing that happened. Nothing here writes —
 * the dispatcher does that as it sends.
 */
function filterId (fastify: FastifyInstance, id: string, field: string): Types.ObjectId {
  if (!Types.ObjectId.isValid(id)) throw fastify.httpErrors.badRequest(`Invalid ${field}`)
  return new Types.ObjectId(id)
}

/**
 * What was actually sent, newest first.
 *
 * Filterable by project because that is where somebody asks the question: a
 * project's own page answers "did the report go out, to whom, and what
 * happened", and the organization's whole log is the wrong place to read it.
 */
export async function listDeliveries (
  fastify: FastifyInstance,
  orgId: string,
  query: ListDeliveriesQuery = {}
) {
  const limit = query.limit ?? 50
  const offset = query.offset ?? 0

  const filter: Record<string, unknown> = { orgId }
  if (query.projectId) filter.projectId = filterId(fastify, query.projectId, 'projectId')
  if (query.ruleId) filter.ruleId = filterId(fastify, query.ruleId, 'ruleId')

  const [deliveries, total] = await Promise.all([
    fastify.models.AlertDelivery
      .find(filter)
      .sort({ createdAt: -1 })
      .skip(offset)
      .limit(limit),
    fastify.models.AlertDelivery.countDocuments(filter)
  ])

  return {
    items: deliveries.map((delivery) => ({
      id: delivery._id.toHexString(),
      projectId: delivery.projectId?.toHexString() ?? null,
      ruleId: delivery.ruleId.toHexString(),
      subject: delivery.subject,
      periodKey: delivery.periodKey,
      channel: delivery.channel,
      recipients: delivery.recipients,
      title: delivery.title,
      status: delivery.status,
      attempts: delivery.attempts,
      lastError: delivery.lastError ?? null,
      warning: delivery.warning ?? null,
      sentAt: delivery.sentAt?.toISOString() ?? null,
      createdAt: delivery.createdAt.toISOString()
    })),
    total,
    limit,
    offset
  }
}
