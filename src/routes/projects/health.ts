import { FastifyPluginAsync } from 'fastify'
import {
  HealthResponse,
  HealthRulesBody,
  HealthRulesResponse
} from '../../modules/health/health.schema'
import { projectHealth, updateHealthRules } from '../../modules/health/health.service'
import { LanguageQuery, ProjectParams } from '../../shared/openapi'

/**
 * Mounted under /projects by the project routes. The verdict and the thresholds
 * behind it are read and configured here; the project itself only carries the
 * cached status.
 */
const health: FastifyPluginAsync = async (fastify): Promise<void> => {
  const canRead = fastify.authorize('viewer')
  const canWrite = fastify.authorize('manager')

  fastify.get('/:id/health', {
    onRequest: canRead,
    schema: {
      tags: ['Health'],
      params: ProjectParams,
      querystring: LanguageQuery,
      response: { 200: HealthResponse }
    }
  }, async (request) => {
    const { id } = request.params as { id: string }
    const { language } = request.query as LanguageQuery

    return projectHealth(fastify, request.user.orgId, id, language ?? 'mn')
  })

  fastify.put('/:id/health-rules', {
    config: { audit: { action: 'health_rules.updated', resource: 'project' } },
    onRequest: canWrite,
    schema: { tags: ['Health'], params: ProjectParams, body: HealthRulesBody, response: { 200: HealthRulesResponse } }
  }, async (request) => {
    const { id } = request.params as { id: string }
    return updateHealthRules(fastify, request.user.orgId, id, (request.body as HealthRulesBody).rules)
  })
}

export default health
