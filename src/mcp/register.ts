import { ZodRawShape } from 'zod'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'

/** A tool with its scope already bound, ready to be put on a server. */
export interface BoundTool {
  name: string;
  title: string;
  description: string;
  inputShape: ZodRawShape;
  run(args: Record<string, unknown>): Promise<unknown>;
}

export function registerTools (server: McpServer, tools: BoundTool[]): void {
  const names = tools.map((tool) => tool.name)
  const repeated = names.filter((name, index) => names.indexOf(name) !== index)
  // Refused at build time: a second registration would silently answer for
  // the first, and the agent would be reading somebody else's records.
  if (repeated.length > 0) throw new Error(`Tool registered twice: ${repeated.join(', ')}`)

  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputShape,
        // Every tool only reads; a client may call them without asking.
        annotations: { readOnlyHint: true, openWorldHint: false }
      },
      async (args: Record<string, unknown>) => {
        try {
          const result = await tool.run(args ?? {})
          return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
        } catch (err) {
          // Returned as a tool error rather than thrown, so the agent can say
          // what it could not find out instead of the run failing outright.
          return {
            content: [{ type: 'text' as const, text: `Tool failed: ${(err as Error).message}` }],
            isError: true
          }
        }
      }
    )
  }
}
