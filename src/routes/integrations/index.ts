import { FastifyPluginAsync } from 'fastify'
import {
  CreateIntegrationBody,
  DeleteIntegrationResponse,
  IntegrationListResponse,
  IntegrationParams,
  IntegrationResponse,
  ScheduleBody,
  ScheduleResponse,
  SyncResultResponse,
  ListSyncRunsQuery,
  SyncRunListResponse,
  TestResultResponse,
  UpdateIntegrationBody
} from '../../modules/integrations/integration.schema'
import {
  createIntegration,
  deleteIntegration,
  getIntegration,
  listIntegrations,
  listSyncRuns,
  testIntegration,
  updateIntegration,
  updateSchedule
} from '../../modules/integrations/integration.service'
import { runSync } from '../../modules/integrations/sync/sync.service'

// Mounted at /integrations by autoload.
const integrations: FastifyPluginAsync = async (fastify): Promise<void> => {
  const canRead = fastify.authorize('viewer')
  // Credentials open access to every project in the source system, so only
  // administrators may supply or replace them.
  const canManage = fastify.authorize('admin')
  const canSync = fastify.authorize('manager')

  fastify.post('/', {
    config: { audit: { action: 'integration.created', resource: 'integration' } },
    onRequest: canManage,
    schema: { tags: ['Integrations'], body: CreateIntegrationBody, response: { 201: IntegrationResponse } }
  }, async (request, reply) => {
    const created = await createIntegration(fastify, request.user.orgId, request.body as CreateIntegrationBody)
    return reply.code(201).send(created)
  })

  fastify.get('/', {
    onRequest: canRead,
    schema: { tags: ['Integrations'], response: { 200: IntegrationListResponse } }
  }, async (request) => {
    return listIntegrations(fastify, request.user.orgId)
  })

  fastify.get('/:id', {
    onRequest: canRead,
    schema: { tags: ['Integrations'], params: IntegrationParams, response: { 200: IntegrationResponse } }
  }, async (request) => {
    return getIntegration(fastify, request.user.orgId, (request.params as IntegrationParams).id)
  })

  fastify.patch('/:id', {
    config: { audit: { action: 'integration.updated', resource: 'integration' } },
    onRequest: canManage,
    schema: {
      tags: ['Integrations'],
      params: IntegrationParams,
      body: UpdateIntegrationBody,
      response: { 200: IntegrationResponse }
    }
  }, async (request) => {
    return updateIntegration(
      fastify,
      request.user.orgId,
      (request.params as IntegrationParams).id,
      request.body as UpdateIntegrationBody
    )
  })

  fastify.delete('/:id', {
    config: { audit: { action: 'integration.deleted', resource: 'integration' } },
    onRequest: canManage,
    schema: { tags: ['Integrations'], params: IntegrationParams, response: { 200: DeleteIntegrationResponse } }
  }, async (request) => {
    return deleteIntegration(fastify, request.user.orgId, (request.params as IntegrationParams).id, request.audit)
  })

  fastify.post('/:id/test', {
    onRequest: canManage,
    // Reaches out to the customer's system on request.
    config: {
      audit: { action: 'integration.tested', resource: 'integration' },
      rateLimit: { max: 20, timeWindow: '1 minute' }
    },
    schema: { tags: ['Integrations'], params: IntegrationParams, response: { 200: TestResultResponse } }
  }, async (request) => {
    return testIntegration(fastify, request.user.orgId, (request.params as IntegrationParams).id)
  })

  // Choosing when a sync runs is an operational decision, not a credential
  // one, so it sits with the manager rather than the administrator.
  fastify.put('/:id/schedule', {
    config: { audit: { action: 'integration.schedule_changed', resource: 'integration' } },
    onRequest: canSync,
    schema: { tags: ['Integrations'], params: IntegrationParams, body: ScheduleBody, response: { 200: ScheduleResponse } }
  }, async (request) => {
    return updateSchedule(
      fastify,
      request.user.orgId,
      (request.params as IntegrationParams).id,
      request.body as ScheduleBody
    )
  })

  fastify.post('/:id/sync', {
    onRequest: canSync,
    config: {
      audit: { action: 'integration.sync_requested', resource: 'integration' },
      rateLimit: { max: 20, timeWindow: '1 minute' }
    },
    schema: { tags: ['Integrations'], params: IntegrationParams, response: { 200: SyncResultResponse } }
  }, async (request) => {
    return runSync(fastify, request.user.orgId, (request.params as IntegrationParams).id, 'manual')
  })

  fastify.get('/:id/sync-runs', {
    onRequest: canRead,
    schema: {
      tags: ['Integrations'],
      params: IntegrationParams,
      querystring: ListSyncRunsQuery,
      response: { 200: SyncRunListResponse }
    }
  }, async (request) => {
    return listSyncRuns(
      fastify,
      request.user.orgId,
      (request.params as IntegrationParams).id,
      request.query as ListSyncRunsQuery
    )
  })
}

export default integrations
