import { FastifyPluginAsync } from 'fastify'
import {
  CreateLlmBody,
  DeleteLlmResponse,
  LlmCatalogResponse,
  LlmListResponse,
  LlmParams,
  LlmResponse,
  TestLlmResponse,
  UpdateLlmBody
} from '../../modules/llms/llm.schema'
import {
  createLlmConnection,
  deleteLlmConnection,
  getLlmConnection,
  listLlmConnections,
  llmCatalog,
  testLlmConnection,
  updateLlmConnection
} from '../../modules/llms/llm.service'

/**
 * Mounted at /llms by autoload.
 *
 * A key opens an account that costs money, so supplying one is an
 * administrator's decision — the same line drawn for integration credentials.
 * Choosing which connected model a project uses is a manager's, and happens on
 * the project.
 */
const llms: FastifyPluginAsync = async (fastify): Promise<void> => {
  const canRead = fastify.authorize('viewer')
  const canManage = fastify.authorize('admin')

  fastify.get('/catalog', {
    onRequest: canRead,
    schema: { tags: ['Models'], response: { 200: LlmCatalogResponse } }
  }, async () => {
    return llmCatalog()
  })

  fastify.post('/', {
    config: { audit: { action: 'llm.created', resource: 'llm' } },
    onRequest: canManage,
    schema: { tags: ['Models'], body: CreateLlmBody, response: { 201: LlmResponse } }
  }, async (request, reply) => {
    const created = await createLlmConnection(fastify, request.user.orgId, request.body as CreateLlmBody)
    return reply.code(201).send(created)
  })

  fastify.get('/', {
    onRequest: canRead,
    schema: { tags: ['Models'], response: { 200: LlmListResponse } }
  }, async (request) => {
    return listLlmConnections(fastify, request.user.orgId)
  })

  fastify.get('/:id', {
    onRequest: canRead,
    schema: { tags: ['Models'], params: LlmParams, response: { 200: LlmResponse } }
  }, async (request) => {
    return getLlmConnection(fastify, request.user.orgId, (request.params as LlmParams).id)
  })

  fastify.patch('/:id', {
    config: { audit: { action: 'llm.updated', resource: 'llm' } },
    onRequest: canManage,
    schema: { tags: ['Models'], params: LlmParams, body: UpdateLlmBody, response: { 200: LlmResponse } }
  }, async (request) => {
    return updateLlmConnection(
      fastify,
      request.user.orgId,
      (request.params as LlmParams).id,
      request.body as UpdateLlmBody
    )
  })

  fastify.delete('/:id', {
    config: { audit: { action: 'llm.deleted', resource: 'llm' } },
    onRequest: canManage,
    schema: { tags: ['Models'], params: LlmParams, response: { 200: DeleteLlmResponse } }
  }, async (request) => {
    return deleteLlmConnection(fastify, request.user.orgId, (request.params as LlmParams).id, request.audit)
  })

  fastify.post('/:id/test', {
    onRequest: canManage,
    config: {
      audit: { action: 'llm.tested', resource: 'llm' },
      rateLimit: { max: 20, timeWindow: '1 minute' }
    },
    schema: { tags: ['Models'], params: LlmParams, response: { 200: TestLlmResponse } }
  }, async (request) => {
    return testLlmConnection(fastify, request.user.orgId, (request.params as LlmParams).id)
  })
}

export default llms
