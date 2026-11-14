import { z } from 'zod'
import { metricUnit } from '../../modules/metrics/metric-catalog'
import { inLanguage } from '../../shared/language'
import { McpToolDefinition } from './tool.types'

/** Findings already detected from the data, with the numbers behind them. */
const tool: McpToolDefinition = {
  name: 'list_insights',
  title: 'Project insights',
  description:
    'Findings detected from the project data, each with the measurements it rests on and ' +
    'how long it has been true. Prefer these over inventing observations.',
  inputShape: {
    status: z.enum(['open', 'resolved']).default('open')
      .describe('Whether to list findings that are still true or ones that have closed'),
    limit: z.number().int().min(1).max(25).default(10)
  },

  async run ({ scope, models }, args) {
    const insights = await models.Insight
      .find({
        orgId: scope.orgId,
        projectId: scope.projectId,
        status: ((args.status as 'open' | 'resolved') ?? 'open')
      })
      .sort({ severity: -1, detectedAt: -1 })
      .limit((args.limit as number) ?? 10)

    return {
      items: insights.map((insight) => ({
        type: insight.type,
        severity: insight.severity,
        // English: this is the agent's surface, and its own prompt is English.
        title: inLanguage(insight.title, 'en'),
        body: inLanguage(insight.body, 'en'),
        suggestedAction: insight.suggestedAction === undefined
          ? null
          : inLanguage(insight.suggestedAction, 'en'),
        evidence: insight.evidence.map((item) => ({
          metricKey: item.metricKey,
          // The unit of `from`, `to` and `threshold`. Not of `change`, which
          // is a relative figure whatever the metric counts.
          unit: metricUnit(item.metricKey),
          from: item.from ?? null,
          to: item.to,
          change: item.change ?? null,
          threshold: item.threshold ?? null
        })),
        detectedAt: insight.detectedAt.toISOString(),
        // A problem in its sixth day is a different matter from a new one.
        daysOpen: Math.floor((Date.now() - insight.detectedAt.getTime()) / 86_400_000),
        occurrences: insight.occurrences
      }))
    }
  }
}

export default tool
