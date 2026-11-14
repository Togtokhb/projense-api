import { FastifyInstance } from 'fastify'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Provider } from '../providers/registry'
import { ProviderRuntime, ProviderTool } from '../providers/types'
import { McpScope } from './scope'
import { MCP_TOOLS } from './tools'
import { serverInstructions } from './instructions'
import { BoundTool, registerTools } from './register'
import { ToolContext } from './tools/tool.types'

export interface McpDependencies {
  models: FastifyInstance['models'];
  providers: Record<Provider, ProviderRuntime>;
  timeZone: string;
}

/**
 * An MCP server bound to one project.
 *
 * The scope is captured here rather than passed to the tools, so an agent has
 * no way to ask about another organization: no tool accepts an organization or
 * project argument. Everything exposed is read-only — there is no write path in
 * this server at all.
 *
 * The transport is chosen by the caller: an in-memory pair, which is how the
 * summary agent reaches it. An outside client goes to the organization server
 * over HTTP instead, where a token says who is asking.
 */
export function buildMcpServer (scope: McpScope, deps: McpDependencies): McpServer {
  const server = new McpServer(
    { name: 'projense', version: '1.0.0' },
    { instructions: serverInstructions('project') }
  )
  const context: ToolContext = { scope, models: deps.models, timeZone: deps.timeZone }

  const tools: BoundTool[] = [
    ...MCP_TOOLS.map((tool) => ({ ...tool, run: (args: Record<string, unknown>) => tool.run(context, args) })),
    ...providerTools(scope, deps.providers).map(({ tool, integrationId }) => ({
      ...tool,
      run: (args: Record<string, unknown>) => tool.run({
        scope: {
          orgId: scope.orgId,
          projectId: scope.projectId,
          integrationId,
          projectName: scope.projectName
        },
        timeZone: deps.timeZone
      }, args)
    }))
  ]

  // The project's name is in the description so the model knows which
  // project the answers are about without having to ask.
  registerTools(server, tools.map((tool) => ({
    ...tool,
    description: `${tool.description} Project: ${scope.projectName}.`
  })))

  return server
}

/** Each connection's provider tools, with the connection they are bound to. */
function providerTools (
  scope: McpScope,
  providers: Record<Provider, ProviderRuntime>
): { tool: ProviderTool; integrationId: McpScope['integrations'][number]['integrationId'] }[] {
  return scope.integrations.flatMap(({ provider, integrationId }) =>
    providers[provider].mcpTools
      // See `forSummary`. This server is the summary agent's; a person's
      // client reaches the organization server, which offers all of them.
      .filter((tool) => tool.forSummary === true)
      .map((tool) => ({ tool, integrationId })))
}

/**
 * The lines of the agent's instructions that the project's providers add,
 * one per tool that has something to say about when to call it.
 */
export function providerPromptHints (scope: McpScope, providers: Record<Provider, ProviderRuntime>): string[] {
  return providerTools(scope, providers)
    .map(({ tool }) => tool.promptHint)
    .filter((hint): hint is string => hint !== undefined)
}
