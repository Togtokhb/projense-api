import { FastifyPluginAsync } from 'fastify'
import { Types } from 'mongoose'
import { collectMetrics } from '../../modules/metrics/collector.service'
import {
  LatestMetricsResponse,
  MetricSeriesQuery,
  MetricSeriesResponse,
  RecomputeResponse
} from '../../modules/metrics/metrics.schema'
import { latestMetrics, metricSeries } from '../../modules/metrics/metrics.service'
import { dayBounds } from '../../shared/time'
import { ProjectParams } from '../../shared/openapi'

/**
 * Mounted under /projects by the project routes: measurements are their own
 * subject rather than part of managing a project.
 */
const metrics: FastifyPluginAsync = async (fastify): Promise<void> => {
  const canRead = fastify.authorize('viewer')
  const canWrite = fastify.authorize('manager')

  fastify.get('/:id/metrics/latest', {
    onRequest: canRead,
    schema: { tags: ['Metrics'], params: ProjectParams, response: { 200: LatestMetricsResponse } }
  }, async (request) => {
    const { id } = request.params as { id: string }
    return latestMetrics(fastify, request.user.orgId, id)
  })

  fastify.get('/:id/metrics', {
    onRequest: canRead,
    schema: {
      tags: ['Metrics'],
      params: ProjectParams,
      querystring: MetricSeriesQuery,
      response: { 200: MetricSeriesResponse }
    }
  }, async (request) => {
    const { id } = request.params as { id: string }
    return metricSeries(fastify, request.user.orgId, id, request.query as MetricSeriesQuery)
  })

  fastify.post('/:id/metrics/recompute', {
    config: { audit: { action: 'metrics.recomputed', resource: 'project' } },
    onRequest: canWrite,
    schema: { tags: ['Metrics'], params: ProjectParams, response: { 200: RecomputeResponse } }
  }, async (request) => {
    const { id } = request.params as { id: string }
    // Reuses the read path's tenancy check before touching anything.
    await latestMetrics(fastify, request.user.orgId, id)

    const at = new Date()
    const result = await collectMetrics(fastify, {
      orgId: new Types.ObjectId(request.user.orgId),
      projectId: new Types.ObjectId(id),
      at
    })

    return { ...result, periodStart: dayBounds(at, fastify.config.TIMEZONE).start.toISOString() }
  })
}

export default metrics
