import { FastifyInstance } from 'fastify'
import { Types } from 'mongoose'
import { MetricSnapshot } from './metric.model'
import { METRIC_KEYS, MetricKey } from './metric-catalog'
import { MetricSeriesQuery } from './metrics.schema'

function toPoint (snapshot: MetricSnapshot) {
  return {
    metricKey: snapshot.metricKey,
    kind: snapshot.kind,
    unit: snapshot.unit,
    value: snapshot.value,
    sampleSize: snapshot.sampleSize ?? null,
    periodStart: snapshot.periodStart.toISOString(),
    periodEnd: snapshot.periodEnd.toISOString(),
    computedAt: snapshot.computedAt.toISOString()
  }
}

/** Confirms the project belongs to the caller's organization before reading. */
async function projectScope (fastify: FastifyInstance, orgId: string, projectId: string) {
  if (!Types.ObjectId.isValid(projectId)) throw fastify.httpErrors.notFound('Project not found')

  const exists = await fastify.models.Project.exists({ _id: projectId, orgId })
  if (!exists) throw fastify.httpErrors.notFound('Project not found')

  return { orgId: new Types.ObjectId(orgId), projectId: new Types.ObjectId(projectId) }
}

/**
 * The most recent value of every metric, which is what a dashboard shows.
 * `asOf` says when it was measured: a number without its age can be a week old
 * and still look current.
 */
export async function latestMetrics (fastify: FastifyInstance, orgId: string, projectId: string) {
  const scope = await projectScope(fastify, orgId, projectId)

  const snapshots = await fastify.models.MetricSnapshot.aggregate([
    // Rows written under a key the catalogue no longer has stay in the
    // collection, and the response would refuse to serialise one.
    { $match: { ...scope, metricKey: { $in: METRIC_KEYS } } },
    { $sort: { periodStart: -1 } },
    { $group: { _id: '$metricKey', doc: { $first: '$$ROOT' } } },
    { $replaceRoot: { newRoot: '$doc' } },
    { $sort: { metricKey: 1 } }
  ])

  const items = snapshots.map((snapshot) => toPoint(snapshot as MetricSnapshot))
  const asOf = items.reduce<string | null>(
    (latest, item) => (latest === null || item.computedAt > latest ? item.computedAt : latest),
    null
  )

  return { items, asOf }
}

export async function metricSeries (
  fastify: FastifyInstance,
  orgId: string,
  projectId: string,
  query: MetricSeriesQuery
) {
  const scope = await projectScope(fastify, orgId, projectId)

  const requested = query.keys
    ? query.keys.split(',').map((key) => key.trim()).filter(Boolean)
    : []
  const unknown = requested.filter((key) => !METRIC_KEYS.includes(key as MetricKey))
  if (unknown.length > 0) {
    throw fastify.httpErrors.badRequest(`Unknown metric keys: ${unknown.join(', ')}`)
  }

  const period: Record<string, Date> = {}
  if (query.from) period.$gte = new Date(query.from)
  if (query.to) period.$lt = new Date(query.to)

  const filter: Record<string, unknown> = {
    ...scope,
    // Every known key when none were asked for, so a row left behind by a
    // removed metric is neither returned nor counted in `total`.
    metricKey: { $in: requested.length > 0 ? requested : METRIC_KEYS },
    ...(Object.keys(period).length > 0 ? { periodStart: period } : {})
  }

  const limit = query.limit ?? 200

  // Counted rather than measured from the page. A series longer than the limit
  // is cut at its oldest end, which on a chart is the left edge quietly going
  // missing — and a total taken from `items.length` would say the whole series
  // had arrived. There is no `offset`: these points are drawn, not paged, so
  // what a caller needs is to know the window was too wide, not a second page.
  const [snapshots, total] = await Promise.all([
    fastify.models.MetricSnapshot
      .find(filter as never)
      .sort({ periodStart: -1, metricKey: 1 })
      .limit(limit),
    fastify.models.MetricSnapshot.countDocuments(filter as never)
  ])

  return { items: snapshots.map(toPoint), total, limit }
}
