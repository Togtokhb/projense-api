import { FastifyPluginAsync } from 'fastify'
import deliveries from './deliveries'
import rules from './rules'

/**
 * Mounted at /alerts by autoload.
 *
 * Autoload only reads `index`, so the siblings are registered here: the rules
 * that decide what is sent, and the record of what actually went. The addresses
 * they send to have a prefix of their own — a recipient is a person on a list,
 * and who they are is a separate question from what reaches them.
 */
const alerts: FastifyPluginAsync = async (fastify): Promise<void> => {
  await fastify.register(rules)
  await fastify.register(deliveries)
}

export default alerts
