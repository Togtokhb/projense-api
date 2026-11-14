import fp from 'fastify-plugin'
import rateLimit from '@fastify/rate-limit'

/**
 * Limits how often a caller may hit the endpoints that cost something.
 *
 * Signing in hashes a password with argon2, which is deliberately expensive:
 * about 19 MB of memory and real CPU time per attempt, on the miss path as well
 * as the hit. A few hundred requests a second is therefore enough to exhaust
 * the machine, and the same door is the one credential stuffing knocks on.
 *
 * Registration and the endpoints that reach out to a customer's system are
 * limited for the same reason: they let one caller spend resources that are not
 * theirs.
 */
export default fp(async (fastify) => {
  if (!fastify.config.RATE_LIMIT_ENABLED) {
    fastify.log.info('rate limiting disabled')
    return
  }

  await fastify.register(rateLimit, {
    // A generous ceiling for ordinary use; the routes that matter set their own
    // below.
    global: false,
    max: 300,
    timeWindow: '1 minute',
    // Counted per address, and per organization where the caller is known: one
    // tenant must not be able to lock out another.
    keyGenerator: (request) => request.user?.orgId ?? request.ip
  })
}, { name: 'rate-limit', dependencies: ['config'] })
