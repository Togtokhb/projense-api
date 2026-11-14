import { FastifyPluginAsync } from 'fastify'
import { Types } from 'mongoose'
import {
  DetectInsightsResponse,
  InsightListQuery,
  InsightListResponse
} from '../../modules/insights/insight.schema'
import { detectInsights, listInsights } from '../../modules/insights/insight.service'
import { ProjectParams } from '../../shared/openapi'

/**
 * Mounted under /projects by autoload, alongside the project routes: a separate
 * file because insights are their own subject, not part of managing a project.
 */
const insights: FastifyPluginAsync = async (fastify): Promise<void> => {
  const canRead = fastify.authorize('viewer')
  const canWrite = fastify.authorize('manager')

  fastify.get('/:id/insights', {
    onRequest: canRead,
    schema: {
      tags: ['Insights'],
      params: ProjectParams,
      querystring: InsightListQuery,
      response: { 200: InsightListResponse }
    }
  }, async (request) => {
    const { id } = request.params as { id: string }
    return listInsights(fastify, request.user.orgId, id, request.query as InsightListQuery)
  })

  fastify.post('/:id/insights/recompute', {
    config: { audit: { action: 'insights.recomputed', resource: 'project' } },
    onRequest: canWrite,
    schema: {
      tags: ['Insights'],
      params: ProjectParams,
      response: { 200: DetectInsightsResponse }
    }
  }, async (request) => {
    const { id } = request.params as { id: string }
    // Reuses the read path's tenancy check before detecting anything.
    await listInsights(fastify, request.user.orgId, id, { limit: 1 })

    return detectInsights(fastify, {
      orgId: new Types.ObjectId(request.user.orgId),
      projectId: new Types.ObjectId(id)
    })
  })
}

export default insights
