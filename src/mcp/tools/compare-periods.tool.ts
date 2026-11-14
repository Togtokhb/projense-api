import { z } from 'zod'
import { metricUnit } from '../../modules/metrics/metric-catalog'
import { metricsInWindow } from '../../modules/metrics/metric-window'
import { McpToolDefinition } from './tool.types'
import { reportWeeks, weekBounds } from '../../shared/time'

/**
 * Every metric's last week against the week before.
 *
 * One call rather than a series request per metric: an agent asked to write a
 * weekly summary otherwise spends most of its turns fetching numbers.
 */
const tool: McpToolDefinition = {
  name: 'compare_periods',
  title: 'This week against last week',
  description:
    'Every metric over a reporting week, Monday to Sunday, compared with the week before it, ' +
    'with the relative change. The last complete week unless weekOf names another. A level — ' +
    'how many are overdue, how far along the work is — is read where each week ended; a flow ' +
    'is read as its average across it. `unit` is the unit of `current` and `previous`, never ' +
    'of `change`. Use this for a week\'s figures and for any claim about a trend.',
  inputShape: {
    weekOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
      .describe('Any day of the week to report on, YYYY-MM-DD. Omitted means the last complete week')
  },

  async run ({ scope, models, timeZone }, args) {
    // Weeks rather than a span of days back from now: asked on a Thursday, a
    // seven-day window is Friday to Thursday, and its figures would disagree
    // with the weekly report's for the same question.
    const { reporting } = reportWeeks(new Date(), timeZone, { weekOf: args.weekOf as string | undefined })
    const before = weekBounds(new Date(reporting.start.getTime() - 43_200_000), timeZone)

    const [recent, previous] = await Promise.all([
      metricsInWindow(models.MetricSnapshot, scope, { from: reporting.start, to: reporting.end }),
      metricsInWindow(models.MetricSnapshot, scope, { from: before.start, to: before.end })
    ])

    const items = []
    for (const [metricKey, current] of recent) {
      const before = previous.get(metricKey)
      const to = current.value
      const from = before?.value ?? null

      items.push({
        metricKey,
        // `current` and `previous` are in it. `change` is not: it is a relative
        // figure, so 1.21 on an hours metric means 121%, not 1.21 hours.
        unit: metricUnit(metricKey),
        current: round(to),
        previous: from === null ? null : round(from),
        // Absent rather than zero: with nothing to compare against, a change
        // cannot be stated at all.
        change: from !== null && from !== 0
          ? Math.round(((to - from) / Math.abs(from)) * 100) / 100
          : null,
        samples: { current: current.samples, previous: before?.samples ?? 0 }
      })
    }

    return {
      period: {
        current: { from: reporting.firstDay, to: reporting.lastDay },
        previous: { from: before.firstDay, to: before.lastDay }
      },
      items
    }
  }
}

function round (value: number): number {
  return Math.round(value * 100) / 100
}

export default tool
