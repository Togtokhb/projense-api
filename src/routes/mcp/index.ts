import { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { McpTokenCaller, authenticateMcpToken } from '../../modules/mcp-tokens/mcp-token.service'
import { hashToken } from '../../modules/users/auth-token.model'
import { buildOrganizationMcpServer, resolveOrganizationScope } from '../../mcp/organization-server'

/**
 * Mounted at /mcp by autoload: Projense as an MCP server over Streamable HTTP,
 * for clients such as Claude.
 *
 * Only an MCP token opens it. The session cookie is never read here, so a
 * page in somebody's browser cannot reach it on their behalf.
 *
 * Stateless: every request builds its own server for the caller's
 * organization and closes it, so nothing is held between requests.
 */
const mcp: FastifyPluginAsync = async (fastify): Promise<void> => {
  fastify.decorateRequest('mcpCaller', null)

  async function authenticate (request: FastifyRequest, reply: FastifyReply) {
    const match = /^Bearer\s+(\S+)$/i.exec(request.headers.authorization ?? '')
    const caller = match ? await authenticateMcpToken(fastify.models, match[1]) : null

    if (!caller) {
      // What a client reads to learn that it needs a token at all.
      reply.header('WWW-Authenticate', 'Bearer realm="projense"')
      throw fastify.httpErrors.unauthorized('A valid MCP token is required')
    }

    request.mcpCaller = caller
  }

  fastify.post('/', {
    onRequest: authenticate,
    config: {
      // The protocol posts every message, and every tool only reads.
      audit: false,
      rateLimit: {
        max: 120,
        timeWindow: '1 minute',
        // Per token: callers behind one address, such as Claude's own
        // servers, must not share a limit.
        keyGenerator: (request) => request.headers.authorization
          ? hashToken(request.headers.authorization)
          : request.ip
      }
    },
    schema: { hide: true }
  }, async (request, reply) => {
    const caller = request.mcpCaller!
    const server = buildOrganizationMcpServer(await resolveOrganizationScope(fastify.models, caller.orgId), {
      models: fastify.models,
      providers: fastify.providers,
      timeZone: fastify.config.TIMEZONE
    })
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      // Tools answer in milliseconds; a stream would add nothing.
      enableJsonResponse: true
    })

    // From here the transport writes the response, not Fastify.
    reply.hijack()
    reply.raw.on('close', () => {
      transport.close().catch(() => {})
      server.close().catch(() => {})
    })

    try {
      await server.connect(transport)
      await transport.handleRequest(request.raw, reply.raw, request.body)
    } catch (err) {
      request.log.error({ err }, 'mcp request failed')
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal error' },
          id: null
        }))
      }
    }
  })

  // Stateless: there is no stream to open and no session to end.
  const notAllowed = async (_request: FastifyRequest, reply: FastifyReply) => reply
    .code(405)
    .header('Allow', 'POST')
    .send({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null })

  fastify.get('/', { schema: { hide: true } }, notAllowed)
  fastify.delete('/', { config: { audit: false }, schema: { hide: true } }, notAllowed)
}

declare module 'fastify' {
  interface FastifyRequest {
    mcpCaller: McpTokenCaller | null;
  }
}

export default mcp
