import { z, ZodRawShape } from 'zod'
import { Types } from 'mongoose'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { PROVIDERS, Provider, providerDefinition } from '../providers/registry'
import { McpDependencies } from './server'
import { McpScope, resolveMcpScope } from './scope'
import { MCP_TOOLS } from './tools'
import listProjects from './tools/list-projects.tool'
import listTasks from './tools/list-tasks.tool'
import reportPeriod from './tools/report-period.tool'
import { serverInstructions } from './instructions'
import { BoundTool, registerTools } from './register'

/**
 * What a server for a whole organization may see. The organization comes from
 * the caller's credential and is never an argument; a project is, and is
 * checked against it on every call.
 */
export interface OrganizationScope {
  orgId: Types.ObjectId;
  /** The providers its projects are connected to: only their tools are offered. */
  providers: Provider[];
}

export async function resolveOrganizationScope (
  models: McpDependencies['models'],
  orgId: Types.ObjectId
): Promise<OrganizationScope> {
  const connected = await models.Integration.distinct('provider', { orgId })
  return { orgId, providers: PROVIDERS.filter((provider) => connected.includes(provider)) }
}

const PROJECT_ID = z.string().regex(/^[0-9a-f]{24}$/i).describe('The projectId from list_projects')

/**
 * An MCP server for one organization, for clients such as Claude that ask
 * about any of its projects.
 *
 * The project tools are the same ones a project's own server has. Each gains a
 * `projectId`, and the project's scope is built from it only after the project
 * is found in this organization — so a tool still never sees anything but one
 * project of the caller's own.
 */
export function buildOrganizationMcpServer (scope: OrganizationScope, deps: McpDependencies): McpServer {
  const server = new McpServer(
    { name: 'projense', version: '1.0.0' },
    { instructions: serverInstructions('organization') }
  )

  const projectScope = async (projectId: string): Promise<McpScope> => {
    const project = await deps.models.Project
      .findOne({ _id: new Types.ObjectId(projectId), orgId: scope.orgId })
      .select('name')
    // The same answer for another organization's project as for none at all,
    // so the tool cannot be used to learn which ids exist.
    if (!project) throw new Error('Project not found')

    return resolveMcpScope(deps.models.Integration, { orgId: scope.orgId, _id: project._id, name: project.name })
  }

  const tools: BoundTool[] = [
    { ...listProjects, run: (args) => listProjects.run({ orgId: scope.orgId, models: deps.models }, args) },

    // Only here: a report is asked for by a person, not by the summary agent,
    // and naming every task would cost the agent its attention for a figure
    // it already has.
    ...[...MCP_TOOLS, reportPeriod, listTasks].map((tool) => forProject(tool, async (projectId, args) =>
      tool.run({ scope: await projectScope(projectId), models: deps.models, timeZone: deps.timeZone }, args))),

    ...scope.providers.flatMap((provider) => deps.providers[provider].mcpTools.map((tool) =>
      forProject(tool, async (projectId, args) => {
        const project = await projectScope(projectId)
        const connections = project.integrations.filter((integration) => integration.provider === provider)
        const label = providerDefinition(provider).label

        if (connections.length === 0) throw new Error(`This project is not connected to ${label}`)
        // A project has at most one system per role; two would mean answering
        // for one of them without saying which.
        if (connections.length > 1) throw new Error(`This project has more than one ${label} connection`)

        return tool.run({
          scope: {
            orgId: scope.orgId,
            projectId: project.projectId,
            integrationId: connections[0].integrationId,
            projectName: project.projectName
          },
          timeZone: deps.timeZone
        }, args)
      })))
  ]

  registerTools(server, tools)

  return server
}

/** A project tool with `projectId` added to what it takes. */
function forProject (
  tool: { name: string; title: string; description: string; inputShape: ZodRawShape },
  run: (projectId: string, args: Record<string, unknown>) => Promise<unknown>
): BoundTool {
  if ('projectId' in tool.inputShape) throw new Error(`${tool.name} already takes a projectId`)

  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputShape: { projectId: PROJECT_ID, ...tool.inputShape },
    run: ({ projectId, ...args }) => run(projectId as string, args)
  }
}
