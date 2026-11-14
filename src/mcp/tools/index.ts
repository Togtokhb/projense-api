import { McpToolDefinition } from './tool.types'
import comparePeriods from './compare-periods.tool'
import insights from './insights.tool'
import metricSeries from './metric-series.tool'
import projectOverview from './project-overview.tool'

/**
 * The tools every project has, answering from the core's own records. A
 * provider's tools over its own records come from its runtime, and only for
 * projects connected to it.
 */
export const MCP_TOOLS: McpToolDefinition[] = [
  projectOverview,
  insights,
  comparePeriods,
  metricSeries
]
