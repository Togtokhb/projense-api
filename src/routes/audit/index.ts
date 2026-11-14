import { FastifyPluginAsync } from 'fastify'
import {
  AuditLogDetail,
  AuditLogParams,
  AuditListQuery,
  AuditListResponse
} from '../../modules/audit/audit.schema'
import { listAuditLogs, readAuditLog } from '../../modules/audit/audit.service'

/**
 * Mounted at /audit by autoload.
 *
 * Administrators only. The log says who did what, which is exactly the kind of
 * answer a person might want kept from the people it is about — and a reader
 * below that line would learn which addresses somebody failed to sign in with.
 *
 * There is no write here at all. Entries arrive from the hook that records
 * them, and nothing in this codebase edits or removes one.
 */
const audit: FastifyPluginAsync = async (fastify): Promise<void> => {
  const canRead = fastify.authorize('admin')

  fastify.get('/', {
    onRequest: canRead,
    schema: {
      tags: ['Audit'],
      summary: 'What people have done in this organization',
      querystring: AuditListQuery,
      response: { 200: AuditListResponse }
    }
  }, async (request) => {
    return listAuditLogs(fastify, request.user.orgId, request.query as AuditListQuery)
  })

  fastify.get('/:id', {
    onRequest: canRead,
    schema: {
      tags: ['Audit'],
      summary: 'One entry, with the values that changed',
      params: AuditLogParams,
      response: { 200: AuditLogDetail }
    }
  }, async (request) => {
    const { id } = request.params as { id: string }
    return readAuditLog(fastify, request.user.orgId, id)
  })
}

export default audit
