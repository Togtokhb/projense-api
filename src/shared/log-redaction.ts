import { FastifyRequest } from 'fastify'

/**
 * The request path with every token in it replaced.
 *
 * A link emailed to somebody carries its proof in the path — a password reset,
 * an invitation, the address at the bottom of a report that stops it being
 * sent. Fastify's own serializer logs `req.url` as it arrived, so without this
 * every one of those credentials is written to the application log at `info`,
 * which is the level this runs at. The audit log already refuses to store them
 * for exactly that reason; the log beside it should not be the way they get
 * out.
 *
 * Driven by the parameter's name rather than a list of routes. A list goes
 * stale the first time somebody adds a route, and the failure is silent: a
 * working credential in a log file, noticed by nobody.
 *
 * What stays: the route, and every other parameter. An id is what makes a log
 * line useful when something goes wrong, and an id is not a credential.
 */
export function maskTokensInUrl (request: FastifyRequest): string {
  const params = request.params as Record<string, unknown> | undefined
  if (!params) return request.url

  let url = request.url
  for (const [name, value] of Object.entries(params)) {
    if (typeof value !== 'string' || value.length === 0) continue
    if (!/token/i.test(name)) continue

    url = url.replace(value, '***')
  }

  return url
}

/**
 * What a request looks like in the log.
 *
 * The same shape Fastify produces by default, with the path masked. Replacing
 * the serializer rather than using pino's `redact` keeps the route readable:
 * `redact` would turn the whole URL into `[Redacted]`, and a log that cannot
 * say which endpoint was called is not worth keeping.
 */
export function requestSerializer (request: FastifyRequest) {
  return {
    method: request.method,
    url: maskTokensInUrl(request),
    host: request.host,
    remoteAddress: request.ip,
    remotePort: request.socket?.remotePort
  }
}
