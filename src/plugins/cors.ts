import fp from 'fastify-plugin'
import cors from '@fastify/cors'
import { parseAllowList } from '../shared/url-guard'

/** Requests that change something, and so are worth forging. */
const MUTATIONS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/**
 * Cross-origin access, and the second lock on the session cookie.
 *
 * Ordinarily neither is needed: the interface is served from the same host as
 * the API, behind a proxy that sends `/api/*` here, so the browser makes no
 * cross-origin request at all and `CORS_ORIGINS` is empty.
 *
 * The origin check below runs regardless. `SameSite=Lax` already keeps the
 * cookie off a cross-site POST, which is what a forged request is — this is
 * the same rule stated on the server, where it does not depend on the
 * browser's version or configuration.
 */
export default fp(async (fastify) => {
  const allowed = parseAllowList(fastify.config.CORS_ORIGINS)

  if (allowed.length > 0) {
    await fastify.register(cors, {
      origin: allowed,
      // Without this the browser sends no cookie and keeps none it is given.
      credentials: true
    })
  }

  fastify.addHook('onRequest', async (request) => {
    if (!MUTATIONS.has(request.method)) return

    const origin = request.headers.origin?.toLowerCase()
    // Absent on same-origin form posts in some browsers, and on every request
    // that is not from a browser at all — a script with a bearer token has no
    // origin and needs none, because nothing is sending it a cookie.
    if (!origin) return

    const host = request.headers.host
    const sameHost = host ? origin === `http://${host}` || origin === `https://${host}` : false

    if (!sameHost && !allowed.includes(origin)) {
      request.log.warn({ origin, path: request.url }, 'refused a request from an unknown origin')
      throw fastify.httpErrors.forbidden('This request came from an origin that is not allowed')
    }
  })
}, { name: 'cors', dependencies: ['config'] })
