import { FastifyPluginAsync } from 'fastify'
import { Types } from 'mongoose'
import {
  GenerateSummaryBody,
  LatestSummaryResponse,
  SummaryResponse
} from '../../modules/ai-summaries/ai-summary.schema'
import {
  generateSummary,
  latestSummary,
  saveSummary,
  toResponse
} from '../../modules/ai-summaries/summary.service'
import { ProjectParams } from '../../shared/openapi'
import { DEFAULT_LANGUAGE } from '../../shared/language'

/**
 * Mounted under /projects by the project routes.
 *
 * Generating costs money and takes seconds, so it is deliberate rather than
 * automatic; reading the last one is free.
 */
const aiSummaries: FastifyPluginAsync = async (fastify): Promise<void> => {
  const canRead = fastify.authorize('viewer')
  const canWrite = fastify.authorize('manager')

  fastify.get('/:id/ai-summary', {
    onRequest: canRead,
    schema: { tags: ['AI'], params: ProjectParams, response: { 200: LatestSummaryResponse } }
  }, async (request) => {
    const { id } = request.params as { id: string }
    return latestSummary(fastify, request.user.orgId, id)
  })

  fastify.post('/:id/ai-summary/generate', {
    onRequest: canWrite,
    // Every call spends tokens on the organization's own account.
    config: {
      audit: { action: 'summary.generated', resource: 'project' },
      rateLimit: { max: 10, timeWindow: '1 minute' }
    },
    schema: { tags: ['AI'], params: ProjectParams, body: GenerateSummaryBody, response: { 200: SummaryResponse } }
  }, async (request) => {
    const { id } = request.params as { id: string }
    const body = request.body as GenerateSummaryBody
    const periodDays = body.periodDays ?? 7

    // Reuses the read path's tenancy check before spending anything.
    await latestSummary(fastify, request.user.orgId, id)

    const scope = {
      orgId: new Types.ObjectId(request.user.orgId),
      projectId: new Types.ObjectId(id)
    }

    // In the language the interface reads, which is the one `latestSummary` shows.
    const generated = await generateSummary(fastify, { ...scope, periodDays, language: DEFAULT_LANGUAGE })
    const saved = await saveSummary(fastify, scope, generated, generated.language, periodDays)

    return toResponse(saved)
  })
}

export default aiSummaries
