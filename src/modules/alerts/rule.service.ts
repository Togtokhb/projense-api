import { AuditSink } from '../audit/audit.service'
import { FastifyInstance } from 'fastify'
import { Types } from 'mongoose'
import { AlertRule } from './rule.model'
import { CreateRuleBody, UpdateRuleBody } from './rule.schema'

function toObjectId (fastify: FastifyInstance, id: string): Types.ObjectId {
  if (!Types.ObjectId.isValid(id)) throw fastify.httpErrors.notFound('Rule not found')
  return new Types.ObjectId(id)
}

/**
 * An id used to narrow a list.
 *
 * Refused rather than passed on: an unparseable id would reach the driver as a
 * cast error, which Fastify reports as a 500 carrying internal field names,
 * and silently matching nothing would make a typo look like an empty log.
 */
function toResponse (rule: AlertRule, recipientCount: number) {
  return {
    id: rule._id.toHexString(),
    projectId: rule.projectId?.toHexString() ?? null,
    trigger: rule.trigger,
    condition: rule.condition ?? {},
    channel: rule.channel,
    recipients: {
      roles: rule.recipients?.roles ?? [],
      userIds: (rule.recipients?.userIds ?? []).map((id) => id.toHexString()),
      recipientIds: (rule.recipients?.recipientIds ?? []).map((id) => id.toHexString())
    },
    recipientCount,
    enabled: rule.enabled,
    createdAt: rule.createdAt.toISOString(),
    updatedAt: rule.updatedAt.toISOString()
  }
}

/**
 * How many people a rule currently reaches.
 *
 * Shown because a rule that names a role nobody holds looks exactly like a
 * working rule, and only stops being invisible when a report fails to arrive.
 */
async function countRecipients (fastify: FastifyInstance, rule: AlertRule): Promise<number> {
  const conditions: Record<string, unknown>[] = []
  if (rule.recipients?.roles?.length) conditions.push({ role: { $in: rule.recipients.roles } })
  if (rule.recipients?.userIds?.length) conditions.push({ _id: { $in: rule.recipients.userIds } })

  const users = conditions.length > 0
    ? await fastify.models.User.countDocuments({ orgId: rule.orgId, status: 'active', $or: conditions })
    : 0

  // Only confirmed addresses count: one still waiting to answer reaches nobody.
  const external = rule.recipients?.recipientIds?.length
    ? await fastify.models.Recipient.countDocuments({
      _id: { $in: rule.recipients.recipientIds },
      orgId: rule.orgId,
      status: 'verified'
    })
    : 0

  return users + external
}

/** Confirms a project and any named users belong to the caller's organization. */
async function assertBelongsToOrg (
  fastify: FastifyInstance,
  orgId: string,
  body: CreateRuleBody | UpdateRuleBody
) {
  if (body.projectId) {
    if (!Types.ObjectId.isValid(body.projectId)) {
      throw fastify.httpErrors.badRequest('Unknown project')
    }
    const project = await fastify.models.Project.exists({ _id: body.projectId, orgId })
    if (!project) throw fastify.httpErrors.badRequest('Unknown project')
  }

  const userIds = body.recipients?.userIds ?? []
  if (userIds.length > 0) {
    if (userIds.some((id) => !Types.ObjectId.isValid(id))) {
      throw fastify.httpErrors.badRequest('Unknown recipient')
    }
    // A rule must not be able to reach a person outside the organization.
    const found = await fastify.models.User.countDocuments({ _id: { $in: userIds }, orgId })
    if (found !== new Set(userIds).size) throw fastify.httpErrors.badRequest('Unknown recipient')
  }

  const recipientIds = body.recipients?.recipientIds ?? []
  if (recipientIds.length > 0) {
    if (recipientIds.some((id) => !Types.ObjectId.isValid(id))) {
      throw fastify.httpErrors.badRequest('Unknown recipient')
    }
    const found = await fastify.models.Recipient.countDocuments({
      _id: { $in: recipientIds },
      orgId
    })
    if (found !== new Set(recipientIds).size) throw fastify.httpErrors.badRequest('Unknown recipient')
  }
}

/**
 * A rule has to reach somebody.
 *
 * Checked against what the rule will be, not against what was sent. A change
 * to one field arrives on its own — a rule being switched off names nobody,
 * because nobody is being changed — and reading that as "this rule now reaches
 * no one" refuses every partial edit there is.
 */
function assertReachesSomebody (
  fastify: FastifyInstance,
  recipients: { roles?: string[]; userIds?: unknown[]; recipientIds?: unknown[] } | undefined
) {
  const named = (recipients?.roles?.length ?? 0) +
    (recipients?.userIds?.length ?? 0) +
    (recipients?.recipientIds?.length ?? 0)

  if (named === 0) {
    throw fastify.httpErrors.badRequest('A rule needs at least one role, user or recipient to notify')
  }
}

/**
 * A weekly report has to say which day of the week it goes out on.
 *
 * Without one the rule matches every day, and the delivery record only stops a
 * repeat within the same day — so a report meant for Monday mornings would
 * arrive every morning, and would write a summary with the organization's own
 * model every time. Guessing a day here would be worse than refusing: the
 * report would simply arrive on a day nobody chose.
 */
function assertDigestHasADay (
  fastify: FastifyInstance,
  trigger: string,
  condition?: { dayOfWeek?: number }
) {
  if (trigger !== 'digest') return
  if (condition?.dayOfWeek === undefined) {
    throw fastify.httpErrors.badRequest(
      'A weekly report needs the day of the week it goes out on (dayOfWeek, 0 for Sunday)'
    )
  }
}

export async function createRule (fastify: FastifyInstance, orgId: string, body: CreateRuleBody) {
  await assertBelongsToOrg(fastify, orgId, body)
  // A new rule is exactly what was sent, so there is nothing to merge with.
  assertReachesSomebody(fastify, body.recipients)
  assertDigestHasADay(fastify, body.trigger, body.condition)

  const rule = await fastify.models.AlertRule.create({
    orgId,
    projectId: body.projectId || undefined,
    trigger: body.trigger,
    condition: body.condition ?? {},
    channel: body.channel ?? 'log',
    recipients: {
      roles: body.recipients.roles ?? [],
      userIds: body.recipients.userIds ?? [],
      recipientIds: body.recipients.recipientIds ?? []
    },
    enabled: body.enabled ?? true
  })

  return toResponse(rule, await countRecipients(fastify, rule))
}

export async function listRules (fastify: FastifyInstance, orgId: string) {
  const rules = await fastify.models.AlertRule.find({ orgId }).sort({ createdAt: -1 })

  const items = []
  for (const rule of rules) {
    items.push(toResponse(rule, await countRecipients(fastify, rule)))
  }

  return { items, total: rules.length }
}

export async function updateRule (
  fastify: FastifyInstance,
  orgId: string,
  id: string,
  body: UpdateRuleBody
) {
  await assertBelongsToOrg(fastify, orgId, body)

  const existing = await fastify.models.AlertRule.findOne({
    _id: toObjectId(fastify, id),
    orgId
  })
  if (!existing) throw fastify.httpErrors.notFound('Rule not found')

  // Both of these read the rule as it will be rather than as it was sent: a
  // change to one field arrives on its own, and judging the whole rule by that
  // one field refuses edits that were never wrong.
  assertReachesSomebody(fastify, body.recipients ?? existing.recipients)
  assertDigestHasADay(
    fastify,
    body.trigger ?? existing.trigger,
    body.condition ?? existing.condition
  )

  const changes: Record<string, unknown> = { ...body }
  if (body.recipients) {
    changes.recipients = {
      roles: body.recipients.roles ?? [],
      userIds: body.recipients.userIds ?? [],
      recipientIds: body.recipients.recipientIds ?? []
    }
  }
  if (body.projectId === undefined) delete changes.projectId

  const rule = await fastify.models.AlertRule.findOneAndUpdate(
    { _id: existing._id, orgId },
    changes,
    { returnDocument: 'after', runValidators: true }
  )
  if (!rule) throw fastify.httpErrors.notFound('Rule not found')

  return toResponse(rule, await countRecipients(fastify, rule))
}

export async function deleteRule (
  fastify: FastifyInstance,
  orgId: string,
  id: string,
  audit: AuditSink = () => {}
) {
  // `findOneAndDelete` rather than `deleteOne`: the same round trip, and it
  // hands back the rule that went. Without it the only record of the deletion
  // could not say which rule it was.
  const rule = await fastify.models.AlertRule.findOneAndDelete({
    _id: toObjectId(fastify, id),
    orgId
  })
  if (!rule) throw fastify.httpErrors.notFound('Rule not found')

  // A rule has no name of its own; what it is for is its trigger.
  audit({ resource: { id: rule._id, name: rule.trigger } })

  return { deleted: true }
}
