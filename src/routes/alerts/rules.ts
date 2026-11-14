import { FastifyPluginAsync } from 'fastify'
import {
  CreateRuleBody,
  RuleListResponse,
  RuleParams,
  RuleResponse,
  UpdateRuleBody
} from '../../modules/alerts/rule.schema'
import {
  createRule,
  deleteRule,
  listRules,
  updateRule
} from '../../modules/alerts/rule.service'

/**
 * What gets sent, to whom, and when.
 *
 * Deciding who hears about a project is an operational choice, so it sits with
 * the manager rather than the administrator — no credential is involved.
 */
const rules: FastifyPluginAsync = async (fastify): Promise<void> => {
  const canRead = fastify.authorize('viewer')
  const canManage = fastify.authorize('manager')

  fastify.post('/rules', {
    config: { audit: { action: 'alert_rule.created', resource: 'alert_rule' } },
    onRequest: canManage,
    schema: { tags: ['Alerts'], body: CreateRuleBody, response: { 201: RuleResponse } }
  }, async (request, reply) => {
    const created = await createRule(fastify, request.user.orgId, request.body as CreateRuleBody)
    return reply.code(201).send(created)
  })

  fastify.get('/rules', {
    onRequest: canRead,
    schema: { tags: ['Alerts'], response: { 200: RuleListResponse } }
  }, async (request) => {
    return listRules(fastify, request.user.orgId)
  })

  fastify.patch('/rules/:id', {
    config: { audit: { action: 'alert_rule.updated', resource: 'alert_rule' } },
    onRequest: canManage,
    schema: { tags: ['Alerts'], params: RuleParams, body: UpdateRuleBody, response: { 200: RuleResponse } }
  }, async (request) => {
    return updateRule(
      fastify,
      request.user.orgId,
      (request.params as RuleParams).id,
      request.body as UpdateRuleBody
    )
  })

  fastify.delete('/rules/:id', {
    config: { audit: { action: 'alert_rule.deleted', resource: 'alert_rule' } },
    onRequest: canManage,
    schema: { tags: ['Alerts'], params: RuleParams, response: { 200: { type: 'object', properties: { deleted: { type: 'boolean' } } } } }
  }, async (request) => {
    return deleteRule(fastify, request.user.orgId, (request.params as RuleParams).id, request.audit)
  })
}

export default rules
