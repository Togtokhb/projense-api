import { FastifyPluginAsync } from 'fastify'
import { DeliveryListResponse, ListDeliveriesQuery } from '../../modules/alerts/delivery.schema'
import { listDeliveries } from '../../modules/alerts/delivery.service'

/**
 * What was actually sent.
 *
 * Beside the rules rather than among them: a rule is a setting, and this is the
 * evidence of it working. A rule that reaches nobody looks like a working rule
 * until somebody reads this.
 *
 * Read-only. Deliveries are written by the dispatcher as it sends, and nothing
 * edits one afterwards.
 */
const deliveries: FastifyPluginAsync = async (fastify): Promise<void> => {
  const canRead = fastify.authorize('viewer')

  fastify.get('/deliveries', {
    onRequest: canRead,
    schema: {
      tags: ['Alerts'],
      querystring: ListDeliveriesQuery,
      response: { 200: DeliveryListResponse }
    }
  }, async (request) => {
    return listDeliveries(fastify, request.user.orgId, request.query as ListDeliveriesQuery)
  })
}

export default deliveries
