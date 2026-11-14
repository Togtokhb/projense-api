import { FastifyInstance } from 'fastify'
import { Types } from 'mongoose'
import { z } from 'zod'
import { createAgent } from 'langchain'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { MultiServerMCPClient, loadMcpTools } from '@langchain/mcp-adapters'
import { buildMcpServer, providerPromptHints } from '../../mcp/server'
import { resolveMcpScope } from '../../mcp/scope'
import { AiSummary, RejectedDriver, SummaryDriver } from './ai-summary.model'
import { metricUnit } from '../metrics/metric-catalog'
import { providerMessage } from '../llms/providers/provider-error'
import { createChatModel, resolveLlm } from '../llms/resolve'
import { systemPrompt } from './prompt'
import { Language } from '../../shared/language'

export interface GenerateOptions {
  orgId: Types.ObjectId;
  projectId: Types.ObjectId;
  periodDays?: number;
  /**
   * MCP servers of the source systems, in the shape the adapter expects:
   *
   *   { jira: { transport: 'stdio', command: 'npx', args: ['-y', 'mcp-atlassian'] } }
   *
   * Projense's own server answers "how is the project doing" from its
   * measurements and their history — the only place a comparison with last week can come
   * from. A source system's server answers what needs the record itself: the
   * text of a comment, the detail of one pull request. They are complementary.
   */
  mcpServers?: Record<string, unknown>;
  /**
   * Cuts the model off. Passed to the agent rather than raced against it, so
   * an abandoned call stops costing the customer money instead of running on
   * unread.
   */
  signal?: AbortSignal;
}

export interface GeneratedSummary {
  /** The language it was actually written in, so the caller need not re-derive it. */
  language: Language;
  headline: string;
  summary: string;
  drivers: SummaryDriver[];
  /** What the check refused, so a reader is told which claim failed. */
  rejected: RejectedDriver[];
  severity: 'positive' | 'neutral' | 'attention';
  toolCalls: string[];
  validated: boolean;
  provider: string;
  model: string;
  llmId: Types.ObjectId;
}

/**
 * The shape the model must answer in.
 *
 * `drivers` is the part that matters: every number the summary rests on has to
 * be named here with the metric it came from, which is what makes the answer
 * checkable afterwards.
 */
const SummaryFormat = z.object({
  headline: z.string().describe('At most twelve words'),
  summary: z.string().describe('At most four sentences'),
  severity: z.enum(['positive', 'neutral', 'attention']),
  drivers: z.array(z.object({
    metricKey: z.string().describe('Exactly as the tools returned it'),
    from: z.number().optional(),
    to: z.number(),
    note: z.string()
  }))
})

/** Enough turns for an overview, a comparison and a look at the findings. */
const RECURSION_LIMIT = 12

/**
 * Writes a summary of a project from what the tools return.
 *
 * The agent reaches Projense's own data through its MCP server over an
 * in-memory transport — the same protocol an external client would use, without
 * a child process per summary — and, where configured, through the MCP servers
 * of the source systems themselves.
 *
 * Its answer is then checked claim by claim against stored measurements. A
 * summary whose numbers cannot be matched is kept but marked unvalidated,
 * because a plausible wrong figure does more damage here than a missing one.
 */
export async function generateSummary (
  fastify: FastifyInstance,
  options: GenerateOptions
): Promise<GeneratedSummary> {
  // Only the two identifiers: passing the whole options object would put
  // `periodDays` into the query filters below and match nothing.
  const scope = { orgId: options.orgId, projectId: options.projectId }

  const project = await fastify.models.Project.findOne({
    _id: scope.projectId,
    orgId: scope.orgId
  })
  if (!project) throw fastify.httpErrors.notFound('Project not found')

  const language = (project.reportLanguage ?? 'mn') as Language
  const periodDays = options.periodDays ?? 7

  // Which model writes this project's summaries, and the key to reach it.
  // Everything else in Projense works whether or not one is connected.
  const llm = await resolveLlm(fastify, scope.orgId, project.llmId)

  const mcpScope = await resolveMcpScope(fastify.models.Integration, project)
  const server = buildMcpServer(mcpScope, {
    models: fastify.models,
    providers: fastify.providers,
    timeZone: fastify.config.TIMEZONE
  })

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'projense-agent', version: '1.0.0' })
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])

  // Only external servers go through this client: it speaks stdio and HTTP,
  // while Projense's own server is already connected in memory above.
  const external = options.mcpServers && Object.keys(options.mcpServers).length > 0
    ? new MultiServerMCPClient({
      mcpServers: options.mcpServers as never,
      // One unreachable source system must not stop a summary that
      // Projense's own data can still support.
      throwOnLoadError: false,
      useStandardContentBlocks: true
    })
    : undefined

  try {
    // The adapter turns MCP tools into agent tools, unwrapping the protocol's
    // content envelope: without it the model reads JSON nested inside JSON.
    const tools = [
      ...await loadMcpTools('projense', client),
      ...external ? await external.getTools() : []
    ]

    const model = await createChatModel(llm)

    const agent = createAgent({
      model,
      tools,
      responseFormat: SummaryFormat,
      systemPrompt: systemPrompt(language, project.name, providerPromptHints(mcpScope, fastify.providers))
    })

    // The one call that leaves this machine. A refusal here is the provider's,
    // not a fault in this application: reported as a bad gateway rather than
    // an internal error, and in the provider's own words rather than as the
    // envelope they arrive wrapped in.
    let result
    try {
      result = await agent.invoke(
        {
          messages: [{
            role: 'user',
            content: `Summarise the last ${periodDays} days for this project.`
          }]
        },
        { recursionLimit: RECURSION_LIMIT, signal: options.signal }
      )
    } catch (err) {
      fastify.log.error({ err, provider: llm.provider, model: llm.model }, 'the model refused')
      throw fastify.httpErrors.badGateway(
        `The model could not be reached: ${providerMessage(err)}`
      )
    }

    const draft = result.structuredResponse
    if (!draft) throw fastify.httpErrors.badGateway('The model did not produce a summary')

    // The same two windows the tools work in, so a model quoting them
    // faithfully is not refused for it.
    const validated = await validate(fastify, scope, draft.drivers, periodDays)

    return {
      language,
      headline: draft.headline,
      summary: draft.summary,
      severity: draft.severity,
      drivers: validated.drivers,
      rejected: validated.rejected,
      validated: validated.ok,
      toolCalls: toolNamesFrom(result.messages),
      provider: llm.provider,
      model: llm.model,
      llmId: llm.llmId
    }
  } finally {
    await client.close()
    await server.close()
    await external?.close()
  }
}

/** Which tools were actually called, so an answer can be retraced. */
function toolNamesFrom (messages: unknown[]): string[] {
  const names: string[] = []

  for (const message of messages as { tool_calls?: { name: string }[] }[]) {
    for (const call of message.tool_calls ?? []) names.push(call.name)
  }

  return names
}

/**
 * How far a claim may sit from the measurement and still be reporting it.
 *
 * A model rounding 21.2 hours to 21 is quoting the figure, not inventing one,
 * so there has to be some room. How much depends on the unit: a count or a
 * number of hours is written in whole units, while a ratio lives between zero
 * and one and is read as a percentage. Half a unit of room on a ratio is half
 * the scale — it would accept any overdue figure from nothing to three
 * quarters, which is the same as not checking.
 */
const FLOOR_BY_UNIT: Record<string, number> = {
  ratio: 0.005,
  count: 0.5,
  hours: 0.5
}

function near (measured: number, claimed: number, unit: string): boolean {
  const floor = FLOOR_BY_UNIT[unit] ?? 0.005
  return Math.abs(measured - claimed) <= Math.max(floor, Math.abs(measured) * 0.02)
}

/**
 * Checks every number the model claims against a stored measurement.
 *
 * A claim naming a metric that does not exist, or a value that was never
 * recorded, means the model produced the figure itself — so it is dropped and
 * the summary is marked unvalidated. Silent correction would hide that it
 * happened.
 *
 * What counts as recorded is exactly what the tools can hand back, because
 * anything else would reject the model for quoting them faithfully:
 *
 *   `to`    the latest measurement; for a flow, also the average over the
 *           period, which is the figure `compare_periods` reports for one
 *   `from`  any measurement in the period, or where the window before it
 *           ended; for a flow, also that window's average
 *
 * Nothing older than those two windows is accepted. A figure from a month ago
 * is not evidence for a summary about this week, however real it was.
 */
async function validate (
  fastify: FastifyInstance,
  scope: { orgId: Types.ObjectId; projectId: Types.ObjectId },
  claimed: SummaryDriver[],
  periodDays: number
): Promise<{ ok: boolean; drivers: SummaryDriver[]; rejected: RejectedDriver[] }> {
  if (!Array.isArray(claimed) || claimed.length === 0) return { ok: false, drivers: [], rejected: [] }

  const now = Date.now()
  const recentFrom = new Date(now - periodDays * 86_400_000)
  const previousFrom = new Date(now - 2 * periodDays * 86_400_000)

  const snapshots = await fastify.models.MetricSnapshot.aggregate([
    { $match: { ...scope, periodStart: { $gte: previousFrom } } },
    { $sort: { periodStart: 1 } },
    {
      $group: {
        _id: '$metricKey',
        // Both frozen onto every row when it was written, so a metric that
        // changes later is still judged by what it meant at the time.
        unit: { $last: '$unit' },
        kind: { $last: '$kind' },
        recent: { $push: { $cond: [{ $gte: ['$periodStart', recentFrom] }, '$value', '$$REMOVE'] } },
        previous: { $push: { $cond: [{ $lt: ['$periodStart', recentFrom] }, '$value', '$$REMOVE'] } }
      }
    }
  ])

  const known = new Map(snapshots.map((row) => [row._id as string, row as {
    unit: string;
    kind: string;
    recent: number[];
    previous: number[];
  }]))

  const drivers: SummaryDriver[] = []
  const rejected: RejectedDriver[] = []
  let ok = true

  const refuse = (driver: SummaryDriver, reason: RejectedDriver['reason']) => {
    rejected.push({ metricKey: driver.metricKey, from: driver.from, to: driver.to, reason })
    ok = false
  }

  for (const driver of claimed) {
    // Asked of the catalogue before the measurements: rows outlive the metric
    // they were written for, so a retired key can still have a week of them
    // behind it. What the product has stopped keeping is not evidence for what
    // it reports now.
    if (metricUnit(driver.metricKey) === null) {
      fastify.log.warn(
        { metricKey: driver.metricKey },
        'summary cited a metric the catalogue no longer has'
      )
      refuse(driver, 'not_a_metric')
      continue
    }

    const measured = known.get(driver.metricKey)

    if (!measured || measured.recent.length === 0) {
      fastify.log.warn(
        { metricKey: driver.metricKey },
        'summary cited a metric that was not measured in the period'
      )
      refuse(driver, 'not_measured')
      continue
    }

    const { unit, kind, recent, previous } = measured
    const level = kind === 'level'
    const latest = recent[recent.length - 1]
    const recentAverage = mean(recent)

    // A level has no average anybody can act on: nine waiting all week against
    // nothing the week before averages to five, and five was never true on any
    // day of it. No tool offers that figure any more, so quoting it is not
    // quoting a tool.
    const stated = near(latest, driver.to, unit) ||
      (!level && near(recentAverage, driver.to, unit))

    if (!stated) {
      fastify.log.warn(
        { metricKey: driver.metricKey, kind, claimed: driver.to, latest, average: recentAverage },
        'summary gave a figure that no tool reports for this metric'
      )
      refuse(driver, 'value_not_measured')
      continue
    }

    if (driver.from !== undefined) {
      const previousAverage = previous.length > 0 ? mean(previous) : undefined
      // Where the earlier window ended, which is what `compare_periods` hands
      // back for a level. It is a measurement like any other in `previous`,
      // and it is the one the model is given, so it cannot be the one refused.
      const previousLast = previous.length > 0 ? previous[previous.length - 1] : undefined
      const matched = recent.some((value) => near(value, driver.from!, unit)) ||
        (previousLast !== undefined && near(previousLast, driver.from!, unit)) ||
        (!level && previousAverage !== undefined && near(previousAverage, driver.from!, unit))

      if (!matched) {
        fastify.log.warn(
          { metricKey: driver.metricKey, claimed: driver.from, recent, previousAverage, previousLast },
          'summary compared against a value that was never measured'
        )
        refuse(driver, 'comparison_not_measured')
        continue
      }
    }

    drivers.push(driver)
  }

  return { ok, drivers, rejected }
}

function mean (values: number[]): number {
  return values.reduce((total, value) => total + value, 0) / values.length
}

/** Stores a generated summary and returns it. */
export async function saveSummary (
  fastify: FastifyInstance,
  scope: { orgId: Types.ObjectId; projectId: Types.ObjectId },
  generated: GeneratedSummary,
  language: Language,
  periodDays: number
): Promise<AiSummary> {
  return fastify.models.AiSummary.create({
    ...scope,
    headline: generated.headline,
    summary: generated.summary,
    drivers: generated.drivers,
    rejected: generated.rejected,
    severity: generated.severity,
    language,
    provider: generated.provider,
    model: generated.model,
    llmId: generated.llmId,
    toolCalls: generated.toolCalls,
    validated: generated.validated,
    periodDays,
    generatedAt: new Date()
  })
}

/** The most recent summary, or nothing if none has been generated. */
export async function latestSummary (
  fastify: FastifyInstance,
  orgId: string,
  projectId: string
) {
  if (!Types.ObjectId.isValid(projectId)) throw fastify.httpErrors.notFound('Project not found')

  const project = await fastify.models.Project.exists({ _id: projectId, orgId })
  if (!project) throw fastify.httpErrors.notFound('Project not found')

  const summary = await fastify.models.AiSummary
    .findOne({ orgId, projectId })
    .sort({ generatedAt: -1 })

  return summary ? toResponse(summary) : null
}

export function toResponse (summary: AiSummary) {
  return {
    id: summary._id.toHexString(),
    headline: summary.headline,
    summary: summary.summary,
    severity: summary.severity,
    drivers: summary.drivers.map((driver) => ({
      metricKey: driver.metricKey,
      from: driver.from ?? null,
      to: driver.to,
      note: driver.note
    })),
    rejected: (summary.rejected ?? []).map((item) => ({
      metricKey: item.metricKey,
      from: item.from ?? null,
      to: item.to,
      reason: item.reason
    })),
    language: summary.language,
    provider: summary.provider,
    model: summary.model,
    toolCalls: summary.toolCalls,
    validated: summary.validated,
    periodDays: summary.periodDays,
    generatedAt: summary.generatedAt.toISOString()
  }
}
