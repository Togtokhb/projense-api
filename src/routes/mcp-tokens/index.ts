import { FastifyPluginAsync } from 'fastify'
import {
  McpTokenListResponse,
  McpTokenParams,
  CreateMcpTokenBody,
  CreatedMcpTokenResponse,
  DeleteMcpTokenResponse
} from '../../modules/mcp-tokens/mcp-token.schema'
import {
  createMcpToken,
  listMcpTokens,
  revokeMcpToken
} from '../../modules/mcp-tokens/mcp-token.service'

/**
 * Mounted at /mcp-tokens by autoload. A person manages only their own: a
 * token reads with its owner's access, so anybody can have one, and nobody
 * else's is any of their business.
 */
const mcpTokens: FastifyPluginAsync = async (fastify): Promise<void> => {
  const signedIn = fastify.authorize('viewer')

  const caller = (request: { user: { orgId: string; sub: string } }) =>
    ({ orgId: request.user.orgId, userId: request.user.sub })

  fastify.get('/', {
    onRequest: signedIn,
    schema: { tags: ['MCP tokens'], response: { 200: McpTokenListResponse } }
  }, async (request) => {
    return listMcpTokens(fastify, caller(request))
  })

  fastify.post('/', {
    onRequest: signedIn,
    config: {
      audit: { action: 'mcp_token.created', resource: 'mcp_token' },
      rateLimit: { max: 10, timeWindow: '1 minute' }
    },
    schema: { tags: ['MCP tokens'], body: CreateMcpTokenBody, response: { 201: CreatedMcpTokenResponse } }
  }, async (request, reply) => {
    const created = await createMcpToken(fastify, caller(request), request.body as CreateMcpTokenBody)
    return reply.code(201).send(created)
  })

  fastify.delete('/:id', {
    onRequest: signedIn,
    config: { audit: { action: 'mcp_token.revoked', resource: 'mcp_token' } },
    schema: { tags: ['MCP tokens'], params: McpTokenParams, response: { 200: DeleteMcpTokenResponse } }
  }, async (request) => {
    return revokeMcpToken(fastify, caller(request), (request.params as McpTokenParams).id, request.audit)
  })
}

export default mcpTokens
