import { FastifyInstance } from 'fastify'
import { Types } from 'mongoose'
import { AuditActor, AuditResource } from './audit.model'
import { AuditListQuery } from './audit.schema'

/**
 * What a route can add to the entry this request will produce.
 *
 * Everything here is optional, and leaving it out costs detail rather than the
 * record: a route that forgets still appears in the log, saying who called it
 * and what came back. That is the whole reason the hook writes and the routes
 * only enrich — were it the other way round, a forgotten call would mean an
 * action nobody can see, and a log with holes is worse than no log, because it
 * is believed.
 */
export interface AuditDetail {
  /** Narrows the table's name once the route knows what actually happened. */
  action?: string;
  /** For the endpoints nobody is signed in for: sign-in, reset, a mailed link. */
  actor?: AuditActor;
  /** Whose organization it was, on the same routes the token does not say. */
  orgId?: Types.ObjectId;
  resource?: { id?: Types.ObjectId; name?: string };
  change?: { before?: unknown; after?: unknown };
  context?: { syncRunId?: Types.ObjectId };
}

/**
 * How a service tells the request what it worked out.
 *
 * Services take this rather than the request itself, so nothing below the route
 * layer knows what HTTP is. Optional everywhere, and doing nothing is a valid
 * implementation — a test calling `login` directly passes nothing and the
 * function behaves exactly as it did before auditing existed.
 */
export type AuditSink = (detail: AuditDetail) => void

export interface RecordOptions {
  orgId: Types.ObjectId;
  at: Date;
  actor: AuditActor;
  action: string;
  resource: AuditResource;
  request: {
    method: string;
    route: string;
    statusCode: number;
    ip?: string;
    userAgent?: string;
  };
  change?: { before?: unknown; after?: unknown };
  context?: { syncRunId?: Types.ObjectId };
}

/**
 * Writes one entry, and never fails the request it describes.
 *
 * The alternative — refusing the action when its record cannot be written — is
 * what a financial ledger does, and it means an audit database at fault takes
 * the whole product down with it. That trade is wrong here: Projense reports on
 * projects, and a missed line is a smaller harm than an outage. The failure is
 * logged at error level so it is visible rather than silent.
 */
export async function recordAudit (fastify: FastifyInstance, options: RecordOptions): Promise<void> {
  try {
    await fastify.models.AuditLog.create(options)
  } catch (err) {
    fastify.log.error({ err, action: options.action }, 'audit entry could not be written')
  }
}

/**
 * Reads the log for one organization.
 *
 * `total` counts everything the filter matches rather than the rows returned:
 * a page length reported as a total is a mistake this codebase has made three
 * times, and it reads as "there is no more" when there is.
 */
export async function listAuditLogs (
  fastify: FastifyInstance,
  orgId: string,
  query: AuditListQuery
) {
  const limit = query.limit ?? 50
  const offset = query.offset ?? 0

  // An identifier that is not one matches nothing, which is the honest answer.
  // Handing it to Mongoose would throw a cast error and report a mistyped
  // filter as a fault in the server.
  if ((query.actorId && !Types.ObjectId.isValid(query.actorId)) ||
      (query.resourceId && !Types.ObjectId.isValid(query.resourceId))) {
    return { items: [], total: 0, limit, offset }
  }

  const filter: Record<string, unknown> = { orgId: new Types.ObjectId(orgId) }
  if (query.actorId) filter['actor.userId'] = new Types.ObjectId(query.actorId)
  if (query.action) filter.action = query.action
  if (query.resourceId) filter['resource.id'] = new Types.ObjectId(query.resourceId)
  if (query.from || query.to) {
    filter.at = {
      ...(query.from ? { $gte: new Date(query.from) } : {}),
      ...(query.to ? { $lte: new Date(query.to) } : {})
    }
  }

  const [entries, total] = await Promise.all([
    fastify.models.AuditLog.find(filter).sort({ at: -1 }).skip(offset).limit(limit),
    fastify.models.AuditLog.countDocuments(filter)
  ])

  return {
    items: entries.map((entry) => ({
      id: entry._id.toHexString(),
      at: entry.at.toISOString(),
      actor: {
        kind: entry.actor.kind,
        userId: entry.actor.userId?.toHexString() ?? null,
        email: entry.actor.email ?? null,
        role: entry.actor.role ?? null
      },
      action: entry.action,
      resource: {
        type: entry.resource.type,
        id: entry.resource.id?.toHexString() ?? null,
        name: entry.resource.name ?? null
      },
      statusCode: entry.request.statusCode,
      ip: entry.request.ip ?? null
    })),
    total,
    limit,
    offset
  }
}

/**
 * Reads one entry, with the values it holds.
 *
 * Separate from the list because a deleted record's last state is the whole
 * record, and fifty of those is a reply nobody asked for. Here somebody has
 * asked.
 */
export async function readAuditLog (fastify: FastifyInstance, orgId: string, id: string) {
  if (!Types.ObjectId.isValid(id)) throw fastify.httpErrors.notFound('Entry not found')

  const entry = await fastify.models.AuditLog.findOne({
    _id: new Types.ObjectId(id),
    orgId: new Types.ObjectId(orgId)
  })
  if (!entry) throw fastify.httpErrors.notFound('Entry not found')

  const change = entry.change?.before !== undefined || entry.change?.after !== undefined
    ? { before: entry.change.before ?? null, after: entry.change.after ?? null }
    : null

  return {
    id: entry._id.toHexString(),
    at: entry.at.toISOString(),
    actor: {
      kind: entry.actor.kind,
      userId: entry.actor.userId?.toHexString() ?? null,
      email: entry.actor.email ?? null,
      role: entry.actor.role ?? null
    },
    action: entry.action,
    resource: {
      type: entry.resource.type,
      id: entry.resource.id?.toHexString() ?? null,
      name: entry.resource.name ?? null
    },
    statusCode: entry.request.statusCode,
    ip: entry.request.ip ?? null,
    changedFields: changedFieldsOf(entry),
    change
  }
}

/** Which fields an entry says moved, from either side of the change. */
function changedFieldsOf (entry: { change?: { before?: unknown; after?: unknown } }): string[] {
  const sides = [entry.change?.before, entry.change?.after]
  const fields = new Set<string>()

  for (const side of sides) {
    if (side && typeof side === 'object') {
      for (const field of Object.keys(side)) fields.add(field)
    }
  }

  return [...fields]
}
