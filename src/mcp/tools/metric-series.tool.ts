import { z } from 'zod'
import { METRIC_CATALOG, METRIC_KEYS } from '../../modules/metrics/metric-catalog'
import { localDateKey } from '../../shared/time'
import { McpToolDefinition } from './tool.types'

/** One metric over time, for questions about direction rather than level. */
const tool: McpToolDefinition = {
  name: 'get_metric_series',
  title: 'Metric over time',
  description:
    'Daily values of one metric, newest first, ending today. Use it to see how a number has ' +
    'moved over time; for one week\'s figures use compare_periods, which reads Monday to ' +
    'Sunday. Available metrics: ' +
    METRIC_KEYS.map((key) => `${key} (${METRIC_CATALOG[key].unit})`).join(', '),
  inputShape: {
    // The enum is what stops a mistyped key from returning an empty series.
    metricKey: z.enum(METRIC_KEYS as [string, ...string[]]),
    days: z.number().int().min(1).max(90).default(14)
  },

  async run ({ scope, models, timeZone }, args) {
    const metricKey = args.metricKey as string
    const days = (args.days as number) ?? 14
    const from = new Date(Date.now() - days * 86_400_000)

    const snapshots = await models.MetricSnapshot
      .find({
        orgId: scope.orgId,
        projectId: scope.projectId,
        metricKey,
        periodStart: { $gte: from }
      } as never)
      .sort({ periodStart: -1 })

    return {
      metricKey,
      // The window counts back from now, so it is not a week and the caller
      // cannot work it out from what it asked for. Said here, a day that fell
      // outside it is visible rather than silently missing.
      period: { from: localDateKey(from, timeZone), to: localDateKey(new Date(), timeZone) },
      unit: METRIC_CATALOG[metricKey as keyof typeof METRIC_CATALOG]?.unit,
      description: METRIC_CATALOG[metricKey as keyof typeof METRIC_CATALOG]?.description,
      points: snapshots.map((snapshot) => ({
        // `periodStart` is local midnight kept as an instant, so a UTC date
        // would name the day before for any zone east of it.
        date: localDateKey(snapshot.periodStart, timeZone),
        value: snapshot.value,
        sampleSize: snapshot.sampleSize ?? null
      }))
    }
  }
}

export default tool
