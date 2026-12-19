import { FastifyRequest } from 'fastify'

/**
 * The request path with every `*token*` parameter replaced, so emailed links
 * never put a working credential in the log. Keyed by name, not by route.
 * Decision: docs/decisions/0009-redact-tokens-by-parameter-name.md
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
